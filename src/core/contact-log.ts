/** 客户 frontmatter 里记录最近联系时间的字段。 */
export const CONTACT_LOG_LAST_CONTACT_KEY = "最近联系时间";

/** 客户 frontmatter 里记录进度的字段。 */
export const CONTACT_LOG_PROGRESS_KEY = "进度";

/**
 * 第一次真正联系（发信成功 / 勾选发送提醒）后要落到的进度。
 * 只有还停留在「待筛选 / 待开发」这类未开发阶段的客户才提升，
 * 已经到初步开发或更后面（报价、样品、订单…）的不回退。
 */
export const CONTACT_LOG_PROGRESS_TARGET = "2.初步开发";

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

/** 本机日期，只到天：`YYYY-MM-DD`。 */
export function formatContactLogDate(now: Date = new Date()): string {
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function progressTexts(value: unknown): string[] {
	if (value === undefined || value === null) return [];
	const items = Array.isArray(value) ? value : [value];
	return items
		.map((item) => (item === undefined || item === null ? "" : String(item).trim()))
		.filter(Boolean);
}

/** 未进入开发阶段的进度：空、`0.` / `1.` 开头，或旧的「已筛选」。 */
function isPreDevelopment(text: string): boolean {
	return (
		text.startsWith("0.") || text.startsWith("1.") || text === "已筛选"
	);
}

/** 当前进度展示文本（用于确认框预览）。 */
export function formatProgressValue(value: unknown): string {
	const texts = progressTexts(value);
	return texts.length > 0 ? texts.join("、") : "（空）";
}

/**
 * 计算联系后应写入的进度值。
 * 保持原有写法：数组仍是数组，字符串仍是字符串；空值按数组写（vault 里多数如此）。
 */
export function advanceProgressValue(value: unknown): {
	value: unknown;
	changed: boolean;
} {
	const texts = progressTexts(value);
	if (!texts.every(isPreDevelopment)) {
		return { value, changed: false };
	}
	const next = CONTACT_LOG_PROGRESS_TARGET;
	const nextValue =
		typeof value === "string" && value.trim() !== "" ? next : [next];
	const changed = texts.length !== 1 || texts[0] !== next;
	return { value: nextValue, changed };
}

/**
 * 更新最近联系时间，并把还未开发的客户进度提升到「2.初步开发」。
 */
export function applyContactLogToFrontmatter(
	frontmatter: Record<string, unknown>,
	now: Date = new Date(),
): { lastContact: string; progressAdvanced: boolean } {
	const lastContact = formatContactLogDate(now);
	frontmatter[CONTACT_LOG_LAST_CONTACT_KEY] = lastContact;

	const advanced = advanceProgressValue(frontmatter[CONTACT_LOG_PROGRESS_KEY]);
	if (advanced.changed) {
		frontmatter[CONTACT_LOG_PROGRESS_KEY] = advanced.value;
	}
	return { lastContact, progressAdvanced: advanced.changed };
}
