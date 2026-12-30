/**
 * 发送日志（`.state/send-log.jsonl`）。
 *
 * 只记「发没发出去、卡在哪一步、服务器怎么答」，**不记密码、不记附件内容**，
 * 方便事后排查 535 认证失败、550 收件人不存在这类问题。
 */

export const SEND_LOG_STATE_DIR = ".state";
export const SEND_LOG_FILE_NAME = "send-log.jsonl";
export const SEND_LOG_MAX_ENTRIES = 200;

export type SendTrigger = "manual" | "scheduled" | "test";

export interface SendLogEntry {
	at: string;
	trigger: SendTrigger;
	/** 邮件所在的 AI 开发信息文件；测试邮件为空。 */
	filePath: string;
	emailId: string;
	to: string[];
	cc: string[];
	attachmentCount: number;
	/** 被丢弃的附件 / 正文图片原因。 */
	warnings: string[];
	ok: boolean;
	/** greeting/ehlo/starttls/auth/mail/rcpt/data/network/compose… */
	stage: string | null;
	/** 服务器应答摘要（已截断）。 */
	reply: string | null;
	durationMs: number;
	error: string | null;
}

const REPLY_LIMIT = 300;

export function truncateReply(value: string | null | undefined): string | null {
	const text = (value ?? "").replace(/\s+/g, " ").trim();
	if (!text) return null;
	return text.length > REPLY_LIMIT ? `${text.slice(0, REPLY_LIMIT)}…` : text;
}

export function serializeSendLogEntry(entry: SendLogEntry): string {
	return `${JSON.stringify({ ...entry, reply: truncateReply(entry.reply) })}\n`;
}

function asString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

/** 解析 jsonl；坏行直接跳过，不让一条脏数据挡住整个日志。 */
export function parseSendLog(raw: string): SendLogEntry[] {
	const entries: SendLogEntry[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!parsed || typeof parsed !== "object") continue;
		const record = parsed as Record<string, unknown>;
		const trigger = asString(record.trigger);
		entries.push({
			at: asString(record.at),
			trigger:
				trigger === "manual" || trigger === "scheduled" || trigger === "test"
					? trigger
					: "manual",
			filePath: asString(record.filePath),
			emailId: asString(record.emailId),
			to: asStringArray(record.to),
			cc: asStringArray(record.cc),
			attachmentCount: asNumber(record.attachmentCount),
			warnings: asStringArray(record.warnings),
			ok: record.ok === true,
			stage: typeof record.stage === "string" ? record.stage : null,
			reply: typeof record.reply === "string" ? record.reply : null,
			durationMs: asNumber(record.durationMs),
			error: typeof record.error === "string" ? record.error : null,
		});
	}
	return entries;
}

/** 只保留最近 max 条，返回可直接写盘的内容。 */
export function trimSendLog(raw: string, max = SEND_LOG_MAX_ENTRIES): string {
	const lines = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const kept = lines.slice(Math.max(0, lines.length - Math.max(1, max)));
	return kept.length > 0 ? `${kept.join("\n")}\n` : "";
}

/** 某封邮件最近一次失败记录，用于弹窗里显示「上次为什么没发出去」。 */
export function latestFailureFor(
	raw: string,
	filePath: string,
	emailId: string,
): SendLogEntry | null {
	const entries = parseSendLog(raw).filter(
		(entry) =>
			!entry.ok && entry.filePath === filePath && entry.emailId === emailId,
	);
	return entries.length > 0 ? (entries[entries.length - 1] ?? null) : null;
}
