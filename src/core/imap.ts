/**
 * 自研 IMAP 会话（协议层，只读）。
 *
 * 只做「查退信」真正需要的那一小段：
 * `LOGIN → (STARTTLS) → CAPABILITY → [ID] → SELECT INBOX → UID SEARCH →
 * UID FETCH <uid> (BODY.PEEK[]) → LOGOUT`。
 *
 * 几条硬性规则：
 * - 纯 TS，不 import "obsidian"，也不 import "net"/"tls"：socket 由
 *   `src/obsidian/imap-transport.ts` 注入，测试用脚本化假传输层驱动。
 * - **只读**：一律 `BODY.PEEK[]`，全流程不发 `UID STORE`、不删信、不移动。
 *   `\Seen` 的意思是「客户真的看了邮件」，插件拿不到，所以不去动它。
 * - 163/126 不先发 `ID` 会报 `Unsafe Login`：CAPABILITY 里声明 ID 就补发一条，
 *   失败不拦（其它服务器不认也没关系）。
 */

import { base64Decode } from "./base64";

export type ImapSecurity = "starttls" | "tls" | "none";

export interface ImapConfig {
	host: string;
	port: number;
	security: ImapSecurity;
	username: string;
	password: string;
	timeoutMs: number;
	/** `ID` 命令里的客户端名。 */
	clientName?: string;
}

export interface ImapTransport {
	write(text: string): Promise<void>;
	/** 读一行（含行尾 CRLF）。 */
	readLine(): Promise<string>;
	/** 读恰好 bytes 个字节（IMAP 字面量 `{n}` 后面的内容）。 */
	readLiteral(bytes: number): Promise<string>;
	/** STARTTLS：把明文连接升级成 TLS。 */
	startTls(): Promise<void>;
	close(): Promise<void>;
}

export type ImapStage =
	| "greeting"
	| "starttls"
	| "capability"
	| "auth"
	| "id"
	| "select"
	| "search"
	| "fetch"
	| "logout"
	| "network";

export class ImapError extends Error {
	readonly stage: ImapStage;
	readonly response: string;

	constructor(stage: ImapStage, response: string) {
		super(`IMAP ${imapStageLabel(stage)}失败：${response}`);
		this.name = "ImapError";
		this.stage = stage;
		this.response = response;
	}
}

/** 中文阶段名，用于 Notice / 发送日志 / 设置页提示。 */
export function imapStageLabel(stage: string): string {
	switch (stage) {
		case "greeting":
			return "服务器问候";
		case "starttls":
			return "STARTTLS";
		case "capability":
			return "读取能力";
		case "auth":
			return "登录认证";
		case "id":
			return "客户端标识";
		case "select":
			return "打开 INBOX";
		case "search":
			return "查找邮件";
		case "fetch":
			return "读取邮件";
		case "logout":
			return "断开";
		default:
			return stage;
	}
}

