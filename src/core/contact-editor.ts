import {
	channelDisplayLabel,
	channelKey,
	isWhatsAppChannel,
	whatsAppLink,
} from "./channel-labels";
import {
	EFFECTIVE_CONTACT_STATUS,
	isContactStatusTag,
	isEffectiveContactStatusTag,
	isInvalidStatus,
	normalizeStatusValue,
	tagOfStatus,
	type ContactStatusKind,
} from "./contact-status";
import { parseContacts } from "./contact-parser";
import { canonicalContactName } from "./contact-name";
import type { Contact } from "./types";

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const CHANNEL_TAG_RE = /^#Contact(?:\/[A-Za-z0-9_-]+)?$/i;
const HEADING_LINE_RE = /^#{1,2}[ \t]+\S/;

/** 邮箱格式校验：写进联系人行的邮箱必须通过。 */
export function isValidEmail(value: string): boolean {
	return EMAIL_RE.test(value.trim());
}

/** 渠道下拉框的固定选项（实际选项还会并入客户笔记里已用过的标签）。 */
export const CONTACT_TAG_OPTIONS = [
	"#Contact/WA",
	"#Contact/LinkedIn",
	"#Contact/Telegram",
	"#Contact/WeChat",
	"#Contact/Facebook",
	"#Contact/Instagram",
	"#Contact/Line",
	"#Contact/Email",
];

/** 电话行不能用来联系的已知渠道：LinkedIn / Facebook / Instagram / Email。 */
const PHONE_INCOMPATIBLE_CHANNELS = new Set([
	"linkedin",
	"facebook",
	"instagram",
	"email",
]);

/** 链接域名 → 渠道标签；只收录固定选项里已有的平台。 */
const LINK_PLATFORM_TAGS: Array<{ tag: string; domains: string[] }> = [
	{ tag: "#Contact/LinkedIn", domains: ["linkedin.com", "lnkd.in"] },
	{
		tag: "#Contact/Facebook",
		domains: ["facebook.com", "fb.com", "fb.me"],
	},
	{
		tag: "#Contact/Instagram",
		domains: ["instagram.com", "instagr.am"],
	},
	{
		tag: "#Contact/Telegram",
		domains: ["t.me", "telegram.me", "telegram.org"],
	},
	{
		tag: "#Contact/WA",
		domains: ["wa.me", "whatsapp.com", "api.whatsapp.com"],
	},
	{ tag: "#Contact/Line", domains: ["line.me"] },
];

/** 电话/链接行：`tags` 为空表示不加渠道标签，可同时选多个渠道；`mark` 是状态标签（`#联系状态/…`）。 */
export interface ContactDraftValue {
	value: string;
	tags: string[];
	mark: string;
}

/** 邮箱行：`mark` 是状态标签（`#联系状态/…`），空串表示无标记。 */
export interface ContactEmailDraft {
	value: string;
	mark: string;
}

/** 其它渠道行（归不到电话/链接的 `#Contact/...` 标签行）：可改内容，标签原样保留。 */
export interface ContactChannelDraft {
	tag: string;
	content: string;
	mark: string;
}

export interface ContactDraft {
	name: string;
	role: string | null;
	/** 显示在 `姓名(职位)` 后面的那行备注；空字符串表示没有。 */
	note: string;
	emails: ContactEmailDraft[];
	phones: ContactDraftValue[];
	links: ContactDraftValue[];
	/** 归不到电话/链接行的渠道（标签固定，可改内容和状态）。 */
	extraChannels: ContactChannelDraft[];
}

export interface ContactTarget {
	/** 解析时的联系人行号（1-based）与原文，用于挡住「保存时文件已变」。 */
	line: number;
	raw: string;
}

export interface ContactEditResult {
	ok: boolean;
	content: string;
	error?: string;
}

export function emptyContactDraft(): ContactDraft {
	return {
		name: "",
		role: null,
		note: "",
		emails: [],
		phones: [],
		links: [],
		extraChannels: [],
	};
}

/**
 * 下拉选项 = 固定渠道标签 + 笔记里已经出现过的标签。
 * 按「可读名称」去重（`#Contact/WA` 与 `#Contact/WhatsApp` 都是 WhatsApp，只留第一个），
 * 返回值仍是标准标签，界面上用 `channelDisplayLabel` 显示名称。
 */
export function contactTagOptions(used: readonly string[] = []): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string): void => {
		const tag = raw.trim();
		if (!tag) return;
		const key = channelDisplayLabel(tag).toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		out.push(tag);
	};
	for (const tag of CONTACT_TAG_OPTIONS) push(tag);
	for (const tag of used) push(tag);
	return out;
}

