import { parseFollowUpCount } from "./follow-up";
import { guessLanguage } from "./language";
import type { EmailRecord } from "./types";

/**
 * 发送时间规则（全部可在这一处调整）：
 * - 客户当地时间工作日 09:30；
 * - 首次联系安排下个工作日；
 * - 第 1/2/3+ 次跟进分别间隔 3/5/7 个工作日；
 * - 同一客户多封邮件每多一封顺延 1 个工作日，最多顺延 3 天；
 * - 最终发送日期由 AI 选择（`send_time`），程序校验工作日 / 不早于基准日期 / 不超过最晚日期，
 *   不合法或缺失时回退到 `planSendTime` 的确定性计算结果。
 */
const PREFERRED_HOUR = 9;
const PREFERRED_MINUTE = 30;
const BEIJING_TIMEZONE = "Asia/Shanghai";
/** AI 选定的日期最多比程序基准日期晚多少天（留出节假日连休的顺延空间）。 */
export const MAX_AI_SEND_DELAY_DAYS = 30;

/** 部分地区周末不是周六/周日：伊朗/阿富汗仅周五，中东与北非多国为周五+周六。 */
const REGION_WEEKEND_OVERRIDES: { pattern: RegExp; days: number[] }[] = [
	{
		pattern: /(伊朗|iran|阿富汗|afghanistan)/i,
		days: [5],
	},
	{
		pattern:
			/(沙特|saudi|伊拉克|iraq|约旦|jordan|科威特|kuwait|卡塔尔|qatar|巴林|bahrain|阿曼|oman|埃及|egypt|以色列|israel|叙利亚|syria|也门|yemen|利比亚|libya|阿尔及利亚|algeria|苏丹|sudan|巴勒斯坦|palestine)/i,
		days: [5, 6],
	},
];

/** 客户所在地区的周末星期（0=周日 … 6=周六），默认周六/周日。 */
export function weekendDaysForRegion(region: unknown): number[] {
	const text = typeof region === "string" ? region.trim() : "";
	if (text) {
		for (const hint of REGION_WEEKEND_OVERRIDES) {
			if (hint.pattern.test(text)) return [...hint.days];
		}
	}
	return [0, 6];
}

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 多时区国家里常见的城市/区域关键词，优先于国家默认时区。 */
const REGION_TIMEZONE_HINTS: { pattern: RegExp; timezone: string }[] = [
	{
		pattern: /(美国|usa|united states).*(西部|加州|太平洋|洛杉矶|旧金山|西雅图)|(?:洛杉矶|旧金山|西雅图)/i,
		timezone: "America/Los_Angeles",
	},
	{
		pattern: /(美国|usa|united states).*(中部|芝加哥|德州|达拉斯|休斯顿)|(?:芝加哥|达拉斯|休斯顿|奥斯汀)/i,
		timezone: "America/Chicago",
	},
	{
		pattern: /(美国|usa|united states).*(东部|纽约|波士顿|费城)|(?:纽约|波士顿|费城)/i,
		timezone: "America/New_York",
	},
	{
		pattern: /(加拿大|canada).*(温哥华)|(?:温哥华)/i,
		timezone: "America/Vancouver",
	},
	{
		pattern: /(加拿大|canada).*(卡尔加里|埃德蒙顿)|(?:卡尔加里|埃德蒙顿)/i,
		timezone: "America/Edmonton",
	},
	{
		pattern: /(澳大利亚|australia).*(西部|珀斯)|(?:珀斯)/i,
		timezone: "Australia/Perth",
	},
	{
		pattern: /(澳大利亚|australia).*(昆士兰|布里斯班)|(?:布里斯班)/i,
		timezone: "Australia/Brisbane",
	},
	{
		pattern: /(澳大利亚|australia).*(南部|阿德莱德)|(?:阿德莱德)/i,
		timezone: "Australia/Adelaide",
	},
	{
		pattern: /(俄罗斯|russia).*(新西伯利亚)|(?:新西伯利亚)/i,
		timezone: "Asia/Novosibirsk",
	},
	{
		pattern: /(俄罗斯|russia).*(叶卡捷琳堡|乌拉尔)|(?:叶卡捷琳堡)/i,
		timezone: "Asia/Yekaterinburg",
	},
	{
		pattern: /(俄罗斯|russia).*(远东|符拉迪沃斯托克|海参崴)|(?:符拉迪沃斯托克|海参崴)/i,
		timezone: "Asia/Vladivostok",
	},
	{
		pattern: /(巴西|brazil).*(马瑙斯)|(?:马瑙斯)/i,
		timezone: "America/Manaus",
	},
];

