/**
 * 联系状态标签：唯一真源是客户笔记 `## Contact` / `## 联系人` 区段里、
 * 含该联系方式那一行上的 `#联系状态/…`（邮箱、电话、链接、其它渠道通用）。
 *
 * 固定 5 个取值：
 * - `有效沟通`：这个渠道真的联系上了；保存联系人时客户进度同步改成 `3.有效沟通`。
 * - `失效`（未分类）、`不存在`、`已满`、`拒收`：都算「失效」，不再生成、拦验收、拦发送。
 *   这四个「失效」类状态**只跟邮箱走**：电话 / 链接 / 其它渠道行只能标 `有效沟通`，
 *   写回与解析都不认它们在那几行上的失效标签（当成没标记）。
 *
 * 约定：
 * - 分类只作展示与统计，除 `有效沟通` 外的任何 `#联系状态/…` 都同样拦截。
 * - 未知的 `#联系状态/xxx` 按 `失效` 处理，但标签原文保留，不擅自改写。
 * - 读取端同时认旧标签 `#邮箱状态/…`（迁移前的笔记照常生效）；写入端只写 `#联系状态/…`。
 * - 写标签只做行级操作：定位 `## Contact` / `## 联系人` 区段内包含该联系方式的那一行，
 *   把标签插在值后面 / 换值 / 删掉；其它行、缩进、frontmatter 一概不动。
 * - 旧写法 `#邮箱失效/…` 与 `#有效沟通` 不再识别（写回只写 `#联系状态/…`）；
 *   清理文本时仍会一起剥掉，免得脏文本渗进 AI 提示词和邮件元数据。
 */

export const CONTACT_STATUS_TAG = "#联系状态";
/** 迁移前的旧标签前缀：只读、不再写。 */
export const LEGACY_EMAIL_STATUS_TAG = "#邮箱状态";

export const CONTACT_STATUS_VALUES = [
	"有效沟通",
	"失效",
	"不存在",
	"已满",
	"拒收",
] as const;

export type ContactStatusValue = (typeof CONTACT_STATUS_VALUES)[number];

/** 唯一「不算失效」的状态。 */
export const EFFECTIVE_CONTACT_STATUS: ContactStatusValue = "有效沟通";

/** 联系方式行的种类。 */
export type ContactStatusKind = "email" | "phone" | "link" | "channel";

export interface ContactStatusTarget {
	kind: ContactStatusKind;
	/** 原始值：邮箱地址 / 电话原文 / 链接 / 渠道行内容（可为空串）。 */
	value: string;
}

export interface ContactStatusMark {
	kind: ContactStatusKind;
	/** 归一化后的值（邮箱小写、电话只留数字、链接小写、渠道内容小写）。 */
	value: string;
	status: ContactStatusValue;
	/** 文件里实际的标签原文。 */
	tag: string;
}

const HEADING_RE = /^##[ \t]+(contact|contacts|联系人|联系方式)[ \t]*$/i;
const SECTION_END_RE = /^#{1,2}[ \t]+\S/;
const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_TOKEN_RE = /\+?\d[\d\s().-]{5,}\d/g;
const URL_TOKEN_RE = /(?:https?:\/\/|www\.)[^\s)\]>"']+/gi;
const CHANNEL_TAG_RE = /#Contact\b[A-Za-z0-9_/-]*/i;
const INDENTED_LIST_RE = /^[\t ]+(?:[-*+]|\d+[.)])[ \t]+/;
const LIST_RE = /^(?:[-*+]|\d+[.)])[ \t]+/;
const FULL_WIDTH_SPACE = "[ \t\u3000]";
/** 状态标签的结束边界：空白、标点或行尾。二级值允许任意非空白字符。 */
const STATUS_SUB = "(?:\\/[^\\s,，。;；:：、|()（）[\\]【】\"']+)?";