/**
 * 电话行的渠道多选项：去掉 LinkedIn / Facebook / Instagram / Email 这些
 * 不能通过手机号联系的渠道；当前已选的标签（哪怕是旧冲突标签或别名）保留为可选项。
 * 按渠道键去重，并且当前写法优先于默认写法（例如已选 `#Contact/WhatsApp` 时
 * 不再重复给出 `#Contact/WA`）。
 */
export function phoneChannelTagOptions(
	allOptions: readonly string[],
	currentTags: string | readonly string[] = "",
): string[] {
	const list = (typeof currentTags === "string" ? [currentTags] : currentTags)
		.map((tag) => tag.trim())
		.filter(Boolean);
	const currentByKey = new Map<string, string>();
	for (const tag of list) {
		const key = (channelKey(tag) ?? tag).toLowerCase();
		if (!currentByKey.has(key)) currentByKey.set(key, tag);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (tag: string): void => {
		const key = (channelKey(tag) ?? tag).toLowerCase();
		if (!key || seen.has(key)) return;
		seen.add(key);
		out.push(tag);
	};
	for (const tag of allOptions) {
		const key = (channelKey(tag) ?? tag).toLowerCase();
		const current = currentByKey.get(key);
		if (current) {
			push(current);
			continue;
		}
		if (PHONE_INCOMPATIBLE_CHANNELS.has(key)) continue;
		push(tag);
	}
	for (const tag of list) push(tag);
	return out;
}

/** 从链接 URL 的主机名识别平台标签；识别不出返回 null。 */
export function detectLinkPlatformTag(value: string): string | null {
	const host = linkHostname(value);
	if (!host) return null;
	for (const platform of LINK_PLATFORM_TAGS) {
		if (
			platform.domains.some(
				(domain) => host === domain || host.endsWith(`.${domain}`),
			)
		) {
			return platform.tag;
		}
	}
	return null;
}

function linkHostname(value: string): string | null {
	const raw = value.trim();
	if (!raw) return null;
	let candidate = raw;
	if (candidate.startsWith("//")) candidate = `https:${candidate}`;
	else if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
		candidate = `https://${candidate}`;
	}
	try {
		const url = new URL(candidate);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		return url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
	} catch {
		return null;
	}
}

/** 电话行选了 WhatsApp 渠道且号码有效时给出 wa.me 人工验证链接（可同时选多个渠道）。 */
export function phoneWhatsAppLink(
	value: string,
	tags: string | readonly string[],
): string | null {
	const list = typeof tags === "string" ? [tags] : tags;
	if (!list.some((tag) => isWhatsAppChannel(tag))) return null;
	return whatsAppLink(value);
}

/** 岗位下拉选项 = 历史选项 + 当前笔记里已存在的岗位。 */
export function contactRoleOptions(
	history: readonly string[] = [],
	current: readonly string[] = [],
): string[] {
	const out: string[] = [];
	for (const raw of [...history, ...current]) {
		const value = raw.trim();
		if (!value) continue;
		if (out.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
		out.push(value);
	}
	return out;
}

function splitLines(content: string): { lines: string[]; eol: string } {
	const eol = content.includes("\r\n") ? "\r\n" : "\n";
	return { lines: content.replace(/\r\n?/g, "\n").split("\n"), eol };
}

function cleanList(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const trimmed = value.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

function cleanTags(tags: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of tags) {
		const tag = raw.trim();
		if (!tag) continue;
		const key = (channelKey(tag) ?? tag).toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(tag);
	}
	return out;
}

function cleanValueRows(rows: readonly ContactDraftValue[]): ContactDraftValue[] {
	const seen = new Set<string>();
	const out: ContactDraftValue[] = [];
	for (const row of rows) {
		const value = row.value.trim();
		if (!value) continue;
		const key = value.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			value,
			tags: cleanTags(row.tags ?? []),
			mark: row.mark.trim(),
		});
	}
	return out;
}

/** 某个联系方式行的状态标签（`#联系状态/…`），没有标记返回空串。 */
export function statusMarkOf(
	contact: Contact,
	kind: ContactStatusKind,
	value: string,
): string {
	const key = normalizeStatusValue(kind, value);
	if (!key) return "";
	const mark = (contact.statuses ?? []).find(
		(item) =>
			item.kind === kind &&
			item.value === key &&
			// 失效类状态只跟邮箱走：其它行上的失效标签不认。
			(kind === "email" || !isInvalidStatus(item.status)),
	);
	return mark ? mark.tag : "";
}

/** 某个邮箱在联系人上的状态标签（`#联系状态/…`），没有标记返回空串。 */
export function emailMarkOf(contact: Contact, email: string): string {
	return statusMarkOf(contact, "email", email);
}