export interface SendHistory {
	/** 客户 frontmatter 的「跟进次数」。 */
	followUpCount: number;
	/** 客户 frontmatter 的「最近联系时间」。 */
	lastContact: string | null;
	/** 旧版本「标记已发送」留下的 sent_at / updated_at / generated_at（只读）。 */
	sentDates: string[];
}

export interface SendTimePlan {
	/** `YYYY-MM-DD HH:mm`，客户当地时间。 */
	suggestedTime: string;
	/** IANA 时区。 */
	timezone: string;
	/** 中文说明，包含北京时间对照和跟进节奏。 */
	timeReason: string;
	/** 归一化 UTC 时间，便于测试/排序。 */
	utcIso: string;
}

interface DateParts {
	year: number;
	month: number;
	day: number;
}

interface DateTimeParts extends DateParts {
	hour: number;
	minute: number;
	second: number;
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

function formatDate(parts: DateParts): string {
	return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function compareDate(a: DateParts, b: DateParts): number {
	return a.year - b.year || a.month - b.month || a.day - b.day;
}

function maxDate(a: DateParts | null, b: DateParts | null): DateParts | null {
	if (!a) return b;
	if (!b) return a;
	return compareDate(a, b) >= 0 ? a : b;
}

function datePartsFromText(value: unknown): DateParts | null {
	if (typeof value !== "string") return null;
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const check = new Date(Date.UTC(year, month - 1, day));
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== day
	) {
		return null;
	}
	return { year, month, day };
}

function partsInZone(date: Date, timezone: string): DateTimeParts {
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	const parts: Record<string, string> = {};
	for (const part of formatter.formatToParts(date)) {
		parts[part.type] = part.value;
	}
	return {
		year: Number(parts.year),
		month: Number(parts.month),
		day: Number(parts.day),
		hour: Number(parts.hour) % 24,
		minute: Number(parts.minute),
		second: Number(parts.second),
	};
}

function zoneOffsetMs(instant: Date, timezone: string): number {
	const parts = partsInZone(instant, timezone);
	const asUtc = Date.UTC(
		parts.year,
		parts.month - 1,
		parts.day,
		parts.hour,
		parts.minute,
		parts.second,
	);
	return asUtc - instant.getTime();
}

/** 把「某时区的本地日期时间」转成 UTC 时间；迭代处理夏令时偏移。 */
function zonedTimeToUtc(
	parts: DateParts & { hour: number; minute: number },
	timezone: string,
): Date {
	const target = Date.UTC(
		parts.year,
		parts.month - 1,
		parts.day,
		parts.hour,
		parts.minute,
		0,
	);
	let guess = target;
	for (let index = 0; index < 4; index++) {
		const offset = zoneOffsetMs(new Date(guess), timezone);
		const next = target - offset;
		if (next === guess) break;
		guess = next;
	}
	return new Date(guess);
}

function addCalendarDays(parts: DateParts, delta: number): DateParts {
	const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + delta));
	return {
		year: next.getUTCFullYear(),
		month: next.getUTCMonth() + 1,
		day: next.getUTCDate(),
	};
}

function weekdayOf(parts: DateParts): number {
	return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

function isWeekend(parts: DateParts, weekend: Set<number>): boolean {
	return weekend.has(weekdayOf(parts));
}

function rollToBusinessDay(parts: DateParts, weekend: Set<number>): DateParts {
	let result = parts;
	while (isWeekend(result, weekend)) {
		result = addCalendarDays(result, 1);
	}
	return result;
}

function addBusinessDays(
	parts: DateParts,
	days: number,
	weekend: Set<number>,
): DateParts {
	let result = parts;
	let remaining = Math.max(0, Math.floor(days));
	if (remaining === 0) return rollToBusinessDay(result, weekend);
	while (remaining > 0) {
		result = addCalendarDays(result, 1);
		if (!isWeekend(result, weekend)) {
			remaining--;
		}
	}
	return result;
}

function safeTimezone(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date(0));
		return value;
	} catch {
		return null;
	}
}