/** 所有 `#联系状态` / `#邮箱状态` 标签（含二级值）。 */
export const CONTACT_STATUS_TAG_RE = new RegExp(
	`#(?:联系状态|邮箱状态)${STATUS_SUB}`,
	"g",
);

/** 清理文本用：新标签 + 旧写法（`#邮箱失效…` / `#有效沟通`）一起剥掉。 */
export const CONTACT_MARK_TAG_RE = new RegExp(
	`#(?:联系状态|邮箱状态|邮箱失效)${STATUS_SUB}|#有效沟通`,
	"g",
);

/** 编辑联系人里邮箱行状态选项（`""` 表示不标记）；有效沟通在界面上单独用复选框。 */
export const CONTACT_STATUS_OPTIONS: Array<{ tag: string; label: string }> = [
	{ tag: "", label: "无标记" },
	{
		tag: `${CONTACT_STATUS_TAG}/有效沟通`,
		label: "有效沟通（进度 → 3.有效沟通）",
	},
	{ tag: `${CONTACT_STATUS_TAG}/失效`, label: "失效" },
	{ tag: `${CONTACT_STATUS_TAG}/不存在`, label: "失效：不存在" },
	{ tag: `${CONTACT_STATUS_TAG}/已满`, label: "失效：已满" },
	{ tag: `${CONTACT_STATUS_TAG}/拒收`, label: "失效：拒收" },
];

/** 电话 / 链接 / 其它渠道行「有效沟通」的取值：失效只跟邮箱走，这里只有无标记 / 有效沟通。 */
export const CONTACT_STATUS_OPTIONS_EFFECTIVE = CONTACT_STATUS_OPTIONS.slice(0, 2);

export function normalizeEmailAddress(value: string | null | undefined): string {
	return (value ?? "").trim().toLowerCase();
}

/** 按种类归一化联系方式的值，用于比对与去重。 */
export function normalizeStatusValue(
	kind: ContactStatusKind,
	value: string | null | undefined,
): string {
	const raw = (value ?? "").trim();
	if (!raw) return "";
	if (kind === "email") return normalizeEmailAddress(raw);
	if (kind === "phone") return raw.replace(/\D/g, "");
	if (kind === "link") return raw.replace(/[),.;，。；、]+$/, "").toLowerCase();
	return raw.replace(/\s+/g, " ").toLowerCase();
}

/** 状态 → 标签。 */
export function tagOfStatus(status: ContactStatusValue): string {
	return `${CONTACT_STATUS_TAG}/${status}`;
}

