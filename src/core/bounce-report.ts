/**
 * 退信（NDR / DSN）解析：从收件箱里那封退信认出「哪个收件地址失效、原因是什么」。
 *
 * 重点靠 `message/delivery-status` 里的 ASCII 字段：
 *   `Final-Recipient` / `Original-Recipient`、`Action`、`Status`、`Diagnostic-Code`。
 * - Status 优先（`5.1.x` 不存在、`5.2.2` 已满、`5.7.x` 拒收、`5.2.1` 停用 → 失效），
 *   `4.x.x` 本身不标记；看不懂就把 Diagnostic-Code 交给 `bounce-rules.ts` 再判一次。
 * - DSN 是 4.x / `delayed`、没得出失效时，不能直接跳过：网易企业邮会把
 *   「查询不到收件域的 MX 记录」标成 `Action: delayed + Status: 4.0.0`。解码正文后仍按
 *   「地址 + 失败原因」兜底，只有明确的域名/MX 硬失败会命中；连接超时等临时原因仍不标记。
 * - 编码过的邮件只扫描解码后的 `text/*` 正文与外层信头，不扫描 quoted-printable 原文：
 *   原文里的 `rcpt=3Dholivieri@…` 会被误认成 `3dholivieri@…`。
 * - 发件侧 / 内容级拒收（`554 DT:SPM`、`MI:SPAM`、`client host blocked`、`relay denied`、
 *   认证失败）永不判成地址失效。
 */

import { classifyBounceReply, isSenderSideRejection, type BounceStatus } from "./bounce-rules";
import { decodedHeaderText, extractMimeText } from "./mime-text";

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
	// 信头（尤其是 RFC2047 编码的 Subject，如 `=?gbk?B?…?=` 的「系统退信」）
	// 解开后再判断，否则中文退信会被当成普通邮件。
	const decodedHead = decodedHeaderText(text);
	if (
		/^\s*from:.*(mailer-daemon|mail-daemon|postmaster|noreply-dsn|bounce)/im.test(
			decodedHead,
		)
	) {
		return true;
	}
	if (/^\s*auto-submitted:\s*auto-replied/im.test(decodedHead)) return true;
	if (BOUNCE_SUBJECT_RE.test(decodedHead)) return true;
	return BOUNCE_SUBJECT_RE.test(head);
}

/** 退信常见的 Subject 写法（中英文），也可用于已解码的信头。 */
const BOUNCE_SUBJECT_RE =
	/(undeliver|delivery status notification|delivery (?:has )?fail|delivery failure|delivery incomplete|mail delivery failed|failure notice|returned mail|could not be delivered|couldn't be delivered|无法投递|投递失败|投递状态通知|退信|退回|发送失败|系统退信)/i;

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
	if (diagnostic) {
		if (isSenderSideRejection(diagnostic)) return null;
		const verdict = classifyBounceReply({
			stage: "rcpt",
			code: codeOfDiagnostic(diagnostic),
			reply: diagnostic,
			recipient: record.address,
		});
		if (verdict) return verdict.status;
	}
	// 明确是 5xx 收件人级失败但原因看不懂（或干脆没写诊断，例如只有 `Status: 5.4.4`
	// 的域名/MX 查询失败）：按未分类失效处理（4xx 临时错误不算）。
	if (/^5\./.test(record.status)) return "失效";
	if (diagnostic) {
		const code = codeOfDiagnostic(diagnostic);
		if (code !== null && code >= 500) return "失效";
	}
	return null;
}

const FALLBACK_ADDRESS_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** 退信里的发件侧/守护进程地址，不当成失效收件人。 */
const DAEMON_LOCAL_RE =
	/^(mailer-daemon|mail-daemon|postmaster|noreply|no-reply|bounce|bounces|mailer)$/i;