interface SuggestedLocalParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
}

/**
 * 解析 `YYYY-MM-DD HH:mm`（或 `T` 分隔）的客户当地时间。
 * 日期/时间非法时返回 null。
 */
export function parseSuggestedLocalTime(
	suggestedTime: string | null | undefined,
): SuggestedLocalParts | null {
	if (typeof suggestedTime !== "string") return null;
	const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(
		suggestedTime.trim(),
	);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > 31 ||
		hour > 23 ||
		minute > 59
	) {
		return null;
	}
	const check = new Date(Date.UTC(year, month - 1, day));
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== day
	) {
		return null;
	}
	return { year, month, day, hour, minute };
}

/**
 * 把审核弹窗里手填的发送时间归一化成 `YYYY-MM-DD HH:mm`。
 * 接受 `datetime-local` 的 `T` 分隔写法；格式或日期非法返回 null。
 * 这里只做格式与日期校验，是否早于当前时间由调用方结合 `now` 判断。
 */
export function normalizeManualSendTime(
	value: string | null | undefined,
): string | null {
	const parsed = parseSuggestedLocalTime(value);
	if (!parsed) return null;
	return `${formatDate(parsed)} ${pad(parsed.hour)}:${pad(parsed.minute)}`;
}

/**
 * 手动指定发送时间时写进 `time_reason` 的说明。
 * 与自动计算的说明保持同样的口径：客户当地时间为主、北京时间对照。
 */
export function describeManualSendTime(
	suggestedTime: string | null | undefined,
	timezone?: string | null,
): string {
	const local = parseSuggestedLocalTime(suggestedTime);
	if (!local) return "手动指定发送时间";
	const zone = safeTimezone(timezone) ?? BEIJING_TIMEZONE;
	const localText = `${formatDate(local)} ${pad(local.hour)}:${pad(local.minute)}`;
	const weekday =
		WEEKDAY_ZH[weekdayOf(local)] ?? "";
	const beijing = formatBeijingTime(localText, timezone);
	const parts = [
		`手动指定：客户当地时间 ${localText}（${weekday}，${zone}）`,
	];
	if (beijing) parts.push(`北京时间 ${beijing}`);
	return parts.join("；");
}

/**
 * 把「客户当地时间 + 客户时区」换算成北京时间，用于界面展示。
 *
 * 落盘仍然保存客户当地时间 + 时区，这样跟进节奏和客户作息不变；
 * 展示时统一换算，避免团队每次自己心算时差。
 */
export function formatBeijingTime(
	suggestedTime: string | null | undefined,
	timezone?: string | null,
): string | null {
	const local = parseSuggestedLocalTime(suggestedTime);
	if (!local) return null;
	const sourceZone = safeTimezone(timezone) ?? BEIJING_TIMEZONE;
	const target = zonedTimeToUtc(local, sourceZone);
	const beijing = partsInZone(target, BEIJING_TIMEZONE);
	return `${formatDate(beijing)} ${pad(beijing.hour)}:${pad(beijing.minute)}`;
}

/**
 * 把已落盘的客户当地建议发送时间换算成 UTC 瞬时；
 * 无法解析或时区非法时返回 null。
 */
export function suggestedTimeUtc(
	suggestedTime: string | null | undefined,
	timezone?: string | null,
): Date | null {
	const local = parseSuggestedLocalTime(suggestedTime);
	if (!local) return null;
	const sourceZone = safeTimezone(timezone) ?? BEIJING_TIMEZONE;
	return zonedTimeToUtc(local, sourceZone);
}

/**
 * 判断已落盘的建议发送时间是否已经过去。
 * 无法解析时返回 false（不触发重算，沿用现有「不生成提醒」路径）。
 */