/** 标签 → 状态；不是状态标签返回 null。未知二级值归 `失效`。旧 `#邮箱状态/…` 也认。 */
export function statusOfTag(
	tag: string | null | undefined,
): ContactStatusValue | null {
	const value = (tag ?? "").trim();
	const isNew = value.startsWith(CONTACT_STATUS_TAG);
	const isLegacy = value.startsWith(LEGACY_EMAIL_STATUS_TAG);
	if (!isNew && !isLegacy) return null;
	const prefix = isNew ? CONTACT_STATUS_TAG : LEGACY_EMAIL_STATUS_TAG;
	const sub = value.slice(prefix.length).replace(/^\//, "").trim();
	if (!sub) return "失效";
	return (CONTACT_STATUS_VALUES as readonly string[]).includes(sub)
		? (sub as ContactStatusValue)
		: "失效";
}

/** 除 `有效沟通` 以外都算失效。 */
export function isInvalidStatus(status: ContactStatusValue): boolean {
	return status !== EFFECTIVE_CONTACT_STATUS;
}

/** 非邮箱行（电话 / 链接 / 其它渠道）能不能用这个状态：只能空着或 `有效沟通`。 */
export function isEffectiveContactStatusTag(
	tag: string | null | undefined,
): boolean {
	const value = (tag ?? "").trim();
	return value === "" || value === tagOfStatus(EFFECTIVE_CONTACT_STATUS);
}

/** 是不是合法的状态标签（空串也算合法 = 不标记）。 */
export function isContactStatusTag(tag: string | null | undefined): boolean {
	const value = (tag ?? "").trim();
	if (!value) return true;
	return (
		value.startsWith(`${CONTACT_STATUS_TAG}/`) &&
		(CONTACT_STATUS_VALUES as readonly string[]).includes(
			value.slice(CONTACT_STATUS_TAG.length + 1),
		)
	);
}

/** 一行里的第一个状态标签（`#联系状态/…` 或旧 `#邮箱状态/…`；没有则 null）。 */
export function findContactStatusTag(text: string): string | null {
	CONTACT_STATUS_TAG_RE.lastIndex = 0;
	const match = CONTACT_STATUS_TAG_RE.exec(text);
	return match ? match[0] : null;
}

/** 一行里有没有「失效」类的状态标签。 */
export function hasInvalidStatusTag(text: string): boolean {
	const tag = findContactStatusTag(text);
	if (!tag) return false;
	const status = statusOfTag(tag);
	return status !== null && isInvalidStatus(status);
}

/** 按状态汇总失效数量，例如 `不存在 2 / 失效 1`（不含有效沟通）；没有则空串。 */
export function summarizeInvalidStatuses(
	marks: Iterable<{ status: ContactStatusValue }>,
): string {
	const counts = new Map<ContactStatusValue, number>();
	for (const mark of marks) {
		if (!isInvalidStatus(mark.status)) continue;
		counts.set(mark.status, (counts.get(mark.status) ?? 0) + 1);
	}
	const parts: string[] = [];
	for (const status of CONTACT_STATUS_VALUES) {
		if (!isInvalidStatus(status)) continue;
		const count = counts.get(status) ?? 0;
		if (count > 0) parts.push(`${status} ${count}`);
	}
	return parts.join(" / ");
}

/** 去掉文本里所有状态标记标签（含旧写法），并收拢多余空格。 */
export function stripContactStatusMarks(text: string): string {
	CONTACT_MARK_TAG_RE.lastIndex = 0;
	if (!CONTACT_MARK_TAG_RE.test(text)) return text;
	CONTACT_MARK_TAG_RE.lastIndex = 0;
	return text
		.replace(CONTACT_MARK_TAG_RE, " ")
		.replace(new RegExp(`${FULL_WIDTH_SPACE}{2,}`, "g"), " ")
		.replace(/[ \t]+$/g, "");
}

/** 取 `## Contact` / `## 联系人` 区段的行范围（0-based，含首尾），找不到返回 null。 */
function contactSectionRange(lines: string[]): { start: number; end: number } | null {
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		if (HEADING_RE.test(lines[i] ?? "")) {
			start = i;
			break;
		}
	}
	if (start < 0) return null;
	let end = lines.length - 1;
	for (let i = start + 1; i < lines.length; i++) {
		if (SECTION_END_RE.test(lines[i] ?? "")) {
			end = i - 1;
			break;
		}
	}
	return { start, end };
}

/** 某一行里是否出现该邮箱（整词比对，不区分大小写）。 */
function emailTokenRange(
	line: string,
	email: string,
): { start: number; end: number } | null {
	for (const match of line.matchAll(EMAIL_RE)) {
		if (normalizeEmailAddress(match[0]) !== email) continue;
		const start = match.index ?? 0;
		return { start, end: start + match[0].length };
	}
	return null;
}

/** 某一行里是否出现该电话（只比数字）。 */
function phoneTokenRange(
	line: string,
	digits: string,
): { start: number; end: number } | null {
	if (!digits) return null;
	for (const match of line.matchAll(PHONE_TOKEN_RE)) {
		if (match[0].replace(/\D/g, "") !== digits) continue;
		const start = match.index ?? 0;
		return { start, end: start + match[0].length };
	}
	return null;
}