/** 把任意异常整理成「一句人话」。 */
export function describeImapFailure(error: unknown): {
	stage: string;
	message: string;
} {
	if (error instanceof ImapError) {
		if (error.stage === "auth") {
			return {
				stage: error.stage,
				message: `IMAP 登录失败：${error.response}（多数邮箱要用「授权码」而不是登录密码）`,
			};
		}
		return {
			stage: error.stage,
			message: `${imapStageLabel(error.stage)}失败：${error.response}`,
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	return { stage: "network", message };
}

/** IMAP 字符串字面量：双引号包裹并转义 `\` 与 `"`。 */
export function quoteImapString(value: string): string {
	return `"${(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** IMAP SEARCH 的日期格式：`15-Dec-2026`（英文月份缩写）。 */
export function formatImapDate(date: Date): string {
	const months = [
		"Jan",
		"Feb",
		"Mar",
		"Apr",
		"May",
		"Jun",
		"Jul",
		"Aug",
		"Sep",
		"Oct",
		"Nov",
		"Dec",
	];
	const day = String(date.getUTCDate()).padStart(2, "0");
	return `${day}-${months[date.getUTCMonth()] ?? "Jan"}-${date.getUTCFullYear()}`;
}

/** 从 `* CAPABILITY …` 应答里抽能力名（大写）。 */
export function parseCapabilities(raw: string): string[] {
	const caps = new Set<string>();
	for (const line of raw.split(/\r?\n/)) {
		const match = /^\*\s+CAPABILITY\s+(.*)$/i.exec(line.trim());
		if (!match) continue;
		for (const token of (match[1] ?? "").split(/\s+/)) {
			const value = token.trim().toUpperCase();
			if (value) caps.add(value);
		}
	}
	return [...caps];
}

/** 从 `* SEARCH 1 2 3` 应答里抽 UID 列表（升序去重）。 */
export function parseUidSearch(raw: string): number[] {
	const uids: number[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const match = /^\*\s+SEARCH\b(.*)$/i.exec(line.trim());
		if (!match) continue;
		for (const token of (match[1] ?? "").split(/\s+/)) {
			const value = Number.parseInt(token, 10);
			if (Number.isFinite(value) && value > 0) uids.push(value);
		}
	}
	return [...new Set(uids)].sort((a, b) => a - b);
}

interface CommandResult {
	/** 这一条命令的全部应答（含字面量占位，不含字面量正文）。 */
	raw: string;
	/** 响应里出现的字面量正文（按出现顺序）。 */
	literals: string[];
}

class ImapSession {
	private tagSeq = 0;

	constructor(private transport: ImapTransport) {}

	private nextTag(): string {
		this.tagSeq += 1;
		return `eo${this.tagSeq}`;
	}

	/** 发一条带标签的命令，读到该标签的状态行；`NO` / `BAD` 直接抛错。 */
	async command(text: string, stage: ImapStage): Promise<CommandResult> {
		const tag = this.nextTag();
		await this.transport.write(`${tag} ${text}\r\n`);
		return await this.readUntilTagged(tag, stage);
	}

	/** 发一条命令，但不因 `NO` / `BAD` 抛错（`ID` 这类可选命令用）。 */
	async tryCommand(text: string, stage: ImapStage): Promise<CommandResult> {
		const tag = this.nextTag();
		await this.transport.write(`${tag} ${text}\r\n`);
		let raw = "";
		const literals: string[] = [];
		for (;;) {
			const line = await this.transport.readLine();
			raw += line;
			const literal = /~?\{(\d+)\+?\}\r\n$/.exec(line);
			if (literal) {
				const bytes = Number(literal[1]);
				literals.push(await this.transport.readLiteral(bytes));
				continue;
			}
			if (line.startsWith(tag)) return { raw, literals };
		}
	}

	private async readUntilTagged(
		tag: string,
		stage: ImapStage,
	): Promise<CommandResult> {
		let raw = "";
		const literals: string[] = [];
		for (;;) {
			const line = await this.transport.readLine();
			raw += line;
			const literal = /~?\{(\d+)\+?\}\r\n$/.exec(line);
			if (literal) {
				const bytes = Number(literal[1]);
				literals.push(await this.transport.readLiteral(bytes));
				continue;
			}
			if (line.startsWith(`${tag} `) || line.trim() === tag) {
				const rest = line.slice(tag.length).trim();
				if (/^(NO|BAD)\b/i.test(rest)) {
					throw new ImapError(stage, rest);
				}
				return { raw, literals };
			}
		}
	}
}

/** 建立并登录会话（含 STARTTLS 与必要的 ID）。 */
async function openSession(
	session: ImapSession,
	transport: ImapTransport,
	config: ImapConfig,
): Promise<void> {
	const greeting = await transport.readLine();
	if (!/^\*\s+(OK|PREAUTH)\b/i.test(greeting.trim())) {
		throw new ImapError("greeting", greeting.trim());
	}
	if (config.security === "starttls") {
		await session.command("STARTTLS", "starttls");
		await transport.startTls();
	}
	await session.command("CAPABILITY", "capability");
	if (!/\bPREAUTH\b/i.test(greeting)) {
		await session.command(
			`LOGIN ${quoteImapString(config.username)} ${quoteImapString(config.password)}`,
			"auth",
		);
		await session.command("CAPABILITY", "capability");
	}
	// 163/126 不先发 ID 会报 Unsafe Login；其它服务器不认也无所谓（NO/BAD 忽略）。
	const name = (config.clientName ?? "obsidian-email-outreach").trim();
	await session.tryCommand(
		`ID ("name" "EmailOutreach" "version" "1.0" "vendor" ${quoteImapString(name)})`,
		"id",
	);
}

/** 设置页「测试连接」：登录 → 打开 INBOX，然后断开。 */
export async function imapTestConnection(
	transport: ImapTransport,
	config: ImapConfig,
): Promise<void> {
	const session = new ImapSession(transport);
	try {
		await openSession(session, transport, config);
		await session.command("SELECT INBOX", "select");
		await session.tryCommand("LOGOUT", "logout");
	} finally {
		await transport.close();
	}
}

export interface ImapFetchOptions {
	/** 只看这个 UID 之后的（首次为 null → 用 `SINCE <sinceDate>`）。 */
	sinceUid: number | null;
	/** 首次回溯时的起始日期。 */
	sinceDate: Date;
	limit: number;
}

export interface ImapFetchResult {
	/** 本轮考虑了哪些 UID（升序）。 */
	uids: number[];
	/** 读到的邮件。 */
	messages: Array<{ uid: number; raw: string }>;
	/** 本轮能确认处理到的最大的 UID；没有邮件时为 null。 */
	lastUid: number | null;
}

/** 从后端起摘出要读的 UID 与原始邮件（只读，不改任何邮件状态）。 */
export async function fetchInboxMessages(
	transport: ImapTransport,
	config: ImapConfig,
	options: ImapFetchOptions,
): Promise<ImapFetchResult> {
	const session = new ImapSession(transport);
	const messages: Array<{ uid: number; raw: string }> = [];
	let uids: number[] = [];
	try {
		await openSession(session, transport, config);
		await session.command("SELECT INBOX", "select");
		const query =
			options.sinceUid !== null
				? `UID SEARCH UID ${options.sinceUid}:*`
				: `UID SEARCH SINCE ${formatImapDate(options.sinceDate)}`;
		const searchResult = await session.command(query, "search");
		uids = parseUidSearch(searchResult.raw);
		if (options.sinceUid !== null) {
			uids = uids.filter((uid) => uid >= options.sinceUid!);
		}
		const limit = Math.max(0, options.limit);
		if (uids.length > limit) {
			// 增量搜索（UID n:*）从旧到新一批批追；按时间窗重扫（SINCE，首次/手动）
			// 取**最新**的一批，否则收件箱一多、最新的那封退信永远读不到。
			uids =
				options.sinceUid !== null
					? uids.slice(0, limit)
					: uids.slice(uids.length - limit);
		}
		for (const uid of uids) {
			const fetched = await session.command(
				`UID FETCH ${uid} (BODY.PEEK[])`,
				"fetch",
			);
			const raw = fetched.literals[0] ?? "";
			messages.push({ uid, raw });
		}
		await session.tryCommand("LOGOUT", "logout");
	} finally {
		await transport.close();
	}
	return {
		uids,
		messages,
		lastUid: uids.length > 0 ? (uids[uids.length - 1] ?? null) : null,
	};
}

// --------------------------------------------- 单个联系人的邮件列表（只读）

export interface InboxSearchOptions {
	/** 联系人邮箱（客户笔记里的那个地址）。 */
	address: string;
	/** 也把「我发给这个地址」的邮件算进去（INBOX 查 TO，并额外查已发送文件夹）。 */
	includeRecipients?: boolean;
	/** 最多列出多少封（默认 50）；超出只留最新的一批。 */
	limit?: number;
}

export interface InboxSearchAttempt {
	/** 给人看的说明（例如 `INBOX · FROM a@b.com`）。 */
	label: string;
	/** 实际发出去的 SEARCH 命令（排错用）。 */
	query: string;
	/** 命中数（失败时为 0）。 */
	count: number;
	error?: string;
}

export interface InboxSearchHit {
	/** 命中的文件夹（INBOX 或已发送文件夹的原始名）。 */
	mailbox: string;
	uid: number;
	headerRaw: string;
}

export interface InboxSearchResult {
	hits: InboxSearchHit[];
	/** INBOX 里的邮件总数（SELECT 的 EXISTS；拿不到为 null）。 */
	mailboxCount: number | null;
	/** 依次试过的查询（都没命中时用来看是哪一步空）。 */
	attempts: InboxSearchAttempt[];
	warnings: string[];
}

/** 单个联系人邮箱的往来邮件列表上限。 */
export const INBOX_LIST_LIMIT = 50;
/** 服务端搜索全空时兜底逐封核对最多看多少封（只扫最近 90 天）。 */
export const INBOX_FALLBACK_SCAN_LIMIT = 300;
const INBOX_FALLBACK_DAYS = 90;
const HEADER_FIELDS = "FROM TO SUBJECT DATE";

/** IMAP 的 modified UTF-7 文件夹名（`&XfJT0ZAB-` ＝ 已发送）→ 可读文本。 */
export function decodeModifiedUtf7(text: string): string {
	return (text ?? "").replace(/&([^-]*)-/g, (match, body: string) => {
		if (body === "") return "&";
		try {
			const base64 = body.replace(/,/g, "/");
			const pad = (4 - (base64.length % 4)) % 4;
			const bytes = base64Decode(base64 + "=".repeat(pad));
			// modified UTF-7 里是 UTF-16BE 的码元，不是 UTF-8。
			let out = "";
			for (let i = 0; i + 1 < bytes.length; i += 2) {
				out += String.fromCharCode(
					((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0),
				);
			}
			return out;
		} catch {
			return match;
		}
	});
}

export interface MailboxListEntry {
	/** 服务器原样返回的文件夹名（SELECT 时要原样发回去）。 */
	name: string;
	flags: string[];
}

/** 解析 `LIST "" "*"` 的应答（只认带引号的名字）。 */
export function parseMailboxList(raw: string): MailboxListEntry[] {
	const out: MailboxListEntry[] = [];
	for (const line of (raw ?? "").split(/\r?\n/)) {
		const match =
			/^\*\s+LIST\s+\(([^)]*)\)\s+(?:NIL|"(?:[^"\\]|\\.)*")\s+(.+)$/i.exec(
				line.trim(),
			);
		if (!match) continue;
		const flags = (match[1] ?? "").split(/\s+/).filter(Boolean);
		let name = (match[2] ?? "").trim();
		if (name.startsWith('"') && name.endsWith('"')) {
			name = name.slice(1, -1).replace(/\\(.)/g, "$1");
		}
		if (!name || name.startsWith("{")) continue;
		out.push({ name, flags });
	}
	return out;
}

/** 从文件夹列表里认出「已发送」：优先 `\Sent` 标记，其次看名字。 */
export function findSentMailbox(
	entries: MailboxListEntry[],
): MailboxListEntry | null {
	for (const entry of entries) {
		if (entry.flags.some((flag) => flag.toLowerCase() === "\\sent")) {
			return entry;
		}
	}
	for (const entry of entries) {
		const decoded = decodeModifiedUtf7(entry.name);
		if (/已发送|发件箱|寄件备份/.test(decoded)) return entry;
		if (/(^|[/\]])\s*sent(\s*(mail|messages|items))?\s*$/i.test(decoded)) {
			return entry;
		}
	}
	return null;
}

/** `SELECT INBOX` 应答里的 `* 123 EXISTS`。 */
export function parseExistsCount(raw: string): number | null {
	const match = /^\*\s+(\d+)\s+EXISTS/m.exec(raw ?? "");
	if (!match) return null;
	const value = Number.parseInt(match[1] ?? "", 10);
	return Number.isFinite(value) ? value : null;
}

/** 兜底扫描时按信头判断这封邮件是不是这个地址的（域名也算）。 */
function headerMatchesAddress(
	headerRaw: string,
	address: string,
	domain: string,
	includeRecipients: boolean,
): boolean {
	const text = (headerRaw ?? "").toLowerCase();
	const from = text.match(/^from:.*(?:\r?\n[ \t].*)*/m)?.[0] ?? "";
	const to = (text.match(/^(?:to|cc):.*(?:\r?\n[ \t].*)*/gm) ?? []).join("\n");
	const hit = (block: string): boolean =>
		(address !== "" && block.includes(address.toLowerCase())) ||
		(domain !== "" && block.includes(domain.toLowerCase()));
	if (hit(from)) return true;
	return includeRecipients && hit(to);
}

interface SearchStep {
	label: string;
	query: string;
}

function searchSteps(
	mailboxLabel: string,
	address: string,
	domain: string,
	mode: "from" | "to" | "fromOrTo",
): SearchStep[] {
	const steps: SearchStep[] = [];
	const query = (value: string): string => {
		const quoted = quoteImapString(value);
		if (mode === "to") return `UID SEARCH TO ${quoted}`;
		if (mode === "fromOrTo") {
			return `UID SEARCH OR FROM ${quoted} TO ${quoted}`;
		}
		return `UID SEARCH FROM ${quoted}`;
	};
	const keyLabel =
		mode === "to" ? "TO" : mode === "fromOrTo" ? "FROM/TO" : "FROM";
	if (address) {
		steps.push({
			label: `${mailboxLabel} · ${keyLabel} ${address}`,
			query: query(address),
		});
	}
	if (domain) {
		steps.push({
			label: `${mailboxLabel} · ${keyLabel} @${domain}`,
			query: query(domain),
		});
	}
	return steps;
}

/**
 * 收件箱里「某个地址的邮件」列表（只读）：
 * `SELECT INBOX → UID SEARCH (FROM 地址 / 域名) → UID FETCH (BODY.PEEK[HEADER.FIELDS ...])`。
 * - 地址一条都没命中时按域名再试，再不行就扫最近 90 天的信头逐封核对兜底；
 * - `includeRecipients` 时额外打开「已发送」文件夹查 `TO 地址`（我发给他的邮件在那儿）；
 * - 信头用一条 `UID FETCH a,b,c` 批量取，服务器不认再退回逐封取。
 * 全程只读，不改任何邮件状态。
 */
export async function searchInboxByAddress(
	transport: ImapTransport,
	config: ImapConfig,
	options: InboxSearchOptions,
): Promise<InboxSearchResult> {
	const session = new ImapSession(transport);
	const hits: InboxSearchHit[] = [];
	const attempts: InboxSearchAttempt[] = [];
	const warnings: string[] = [];
	let mailboxCount: number | null = null;
	const limit = Math.max(1, options.limit ?? INBOX_LIST_LIMIT);
	const address = (options.address ?? "").trim();
	const domain = address.split("@")[1]?.trim() ?? "";
	const includeRecipients = options.includeRecipients === true;

	/** 批量取信头；批量失败/没解析出内容就退回逐封取。 */
	const fetchHeaderMap = async (
		uids: number[],
	): Promise<Map<number, string>> => {
		const map = new Map<number, string>();
		if (uids.length === 0) return map;
		try {
			const result = await session.command(
				`UID FETCH ${uids.join(",")} (BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS})])`,
				"fetch",
			);
			for (const item of parseFetchHeaders(result.raw, result.literals)) {
				map.set(item.uid, item.headerRaw);
			}
		} catch {
			// 老服务器不一定认逗号列表，下面逐封取。
		}
		if (map.size > 0) return map;
		for (const uid of uids) {
			try {
				const result = await session.command(
					`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS})])`,
					"fetch",
				);
				map.set(uid, result.literals[0] ?? "");
			} catch (error) {
				warnings.push(
					`读取第 ${uid} 封信头失败：${describeImapFailure(error).message}`,
				);
			}
		}
		return map;
	};

	const fetchHeaders = async (
		mailbox: string,
		uidsAscending: number[],
	): Promise<void> => {
		// 传进来的是升序 UID：只留最新的一批，再倒序取（新在前）。
		const picked =
			uidsAscending.length > limit
				? uidsAscending.slice(uidsAscending.length - limit)
				: uidsAscending;
		const ordered = [...picked].reverse();
		const map = await fetchHeaderMap(ordered);
		for (const uid of ordered) {
			const headerRaw = map.get(uid);
			if (headerRaw === undefined) continue;
			hits.push({ mailbox, uid, headerRaw });
		}
	};

	const runSteps = async (steps: SearchStep[]): Promise<number[]> => {
		for (const step of steps) {
			try {
				const result = await session.command(step.query, "search");
				const uids = parseUidSearch(result.raw);
				attempts.push({ label: step.label, query: step.query, count: uids.length });
				if (uids.length > 0) return uids;
			} catch (error) {
				attempts.push({
					label: step.label,
					query: step.query,
					count: 0,
					error: describeImapFailure(error).message,
				});
			}
		}
		return [];
	};

	try {
		await openSession(session, transport, config);
		const selectResult = await session.command("SELECT INBOX", "select");
		mailboxCount = parseExistsCount(selectResult.raw);

		const inboxUids = await runSteps(
			searchSteps(
				"INBOX",
				address,
				domain,
				includeRecipients ? "fromOrTo" : "from",
			),
		);
		if (inboxUids.length > 0) {
			await fetchHeaders("INBOX", inboxUids);
		} else {
			// 服务端 SEARCH 一条都没命中：扫最近 90 天的信头自己核对一遍（有数量上限）。
			const since = new Date(
				Date.now() - INBOX_FALLBACK_DAYS * 24 * 3600 * 1000,
			);
			const query = `UID SEARCH SINCE ${formatImapDate(since)}`;
			try {
				const result = await session.command(query, "search");
				const recent = parseUidSearch(result.raw);
				attempts.push({
					label: `INBOX · 最近 ${INBOX_FALLBACK_DAYS} 天`,
					query,
					count: recent.length,
				});
				if (recent.length > INBOX_FALLBACK_SCAN_LIMIT) {
					warnings.push(
						`INBOX 最近 ${INBOX_FALLBACK_DAYS} 天有 ${recent.length} 封邮件，逐封核对太慢已跳过`,
					);
				} else if (recent.length > 0) {
					const ordered = [...recent].reverse();
					const map = await fetchHeaderMap(ordered);
					let matched = 0;
					for (const uid of ordered) {
						const headerRaw = map.get(uid);
						if (headerRaw === undefined) continue;
						if (
							headerMatchesAddress(
								headerRaw,
								address,
								domain,
								includeRecipients,
							)
						) {
							hits.push({ mailbox: "INBOX", uid, headerRaw });
							matched += 1;
						}
					}
					if (matched > 0) {
						attempts.push({
							label: "INBOX · 逐封核对命中",
							query: "",
							count: matched,
						});
					}
				}
			} catch (error) {
				warnings.push(`兜底扫描失败：${describeImapFailure(error).message}`);
			}
		}

		if (includeRecipients) {
			try {
				const listResult = await session.tryCommand('LIST "" "*"', "select");
				const sent = findSentMailbox(parseMailboxList(listResult.raw));
				if (!sent) {
					warnings.push("没找到「已发送」文件夹，我发给他的邮件没查到");
				} else {
					await session.command(
						`SELECT ${quoteImapString(sent.name)}`,
						"select",
					);
					const sentUids = await runSteps(
						searchSteps(decodeModifiedUtf7(sent.name), address, domain, "to"),
					);
					if (sentUids.length > 0) {
						await fetchHeaders(sent.name, sentUids);
					}
				}
			} catch (error) {
				warnings.push(
					`查询「已发送」文件夹失败：${describeImapFailure(error).message}`,
				);
			}
		}
		await session.tryCommand("LOGOUT", "logout");
	} finally {
		await transport.close();
	}
	return { hits, mailboxCount, attempts, warnings };
}

/** 从 `UID FETCH` 应答里把每个信头字面量配回 UID（批量取信头用）。 */
export function parseFetchHeaders(
	raw: string,
	literals: string[],
): Array<{ uid: number; headerRaw: string }> {
	const out: Array<{ uid: number; headerRaw: string }> = [];
	const segments = (raw ?? "").split(/(?=^\*\s+\d+\s+FETCH\b)/m);
	let index = 0;
	for (const segment of segments) {
		if (!/^\*\s+\d+\s+FETCH\b/.test(segment)) continue;
		if (!/\{\d+\+?\}\r?\n/.test(segment)) continue;
		const literal = literals[index] ?? "";
		index += 1;
		const uidMatch = /\bUID\s+(\d+)\b/i.exec(segment);
		if (!uidMatch) continue;
		out.push({ uid: Number.parseInt(uidMatch[1] ?? "", 10), headerRaw: literal });
	}
	return out;
}

/** 按 mailbox + UID 取一整封原始邮件（只读 `BODY.PEEK[]`，不会标已读）。 */
export async function fetchInboxMessage(
	transport: ImapTransport,
	config: ImapConfig,
	uid: number,
	mailbox = "INBOX",
): Promise<string> {
	const session = new ImapSession(transport);
	let raw = "";
	try {
		await openSession(session, transport, config);
		await session.command(`SELECT ${quoteImapString(mailbox)}`, "select");
		const fetched = await session.command(
			`UID FETCH ${Math.max(1, Math.trunc(uid))} (BODY.PEEK[])`,
			"fetch",
		);
		raw = fetched.literals[0] ?? "";
		await session.tryCommand("LOGOUT", "logout");
	} finally {
		await transport.close();
	}
	return raw;
}
