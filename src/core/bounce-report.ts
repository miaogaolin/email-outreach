/**
 * 退信（NDR / DSN）解析：从收件箱里那封退信认出「哪个收件地址失效、原因是什么」。
 *
 * 只做退信，不做通用 MIME 解码：
 * - 主要靠 `message/delivery-status` 里的 ASCII 字段：
 *   `Final-Recipient` / `Original-Recipient`、`Action`、`Status`、`Diagnostic-Code`。
 * - Status 优先（`5.1.x` 不存在、`5.2.2` 已满、`5.7.x` 拒收、`5.2.1` 停用 → 失效），
 *   `4.x.x` 一律不标记；看不懂就把 Diagnostic-Code 交给 `bounce-rules.ts` 再判一次。
 * - 发件侧 / 内容级拒收（`554 DT:SPM`、`MI:SPAM`、`client host blocked`、`relay denied`、
 *   认证失败）永不判成地址失效。
 */

import { classifyBounceReply, isSenderSideRejection, type BounceStatus } from "./bounce-rules";

export interface BounceReportEntry {
	/** 小写收件地址。 */
	address: string;
	status: BounceStatus;
}

/** 邮件看起来是不是退信（收件人不可达通知）。 */
export function isBounceMessage(raw: string): boolean {
	const text = raw ?? "";
	if (
		/content-type:\s*multipart\/report/i.test(text) ||
		/report-type\s*=\s*delivery-status/i.test(text) ||
		/message\/delivery-status/i.test(text)
	) {
		return true;
	}
	const head = text.split(/\r?\n\r?\n/)[0] ?? "";
	if (/^\s*from:.*(mailer-daemon|mail-daemon|postmaster|noreply-dsn|bounce)/im.test(head)) {
		return true;
	}
	if (/^\s*auto-submitted:\s*auto-replied/im.test(head)) return true;
	return /^\s*subject:.*(undeliver|delivery status notification|mail delivery failed|failure notice|returned mail|退信|投递失败|系统退信)/im.test(
		head,
	);
}

/** DSN 的 `Status:` 字段 → 失效状态；4.x 或看不懂返回 null。 */
export function dsnStatusToStatus(status: string): BounceStatus | null {
	const value = (status ?? "").trim();
	if (!value) return null;
	const klass = value.charAt(0);
	if (klass !== "5") return null;
	if (value.startsWith("5.1.")) return "不存在";
	if (value.startsWith("5.2.1")) return "失效";
	if (value.startsWith("5.2.2")) return "已满";
	if (value.startsWith("5.7.")) return "拒收";
	return null;
}

interface DsnBlock {
	fields: Map<string, string>;
}

function blocksOf(raw: string): DsnBlock[] {
	const lines = raw.replace(/\r\n?/g, "\n").split("\n");
	const blocks: DsnBlock[] = [];
	let current: DsnBlock | null = null;
	let lastKey: string | null = null;
	const flush = (): void => {
		if (current && current.fields.size > 0) blocks.push(current);
		current = null;
		lastKey = null;
	};
	for (const line of lines) {
		if (line.trim() === "") {
			flush();
			continue;
		}
		// 折行：以空白开头的行是上一字段的续行。
		if (/^[ \t]/.test(line) && current && lastKey) {
			const previous = current.fields.get(lastKey) ?? "";
			current.fields.set(lastKey, `${previous} ${line.trim()}`.trim());
			continue;
		}
		const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
		if (!match) {
			// 不是字段行（例如纯文本正文），结束当前块。
			flush();
			continue;
		}
		if (!current) current = { fields: new Map() };
		const key = (match[1] ?? "").toLowerCase();
		current.fields.set(key, (match[2] ?? "").trim());
		lastKey = key;
	}
	flush();
	return blocks;
}

/** `rfc822; user@example.com` / `<user@example.com>` → `user@example.com`。 */
function addressFromField(value: string | undefined): string | null {
	const text = (value ?? "").trim();
	if (!text) return null;
	const withoutType = text.replace(/^[A-Za-z0-9-]+[ \t]*;[ \t]*/, "");
	const match = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(
		withoutType,
	);
	return match ? match[0].toLowerCase() : null;
}

