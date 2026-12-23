import {
	isKnownLanguage,
	isPlausibleLanguageCode,
} from "./language";
import { parseAIAttachments, stripMissingBodyImages } from "./attachments";
import { analyzeBodyWikiLinks } from "./body-links";
import { summaryWarnings } from "./summary";
import { normalizeSendDate } from "./send-time";
import type { EmailDraft } from "./types";
import { MAX_EMAILS_PER_CUSTOMER } from "./types";

/** 渠道破冰文案草稿（由 `validateGreetingResult` 校验通过）。 */
export interface GreetingDraft {
	contactId: string;
	channel: string;
	language: string;
	text: string;
}

export interface GreetingValidationContext {
	contactIds: Set<string>;
	/** 本次请求指定的渠道名（可读名称）。 */
	channelLabel: string;
	/** 请求时的语言代码；非空时 AI 返回的 language 必须一致。 */
	language: string | null;
}

export interface GreetingValidationResult {
	ok: boolean;
	errors: ValidationIssue[];
	warnings: string[];
	greetings: GreetingDraft[];
}

export const GREETING_MAX_CHARS = 400;

export interface ValidationContext {
	contactIds: Set<string>;
	contactEmails: Map<string, string[]>;
	maxBodyChars: number;
	/**
	 * 把附件/图片路径解析成真实 vault 路径；解析不到返回 null。
	 * 不传时跳过存在性校验（单测用）。
	 */
	resolveAttachment?: (path: string) => string | null;
}

export interface ValidationIssue {
	field: string;
	message: string;
}

export interface ValidationResult {
	ok: boolean;
	errors: ValidationIssue[];
	warnings: string[];
	emails: EmailDraft[];
	noSuitableContactReason: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

function asString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function extractJsonObject(text: string): string | null {
	let body = text.trim();
	const fenced = body.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
	if (fenced && fenced[1]) body = fenced[1].trim();
	const start = body.indexOf("{");
	if (start < 0) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < body.length; i++) {
		const char = body[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') {
			inString = true;
			continue;
		}
		if (char === "{") depth++;
		else if (char === "}") {
			depth--;
			if (depth === 0) return body.slice(start, i + 1);
		}
	}
	return null;
}

export function parseJsonLoose(text: string): unknown {
	const candidate = extractJsonObject(text);
	if (!candidate) return null;
	try {
		return JSON.parse(candidate);
	} catch {
		return null;
	}
}

interface DraftParseResult {
	draft: EmailDraft | null;
	issues: ValidationIssue[];
	warnings: string[];
}

