/**
 * 邮箱状态标签：唯一真源是客户笔记 `## Contact` / `## 联系人` 区段里、
 * 含该邮箱那一行上的 `#邮箱状态/…`。
 *
 * 固定 5 个取值：
 * - `有效沟通`：这个邮箱真的联系上了；保存联系人时客户进度同步改成 `3.有效沟通`。
 * - `失效`（未分类）、`不存在`、`已满`、`拒收`：都算「失效」，不再生成、拦验收、拦发送。
 *
 * 约定：
 * - 分类只作展示与统计，除 `有效沟通` 外的任何 `#邮箱状态/…` 都同样拦截。
 * - 未知的 `#邮箱状态/xxx` 按 `失效` 处理，但标签原文保留，不擅自改写。
 * - 写标签只做行级操作：定位 `## Contact` / `## 联系人` 区段内包含该地址的那一行，
 *   把标签插在地址后面 / 换值 / 删掉；其它行、缩进、frontmatter 一概不动。
 * - 旧写法 `#邮箱失效/…` 与 `#有效沟通` 不再识别（写回只写 `#邮箱状态/…`）；
 *   清理文本时仍会一起剥掉，免得脏文本渗进 AI 提示词和邮件元数据。
 */

export const EMAIL_STATUS_TAG = "#邮箱状态";

export const EMAIL_STATUS_VALUES = [
	"有效沟通",
	"失效",
	"不存在",
	"已满",
	"拒收",
] as const;

export type EmailStatusValue = (typeof EMAIL_STATUS_VALUES)[number];

/** 唯一「不算失效」的状态。 */
export const EFFECTIVE_EMAIL_STATUS: EmailStatusValue = "有效沟通";

export interface EmailStatusMark {
	/** 小写地址，便于比对。 */
	email: string;
	status: EmailStatusValue;
	/** 文件里实际的标签原文。 */
	tag: string;
}

const HEADING_RE = /^##[ \t]+(contact|contacts|联系人|联系方式)[ \t]*$/i;
const SECTION_END_RE = /^#{1,2}[ \t]+\S/;
const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const FULL_WIDTH_SPACE = "[ \t\u3000]";

/** 所有 `#邮箱状态` / `#邮箱状态/xxx` 标签；结束边界是空白、标点或行尾。 */
export const EMAIL_STATUS_TAG_RE =
	/#邮箱状态(?:\/[^\s,，。;；:：、|()（）[\]【】"']+)?/g;

/** 清理文本用：新标签 + 旧写法（`#邮箱失效…` / `#有效沟通`）一起剥掉。 */
export const EMAIL_MARK_TAG_RE =
	/#(?:邮箱状态|邮箱失效)(?:\/[^\s,，。;；:：、|()（）[\]【】"']+)?|#有效沟通/g;

/** 编辑联系人里「邮箱状态」下拉的选项（`""` 表示不标记）。 */
export const EMAIL_STATUS_OPTIONS: Array<{ tag: string; label: string }> = [
	{ tag: "", label: "无标记" },
	{ tag: `${EMAIL_STATUS_TAG}/有效沟通`, label: "有效沟通（进度 → 3.有效沟通）" },
	{ tag: `${EMAIL_STATUS_TAG}/失效`, label: "失效" },
	{ tag: `${EMAIL_STATUS_TAG}/不存在`, label: "失效：不存在" },
	{ tag: `${EMAIL_STATUS_TAG}/已满`, label: "失效：已满" },
	{ tag: `${EMAIL_STATUS_TAG}/拒收`, label: "失效：拒收" },
];

export function normalizeEmailAddress(value: string | null | undefined): string {
	return (value ?? "").trim().toLowerCase();
}

/** 状态 → 标签。 */
export function tagOfStatus(status: EmailStatusValue): string {
	return `${EMAIL_STATUS_TAG}/${status}`;
}