/** 某一行里是否出现该链接（不区分大小写，忽略尾部标点）。 */
function linkTokenRange(
	line: string,
	url: string,
): { start: number; end: number } | null {
	if (!url) return null;
	const lowered = line.toLowerCase();
	const at = lowered.indexOf(url);
	if (at < 0) return null;
	return { start: at, end: at + url.length };
}

/** 渠道行：同一行既有 `#Contact/...` 标签，又（在有内容时）含该内容文本。 */
function channelTokenRange(
	line: string,
	content: string,
): { start: number; end: number } | null {
	const tag = CHANNEL_TAG_RE.exec(line);
	if (!tag) return null;
	const tagStart = tag.index ?? 0;
	const tagEnd = tagStart + tag[0].length;
	if (!content) return { start: tagStart, end: tagEnd };
	const at = line.toLowerCase().indexOf(content);
	if (at < 0) return null;
	// 内容命中在渠道标签里面（例如内容就是标签本身）时按标签处理。
	if (at >= tagStart && at < tagEnd) return { start: tagStart, end: tagEnd };
	return { start: at, end: at + content.length };
}

/** 目标在行里的位置范围；没命中返回 null。 */
function targetTokenRange(
	line: string,
	target: ContactStatusTarget,
): { start: number; end: number } | null {
	if (target.kind === "email") return emailTokenRange(line, target.value);
	if (target.kind === "phone") return phoneTokenRange(line, target.value);
	if (target.kind === "link") return linkTokenRange(line, target.value);
	return channelTokenRange(line, target.value);
}

/** 区段里最合适的那一行：先看缩进子项，再看任意列表项，最后任意命中行。 */
function findTargetLine(
	lines: string[],
	range: { start: number; end: number },
	target: ContactStatusTarget,
): number {
	let bullet = -1;
	let any = -1;
	for (let i = range.start + 1; i <= range.end; i++) {
		const line = lines[i] ?? "";
		if (!targetTokenRange(line, target)) continue;
		if (INDENTED_LIST_RE.test(line)) return i;
		if (bullet < 0 && LIST_RE.test(line.trimStart())) bullet = i;
		if (any < 0) any = i;
	}
	return bullet >= 0 ? bullet : any;
}

/** 插入标签：已有状态标签时原地换值，否则插在命中的值后面。 */
function insertStatusTag(
	line: string,
	target: ContactStatusTarget,
	tag: string,
): string {
	const existing = findContactStatusTag(line);
	if (existing !== null) {
		CONTACT_STATUS_TAG_RE.lastIndex = 0;
		return line.replace(CONTACT_STATUS_TAG_RE, tag);
	}
	const range = targetTokenRange(line, target);
	if (!range) return line;
	// 渠道标签前插入时把前面的空格收进来，避免多一个空格。
	let at = range.end;
	if (target.kind === "channel" && !target.value) at = range.start;
	while (at > 0 && (line[at - 1] === " " || line[at - 1] === "\t")) at--;
	return `${line.slice(0, at)} ${tag}${line.slice(at)}`;
}

export interface SetContactStatusResult {
	content: string;
	changed: boolean;
	/** 未改动时的原因（用于 Notice）。 */
	reason: string | null;
}

export type SetEmailStatusResult = SetContactStatusResult;

/**
 * 在客户笔记里给某个联系方式设置 / 去掉 `#联系状态/…` 标签
 * （`status = null` 表示去掉）。只动那一行，其余内容原样返回；重复设置幂等。
 */