export function isSuggestedTimeExpired(
	suggestedTime: string | null | undefined,
	timezone: string | null | undefined,
	now: Date,
): boolean {
	const utc = suggestedTimeUtc(suggestedTime, timezone);
	return utc !== null && utc.getTime() <= now.getTime();
}

/**
 * 根据「地区」解析客户时区。
 * 多时区国家先看城市/区域关键词，再看国家默认时区，最后回退北京时间。
 */
export function resolveTimezone(region: unknown): {
	timezone: string;
	source: "city" | "country" | "fallback";
} {
	const text = typeof region === "string" ? region.trim() : "";
	if (text) {
		for (const hint of REGION_TIMEZONE_HINTS) {
			if (!hint.pattern.test(text)) continue;
			const timezone = safeTimezone(hint.timezone);
			if (timezone) return { timezone, source: "city" };
		}
	}
	const info = guessLanguage(region);
	const countryTimezone = safeTimezone(info?.timezone ?? null);
	if (countryTimezone) {
		return { timezone: countryTimezone, source: "country" };
	}
	return { timezone: BEIJING_TIMEZONE, source: "fallback" };
}

function asText(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	const text = String(value).trim();
	return text || null;
}

/** 归一化 AI 返回的发送日期：只取 `YYYY-MM-DD` 并校验是真实日期，非法返回 null。 */
export function normalizeSendDate(
	value: string | null | undefined,
): string | null {
	const parts = datePartsFromText(value);
	return parts ? formatDate(parts) : null;
}

/** 从客户 frontmatter + 已有邮件记录提取发送节奏依据。 */
export function sendHistoryFrom(
	fm: Record<string, unknown>,
	emails: EmailRecord[],
): SendHistory {
	const sentDates: string[] = [];
	for (const email of emails) {
		if (!email.sent) continue;
		const candidate =
			email.sentAt ||
			email.updatedAt ||
			email.generatedAt ||
			email.versions[email.versions.length - 1]?.at ||
			"";
		if (datePartsFromText(candidate)) sentDates.push(candidate);
	}
	return {
		followUpCount: parseFollowUpCount(fm["跟进次数"]),
		lastContact: asText(fm["最近联系时间"]),
		sentDates,
	};
}

function followUpGapDays(count: number): number {
	if (count <= 0) return 0;
	if (count === 1) return 3;
	if (count === 2) return 5;
	return 7;
}

/**
 * 为一封邮件计算发送时间。
 *
 * `sequence` 是同客户本次生成的第几封（0 起），用于错峰；
 * `history` 来自 `sendHistoryFrom`，决定跟进节奏。
 */
