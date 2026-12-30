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

export interface InboxSearchOptions {
	/** 联系人邮箱（客户笔记里的那个地址）。 */
	address: string;
	/** 也把「我发给这个地址」的邮件算进去（`OR FROM … TO …`）。 */
	includeRecipients?: boolean;
	/** 最多列出多少封（默认 50）；超出只留最新的一批。 */
	limit?: number;
}

export interface InboxSearchResult {
	/** 命中的 UID（升序）。 */
	uids: number[];
	/** 只取回来的信头（UID 倒序，最新在前）。 */
	headers: Array<{ uid: number; headerRaw: string }>;
}

/** 单个联系人邮箱的往来邮件列表上限。 */
export const INBOX_LIST_LIMIT = 50;

const HEADER_FIELDS = "FROM TO SUBJECT DATE";

/**
 * 收件箱里「某个地址的邮件」列表（只读）：
 * `SELECT INBOX → UID SEARCH FROM "addr" → UID FETCH <uid> (BODY.PEEK[HEADER.FIELDS (...)])`。
 * 只取信头（不下载正文），也不改任何邮件状态。
 */
export async function searchInboxByAddress(
	transport: ImapTransport,
	config: ImapConfig,
	options: InboxSearchOptions,
): Promise<InboxSearchResult> {
	const session = new ImapSession(transport);
	const headers: Array<{ uid: number; headerRaw: string }> = [];
	let uids: number[] = [];
	const address = quoteImapString((options.address ?? "").trim());
	const limit = Math.max(1, options.limit ?? INBOX_LIST_LIMIT);
	try {
		await openSession(session, transport, config);
		await session.command("SELECT INBOX", "select");
		const query = options.includeRecipients
			? `UID SEARCH OR FROM ${address} TO ${address}`
			: `UID SEARCH FROM ${address}`;
		const searchResult = await session.command(query, "search");
		uids = parseUidSearch(searchResult.raw);
		if (uids.length > limit) {
			// 列表取最新的那一批，别让老邮件把最新往来挤掉。
			uids = uids.slice(uids.length - limit);
		}
		for (const uid of uids) {
			const fetched = await session.command(
				`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS})])`,
				"fetch",
			);
			headers.push({ uid, headerRaw: fetched.literals[0] ?? "" });
		}
		await session.tryCommand("LOGOUT", "logout");
	} finally {
		await transport.close();
	}
	return { uids, headers: headers.reverse() };
}

/** 按 UID 取一整封原始邮件（只读 `BODY.PEEK[]`，不会标已读）。 */
export async function fetchInboxMessage(
	transport: ImapTransport,
	config: ImapConfig,
	uid: number,
): Promise<string> {
	const session = new ImapSession(transport);
	let raw = "";
	try {
		await openSession(session, transport, config);
		await session.command("SELECT INBOX", "select");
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