export function setContactStatusInContent(
	content: string,
	targetInput: ContactStatusTarget,
	status: ContactStatusValue | null,
): SetContactStatusResult {
	const target: ContactStatusTarget = {
		kind: targetInput.kind,
		value: normalizeStatusValue(targetInput.kind, targetInput.value),
	};
	if (target.kind !== "channel" && !target.value) {
		return { content, changed: false, reason: "缺少要标记的联系方式" };
	}
	// 失效类状态只跟邮箱走：电话 / 链接 / 其它渠道只能标「有效沟通」。
	if (
		status !== null &&
		target.kind !== "email" &&
		isInvalidStatus(status)
	) {
		return {
			content,
			changed: false,
			reason: "失效类状态只能标在邮箱上，电话/链接/其它渠道只能标 #联系状态/有效沟通",
		};
	}
	const eol = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	const range = contactSectionRange(lines);
	if (!range) {
		return {
			content,
			changed: false,
			reason: "客户笔记里没有 `## Contact` / `## 联系人` 区段",
		};
	}
	const index = findTargetLine(lines, range, target);
	if (index < 0) {
		return {
			content,
			changed: false,
			reason: `联系人区段里找不到 ${targetInput.value} 所在的行`,
		};
	}
	const line = stripLegacyMarks(lines[index] ?? "");
	const next =
		status === null
			? stripStatusTag(line)
			: insertStatusTag(line, target, tagOfStatus(status));
	if (next === line) {
		return { content, changed: false, reason: null };
	}
	lines[index] = next;
	return { content: lines.join(eol), changed: true, reason: null };
}

/** 兼容旧调用：按邮箱设置状态。 */
export function setEmailStatusInContent(
	content: string,
	email: string | null | undefined,
	status: ContactStatusValue | null,
): SetContactStatusResult {
	return setContactStatusInContent(
		content,
		{ kind: "email", value: email ?? "" },
		status,
	);
}

/** 顺手清掉这一行上的旧写法标签（`#邮箱失效…` / `#有效沟通`），不当作语义。 */
const LEGACY_MARK_RE = /#(?:邮箱失效(?:\/[^\s,，。;；:：、|()（）[\]【】"']+)?|有效沟通)/g;

function stripLegacyMarks(line: string): string {
	if (!line.includes("#邮箱失效") && !line.includes("#有效沟通")) return line;
	return line
		.replace(LEGACY_MARK_RE, " ")
		.replace(new RegExp(`${FULL_WIDTH_SPACE}{2,}`, "g"), " ")
		.replace(/[ \t]+$/g, "");
}

/** 只去掉状态标签（`#联系状态*` / `#邮箱状态*` 及旧写法），其余文本原样保留。 */
function stripStatusTag(line: string): string {
	const cleaned = stripLegacyMarks(line);
	CONTACT_STATUS_TAG_RE.lastIndex = 0;
	if (!CONTACT_STATUS_TAG_RE.test(cleaned)) return cleaned;
	CONTACT_STATUS_TAG_RE.lastIndex = 0;
	return cleaned
		.replace(CONTACT_STATUS_TAG_RE, " ")
		.replace(new RegExp(`${FULL_WIDTH_SPACE}{2,}`, "g"), " ")
		.replace(/[ \t]+$/g, "");
}

export interface MigrateStatusTagsResult {
	content: string;
	changed: boolean;
}

/**
 * 把联系人区段里的旧标签 `#邮箱状态/…` 改成 `#联系状态/…`。
 * 幂等；区段外与其它文本一概不动。
 */
export function migrateEmailStatusTagsInContent(
	content: string,
): MigrateStatusTagsResult {
	if (!content.includes(LEGACY_EMAIL_STATUS_TAG)) {
		return { content, changed: false };
	}
	const eol = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	const range = contactSectionRange(lines);
	if (!range) return { content, changed: false };
	let changed = false;
	for (let i = range.start + 1; i <= range.end; i++) {
		const line = lines[i] ?? "";
		if (!line.includes(LEGACY_EMAIL_STATUS_TAG)) continue;
		lines[i] = line.split(LEGACY_EMAIL_STATUS_TAG).join(CONTACT_STATUS_TAG);
		changed = true;
	}
	return changed
		? { content: lines.join(eol), changed: true }
		: { content, changed: false };
}
