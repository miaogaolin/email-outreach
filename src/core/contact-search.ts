import { channelKey } from "./channel-labels";
import {
	CONTACT_TAG_OPTIONS,
	contactDraftFromContact,
	detectLinkPlatformTag,
	isValidEmail,
	validateContactDraft,
	type ContactDraft,
} from "./contact-editor";
import { canonicalContactName, contactNameKind } from "./contact-name";
import { emailStatusOf, isDepartedContact } from "./contact-parser";
import { isInvalidStatus } from "./contact-status";
import {
	normalizeContactText,
	normalizeSearchUrl,
	stripLooseContacts,
} from "./web-search";
import type { Contact } from "./types";

/**
 * 联网查找联系人的抽取结果校验 + 合并逻辑（纯函数）：
 *
 * - `validateContactSearchResult`：把模型返回的 `{ contacts, updates }` 清洗成
 *   合法候选（邮箱/电话/链接必须真的出现在材料里，挡编造）；
 * - `buildContactSearchProposals`：与笔记里现有联系人比对，分成「新增」和
 *   「更新已有联系人」两类提案；
 * - `mergeContactCandidate`：已有联系人的合并只做增补，不删任何已有联系方式、
 *   不动 `#联系状态/…` 与已有人工备注；
 * - `defaultSelection`：新增默认勾选、更新默认不勾选。
 */

/** 一次最多返回多少个新候选 / 更新提案。 */
export const MAX_SEARCH_CONTACTS = 10;
export const MAX_SEARCH_UPDATES = 10;
/** 单个候选的联系方式条数上限。 */
export const MAX_CANDIDATE_EMAILS = 3;
export const MAX_CANDIDATE_PHONES = 3;
export const MAX_CANDIDATE_LINKS = 5;
export const MAX_CANDIDATE_SOURCES = 3;
/** 证据片段最多保留多少字。 */
export const MAX_EVIDENCE_CHARS = 300;
/** 备注最多保留多少字（多余的当噪音丢掉）。 */
export const MAX_NOTE_CHARS = 200;
/** 「你自己找到的内容」文本框最多接受多少字。 */
export const USER_TEXT_MAX_CHARS = 20000;

const PHONE_RE = /\+?\d[\d\s().-]{4,}\d/;
const PHONE_LIMIT = 15;
const PHONE_MIN_DIGITS = 6;
/** 电话行不能挂的渠道（与 contact-editor 保持一致）。 */
const PHONE_INCOMPATIBLE_CHANNELS = new Set([
	"linkedin",
	"facebook",
	"instagram",
	"email",
]);

export interface SearchCandidatePhone {
	value: string;
	/** 电话对应的渠道可读名 / 标签（没识别出为 null）。 */
	channel: string | null;
}

/** 抽取出来的一条联系人信息（新候选与更新补充共用的形状）。 */
export interface SearchCandidate {
	name: string;
	role: string | null;
	note: string;
	emails: string[];
	phones: SearchCandidatePhone[];
	links: string[];
	sources: string[];
	evidence: string;
}

/** 对某位已有联系人的补充（校验后、合并前）。 */
export interface SearchUpdateInput {
	contactId: string;
	name: string | null;
	role: string | null;
	note: string;
	emails: string[];
	phones: SearchCandidatePhone[];
	links: string[];
	sources: string[];
	evidence: string;
}

export interface ContactSearchValidationContext {
	/** 当前客户笔记里的联系人（用于校验 contact_id 与标出已离职）。 */
	contacts: Contact[];
	/** 本次能用的全部材料原文（用户粘贴 + 搜索摘要），用来挡编造。 */
	material: string;
}

export interface ContactSearchValidationResult {
	ok: boolean;
	errors: string[];
	warnings: string[];
	contacts: SearchCandidate[];
	updates: SearchUpdateInput[];
}

