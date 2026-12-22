/**
 * 退信检查的进度：`.state/bounce-check.json`。
 *
 * 按「IMAP 账号@主机」记一个 `lastUid`，下次只看比它新的邮件。
 * 只在本轮真的读完、处理完才推进；失败原样保留（不漏读也不跳读）。
 */

import { isoNow } from "./filenames";

export const BOUNCE_CHECK_FILE_NAME = "bounce-check.json";
/** 「最近发过」的默认天数：也是首次没有进度记录时的回溯天数。 */
export const BOUNCE_FIRST_LOOKBACK_DAYS = 7;
export const BOUNCE_LOOKBACK_MIN_DAYS = 1;
export const BOUNCE_LOOKBACK_MAX_DAYS = 90;
/** 单轮最多读几封，剩下的下一轮继续。 */
export const BOUNCE_MAX_MESSAGES_PER_RUN = 50;

export interface BounceCheckAccount {
	lastUid: number;
	checkedAt: string;
}

export interface BounceCheckState {
	accounts: Record<string, BounceCheckAccount>;
}

export function emptyBounceCheckState(): BounceCheckState {
	return { accounts: {} };
}

export function bounceAccountKey(username: string, host: string): string {
	return `${username.trim().toLowerCase()}@${host.trim().toLowerCase()}`;
}

/** 解析状态文件；坏内容按空状态处理，不让一条脏数据卡住检查。 */
export function parseBounceCheckState(raw: string | null): BounceCheckState {
	const state = emptyBounceCheckState();
	if (!raw) return state;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return state;
	}
	if (!parsed || typeof parsed !== "object") return state;
	const accounts = (parsed as { accounts?: unknown }).accounts;
	if (!accounts || typeof accounts !== "object") return state;
	for (const [key, value] of Object.entries(accounts)) {
		if (!value || typeof value !== "object") continue;
		const record = value as Record<string, unknown>;
		const lastUid = Number(record.lastUid);
		state.accounts[key] = {
			lastUid: Number.isFinite(lastUid) && lastUid > 0 ? Math.floor(lastUid) : 0,
			checkedAt: typeof record.checkedAt === "string" ? record.checkedAt : "",
		};
	}
	return state;
}

export function serializeBounceCheckState(state: BounceCheckState): string {
	return JSON.stringify(state, null, 2);
}

/** 下一次要从哪个 UID 起查；没有记录返回 null（表示首次，用 SINCE）。 */
export function nextUidCursor(
	state: BounceCheckState,
	key: string,
): number | null {
	const lastUid = state.accounts[key]?.lastUid ?? 0;
	return lastUid > 0 ? lastUid + 1 : null;
}

/**
 * 本轮实际用的游标：自动检查只看新邮件（接着 `lastUid` 往下）；
 * 手动「立即检查退信」忽略进度、按回溯窗口重扫一遍，
 * 这样解析规则修好后能重新认回之前漏判的退信（已标失效的地址仍会被跳过）。
 */
export function bounceScanCursor(
	state: BounceCheckState,
	key: string,
	manual: boolean,
): number | null {
	if (manual) return null;
	return nextUidCursor(state, key);
}

/** 把「最近多少天」夹到 1–90；非法值回落到默认 7 天。 */
export function clampBounceLookbackDays(value: unknown): number {
	const days = Number(value);
	if (!Number.isFinite(days)) return BOUNCE_FIRST_LOOKBACK_DAYS;
	return Math.min(
		BOUNCE_LOOKBACK_MAX_DAYS,
		Math.max(BOUNCE_LOOKBACK_MIN_DAYS, Math.round(days)),
	);
}

/** 回溯 / 筛选的起始时间（`now` 往前 days 天，默认 7）。 */
export function firstLookbackDate(
	now: Date = new Date(),
	days: number = BOUNCE_FIRST_LOOKBACK_DAYS,
): Date {
	return new Date(now.getTime() - clampBounceLookbackDays(days) * 24 * 3600 * 1000);
}

export interface SentRecordLike {
	email?: string | null;
	sent?: boolean;
	sentAt?: string | null;
}

/**
 * 最近（`since` 之后）真的发过邮件的收件地址（小写去重）。
 * 退信检查只认这些地址：不发信就不去查，也不去标。
 */
export function recentlySentRecipients(
	records: Iterable<SentRecordLike>,
	since: Date,
): Set<string> {
	const out = new Set<string>();
	const cutoff = since.getTime();
	for (const record of records) {
		if (record.sent !== true) continue;
		const at = Date.parse(record.sentAt ?? "");
		if (!Number.isFinite(at) || at < cutoff) continue;
		const email = (record.email ?? "").trim().toLowerCase();
		if (!email || !email.includes("@")) continue;
		out.add(email);
	}
	return out;
}

/** 推进进度（返回新状态，不改原对象）。`lastUid` 必须大于已有记录。 */
export function advanceBounceCursor(
	state: BounceCheckState,
	key: string,
	lastUid: number,
	at: string = isoNow(),
): BounceCheckState {
	const previous = state.accounts[key]?.lastUid ?? 0;
	const next = Number.isFinite(lastUid) ? Math.floor(lastUid) : 0;
	return {
		accounts: {
			...state.accounts,
			[key]: {
				lastUid: Math.max(previous, next),
				checkedAt: at,
			},
		},
	};
}

/** 只更新检查时间（本轮没有新邮件时）。 */
export function touchBounceCheck(
	state: BounceCheckState,
	key: string,
	at: string = isoNow(),
): BounceCheckState {
	const previous = state.accounts[key];
	return {
		accounts: {
			...state.accounts,
			[key]: { lastUid: previous?.lastUid ?? 0, checkedAt: at },
		},
	};
}