export function planSendTime(input: {
	region: unknown;
	now?: Date;
	history?: SendHistory;
	sequence?: number;
}): SendTimePlan {
	const now = input.now ?? new Date();
	const resolved = resolveTimezone(input.region);
	const timezone = resolved.timezone;
	const history: SendHistory = input.history ?? {
		followUpCount: 0,
		lastContact: null,
		sentDates: [],
	};

	const today = partsInZone(now, timezone);
	const parsedSentDates = history.sentDates
		.map((value) => datePartsFromText(value))
		.filter((value): value is DateParts => value !== null)
		.filter((value) => compareDate(value, today) <= 0);
	let latestSent: DateParts | null = null;
	for (const date of parsedSentDates) {
		latestSent = maxDate(latestSent, date);
	}
	let lastContact = datePartsFromText(history.lastContact);
	if (lastContact && compareDate(lastContact, today) > 0) lastContact = null;
	const latest = maxDate(lastContact, latestSent);

	const effectiveFollowUp = Math.max(
		history.followUpCount,
		parsedSentDates.length,
		latest ? 1 : 0,
	);
	const gapDays = followUpGapDays(effectiveFollowUp);
	const sequence = Math.min(Math.max(Math.floor(input.sequence ?? 0), 0), 3);
	const staggerDays = sequence;

	const weekend = new Set(weekendDaysForRegion(input.region));
	let base: DateParts = latest
		? addBusinessDays(latest, gapDays, weekend)
		: { year: today.year, month: today.month, day: today.day };
	if (compareDate(base, today) < 0) {
		base = { year: today.year, month: today.month, day: today.day };
	}
	base = rollToBusinessDay(base, weekend);
	if (staggerDays > 0) base = addBusinessDays(base, staggerDays, weekend);

	let target = zonedTimeToUtc(
		{ ...base, hour: PREFERRED_HOUR, minute: PREFERRED_MINUTE },
		timezone,
	);
	const sameDay = compareDate(base, today) === 0;
	const nowMinutes = today.hour * 60 + today.minute;
	const preferredMinutes = PREFERRED_HOUR * 60 + PREFERRED_MINUTE;
	if (
		target.getTime() <= now.getTime() ||
		(sameDay && nowMinutes >= preferredMinutes)
	) {
		base = addBusinessDays(base, 1, weekend);
		target = zonedTimeToUtc(
			{ ...base, hour: PREFERRED_HOUR, minute: PREFERRED_MINUTE },
			timezone,
		);
	}

	const local = partsInZone(target, timezone);
	const suggestedTime = `${formatDate(local)} ${pad(local.hour)}:${pad(local.minute)}`;
	const beijing = partsInZone(target, BEIJING_TIMEZONE);
	const beijingTime = `${formatDate(beijing)} ${pad(beijing.hour)}:${pad(beijing.minute)}`;
	const weekday = WEEKDAY_ZH[weekdayOf(local)] ?? "";

	const reasons: string[] = [];
	reasons.push(`客户当地时间 ${suggestedTime}（${weekday}，${timezone}）`);
	reasons.push(`北京时间 ${beijingTime}`);
	if (resolved.source === "fallback") {
		reasons.push("地区未识别，暂按北京时间安排，请补充客户地区");
	}
	if (effectiveFollowUp <= 0) {
		reasons.push("首次联系，安排在下个工作日 09:30");
	} else {
		const latestText = latest ? formatDate(latest) : "（无记录）";
		reasons.push(
			`已跟进 ${effectiveFollowUp} 次，最近联系 ${latestText}，按 ${gapDays} 个工作日节奏安排`,
		);
	}
	if (sequence > 0) {
		reasons.push(
			`同客户本次第 ${sequence + 1} 封，顺延 ${sequence} 个工作日避免集中发送`,
		);
	}

	return {
		suggestedTime,
		timezone,
		timeReason: reasons.join("；"),
		utcIso: target.toISOString(),
	};
}

export interface ResolvedSendTime extends SendTimePlan {
	/** ai = 采用 AI 返回且通过校验的日期；fallback = 退回程序计算的基准日期。 */
	source: "ai" | "fallback";
	/** 校验告警（已回退时说明原因）。 */
	warnings: string[];
}

/**
 * 合并 AI 选定的发送日期与程序基准日期。
 *
 * 校验规则：格式 `YYYY-MM-DD`、落在客户当地工作日（按地区周末）、
 * 不早于 `planSendTime` 给出的基准日期、不晚于基准日期 + `MAX_AI_SEND_DELAY_DAYS` 天、
 * 换算后的 09:30 未过去。任何一项不满足都回退到基准日期并给出 warning。
 * 节假日不在代码里判断，由 AI 在用户提示词约束下自行避开。
 */