/** 草稿里是否有任意一行被标了 `#联系状态/有效沟通`（保存时要把客户进度改成 3.有效沟通）。 */
export function draftHasEffectiveContact(draft: ContactDraft): boolean {
	const effectiveTag = tagOfStatus(EFFECTIVE_CONTACT_STATUS);
	return (
		draft.emails.some(
			(row) => row.value.trim() !== "" && row.mark.trim() === effectiveTag,
		) ||
		[...draft.phones, ...draft.links].some(
			(row) => row.value.trim() !== "" && row.mark.trim() === effectiveTag,
		) ||
		draft.extraChannels.some(
			(row) => row.mark.trim() === effectiveTag,
		)
	);
}

/** 旧名字：草稿里是否有有效沟通标记。 */
export const draftHasEffectiveEmail = draftHasEffectiveContact;

export function contactDraftFromContact(contact: Contact): ContactDraft {
	// 渠道标签与电话/链接行一一对应：同一行多个标签都要挂回去，剩下的当「其它渠道」。
	const channels = contact.channels.map((channel) => ({ ...channel }));
	const takeTags = (value: string): string[] => {
		const key = value.trim();
		if (!key) return [];
		const tags: string[] = [];
		for (let i = channels.length - 1; i >= 0; i--) {
			if (channels[i]!.content.trim() === key) {
				tags.unshift(channels.splice(i, 1)[0]!.tag);
			}
		}
		return cleanTags(tags);
	};
	const phones = contact.phones.map((value) => ({
		value,
		tags: takeTags(value),
		mark: statusMarkOf(contact, "phone", value),
	}));
	const links = contact.links.map((value) => ({
		value,
		tags: takeTags(value),
		mark: statusMarkOf(contact, "link", value),
	}));
	return {
		// 「官网公共」「无姓名」及其别名、旧数据里用邮箱当名字的，回填时统一成规范写法。
		name: canonicalContactName(contact.name),
		role: contact.role,
		note: contact.notes.join("；"),
		emails: contact.emails.map((email) => ({
			value: email,
			mark: statusMarkOf(contact, "email", email),
		})),
		phones,
		links,
		extraChannels: channels.map((channel) => ({
			tag: channel.tag,
			content: channel.content,
			mark: channel.statusTag ?? "",
		})),
	};
}

export function validateContactDraft(draft: ContactDraft): string[] {
	const errors: string[] = [];
	if (!draft.name.trim()) {
		errors.push("姓名不能为空（不知道就填「无姓名」，公司公共邮箱填「官网公共」）");
	}
	for (const row of draft.emails) {
		const value = row.value.trim();
		if (!value) continue;
		if (!isValidEmail(value)) errors.push(`邮箱格式不正确：${value}`);
		if (!isContactStatusTag(row.mark)) {
			errors.push(
				`状态只能是 #联系状态/有效沟通、失效、不存在、已满、拒收：${row.mark}`,
			);
		}
	}
	for (const row of [...draft.phones, ...draft.links]) {
		for (const rawTag of row.tags ?? []) {
			const tag = rawTag.trim();
			if (tag && !CHANNEL_TAG_RE.test(tag)) {
				errors.push(`渠道标签要以 #Contact 开头：${tag}`);
			}
		}
		if (!isEffectiveContactStatusTag(row.mark)) {
			errors.push(
				`电话/链接只能标 #联系状态/有效沟通（失效类状态只跟邮箱走）：${row.mark}`,
			);
		}
	}
	for (const row of draft.extraChannels) {
		const tag = row.tag.trim();
		if (!tag) continue;
		if (!CHANNEL_TAG_RE.test(tag)) {
			errors.push(`渠道标签要以 #Contact 开头：${tag}`);
		}
		if (!isEffectiveContactStatusTag(row.mark)) {
			errors.push(
				`其它渠道只能标 #联系状态/有效沟通（失效类状态只跟邮箱走）：${row.mark}`,
			);
		}
	}
	return errors;
}

/**
 * 规范化的一整块联系人行（不含区段标题）。
 * 备注写在首行：`- 姓名(岗位) 备注`；岗位未知但有备注时写成空小括号 `- 姓名() 备注`，
 * 这样姓名里的空格不会和备注混在一起；既没岗位也没备注就只写 `- 姓名`。
 */
