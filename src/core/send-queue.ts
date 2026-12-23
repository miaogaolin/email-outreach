/**
 * 到点发送的候选筛选（纯函数）。
 *
 * 规则主线：**已验收 + 本次验收带自动发送资格 + 未发送 + 有有效收件邮箱 + 建议时间已到**。
 * 旧版本里已经 Accepted 但没有 `auto_send: true` 的邮件不会自动补发，
 * 只能由用户在列表/弹窗里手动发送；只有之后验收通过的邮件才能自动发送。
 * 建议时间来自 `send-time.ts`，用的是客户 IANA 时区换算出的 UTC 瞬时，
 * 所以「客户当地 09:30」不会因为运行机器时区不同而漂移。
 */

import { isValidEmail } from "./mail-compose";
import { suggestedTimeUtc } from "./send-time";
import type { EmailRow } from "./types";

/** 单次 tick 最多发几封，避免开机补发时一次轰炸一堆客户。 */
export const MAX_SENDS_PER_TICK = 5;

export interface SendCandidate {
	key: string;
	filePath: string;
	emailId: string;
	/** 到期的 UTC 瞬时（建议发送时间）。 */
	dueAt: Date;
	row: EmailRow;
}

export interface SelectDueOptions {
	now: Date;
	/** 正在发送 / 退避中 / 已判定永久失败的邮件键。 */
	excludeKeys?: Set<string>;
	/** 收件邮箱被标了`#联系状态/失效` 的邮件不进队列（由插件层查客户笔记）。 */
	isEmailInvalid?: (row: EmailRow) => boolean;
	/** 客户进度已过开发阶段（如 `3.有效沟通`、`不开发`）：不再到点自动发送。 */
	isCustomerDormant?: (row: EmailRow) => boolean;
	limit?: number;
}

/** 建议发送时间换算（只要时间本身可换算）；手动到期判断也需要。 */
function baseDueAt(row: EmailRow): Date | null {
	const record = row.record;
	if (record.status !== "Accepted") return null;
	if (record.sent) return null;
	if (!isValidEmail(record.email)) return null;
	return suggestedTimeUtc(record.suggestedTime, record.timezone);
}

/** 是否具备自动发送资格：必须是通过验收写入 auto_send: true 的邮件。 */
export function hasAutoSendEligibility(row: EmailRow): boolean {
	return row.record.autoSend === true;
}

function dueAtFor(row: EmailRow): Date | null {
	if (!hasAutoSendEligibility(row)) return null;
	return baseDueAt(row);
}

/** 取出此刻应该发送的邮件，按到期时间升序（同客户先发早的那封）。 */
export function selectDueEmails(
	rows: EmailRow[],
	options: SelectDueOptions,
): SendCandidate[] {
	const nowMs = options.now.getTime();
	const exclude = options.excludeKeys ?? new Set<string>();
	const limit = options.limit ?? MAX_SENDS_PER_TICK;
	const candidates: SendCandidate[] = [];
	for (const row of rows) {
		if (exclude.has(row.key)) continue;
		if (options.isEmailInvalid?.(row)) continue;
		if (options.isCustomerDormant?.(row)) continue;
		const due = dueAtFor(row);
		if (!due) continue;
		if (due.getTime() > nowMs) continue;
		candidates.push({
			key: row.key,
			filePath: row.filePath,
			emailId: row.record.id,
			dueAt: due,
			row,
		});
	}
	candidates.sort(
		(a, b) =>
			a.dueAt.getTime() - b.dueAt.getTime() || a.key.localeCompare(b.key),
	);
	return candidates.slice(0, Math.max(0, limit));
}

/** 下一封未来才到期的邮件时间；只用于界面提示，不影响发送。 */
export function nextDueAt(
	rows: EmailRow[],
	excludeKeys?: Set<string>,
	isEmailInvalid?: (row: EmailRow) => boolean,
	isCustomerDormant?: (row: EmailRow) => boolean,
): Date | null {
	const exclude = excludeKeys ?? new Set<string>();
	let next: Date | null = null;
	for (const row of rows) {
		if (exclude.has(row.key)) continue;
		if (isEmailInvalid?.(row)) continue;
		if (isCustomerDormant?.(row)) continue;
		const due = dueAtFor(row);
		if (!due) continue;
		if (!next || due.getTime() < next.getTime()) next = due;
	}
	return next;
}

/** 已验收未发送、但因客户已在后续阶段而暂停自动发送的邮件数。 */
export function countDormantSends(
	rows: EmailRow[],
	isCustomerDormant?: (row: EmailRow) => boolean,
): number {
	if (!isCustomerDormant) return 0;
	return rows.filter(
		(row) => dueAtFor(row) !== null && isCustomerDormant(row),
	).length;
}

/** 全部「已验收但还没发出去」的邮件数（含还没到时间的）。 */
export function countPendingSends(rows: EmailRow[]): number {
	return rows.filter((row) => dueAtFor(row) !== null).length;
}

/** 旧版本已验收但不会自动发送的邮件数（界面用于提示可手动发送）。 */
export function countLegacyAcceptedSends(rows: EmailRow[]): number {
	return rows.filter((row) => {
		const record = row.record;
		return (
			record.status === "Accepted" &&
			!record.sent &&
			!hasAutoSendEligibility(row)
		);
	}).length;
}

/** 已验收但建议时间不可解析（永远不会自动发送），用于界面提醒。 */
export function countUnsendableAccepted(rows: EmailRow[]): number {
	return rows.filter((row) => {
		if (!hasAutoSendEligibility(row)) return false;
		const record = row.record;
		return (
			record.status === "Accepted" &&
			!record.sent &&
			suggestedTimeUtc(record.suggestedTime, record.timezone) === null
		);
	}).length;
}

/** 是否已到期（用于「可手动发送」判断）。 */
export function isDue(row: EmailRow, now: Date): boolean {
	const due = baseDueAt(row);
	return due !== null && due.getTime() <= now.getTime();
}

/** 是否可以被发送（不看时间）：已验收、未发送、邮箱有效。 */
export function isSendable(row: EmailRow): boolean {
	const record = row.record;
	return (
		record.status === "Accepted" &&
		!record.sent &&
		isValidEmail(record.email)
	);
}