export function resolveSendTime(input: {
	region: unknown;
	now?: Date;
	history?: SendHistory;
	sequence?: number;
	aiDate?: string | null;
}): ResolvedSendTime {
	const now = input.now ?? new Date();
	const plan = planSendTime({
		region: input.region,
		now,
		history: input.history,
		sequence: input.sequence,
	});
	const rawDate =
		typeof input.aiDate === "string" ? input.aiDate.trim() : "";
	if (!rawDate) {
		return { ...plan, source: "fallback", warnings: [] };
	}
	const fallback = (why: string): ResolvedSendTime => ({
		...plan,
		timeReason: `${plan.timeReason}；AI 给出的发送日期 ${rawDate} 不可用：${why}，已回退程序计算`,
		source: "fallback",
		warnings: [
			`AI 给出的发送日期 ${rawDate} 不可用：${why}，已回退到程序计算的 ${plan.suggestedTime}`,
		],
	});
	const date = datePartsFromText(rawDate);
	if (!date) return fallback("格式不是 YYYY-MM-DD 或日期不存在");
	const weekend = new Set(weekendDaysForRegion(input.region));
	const weekday = weekdayOf(date);
	if (weekend.has(weekday)) {
		return fallback(`落在当地周末（${WEEKDAY_ZH[weekday] ?? ""}）`);
	}
	const baseline = datePartsFromText(plan.suggestedTime);
	if (!baseline) return { ...plan, source: "fallback", warnings: [] };
	if (compareDate(date, baseline) < 0) {
		return fallback(`早于最早可发送日期 ${formatDate(baseline)}`);
	}
	const latest = addCalendarDays(baseline, MAX_AI_SEND_DELAY_DAYS);
	if (compareDate(date, latest) > 0) {
		return fallback(`晚于最晚可发送日期 ${formatDate(latest)}`);
	}
	const target = zonedTimeToUtc(
		{ ...date, hour: PREFERRED_HOUR, minute: PREFERRED_MINUTE },
		plan.timezone,
	);
	if (target.getTime() <= now.getTime()) return fallback("发送时间已过去");
	const local = partsInZone(target, plan.timezone);
	const suggestedTime = `${formatDate(local)} ${pad(local.hour)}:${pad(local.minute)}`;
	const beijing = partsInZone(target, BEIJING_TIMEZONE);
	const beijingTime = `${formatDate(beijing)} ${pad(beijing.hour)}:${pad(beijing.minute)}`;
	const reasons = [
		`AI 选定客户当地时间 ${suggestedTime}（${WEEKDAY_ZH[weekdayOf(local)] ?? ""}，${plan.timezone}）`,
		`北京时间 ${beijingTime}`,
		`不早于程序基准日期 ${formatDate(baseline)}（已校验当地工作日）`,
	];
	return {
		suggestedTime,
		timezone: plan.timezone,
		timeReason: reasons.join("；"),
		utcIso: target.toISOString(),
		source: "ai",
		warnings: [],
	};
}

/** 给 AI 提示词用的发送日期上下文（当前时间、时区、每封最早日期、最晚日期）。 */
export interface SendTimeBrief {
	timezone: string;
	regionText: string | null;
	/** 客户当地时间 `YYYY-MM-DD HH:mm`。 */
	localNow: string;
	localWeekday: string;
	/** 北京时间 `YYYY-MM-DD HH:mm`。 */
	beijingNow: string;
	/** 各封邮件（按顺序）的最早可发送日期。 */
	earliestDates: string[];
	/** 最晚可发送日期。 */
	latestDate: string;
	/** 程序按跟进节奏给出的基准说明。 */
	baselineReason: string;
}

export function sendTimeBrief(input: {
	region: unknown;
	now?: Date;
	history?: SendHistory;
	maxEmails?: number;
}): SendTimeBrief {
	const now = input.now ?? new Date();
	const count = Math.min(
		Math.max(Math.floor(input.maxEmails ?? 1), 1),
		5,
	);
	const { timezone } = resolveTimezone(input.region);
	const localParts = partsInZone(now, timezone);
	const beijingParts = partsInZone(now, BEIJING_TIMEZONE);
	const plans = Array.from({ length: count }, (_, sequence) =>
		planSendTime({
			region: input.region,
			now,
			history: input.history,
			sequence,
		}),
	);
	const earliestDates = plans.map((plan) => plan.suggestedTime.slice(0, 10));
	const first = datePartsFromText(earliestDates[0] ?? "");
	const latestDate = first
		? formatDate(addCalendarDays(first, MAX_AI_SEND_DELAY_DAYS))
		: earliestDates[0] ?? "";
	return {
		timezone,
		regionText:
			typeof input.region === "string" && input.region.trim()
				? input.region.trim()
				: null,
		localNow: `${formatDate(localParts)} ${pad(localParts.hour)}:${pad(localParts.minute)}`,
		localWeekday: WEEKDAY_ZH[weekdayOf(localParts)] ?? "",
		beijingNow: `${formatDate(beijingParts)} ${pad(beijingParts.hour)}:${pad(beijingParts.minute)}`,
		earliestDates,
		latestDate,
		baselineReason: plans[0]?.timeReason ?? "",
	};
}