/** 标签 → 状态；不是 `#邮箱状态*` 标签返回 null。未知二级值归 `失效`。 */
export function statusOfTag(tag: string | null | undefined): EmailStatusValue | null {
	const value = (tag ?? "").trim();
	if (!value.startsWith(EMAIL_STATUS_TAG)) return null;
	const sub = value.slice(EMAIL_STATUS_TAG.length).replace(/^\//, "").trim();
	if (!sub) return "失效";
	return (EMAIL_STATUS_VALUES as readonly string[]).includes(sub)
		? (sub as EmailStatusValue)
		: "失效";
}

/** 除 `有效沟通` 以外都算失效。 */
export function isInvalidStatus(status: EmailStatusValue): boolean {
	return status !== EFFECTIVE_EMAIL_STATUS;
}

/** 是不是合法的邮箱状态标签（空串也算合法 = 不标记）。 */
export function isEmailStatusTag(tag: string | null | undefined): boolean {
	const value = (tag ?? "").trim();
	if (!value) return true;
	return (
		value.startsWith(`${EMAIL_STATUS_TAG}/`) &&
		(EMAIL_STATUS_VALUES as readonly string[]).includes(
			value.slice(EMAIL_STATUS_TAG.length + 1),
		)
	);
}

/** 一行里的第一个邮箱状态标签（没有则 null）。 */
export function findEmailStatusTag(text: string): string | null {
	EMAIL_STATUS_TAG_RE.lastIndex = 0;
	const match = EMAIL_STATUS_TAG_RE.exec(text);
	return match ? match[0] : null;
}

/** 一行里有没有「失效」类的邮箱状态标签。 */
export function hasInvalidStatusTag(text: string): boolean {
	const tag = findEmailStatusTag(text);
	if (!tag) return false;
	const status = statusOfTag(tag);
	return status !== null && isInvalidStatus(status);
}

/** 按状态汇总失效邮箱数量，例如 `不存在 2 / 失效 1`（不含有效沟通）；没有则空串。 */
export function summarizeInvalidStatuses(
	marks: Iterable<{ status: EmailStatusValue }>,
): string {
	const counts = new Map<EmailStatusValue, number>();
	for (const mark of marks) {
		if (!isInvalidStatus(mark.status)) continue;
		counts.set(mark.status, (counts.get(mark.status) ?? 0) + 1);
	}
	const parts: string[] = [];
	for (const status of EMAIL_STATUS_VALUES) {
		if (!isInvalidStatus(status)) continue;
		const count = counts.get(status) ?? 0;
		if (count > 0) parts.push(`${status} ${count}`);
	}
	return parts.join(" / ");
}

/** 去掉文本里所有邮箱标记标签（含旧写法），并收拢多余空格。 */
export function stripEmailMarks(text: string): string {
	EMAIL_MARK_TAG_RE.lastIndex = 0;
	if (!EMAIL_MARK_TAG_RE.test(text)) return text;
	EMAIL_MARK_TAG_RE.lastIndex = 0;
	return text
		.replace(EMAIL_MARK_TAG_RE, " ")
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
function lineHasEmail(line: string, email: string): boolean {
	EMAIL_RE.lastIndex = 0;
	for (const match of line.matchAll(EMAIL_RE)) {
		if (normalizeEmailAddress(match[0]) === email) return true;
	}
	return false;
}

/** 把标签插到该行第一个匹配邮箱的后面；已有标签时原地换值。 */
function insertTagAfterEmail(line: string, email: string, tag: string): string {
	let insertEnd = -1;
	EMAIL_RE.lastIndex = 0;
	for (const match of line.matchAll(EMAIL_RE)) {
		if (normalizeEmailAddress(match[0]) !== email) continue;
		insertEnd = (match.index ?? 0) + match[0].length;
		break;
	}
	if (insertEnd < 0) return line;
	// 已经有状态标签：原地换值，不叠加。
	if (findEmailStatusTag(line) !== null) {
		EMAIL_STATUS_TAG_RE.lastIndex = 0;
		return line.replace(EMAIL_STATUS_TAG_RE, tag);
	}
	return `${line.slice(0, insertEnd)} ${tag}${line.slice(insertEnd)}`;
}

export interface SetEmailStatusResult {
	content: string;
	changed: boolean;
	/** 未改动时的原因（用于 Notice）。 */
	reason: string | null;
}

/**
 * 在客户笔记里给某个邮箱设置 / 去掉 `#邮箱状态/…` 标签（`status = null` 表示去掉）。
 *
 * 只动「`## Contact` / `## 联系人` 区段里包含该地址的那一行」，其余内容原样返回；
 * 重复设置同一个状态是幂等的。
 */
export function setEmailStatusInContent(
	content: string,
	email: string | null | undefined,
	status: EmailStatusValue | null,
): SetEmailStatusResult {
	const target = normalizeEmailAddress(email);
	if (!target) {
		return { content, changed: false, reason: "缺少邮箱地址" };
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
	let index = -1;
	for (let i = range.start + 1; i <= range.end; i++) {
		if (lineHasEmail(lines[i] ?? "", target)) {
			index = i;
			break;
		}
	}
	if (index < 0) {
		return {
			content,
			changed: false,
			reason: `联系人区段里找不到邮箱 ${email} 所在的行`,
		};
	}
	const line = stripLegacyMarks(lines[index] ?? "");
	const next =
		status === null
			? stripStatusTag(line)
			: insertTagAfterEmail(line, target, tagOfStatus(status));
	if (next === line) {
		return { content, changed: false, reason: null };
	}
	lines[index] = next;
	return { content: lines.join(eol), changed: true, reason: null };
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

/** 只去掉 `#邮箱状态*` 标签（其余文本原样保留）。 */
function stripStatusTag(line: string): string {
	EMAIL_STATUS_TAG_RE.lastIndex = 0;
	if (!EMAIL_STATUS_TAG_RE.test(line)) return line;
	EMAIL_STATUS_TAG_RE.lastIndex = 0;
	return line
		.replace(EMAIL_STATUS_TAG_RE, " ")
		.replace(new RegExp(`${FULL_WIDTH_SPACE}{2,}`, "g"), " ")
		.replace(/[ \t]+$/g, "");
}