function parseEmailDraft(
	value: unknown,
	index: number,
	ctx: ValidationContext,
	seenContacts: Set<string>,
	seenEmails: Set<string>,
): DraftParseResult {
	const field = `emails[${index}]`;
	const issues: ValidationIssue[] = [];
	const warnings: string[] = [];
	const emailRaw = asRecord(value);
	if (Object.keys(emailRaw).length === 0) {
		issues.push({ field, message: "邮件条目不是对象" });
		return { draft: null, issues, warnings };
	}

	const contactId =
		asString(emailRaw.contact_id) ?? asString(emailRaw.contactId);
	if (!contactId || !ctx.contactIds.has(contactId)) {
		issues.push({
			field: `${field}.contact_id`,
			message: `收件人 ${contactId ?? "（空）"} 不在该客户联系人列表中`,
		});
		return { draft: null, issues, warnings };
	}
	const localEmails = ctx.contactEmails.get(contactId) ?? [];
	if (localEmails.length === 0) {
		issues.push({
			field: `${field}.contact_id`,
			message: `联系人 ${contactId} 没有可用邮箱`,
		});
		return { draft: null, issues, warnings };
	}
	const claimedEmail =
		asString(emailRaw.email) ?? asString(emailRaw.to);
	if (claimedEmail) {
		const matches = localEmails.some(
			(address) => address.toLowerCase() === claimedEmail.toLowerCase(),
		);
		if (!matches) {
			issues.push({
				field: `${field}.email`,
				message: `AI 返回的邮箱与本地联系人资料不一致：${claimedEmail}`,
			});
			return { draft: null, issues, warnings };
		}
	}
	const normalizedEmail = localEmails[0]!.toLowerCase();
	if (seenContacts.has(contactId)) {
		warnings.push(`联系人 ${contactId} 重复返回，只保留第一封`);
		return { draft: null, issues, warnings };
	}
	if (seenEmails.has(normalizedEmail)) {
		warnings.push(`邮箱 ${localEmails[0]} 重复使用，只保留第一封`);
		return { draft: null, issues, warnings };
	}

	const languageRaw = asString(emailRaw.language);
	const language = (languageRaw ?? "").toLowerCase();
	if (!language) {
		issues.push({ field: `${field}.language`, message: "缺少邮件语言" });
		return { draft: null, issues, warnings };
	}
	if (!isPlausibleLanguageCode(language)) {
		issues.push({
			field: `${field}.language`,
			message: `邮件语言代码不合法：${language}`,
		});
		return { draft: null, issues, warnings };
	}
	if (!isKnownLanguage(language)) {
		warnings.push(`邮件语言 ${language} 不在内置语言表中`);
	}

	let subject = asString(emailRaw.subject) ?? "";
	if (!subject) {
		issues.push({ field: `${field}.subject`, message: "缺少邮件主题" });
		return { draft: null, issues, warnings };
	}
	if (/[\r\n]/.test(subject)) {
		warnings.push(`${field}.subject 包含换行，已合并为一行`);
		subject = subject.replace(/\s*[\r\n]+\s*/g, " ").trim();
	}
	if (subject.length > 250) {
		warnings.push(`${field}.subject 超过 250 字，已截断`);
		subject = subject.slice(0, 250).trim();
	}

	let body = asString(emailRaw.body) ?? "";
	body = body.replace(/\r\n?/g, "\n");
	if (!body) {
		issues.push({ field: `${field}.body`, message: "缺少邮件正文" });
		return { draft: null, issues, warnings };
	}
	if (body.length > ctx.maxBodyChars) {
		issues.push({
			field: `${field}.body`,
			message: `邮件正文超过 ${ctx.maxBodyChars} 字上限`,
		});
		return { draft: null, issues, warnings };
	}

	// 正文里的图片必须真实存在：找不到就删掉引用（保留文字邮件），不让一封图片写错永远发不出去。
	if (ctx.resolveAttachment) {
		const cleanup = stripMissingBodyImages(body, ctx.resolveAttachment);
		for (const target of cleanup.removed) {
			warnings.push(`${field}.body：正文图片找不到，已移除 ${target}`);
		}
		body = cleanup.body;
		if (!body.trim()) {
			warnings.push(`${field}.body：清理无效图片后正文为空，请检查`);
		}
		for (const check of analyzeBodyWikiLinks(body, ctx.resolveAttachment)) {
			if (check.level === "warning") {
				warnings.push(`${field}.body：${check.message}`);
			}
		}
	}

	const summary =
		asString(emailRaw.email_summary_zh) ??
		asString(emailRaw.emailSummaryZh) ??
		"";
	if (!summary) {
		issues.push({
			field: `${field}.email_summary_zh`,
			message: "缺少中文摘要",
		});
		return { draft: null, issues, warnings };
	}
	warnings.push(...summaryWarnings(summary, subject));

	// 发送日期由 AI 选定，这里只校验格式并归一化；语义校验（工作日/范围）在 send-time.ts。
	const sendTimeRaw =
		asString(emailRaw.send_time) ??
		asString(emailRaw.sendTime) ??
		asString(emailRaw.send_date) ??
		asString(emailRaw.sendDate);
	let sendDate: string | null = null;
	if (sendTimeRaw) {
		sendDate = normalizeSendDate(sendTimeRaw);
		if (!sendDate) {
			warnings.push(
				`${field}.send_time：日期格式不合法（${sendTimeRaw}），发送时间将回退程序计算`,
			);
		}
	}

	// 附件由 AI 按指令文件规则选择；不存在/超量的丢弃并告警，不影响这封邮件本身。
	const parsedAttachments = parseAIAttachments(
		emailRaw.attachments ?? emailRaw.attachment,
		ctx.resolveAttachment,
	);
	for (const warning of parsedAttachments.warnings) {
		warnings.push(`${field}.attachments：${warning}`);
	}

	seenContacts.add(contactId);
	seenEmails.add(normalizedEmail);
	return {
		draft: {
			contactId,
			language,
			emailSummaryZh: summary,
			subject,
			body,
			sendDate,
			attachments: parsedAttachments.paths,
		},
		issues,
		warnings,
	};
}

/**
 * 校验 AI 返回。
 *
 * 每封邮件独立校验：非法的那封丢弃并给出 warning，至少一封有效就允许落盘；
 * 如果 AI 返回了非空 emails 却全部非法，则 ok=false，由调用方触发一次修复重试。
 * `emails: []` 是合法结果，表示没有合适联系人。
 */