export function renderContactBlock(draft: ContactDraft): string[] {
	const name = draft.name.trim();
	const role = (draft.role ?? "").trim();
	const note = draft.note.trim();
	const parens = role ? `(${role})` : note ? "()" : "";
	const head = `- ${name}${parens}${note ? ` ${note}` : ""}`;
	const lines: string[] = [head];
	// 标签挂在邮箱行上时（`#Contact/Email`），合并回邮箱行，避免多出一行重复的邮箱。
	const extra = draft.extraChannels.map((channel) => ({ ...channel }));
	for (const email of cleanList(draft.emails.map((row) => row.value))) {
		const emailChannels: string[] = [];
		for (let i = extra.length - 1; i >= 0; i--) {
			if (
				extra[i]!.content.trim().toLowerCase() === email.toLowerCase()
			) {
				emailChannels.unshift(extra.splice(i, 1)[0]!.tag);
			}
		}
		const mark = (draft.emails.find(
			(row) => row.value.trim().toLowerCase() === email.toLowerCase(),
		)?.mark ?? "").trim();
		const tags = [mark, ...cleanTags(emailChannels)]
			.filter(Boolean)
			.join(" ");
		lines.push(`\t- ${email}${tags ? ` ${tags}` : ""}`);
	}
	for (const row of cleanValueRows(draft.phones)) {
		const tags = [row.mark, ...row.tags].filter(Boolean).join(" ");
		lines.push(`\t- ${row.value}${tags ? ` ${tags}` : ""}`);
	}
	for (const row of cleanValueRows(draft.links)) {
		const tags = [row.mark, ...row.tags].filter(Boolean).join(" ");
		lines.push(`\t- ${row.value}${tags ? ` ${tags}` : ""}`);
	}
	for (const channel of extra) {
		const tag = channel.tag.trim();
		const content = channel.content.trim();
		const mark = channel.mark.trim();
		if (!tag) continue;
		const tags = [mark, tag].filter(Boolean).join(" ");
		lines.push(`\t- ${content ? `${content} ` : ""}${tags}`);
	}
	return lines;
}

function targetIndex(content: string, target: ContactTarget): {
	contacts: ReturnType<typeof parseContacts>;
	index: number;
} {
	const parsed = parseContacts(content);
	const index = parsed.contacts.findIndex(
		(contact) =>
			contact.line === target.line && contact.raw.trim() === target.raw.trim(),
	);
	return { contacts: parsed, index };
}

function staleResult(content: string): ContactEditResult {
	return {
		ok: false,
		content,
		error: "联系人区段已经被改动，请重新打开联系人管理",
	};
}

export function replaceContactInContent(
	content: string,
	target: ContactTarget,
	draft: ContactDraft,
): ContactEditResult {
	const errors = validateContactDraft(draft);
	if (errors.length > 0) return { ok: false, content, error: errors.join("；") };
	const { contacts, index } = targetIndex(content, target);
	if (index < 0) return staleResult(content);
	const contact = contacts.contacts[index]!;
	const startLine = contact.line;
	const endLine = contact.endLine ?? contact.line;
	const { lines, eol } = splitLines(content);
	const block = renderContactBlock(draft);
	lines.splice(startLine - 1, endLine - startLine + 1, ...block);
	return { ok: true, content: lines.join(eol) };
}

export function deleteContactFromContent(
	content: string,
	target: ContactTarget,
): ContactEditResult {
	const { contacts, index } = targetIndex(content, target);
	if (index < 0) return staleResult(content);
	const contact = contacts.contacts[index]!;
	const startLine = contact.line;
	const endLine = contact.endLine ?? contact.line;
	const { lines, eol } = splitLines(content);
	lines.splice(startLine - 1, endLine - startLine + 1);
	const pos = startLine - 1;
	const before = lines[pos - 1];
	const after = lines[pos];
	if (lines[pos] !== undefined && lines[pos]!.trim() === "") {
		const beforeBlank =
			before === undefined || before.trim() === "" || HEADING_LINE_RE.test(before);
		const afterBlank =
			after === undefined || after.trim() === "" || HEADING_LINE_RE.test(after);
		if (beforeBlank || afterBlank) lines.splice(pos, 1);
	}
	return { ok: true, content: lines.join(eol) };
}

export function appendContactToContent(
	content: string,
	draft: ContactDraft,
): ContactEditResult {
	const errors = validateContactDraft(draft);
	if (errors.length > 0) return { ok: false, content, error: errors.join("；") };
	const { lines, eol } = splitLines(content);
	const block = renderContactBlock(draft);
	const parsed = parseContacts(content);
	if (parsed.headingFound && parsed.sectionEndLine !== undefined) {
		const start = (parsed.sectionStartLine ?? parsed.sectionEndLine + 1) - 1;
		let at = parsed.sectionEndLine;
		while (at > start && (lines[at - 1] ?? "").trim() === "") at--;
		lines.splice(at, 0, ...block);
		return { ok: true, content: lines.join(eol) };
	}
	while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
	if (lines.length > 0) lines.push("");
	lines.push("## Contact", ...block);
	return { ok: true, content: lines.join(eol) };
}