/** 指明「哪个收件人失败」的行（中英文都认）。 */
const RECIPIENT_LINE_RE =
	/^\s*(x-failed-recipients|final-recipient|original-recipient|rcpt to|recipient|failed recipient|收\s*件\s*人|收件邮箱|收件地址)\s*[:：]?/i;
/** 发件人/外层信封头里的地址不当收件人候选。 */
const SENDER_LINE_RE =
	/^\s*(from|reply-to|return-path|sender|received|delivered-to|发件人)\s*[:：]/i;
/** 明确是永久失败的文字：5xx 状态码，或域名/MX 解析失败的说法。 */
const HARD_FAILURE_RE =
	/\b5\d\d\b|\b5\.\d+\.\d+\b|(查询不到|查不到|找不到|无法找到|未找到|无法获取|获取不到|无法查询|无法解析|解析失败|解析不到|不存在|没有|无)[^]{0,12}(mx|收件域|域名)|(mx|收件域|域名)[^]{0,12}(查询不到|查不到|找不到|无法找到|未找到|无法获取|获取不到|无法查询|无法解析|解析失败|解析不到|不存在|没有|missing|not found|not exist|does not exist|no such)|(host or )?domain( name)? not found|name service error|no such domain|\bnxdomain\b|host not found|no mx record|mx record[^]{0,20}(not found|missing|does not exist|not exist|no such)|(could not|unable to|cannot|failed to)[^]{0,20}(find|resolve|look ?up|get)[^]{0,20}(mx|domain|host)|(dns|mx)[^]{0,20}(lookup|query|resolution)[^]{0,20}fail|recipient domain[^]{0,30}(not found|invalid|unknown|does not exist)/i;
const TEMPORARY_WORD_RE = /temporar(?:y|ily)|临时|稍后重试/i;

/** 全角字符（如全角 MX）转半角，便于原因匹配。 */
function normalizeFullWidth(text: string): string {
	return (text ?? "")
		.replace(/[\uff01-\uff5e]/g, (char) =>
			String.fromCharCode(char.charCodeAt(0) - 0xfee0),
		)
		.replace(/\u3000/g, " ");
}

function addressesInLine(line: string): string[] {
	const found = line.match(FALLBACK_ADDRESS_RE) ?? [];
	return found
		.map((item) => item.toLowerCase())
		.filter((item) => !DAEMON_LOCAL_RE.test(item.slice(0, item.indexOf("@"))));
}

/** 这一行里的状态码全是 4xx（临时错误）？ */
function hasOnlyTemporaryCodes(text: string): boolean {
	const codes = text.match(/\b[245]\d\d\b/g) ?? [];
	return codes.length > 0 && codes.every((code) => code.startsWith("4"));
}

/** 这一行能不能当作「硬退信原因」；发件侧拒收与临时错误（4xx）都不算。 */
function hardReasonOf(line: string): string | null {
	const normalized = normalizeFullWidth(line);
	if (!HARD_FAILURE_RE.test(normalized)) return null;
	if (isSenderSideRejection(normalized)) return null;
	if (
		TEMPORARY_WORD_RE.test(normalized) ||
		hasOnlyTemporaryCodes(normalized)
	) {
		return null;
	}
	return normalized.trim();
}

/**
 * 没有 delivery-status 部分的纯文本兜底。
 * - 地址与 5xx / 失败原因在同一行：直接按这一行判定（原有行为）。
 * - 地址与失败原因分在不同行（中文「系统退信」常见）：整封退信里配一次，
 *   优先用「收件人 / X-Failed-Recipients」这类明确行，其次用正文里的邮箱地址；
 *   外层信头（To/From）是发件人自己，只有正文里引用的 `To:`（原邮件收件人）才算候选。
 */