export function validateAIResult(
	raw: unknown,
	ctx: ValidationContext,
): ValidationResult {
	const errors: ValidationIssue[] = [];
	const warnings: string[] = [];
	const emails: EmailDraft[] = [];
	let noSuitableContactReason: string | null = null;

	if (!isRecord(raw)) {
		return {
			ok: false,
			errors: [{ field: "$", message: "返回内容不是 JSON 对象" }],
			warnings,
			emails,
			noSuitableContactReason,
		};
	}

	const emailsRaw = Array.isArray(raw.emails) ? raw.emails : null;
	if (!emailsRaw) {
		errors.push({ field: "emails", message: "返回内容缺少 emails 数组" });
		return {
			ok: false,
			errors,
			warnings,
			emails,
			noSuitableContactReason,
		};
	}
	if (emailsRaw.length > MAX_EMAILS_PER_CUSTOMER) {
		warnings.push(
			`返回了 ${emailsRaw.length} 封邮件，只采用前 ${MAX_EMAILS_PER_CUSTOMER} 封`,
		);
	}

	const seenContacts = new Set<string>();
	const seenEmails = new Set<string>();
	const slice = emailsRaw.slice(0, MAX_EMAILS_PER_CUSTOMER);
	slice.forEach((item, index) => {
		const parsed = parseEmailDraft(
			item,
			index,
			ctx,
			seenContacts,
			seenEmails,
		);
		warnings.push(...parsed.warnings);
		if (parsed.draft) {
			emails.push(parsed.draft);
			return;
		}
		for (const issue of parsed.issues) {
			warnings.push(`${issue.field}：${issue.message}，已跳过这封邮件`);
		}
	});

	if (slice.length > 0 && emails.length === 0) {
		errors.push({
			field: "emails",
			message: "返回的邮件全部未通过校验",
		});
	}

	if (emailsRaw.length === 0) {
		noSuitableContactReason =
			asString(raw.no_suitable_contact_reason) ??
			asString(raw.noSuitableContactReason);
		if (!noSuitableContactReason) {
			warnings.push("AI 没有说明没有合适联系人的原因，已使用默认提示");
			noSuitableContactReason = "AI 未找到适合发送开发邮件的联系人";
		}
		noSuitableContactReason = noSuitableContactReason.slice(0, 300);
	}

	return {
		ok: errors.length === 0,
		errors,
		warnings,
		emails,
		noSuitableContactReason,
	};
}

function normalizeChannelText(value: string): string {
	return value.toLowerCase().replace(/[\s_-]+/g, "");
}

/**
 * 校验渠道破冰文案返回。
 *
 * - `contact_id` 必须在本组联系人里，`channel` 必须等于请求的渠道名；
 * - `text` 非空、转成单行，超过 400 字截断并告警；
 * - `language` 必须合法且等于请求语言（有指定时）；
 * - 拼错的那条跳过并告警，全部无效则 ok=false，由调用方触发一次修复重试。
 */
export function validateGreetingResult(
	raw: unknown,
	ctx: GreetingValidationContext,
): GreetingValidationResult {
	const errors: ValidationIssue[] = [];
	const warnings: string[] = [];
	const greetings: GreetingDraft[] = [];
	if (!isRecord(raw)) {
		return {
			ok: false,
			errors: [{ field: "$", message: "返回内容不是 JSON 对象" }],
			warnings,
			greetings,
		};
	}
	const list = Array.isArray(raw.greetings) ? raw.greetings : null;
	if (!list) {
		errors.push({ field: "greetings", message: "返回内容缺少 greetings 数组" });
		return { ok: false, errors, warnings, greetings };
	}
	const expectedChannel = normalizeChannelText(ctx.channelLabel);
	const seen = new Set<string>();
	list.forEach((item, index) => {
		const field = `greetings[${index}]`;
		const entry = asRecord(item);
		const contactId = asString(entry.contact_id) ?? asString(entry.contactId);
		if (!contactId || !ctx.contactIds.has(contactId)) {
			warnings.push(
				`${field}.contact_id：${contactId ?? "（空）"} 不在本次联系人列表中，已跳过`,
			);
			return;
		}
		if (seen.has(contactId)) {
			warnings.push(`${field}.contact_id：联系人 ${contactId} 重复返回，只保留第一条`);
			return;
		}
		const channel = asString(entry.channel) ?? "";
		if (!channel || normalizeChannelText(channel) !== expectedChannel) {
			warnings.push(
				`${field}.channel：渠道 ${channel || "（空）"} 与本次渠道 ${ctx.channelLabel} 不一致，已跳过`,
			);
			return;
		}
		const languageRaw = (asString(entry.language) ?? "").toLowerCase();
		if (!languageRaw || !isPlausibleLanguageCode(languageRaw)) {
			warnings.push(`${field}.language：语言代码不合法，已跳过`);
			return;
		}
		if (ctx.language && languageRaw !== ctx.language.toLowerCase()) {
			warnings.push(
				`${field}.language：${languageRaw} 与要求语言 ${ctx.language} 不一致，已跳过`,
			);
			return;
		}
		if (!isKnownLanguage(languageRaw)) {
			warnings.push(`${field}.language：${languageRaw} 不在内置语言表中`);
		}
		let text = asString(entry.text) ?? "";
		if (!text) {
			warnings.push(`${field}.text：缺少破冰文案，已跳过`);
			return;
		}
		if (/[\r\n]/.test(text)) {
			warnings.push(`${field}.text：包含换行，已合并为一行`);
			text = text.replace(/\s*[\r\n]+\s*/g, " ").trim();
		}
		if (text.length > GREETING_MAX_CHARS) {
			warnings.push(
				`${field}.text：超过 ${GREETING_MAX_CHARS} 字，已截断`,
			);
			text = text.slice(0, GREETING_MAX_CHARS).trim();
		}
		seen.add(contactId);
		greetings.push({ contactId, channel: ctx.channelLabel, language: languageRaw, text });
	});
	if (list.length > 0 && greetings.length === 0) {
		errors.push({ field: "greetings", message: "返回的破冰文案全部未通过校验" });
	}
	return { ok: errors.length === 0, errors, warnings, greetings };
}
