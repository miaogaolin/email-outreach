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

/** 邮箱被标 `#有效沟通` 后客户进度要落到的阶段。 */
export const CONTACT_LOG_PROGRESS_EFFECTIVE = "3.有效沟通";

/** 进度文本开头的阶段序号（`3.有效沟通` → 3）；没有序号返回 null。 */
function progressRank(text: string): number | null {
	const match = /^(\d+)(?:[.、]|$)/.exec(text.trim());
	if (!match) return null;
	const value = Number(match[1]);
	return Number.isFinite(value) ? value : null;
}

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

/**
 * 客户是否已过了开发阶段（不再联系）：
 * - 进度为空、`0.` / `1.` / `已筛选` / `2.` 阶段 → false，照旧提醒与自动发送；
 * - 任一取值序号 ≥ 3（含 `3.有效沟通`）或为无序号的人工结论（如 `不开发`）→ true。
 */
export function isDormantProgress(value: unknown): boolean {
	return progressTexts(value).some((text) => {
		if (isPreDevelopment(text)) return false;
		const rank = progressRank(text);
		if (rank !== null) return rank >= 3;
		return true;
	});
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
 * 邮箱被标 `#有效沟通` 时把进度改成 `3.有效沟通`。
 * 只向前推：已有的阶段序号 ≥ 3（报价 / 样品 / 订单…）不动，`不开发` 之类无序号的值也不动。
 * 保持原有写法：数组仍是数组，字符串仍是字符串；空值按数组写。
 */
export function applyEffectiveContactProgress(
	frontmatter: Record<string, unknown>,
): { changed: boolean; previous: string } {
	const current = frontmatter[CONTACT_LOG_PROGRESS_KEY];
	const texts = progressTexts(current);
	const previous = texts.length > 0 ? texts.join("、") : "";
	const ranks = texts.map(progressRank);
	const blocking = texts.some((text, index) => {
		const rank = ranks[index];
		if (rank !== null) return rank >= 3;
		// 没有序号的值（如「不开发」）是人工结论，不覆写；「已筛选」算待开发阶段。
		return text !== "已筛选";
	});
	if (blocking) return { changed: false, previous };
	const next = CONTACT_LOG_PROGRESS_EFFECTIVE;
	const nextValue =
		typeof current === "string" && current.trim() !== "" ? next : [next];
	if (texts.length === 1 && texts[0] === next) {
		return { changed: false, previous };
	}
	frontmatter[CONTACT_LOG_PROGRESS_KEY] = nextValue;
	return { changed: true, previous };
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