function fallbackFromText(raw: string): BounceReportEntry[] {
	const out: BounceReportEntry[] = [];
	const normalized = raw.replace(/\r\n?/g, "\n");
	const split = normalized.indexOf("\n\n");
	const headerLines = split >= 0 ? normalized.slice(0, split).split("\n") : [];
	const bodyLines =
		split >= 0
			? normalized.slice(split + 2).split("\n")
			: normalized.split("\n");
	const labeled: string[] = [];
	const loose: string[] = [];
	const reasons: string[] = [];
	const consider = (line: string, isHeader: boolean): void => {
		const isRecipientLine = RECIPIENT_LINE_RE.test(line);
		const allowAddresses =
			(!isHeader || isRecipientLine) && !SENDER_LINE_RE.test(line);
		const addresses = allowAddresses ? addressesInLine(line) : [];
		if (isRecipientLine) labeled.push(...addresses);
		else if (!isHeader) loose.push(...addresses);
		const reason = hardReasonOf(line);
		if (!reason) return;
		reasons.push(reason);
		for (const address of addresses) {
			const verdict = classifyBounceReply({
				stage: "rcpt",
				code: codeOfDiagnostic(normalizeFullWidth(line)),
				reply: normalizeFullWidth(line),
				recipient: address,
			});
			if (!out.some((item) => item.address === address)) {
				out.push({ address, status: verdict?.status ?? "失效" });
			}
		}
	};
	for (const line of headerLines) consider(line, true);
	for (const line of bodyLines) consider(line, false);
	if (out.length > 0) return out;
	if (reasons.length === 0) return out;
	const recipients = labeled.length > 0 ? labeled : loose;
	const reasonText = reasons.join(" ");
	const code = codeOfDiagnostic(reasonText);
	const seen = new Set<string>();
	for (const address of recipients) {
		if (seen.has(address)) continue;
		seen.add(address);
		const verdict = classifyBounceReply({
			stage: "rcpt",
			code,
			reply: reasonText,
			recipient: address,
		});
		out.push({ address, status: verdict?.status ?? "失效" });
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
	// DSN 没给出失效判定时才给正文兜底一次机会；但发件侧 / 内容级拒收（如 554 DT:SPM）
	// 是「这封邮件被拒」而不是地址失效，禁止正文兜底把它翻成失效。
	let senderSideRejected = false;
	for (const record of records) {
		if (isSenderSideRejection(record.diagnostic)) {
			senderSideRejected = true;
			continue;
		}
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
	if (out.length > 0 || senderSideRejected) return out;
	// 有 DSN 但没得出失效（4.x / delayed）时不能直接返回：网易企业邮会把「查询不到收件域的
	// MX 记录」标成 Action: delayed + Status: 4.0.0，没写 5xx；退信正文里明确的域名/MX
	// 硬失败仍要能认出来，而「连接超时」等临时原因会在 hardReasonOf 中继续被排除。
	// 纯文本退信正文可能是 base64 / quoted-printable、gbk / utf-8、甚至只有 HTML：
	// 先取出解码后的文本再扫描。保留外层信头（X-Failed-Recipients 等）；
	// 编码过的正文不能再拼原始文本：quoted-printable 里的 `rcpt=3Dholivieri@…`
	// 会被误认成 `3dholivieri@…`。没有 Transfer-Encoding 的简单纯文本则保留原文
	// （测试/历史邮件里可能直接是已解码的中文，不能只依赖按字节解码的 text 部分）。
	const decodedParts = extractMimeText(raw);
	const headerCut = raw.search(/\r?\n\r?\n/);
	const rawHeader = headerCut >= 0 ? raw.slice(0, headerCut) : "";
	const rawIsEncoded =
		/content-transfer-encoding\s*:\s*["']?(?:quoted-printable|base64)\b/i.test(
			raw,
		);
	const scanText =
		decodedParts.length > 0
			? rawIsEncoded
				? `${rawHeader}\n\n${decodedParts.join("\n")}`
				: `${raw}\n${decodedParts.join("\n")}`
			: raw;
	for (const entry of fallbackFromText(scanText)) {
		push(entry.address, entry.status);
	}
	return out;
}