/** 弹窗里的一行提案：新增（kind=new）或更新已有联系人（kind=update）。 */
export interface ContactSearchProposal {
	kind: "new" | "update";
	draft: ContactDraft;
	/** 新增时的原始候选（写盘前再查一次重复用）。 */
	candidate: SearchCandidate | null;
	/** 更新时的合并输入（写盘前对最新联系人次重新合一次，不覆盖并发手改）。 */
	merge: CandidateMergeInput | null;
	/** 更新时目标联系人（写盘前会重新定位）；新增为 null。 */
	contactId: string | null;
	contactName: string | null;
	contactRaw: string | null;
	contactLine: number | null;
	/** 更新的人类可读差异说明；新增为空数组。 */
	changes: string[];
	emails: string[];
	phones: string[];
	links: string[];
	sources: string[];
	evidence: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function collapse(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

export function phoneDigits(value: string): string {
	return (value ?? "").replace(/\D/g, "");
}

/** 归一电话号码（允许 +、空格、-、括号、点）；取不到 6–15 位数字返回 null。 */
export function normalizePhone(raw: string | null | undefined): string | null {
	const value = collapse(raw ?? "");
	if (!value || /[A-Za-z]{2,}/.test(value)) return null;
	const match = PHONE_RE.exec(value);
	if (!match) return null;
	const cleaned = collapse(match[0]);
	const digits = phoneDigits(cleaned);
	if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_LIMIT) return null;
	return cleaned;
}

/** 链接去掉协议、`www.`、结尾斜杠与查询串后的比较键；不是 http(s) 返回空串。 */
export function linkKey(raw: string | null | undefined): string {
	const url = normalizeSearchUrl(raw);
	if (!url) return "";
	return url
		.replace(/^https?:\/\//i, "")
		.replace(/^www\./i, "")
		.replace(/[?#].*$/, "")
		.replace(/\/+$/, "")
		.toLowerCase();
}

/** 电话渠道名 → `#Contact/...` 标签；不是可联系的电话渠道返回空数组。 */
export function phoneTagsForChannel(
	channel: string | null | undefined,
): string[] {
	const raw = (channel ?? "").trim();
	if (!raw) return [];
	const key = channelKey(raw);
	if (!key || PHONE_INCOMPATIBLE_CHANNELS.has(key)) return [];
	const tag = CONTACT_TAG_OPTIONS.find((item) => channelKey(item) === key);
	return tag ? [tag] : [];
}

/** 链接自动识别平台标签（`#Contact/LinkedIn` 等）；认不出返回空数组。 */
export function linkTags(value: string): string[] {
	const tag = detectLinkPlatformTag(value);
	return tag ? [tag] : [];
}

function materialIndex(material: string): {
	lower: string;
	digits: string;
	compact: string;
} {
	// 	材料里可能把邮箱写成 sales [at] acme [dot] com 或被 HTML 实体转义，
	// 归一后再比，否则 AI 把它写回正常邮箱会被当成编造丢掉
	const normalized = normalizeContactText(material ?? "");
	const lower = normalized.toLowerCase();
	return {
		lower,
		digits: normalized.replace(/\D/g, ""),
		// 材料里可能只写域名 / 不带协议，统一去掉协议与 www 便于比对
		compact: lower
			.replace(/https?:\/\//g, "")
			.replace(/www\./g, "")
			.replace(/[?#][^\s]*/g, ""),
	};
}

interface MaterialProbe {
	hasEmail: (email: string) => boolean;
	hasPhone: (phone: string) => boolean;
	hasLink: (url: string) => boolean;
}

function materialProbe(material: string): MaterialProbe {
	const index = materialIndex(material);
	return {
		hasEmail: (email) => index.lower.includes(email.trim().toLowerCase()),
		hasPhone: (phone) => {
			const digits = phoneDigits(phone);
			return digits.length >= PHONE_MIN_DIGITS && index.digits.includes(digits);
		},
		hasLink: (url) => {
			const key = linkKey(url);
			return key !== "" && index.compact.includes(key);
		},
	};
}

/**
 * 数组里的字符串项；容忍模型把对象塞进数组（`{email}` / `{url}` / `{value}`），
 * 也容忍整个字段直接给成一个字符串（按逗号 / 分号 / 换行拆开）。
 */
function valueList(value: unknown, keys: string[]): string[] {
	const out: string[] = [];
	const pushText = (text: string): void => {
		for (const part of text.split(/[,;，；\n]+/)) {
			const trimmed = part.trim();
			if (trimmed) out.push(trimmed);
		}
	};
	if (typeof value === "string") {
		pushText(value);
		return out;
	}
	if (!Array.isArray(value)) return out;
	for (const item of value) {
		if (typeof item === "string") {
			pushText(item);
			continue;
		}
		if (!isRecord(item)) continue;
		for (const key of keys) {
			const text = asString(item[key]);
			if (text) {
				out.push(text);
				break;
			}
		}
	}
	return out;
}

/** note 去掉联系方式后只剩这些标签词时就当没有备注。 */
const NOTE_LABEL_ONLY = new Set([
	"邮箱",
	"邮件",
	"email",
	"e-mail",
	"mail",
	"电话",
	"tel",
	"phone",
	"mobile",
	"联系电话",
	"传真",
	"fax",
	"网址",
	"网站",
	"website",
	"web",
	"linkedin",
	"whatsapp",
	"联系方式",
	"contact",
	"备注",
	"note",
]);

interface FieldReadResult {
	emails: string[];
	phones: SearchCandidatePhone[];
	links: string[];
	sources: string[];
	evidence: string;
}

/** 逐项清洗并追加邮箱 / 电话 / 链接（只保留材料里出现过的），带条数上限。 */
interface FieldReader {
	result: FieldReadResult;
	addEmail: (raw: string) => void;
	addPhone: (raw: string, channel?: string | null) => void;
	addLink: (raw: string) => void;
}

function createFieldReader(
	field: string,
	probe: MaterialProbe,
	warnings: string[],
): FieldReader {
	const result: FieldReadResult = {
		emails: [],
		phones: [],
		links: [],
		sources: [],
		evidence: "",
	};
	const seenEmails = new Set<string>();
	const seenPhones = new Set<string>();
	const seenLinks = new Set<string>();

	const addEmail = (raw: string): void => {
		// 模型常在数组项里带标签（「邮箱：」）、mailto:、尖括号，先拿出真正的地址
		let email = raw.trim();
		if (!isValidEmail(email)) {
			email = stripLooseContacts(email).emails[0] ?? "";
		}
		email = email.trim().replace(/[.,;:]+$/g, "");
		if (!email) return;
		if (result.emails.length >= MAX_CANDIDATE_EMAILS) {
			warnings.push(`${field}.emails：超过 ${MAX_CANDIDATE_EMAILS} 个，多余的已忽略`);
			return;
		}
		if (!isValidEmail(email)) {
			warnings.push(`${field}.emails：邮箱格式不合法，已丢弃：${email}`);
			return;
		}
		const key = email.toLowerCase();
		if (seenEmails.has(key)) return;
		if (!probe.hasEmail(email)) {
			warnings.push(`${field}.emails：材料里找不到这个邮箱，已丢弃：${email}`);
			return;
		}
		seenEmails.add(key);
		result.emails.push(email);
	};

	const addPhone = (raw: string, channel: string | null = null): void => {
		if (result.phones.length >= MAX_CANDIDATE_PHONES) {
			warnings.push(`${field}.phones：超过 ${MAX_CANDIDATE_PHONES} 个，多余的已忽略`);
			return;
		}
		// `tel: +1 …` / `电话：+1 …` 先取号码部分
		let value = normalizePhone(raw);
		if (!value) {
			const stray = stripLooseContacts(raw).phones
				.map((phone) => normalizePhone(phone))
				.find((phone): phone is string => phone !== null);
			value = stray ?? null;
		}
		if (!value) {
			warnings.push(`${field}.phones：电话不合法，已丢弃：${raw || "（空）"}`);
			return;
		}
		const digits = phoneDigits(value);
		if (seenPhones.has(digits)) return;
		if (!probe.hasPhone(value)) {
			warnings.push(`${field}.phones：材料里找不到这个电话，已丢弃：${value}`);
			return;
		}
		seenPhones.add(digits);
		result.phones.push({ value, channel });
	};

	const addLink = (raw: string): void => {
		if (result.links.length >= MAX_CANDIDATE_LINKS) {
			warnings.push(`${field}.links：超过 ${MAX_CANDIDATE_LINKS} 个，多余的已忽略`);
			return;
		}
		// `领英：https://…` / `[LinkedIn](https://…)` 先拿出 URL
		let url = normalizeSearchUrl(raw);
		if (!url) url = normalizeSearchUrl(stripLooseContacts(raw).urls[0] ?? "");
		if (!url) {
			warnings.push(`${field}.links：链接必须是 http(s) 地址，已丢弃：${raw}`);
			return;
		}
		const key = linkKey(url);
		if (!key || seenLinks.has(key)) return;
		if (!probe.hasLink(url)) {
			warnings.push(`${field}.links：材料里找不到这个链接，已丢弃：${url}`);
			return;
		}
		seenLinks.add(key);
		result.links.push(url);
	};

	return { result, addEmail, addPhone, addLink };
}

/** 读取并清洗一条候选的邮箱 / 电话 / 链接 / 来源 / 证据（只保留材料里出现过的）。 */
function readFields(
	entry: Record<string, unknown>,
	reader: FieldReader,
): void {
	for (const raw of valueList(entry.emails, ["email", "value", "address"])) {
		reader.addEmail(raw);
	}
	const rawPhones =
		typeof entry.phones === "string"
			? valueList(entry.phones, [])
			: Array.isArray(entry.phones)
				? entry.phones
				: [];
	for (const item of rawPhones) {
		if (isRecord(item)) {
			reader.addPhone(
				asString(item.value) ?? asString(item.phone) ?? "",
				asString(item.channel),
			);
		} else {
			reader.addPhone(asString(item) ?? "", null);
		}
	}
	for (const raw of valueList(entry.links, ["url", "value", "link"])) {
		reader.addLink(raw);
	}

	const sources: string[] = [];
	const seenSources = new Set<string>();
	for (const raw of valueList(entry.sources, ["url", "value"])) {
		if (sources.length >= MAX_CANDIDATE_SOURCES) break;
		const url = normalizeSearchUrl(raw);
		if (!url || seenSources.has(url)) continue;
		seenSources.add(url);
		sources.push(url);
	}
	reader.result.sources = sources;
	reader.result.evidence = collapse(asString(entry.evidence) ?? "").slice(
		0,
		MAX_EVIDENCE_CHARS,
	);
}

/**
 * 把模型写错位置的邮箱 / 电话 / 链接从 `name`、`note` 里挪回对应字段，
 * 并清掉残留的“邮箱：”之类标签。不这么做的话邮箱会被当成备注写进联系人首行。
 */
function absorbStrayContacts(
	text: string,
	reader: FieldReader,
): string {
	const stray = stripLooseContacts(text);
	for (const email of stray.emails) reader.addEmail(email);
	for (const phone of stray.phones) reader.addPhone(phone, null);
	for (const url of stray.urls) reader.addLink(url);
	const cleaned = stray.text.trim();
	if (!cleaned) return "";
	if (NOTE_LABEL_ONLY.has(cleaned.toLowerCase())) return "";
	return cleaned;
}

function candidateFromEntry(
	entry: Record<string, unknown>,
	field: string,
	probe: MaterialProbe,
	warnings: string[],
): SearchCandidate | null {
	const reader = createFieldReader(field, probe, warnings);
	readFields(entry, reader);
	const name = absorbStrayContacts(asString(entry.name) ?? "", reader);
	const role = absorbStrayContacts(asString(entry.role) ?? "", reader);
	const note = absorbStrayContacts(
		collapse(asString(entry.note) ?? ""),
		reader,
	);
	const fields = reader.result;
	if (
		fields.emails.length === 0 &&
		fields.phones.length === 0 &&
		fields.links.length === 0
	) {
		warnings.push(`${field}：材料里找不到任何可验证的邮箱/电话/链接，已跳过`);
		return null;
	}
	return {
		name: canonicalContactName(name),
		role: role || null,
		note: note.slice(0, MAX_NOTE_CHARS),
		emails: fields.emails,
		phones: fields.phones,
		links: fields.links,
		sources: fields.sources,
		evidence: fields.evidence,
	};
}

/**
 * 校验模型返回的 `{ contacts, updates }`。
 *
 * - 邮箱 / 电话 / 链接必须真的出现在 `ctx.material` 里，编造的字段丢弃；
 * - `contact_id` 必须在本客户现有联系人里，已离职联系人不更新；
 * - 候选之间按同邮箱 / 同电话 / 同名去重；
 * - 传了非空列表但一条都没通过时 `ok=false`，由调用方触发一次修复重试。
 */
export function validateContactSearchResult(
	raw: unknown,
	ctx: ContactSearchValidationContext,
): ContactSearchValidationResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const contacts: SearchCandidate[] = [];
	const updates: SearchUpdateInput[] = [];
	if (!isRecord(raw)) {
		return {
			ok: false,
			errors: ["返回内容不是 JSON 对象"],
			warnings,
			contacts,
			updates,
		};
	}
	const rawContacts = raw.contacts;
	const rawUpdates = raw.updates;
	if (rawContacts === undefined && rawUpdates === undefined) {
		return {
			ok: false,
			errors: ["返回内容缺少 contacts 与 updates 数组"],
			warnings,
			contacts,
			updates,
		};
	}
	if (rawContacts !== undefined && !Array.isArray(rawContacts)) {
		errors.push("contacts 不是数组");
	}
	if (rawUpdates !== undefined && !Array.isArray(rawUpdates)) {
		errors.push("updates 不是数组");
	}
	if (errors.length > 0) {
		return { ok: false, errors, warnings, contacts, updates };
	}

	const probe = materialProbe(ctx.material);
	const contactList = (rawContacts as unknown[] | undefined) ?? [];
	const updateList = (rawUpdates as unknown[] | undefined) ?? [];

	const seenKeys = new Set<string>();
	let kept = 0;
	contactList.forEach((item, index) => {
		const field = `contacts[${index}]`;
		if (kept >= MAX_SEARCH_CONTACTS) {
			if (kept === MAX_SEARCH_CONTACTS && index === MAX_SEARCH_CONTACTS) {
				warnings.push(`contacts：最多保留 ${MAX_SEARCH_CONTACTS} 个候选，多余的已忽略`);
			}
			return;
		}
		const candidate = candidateFromEntry(isRecord(item) ? item : {}, field, probe, warnings);
		if (!candidate) return;
		const keys = candidateIdentityKeys(candidate);
		if (keys.some((key) => seenKeys.has(key))) {
			warnings.push(`${field}：与前面的候选重复，已跳过`);
			return;
		}
		for (const key of keys) seenKeys.add(key);
		kept++;
		contacts.push(candidate);
	});

	const byId = new Map(ctx.contacts.map((contact) => [contact.id, contact]));
	const seenUpdateIds = new Map<string, SearchUpdateInput>();
	updateList.forEach((item, index) => {
		const field = `updates[${index}]`;
		const entry = isRecord(item) ? item : {};
		const contactId = asString(entry.contact_id) ?? asString(entry.contactId);
		if (!contactId) {
			warnings.push(`${field}.contact_id：缺少联系人 id，已跳过`);
			return;
		}
		const contact = byId.get(contactId);
		if (!contact) {
			warnings.push(`${field}.contact_id：${contactId} 不在现有联系人里，已跳过`);
			return;
		}
		if (isDepartedContact(contact)) {
			warnings.push(`${field}.contact_id：${contactId} 备注含「离职」，不更新`);
			return;
		}
		const reader = createFieldReader(field, probe, warnings);
		readFields(entry, reader);
		const name = absorbStrayContacts(asString(entry.name) ?? "", reader);
		const role = absorbStrayContacts(asString(entry.role) ?? "", reader);
		const note = absorbStrayContacts(
			collapse(asString(entry.note) ?? ""),
			reader,
		);
		const fields = reader.result;
		const update: SearchUpdateInput = {
			contactId,
			name: name || null,
			role: role || null,
			note: note.slice(0, MAX_NOTE_CHARS),
			emails: fields.emails,
			phones: fields.phones,
			links: fields.links,
			sources: fields.sources,
			evidence: fields.evidence,
		};
		if (
			!update.name &&
			!update.role &&
			!update.note &&
			update.emails.length === 0 &&
			update.phones.length === 0 &&
			update.links.length === 0
		) {
			warnings.push(`${field}：没有任何可用的补充信息，已跳过`);
			return;
		}
		const existing = seenUpdateIds.get(contactId);
		if (existing) {
			existing.emails = [...existing.emails, ...update.emails];
			existing.phones = [...existing.phones, ...update.phones];
			existing.links = [...existing.links, ...update.links];
			existing.sources = [...existing.sources, ...update.sources];
			existing.name = existing.name ?? update.name;
			existing.role = existing.role ?? update.role;
			existing.note = existing.note || update.note;
			existing.evidence = existing.evidence || update.evidence;
			return;
		}
		if (seenUpdateIds.size >= MAX_SEARCH_UPDATES) {
			if (seenUpdateIds.size === MAX_SEARCH_UPDATES) {
				warnings.push(`updates：最多保留 ${MAX_SEARCH_UPDATES} 个更新提案，多余的已忽略`);
			}
			return;
		}
		seenUpdateIds.set(contactId, update);
	});
	updates.push(...seenUpdateIds.values());

	if (contactList.length > 0 && contacts.length === 0) {
		errors.push("返回的新联系人候选全部未通过校验");
	}
	if (updateList.length > 0 && updates.length === 0) {
		errors.push("返回的更新提案全部未通过校验");
	}
	return { ok: errors.length === 0, errors, warnings, contacts, updates };
}

function candidateIdentityKeys(input: {
	name: string;
	emails: string[];
	phones: Array<{ value: string }>;
}): string[] {
	const keys: string[] = [];
	for (const email of input.emails) keys.push(`email:${email.trim().toLowerCase()}`);
	for (const phone of input.phones) {
		const digits = phoneDigits(phone.value);
		if (digits) keys.push(`phone:${digits}`);
	}
	const name = canonicalContactName(input.name);
	if (contactNameKind(name) === "person") keys.push(`name:${name.toLowerCase()}`);
	return keys;
}

/** 单条候选 → 追加用的草稿（不写状态标签，不写来源链接）。 */
export function candidateToDraft(candidate: SearchCandidate): ContactDraft {
	// 备注里再兜一道：就算上游漏了，也不把邮箱 / 电话 / 链接当备注写进首行
	const noteStray = stripLooseContacts(candidate.note ?? "");
	const noteText = NOTE_LABEL_ONLY.has(noteStray.text.toLowerCase())
		? ""
		: noteStray.text;
	return {
		name: canonicalContactName(candidate.name),
		role: candidate.role?.trim() || null,
		note: noteText.slice(0, MAX_NOTE_CHARS),
		emails: candidate.emails.map((value) => ({ value, mark: "" })),
		phones: candidate.phones.map((row) => ({
			value: row.value,
			tags: phoneTagsForChannel(row.channel),
			mark: "",
		})),
		links: candidate.links.map((value) => ({
			value,
			tags: linkTags(value),
			mark: "",
		})),
		extraChannels: [],
	};
}

/** 合并输入：只要字段，不要来源/证据（那些只用于展示）。 */
export interface CandidateMergeInput {
	name: string | null;
	role: string | null;
	note: string;
	emails: string[];
	phones: SearchCandidatePhone[];
	links: string[];
}

export interface MergeResult {
	draft: ContactDraft;
	changes: string[];
}

/**
 * 把候选信息合并进已有联系人草稿：**只增补，不删除**。
 *
 * - 保留全部原有行（含每个联系方式行的 `#联系状态/…`、其它渠道行、备注）；
 * - 姓名只在现有是保留字（`无姓名` / `官网公共`）时补成真人姓名；
 * - 岗位：现为空就补，已有且不同则记一条差异（勾选后才生效）；
 * - 备注：现为空才补（已有人工备注不动）；
 * - 邮箱 / 电话 / 链接只追加没出现过的（已标失效的同一邮箱天然跳过）；
 * - 没有任何变化时返回 null。
 */
export function mergeContactCandidate(
	existing: Contact,
	candidate: CandidateMergeInput,
): MergeResult | null {
	const base = contactDraftFromContact(existing);
	const changes: string[] = [];

	const currentName = canonicalContactName(base.name);
	if (contactNameKind(currentName) !== "person") {
		const nextName = canonicalContactName(candidate.name ?? "");
		if (contactNameKind(nextName) === "person") {
			base.name = nextName;
			changes.push(`姓名：${currentName} → ${nextName}`);
		}
	}

	const role = (candidate.role ?? "").trim();
	const currentRole = (base.role ?? "").trim();
	if (role && role.toLowerCase() !== currentRole.toLowerCase()) {
		base.role = role;
		changes.push(currentRole ? `岗位：${currentRole} → ${role}` : `岗位：+ ${role}`);
	}

	const emailKeys = new Set(
		base.emails.map((row) => row.value.trim().toLowerCase()).filter(Boolean),
	);
	const phoneKeys = new Set(
		base.phones.map((row) => phoneDigits(row.value)).filter(Boolean),
	);
	const linkKeys = new Set(
		base.links.map((row) => linkKey(row.value)).filter(Boolean),
	);
	// 已有备注里如果混进了邮箱 / 电话 / 链接（早先误写入的），顺手拆回对应字段；
	// 否则首行会一直带着邮箱，看着就像「邮箱跟在备注后面」。
	if (base.note.trim()) {
		const stray = stripLooseContacts(base.note);
		const moved: string[] = [];
		for (const email of stray.emails) {
			const key = email.toLowerCase();
			if (!isValidEmail(email)) continue;
			moved.push(email);
			if (emailKeys.has(key)) continue;
			emailKeys.add(key);
			base.emails.push({ value: email, mark: "" });
			changes.push(`+ 邮箱 ${email}`);
		}
		for (const phone of stray.phones) {
			const value = normalizePhone(phone);
			if (!value) continue;
			moved.push(value);
			const digits = phoneDigits(value);
			if (phoneKeys.has(digits)) continue;
			phoneKeys.add(digits);
			base.phones.push({ value, tags: [], mark: "" });
			changes.push(`+ 电话 ${value}`);
		}
		for (const raw of stray.urls) {
			const url = normalizeSearchUrl(raw);
			if (!url) continue;
			moved.push(url);
			const key = linkKey(url);
			if (!key || linkKeys.has(key)) continue;
			linkKeys.add(key);
			base.links.push({ value: url, tags: linkTags(url), mark: "" });
			changes.push(`+ 链接 ${url}`);
		}
		if (moved.length > 0) {
			base.note = NOTE_LABEL_ONLY.has(stray.text.toLowerCase()) ? "" : stray.text;
			changes.push(`备注：移除已写进备注的联系方式（${moved.join("、")}）`);
		}
	}

	const note = candidate.note.trim();
	if (note && !base.note.trim()) {
		base.note = note;
		changes.push(`备注：+ ${note}`);
	}

	for (const raw of candidate.emails) {
		const email = raw.trim();
		const key = email.toLowerCase();
		if (!key || emailKeys.has(key)) continue;
		emailKeys.add(key);
		base.emails.push({ value: email, mark: "" });
		changes.push(`+ 邮箱 ${email}`);
	}

	for (const row of candidate.phones) {
		const value = normalizePhone(row.value);
		if (!value) continue;
		const digits = phoneDigits(value);
		if (phoneKeys.has(digits)) continue;
		phoneKeys.add(digits);
		base.phones.push({
			value,
			tags: phoneTagsForChannel(row.channel),
			mark: "",
		});
		changes.push(`+ 电话 ${value}`);
	}

	for (const raw of candidate.links) {
		const url = normalizeSearchUrl(raw);
		if (!url) continue;
		const key = linkKey(url);
		if (!key || linkKeys.has(key)) continue;
		linkKeys.add(key);
		base.links.push({ value: url, tags: linkTags(url), mark: "" });
		changes.push(`+ 链接 ${url}`);
	}

	if (changes.length === 0) return null;
	return { draft: base, changes };
}

function combineParts(parts: SearchCandidate[]): CandidateMergeInput {
	const emails: string[] = [];
	const phones: SearchCandidatePhone[] = [];
	const links: string[] = [];
	let name: string | null = null;
	let role: string | null = null;
	let note = "";
	for (const part of parts) {
		emails.push(...part.emails);
		phones.push(...part.phones);
		links.push(...part.links);
		if (!name && part.name) name = part.name;
		if (!role && part.role) role = part.role;
		if (!note && part.note) note = part.note;
	}
	return { name, role, note, emails, phones, links };
}

function sourcesOf(parts: SearchCandidate[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const part of parts) {
		for (const url of part.sources) {
			if (seen.has(url)) continue;
			seen.add(url);
			out.push(url);
			if (out.length >= MAX_CANDIDATE_SOURCES) return out;
		}
	}
	return out;
}

/**
 * 把校验后的候选与笔记现有联系人比对，产出弹窗里的提案列表：
 * 命中已有联系人（同邮箱 / 同电话 / 同名）的新候选会转成该联系人的更新提案；
 * 合并后没有变化的不产出提案。
 */
export function buildContactSearchProposals(
	validation: Pick<ContactSearchValidationResult, "contacts" | "updates">,
	contacts: Contact[],
): ContactSearchProposal[] {
	const active = contacts.filter((contact) => !isDepartedContact(contact));
	const byEmail = new Map<string, Contact>();
	const byPhone = new Map<string, Contact>();
	const byName = new Map<string, Contact>();
	for (const contact of active) {
		for (const email of contact.emails) {
			const key = email.trim().toLowerCase();
			if (key && !byEmail.has(key)) byEmail.set(key, contact);
		}
		for (const phone of contact.phones) {
			const digits = phoneDigits(phone);
			if (digits && !byPhone.has(digits)) byPhone.set(digits, contact);
		}
		const name = canonicalContactName(contact.name);
		if (contactNameKind(name) === "person") {
			const key = name.toLowerCase();
			if (!byName.has(key)) byName.set(key, contact);
		}
	}

	const ownerOf = (candidate: SearchCandidate): Contact | null => {
		for (const email of candidate.emails) {
			const hit = byEmail.get(email.trim().toLowerCase());
			if (hit) return hit;
		}
		for (const phone of candidate.phones) {
			const hit = byPhone.get(phoneDigits(phone.value));
			if (hit) return hit;
		}
		const name = canonicalContactName(candidate.name);
		if (contactNameKind(name) === "person") {
			const hit = byName.get(name.toLowerCase());
			if (hit) return hit;
		}
		return null;
	};

	const proposals: ContactSearchProposal[] = [];
	const updatesByContact = new Map<string, SearchCandidate[]>();
	const pushPart = (contact: Contact, part: SearchCandidate): void => {
		const list = updatesByContact.get(contact.id);
		if (list) list.push(part);
		else updatesByContact.set(contact.id, [part]);
	};

	const newCandidates: SearchCandidate[] = [];
	for (const candidate of validation.contacts) {
		const owner = ownerOf(candidate);
		if (owner) pushPart(owner, candidate);
		else newCandidates.push(candidate);
	}
	for (const update of validation.updates) {
		const contact = contacts.find((item) => item.id === update.contactId);
		if (!contact || isDepartedContact(contact)) continue;
		pushPart(contact, {
			name: update.name ?? "",
			role: update.role,
			note: update.note,
			emails: update.emails,
			phones: update.phones,
			links: update.links,
			sources: update.sources,
			evidence: update.evidence,
		});
	}

	const seenNew = new Set<string>();
	for (const candidate of newCandidates) {
		const keys = candidateIdentityKeys(candidate);
		if (keys.some((key) => seenNew.has(key))) continue;
		for (const key of keys) seenNew.add(key);
		const draft = candidateToDraft(candidate);
		if (validateContactDraft(draft).length > 0) continue;
		proposals.push({
			kind: "new",
			draft,
			candidate,
			merge: null,
			contactId: null,
			contactName: null,
			contactRaw: null,
			contactLine: null,
			changes: [],
			emails: draft.emails.map((row) => row.value),
			phones: draft.phones.map((row) => row.value),
			links: draft.links.map((row) => row.value),
			sources: candidate.sources,
			evidence: candidate.evidence,
		});
	}

	for (const [contactId, parts] of updatesByContact) {
		const contact = contacts.find((item) => item.id === contactId);
		if (!contact) continue;
		const combined = combineParts(parts);
		const merged = mergeContactCandidate(contact, combined);
		if (!merged) continue;
		if (validateContactDraft(merged.draft).length > 0) continue;
		proposals.push({
			kind: "update",
			draft: merged.draft,
			candidate: null,
			merge: combined,
			contactId: contact.id,
			contactName: canonicalContactName(contact.name),
			contactRaw: contact.raw,
			contactLine: contact.line,
			changes: merged.changes,
			emails: combined.emails,
			phones: combined.phones.map((row) => row.value),
			links: combined.links,
			sources: sourcesOf(parts),
			evidence: parts.map((part) => part.evidence).find((text) => text !== "") ?? "",
		});
	}
	return proposals;
}

/** 复选框默认状态：新增默认全选，更新已有联系人默认不选。 */
export function defaultSelection(
	proposals: ReadonlyArray<Pick<ContactSearchProposal, "kind">>,
): boolean[] {
	return proposals.map((proposal) => proposal.kind === "new");
}

/** 校验上下文里用到的「被标了失效状态的邮箱」（提示词里要告诉模型别再推荐）。 */
export function invalidEmailsOf(contact: Contact): string[] {
	return contact.emails.filter((email) => {
		const status = emailStatusOf(contact, email);
		return status !== null && isInvalidStatus(status);
	});
}

/** 找笔记里与候选重复的已有联系人（同邮箱 / 同电话 / 同名）；已离职的不算。 */
export function findExistingOwner(
	contacts: readonly Contact[],
	candidate: Pick<SearchCandidate, "name" | "emails" | "phones">,
): Contact | null {
	const keys = candidateIdentityKeys(candidate);
	if (keys.length === 0) return null;
	for (const contact of contacts) {
		if (isDepartedContact(contact)) continue;
		const existingKeys = candidateIdentityKeys({
			name: canonicalContactName(contact.name),
			emails: contact.emails,
			phones: contact.phones.map((value) => ({ value })),
		});
		if (existingKeys.some((key) => keys.includes(key))) return contact;
	}
	return null;
}

/**
 * 写盘前重新定位更新提案的目标联系人：先用原 line/raw，对不上就按
 * 邮箱 / 电话 / 姓名重新找；找不到返回 null（该项跳过）。
 */
export function relocateContact(
	contacts: readonly Contact[],
	proposal: Pick<
		ContactSearchProposal,
		"contactLine" | "contactRaw" | "contactName" | "draft" | "emails"
	>,
): Contact | null {
	if (proposal.contactLine !== null && proposal.contactRaw !== null) {
		const exact = contacts.find(
			(contact) =>
				contact.line === proposal.contactLine &&
				contact.raw.trim() === proposal.contactRaw!.trim(),
		);
		if (exact) return exact;
	}
	const draftEmails = proposal.draft.emails.map((row) =>
		row.value.trim().toLowerCase(),
	);
	const byEmail = contacts.find((contact) =>
		contact.emails.some((email) =>
			draftEmails.includes(email.trim().toLowerCase()),
		),
	);
	if (byEmail) return byEmail;
	const name = canonicalContactName(proposal.contactName ?? "");
	if (contactNameKind(name) === "person") {
		const byName = contacts.find(
			(contact) =>
				canonicalContactName(contact.name).toLowerCase() === name.toLowerCase(),
		);
		if (byName) return byName;
	}
	return null;
}