interface ParsedRecord {
	address: string;
	action: string;
	status: string;
	diagnostic: string;
}

function recordsOf(blocks: DsnBlock[]): ParsedRecord[] {
	const out: ParsedRecord[] = [];
	for (const block of blocks) {
		const fields = block.fields;
		const addressField =
			fields.get("final-recipient") ?? fields.get("original-recipient");
		const address = addressFromField(addressField);
		if (!address) continue;
		out.push({
			address,
			action: (fields.get("action") ?? "").trim().toLowerCase(),
			status: (fields.get("status") ?? "").trim(),
			diagnostic: (fields.get("diagnostic-code") ?? "").trim(),
		});
	}
	return out;
}

function codeOfDiagnostic(diagnostic: string): number | null {
	const match = /\b([245]\d\d)\b/.exec(diagnostic ?? "");
	return match ? Number(match[1]) : null;
}

function statusOfRecord(record: ParsedRecord): BounceStatus | null {
	const fromStatus = dsnStatusToStatus(record.status);
	if (fromStatus) {
		// 5.7.x 这类策略拒收也要先过发件侧守卫，避免把内容反垃圾当成地址失效。
		if (isSenderSideRejection(record.diagnostic)) return null;
		return fromStatus;
	}
	const diagnostic = record.diagnostic;
	if (!diagnostic) return null;
	if (isSenderSideRejection(diagnostic)) return null;
	const verdict = classifyBounceReply({
		stage: "rcpt",
		code: codeOfDiagnostic(diagnostic),
		reply: diagnostic,
		recipient: record.address,
	});
	if (verdict) return verdict.status;
	// 明确是 5xx 收件人级失败但原因看不懂：按未分类失效处理（4xx 不算）。
	if (/^5\./.test(record.status) || codeOfDiagnostic(diagnostic) !== null) {
		const code = codeOfDiagnostic(diagnostic);
		if (code !== null && code >= 500) return "失效";
		if (/^5\./.test(record.status)) return "失效";
	}
	return null;
}

/** 没有 delivery-status 部分的兜底：在同一段文本里找「5xx / 5.x.x + 邮箱地址」。 */
function fallbackFromText(raw: string): BounceReportEntry[] {
	const out: BounceReportEntry[] = [];
	const lines = raw.replace(/\r\n?/g, "\n").split("\n");
	for (const line of lines) {
		if (!/\b5\d\d\b|\b5\.\d+\.\d+\b/.test(line)) continue;
		if (isSenderSideRejection(line)) continue;
		const match = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(
			line,
		);
		if (!match) continue;
		const address = match[0].toLowerCase();
		const verdict = classifyBounceReply({
			stage: "rcpt",
			code: codeOfDiagnostic(line),
			reply: line,
			recipient: address,
		});
		const status =
			verdict?.status ??
			(dsnStatusToStatus(/\b5\.\d+\.\d+\b/.exec(line)?.[0] ?? "") ?? "失效");
		out.push({ address, status });
	}
	return out;
}

/**
 * 解析一封退信：返回「收件地址 + 失效状态」。不是退信或认不出地址时返回空数组。
 * 同一个地址只保留第一条判定。
 */
export function parseBounceReport(raw: string): BounceReportEntry[] {
	if (!raw || !isBounceMessage(raw)) return [];
	const records = recordsOf(blocksOf(raw));
	const out: BounceReportEntry[] = [];
	const seen = new Set<string>();
	const push = (address: string, status: BounceStatus): void => {
		if (!address || seen.has(address)) return;
		seen.add(address);
		out.push({ address, status });
	};
	for (const record of records) {
		// `delayed`（稍后重试）/ `delivered` / `relayed` 都不是失效。
		if (
			record.action === "delayed" ||
			record.action === "delivered" ||
			record.action === "relayed" ||
			record.action === "expanded"
		) {
			continue;
		}
		const status = statusOfRecord(record);
		if (status) push(record.address, status);
	}
	if (out.length > 0) return out;
	for (const entry of fallbackFromText(raw)) {
		push(entry.address, entry.status);
	}
	return out;
}
