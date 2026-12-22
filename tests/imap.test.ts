import {
	ImapError,
	describeImapFailure,
	fetchInboxMessages,
	formatImapDate,
	imapTestConnection,
	parseCapabilities,
	parseUidSearch,
	quoteImapString,
	type ImapConfig,
	type ImapTransport,
} from "../src/core/imap";
import { assert, assertEqual, suite, test } from "./harness";

type Unit = { kind: "line"; text: string } | { kind: "literal"; body: string };

/** 脚本化传输层：按顺序吐出「行 / 字面量」，并记录写出去的命令。 */
class ScriptedImapTransport implements ImapTransport {
	written: string[] = [];
	upgraded = false;
	closed = false;
	private units: Unit[];
	private lastTag = "eo0";

	constructor(script: string[]) {
		this.units = script.map((item) =>
			item.startsWith("~") // `~` 前缀 = 字面量正文
				? { kind: "literal", body: item.slice(1) }
				: { kind: "line", text: item },
		);
	}

	async write(text: string): Promise<void> {
		this.written.push(text);
		const tag = text.split(" ")[0] ?? "";
		if (tag) this.lastTag = tag;
	}

	private nextUnit(kind: Unit["kind"]): Unit {
		const unit = this.units.shift();
		if (!unit) throw new Error("脚本应答用完");
		if (unit.kind !== kind) {
			throw new Error(`期望${kind === "line" ? "行" : "字面量"}，拿到 ${unit.kind}`);
		}
		return unit;
	}

	async readLine(): Promise<string> {
		const unit = this.nextUnit("line");
		if (unit.kind !== "line") throw new Error("unreachable");
		// `@` 开头的行自动带上最近一条命令的标签。
		return unit.text.startsWith("@")
			? `${this.lastTag} ${unit.text.slice(1)}\r\n`
			: `${unit.text}\r\n`;
	}

	async readLiteral(): Promise<string> {
		const unit = this.nextUnit("literal");
		if (unit.kind !== "literal") throw new Error("unreachable");
		return unit.body;
	}

	async startTls(): Promise<void> {
		this.upgraded = true;
	}

	async close(): Promise<void> {
		this.closed = true;
	}

	commands(): string[] {
		return this.written.map((item) => item.replace(/\r\n$/, ""));
	}
}

const CONFIG: ImapConfig = {
	host: "imap.163.com",
	port: 993,
	security: "tls",
	username: "zoe@163.com",
	password: 'pa"ss\\word',
	timeoutMs: 5000,
	clientName: "example.com",
};

const RAW_BOUNCE = [
	"From: MAILER-DAEMON@163.com",
	"Subject: Undelivered Mail Returned to Sender",
	"Content-Type: multipart/report; report-type=delivery-status",
	"",
	"Final-Recipient: rfc822; bad@example.com",
	"Action: failed",
	"Status: 5.1.1",
	"",
].join("\r\n");

suite("IMAP 协议");

test("引号转义与日期格式", () => {
	assertEqual(quoteImapString('pa"ss\\word'), '"pa\\"ss\\\\word"', "引号与反斜杠转义");
	assertEqual(formatImapDate(new Date("2026-12-05T10:00:00Z")), "05-Dec-2026", "SEARCH 日期格式");
});

test("能力与 UID 搜索解析", () => {
	assertEqual(
		parseCapabilities("* CAPABILITY IMAP4rev1 ID AUTH=PLAIN\r\neo1 OK done\r\n"),
		["IMAP4REV1", "ID", "AUTH=PLAIN"],
		"能力名大写",
	);
	assertEqual(parseUidSearch("* SEARCH 7 3 7 42\r\neo2 OK done\r\n"), [3, 7, 42], "升序去重");
	assertEqual(parseUidSearch("* SEARCH\r\neo2 OK done\r\n"), [], "空搜索结果");
});

test("登录 → 打开 INBOX → 断开（STARTTLS）", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"@OK Begin TLS negotiation",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@BAD Unknown command", // ID 不认也不拦
		"* 3 EXISTS",
		"@OK [READ-WRITE] SELECT completed",
		"* BYE logging out",
		"@OK LOGOUT completed",
	]);
	await imapTestConnection(
		transport,
		{ ...CONFIG, security: "starttls" },
	);
	assertEqual(transport.upgraded, true, "STARTTLS 已升级");
	assertEqual(transport.closed, true, "结束时关闭连接");
	const commands = transport.commands();
	assertEqual(commands[0], "eo1 STARTTLS", "先 STARTTLS");
	assert(commands.some((item) => item.includes("LOGIN")), "发了 LOGIN");
	assert(
		commands.includes('eo3 LOGIN "zoe@163.com" "pa\\"ss\\\\word"'),
		`登录命令要转义：${commands.join(" | ")}`,
	);
	assert(
		commands.some((item) => item.includes("ID (")),
		"发了 ID 命令（163 需要）",
	);
	assert(commands.some((item) => item.includes("SELECT INBOX")), "打开了 INBOX");
	assert(!commands.some((item) => item.includes("STORE")), "不能改邮件状态");
});

test("UID SEARCH + UID FETCH BODY.PEEK[]，不置 \\Seen", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 3 EXISTS",
		"@OK [READ-WRITE] SELECT completed",
		"* SEARCH 42",
		"@OK SEARCH completed",
		"* 1 FETCH (UID 42 BODY[] {10}",
		`~${RAW_BOUNCE}`,
		")",
		"@OK FETCH completed",
		"* BYE logging out",
		"@OK LOGOUT completed",
	]);
	const result = await fetchInboxMessages(transport, CONFIG, {
		sinceUid: null,
		sinceDate: new Date("2026-12-01T00:00:00Z"),
		limit: 10,
	});
	assertEqual(result.uids, [42], "找到 UID 42");
	assertEqual(result.lastUid, 42, "记住最大 UID");
	assertEqual(result.messages.length, 1, "读到一封");
	assert(result.messages[0]!.raw.includes("Final-Recipient: rfc822; bad@example.com"), "拿到原始邮件");
	const commands = transport.commands();
	assert(
		commands.some((item) => item.includes("UID SEARCH SINCE 01-Dec-2026")),
		`首次用 SINCE：${commands.join(" | ")}`,
	);
	assert(
		commands.some((item) => item.includes("UID FETCH 42 (BODY.PEEK[])")),
		`必须用 BODY.PEEK[]：${commands.join(" | ")}`,
	);
	assert(!commands.some((item) => item.includes("STORE")), "全程不发 UID STORE");
	assert(!commands.some((item) => /BODY\[\]/.test(item)), "不用 BODY[]（会把邮件标成已读）");
});

test("增量查询：按 lastUid+1 搜，并滤掉服务器回带的老 UID", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 1 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 43 44",
		"@OK SEARCH completed",
		"* 1 FETCH (UID 44 BODY[] {4}",
		"~raw!",
		")",
		"@OK FETCH completed",
		"@OK LOGOUT completed",
	]);
	const result = await fetchInboxMessages(transport, CONFIG, {
		sinceUid: 44,
		sinceDate: new Date("2026-12-01T00:00:00Z"),
		limit: 10,
	});
	assertEqual(result.uids, [44], "小于 sinceUid 的 43 被滤掉");
	const commands = transport.commands();
	assert(
		commands.some((item) => item.includes("UID SEARCH UID 44:*")),
		`增量用 UID 范围：${commands.join(" | ")}`,
	);
});

test("时间窗重扫取最新一批（避免漏掉最新退信）", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 1 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 1 2 3 4 5",
		"@OK SEARCH completed",
		"* 1 FETCH (UID 4 BODY[] {4}",
		"~raw4",
		")",
		"@OK FETCH completed",
		"* 2 FETCH (UID 5 BODY[] {4}",
		"~raw5",
		")",
		"@OK FETCH completed",
		"@OK LOGOUT completed",
	]);
	const result = await fetchInboxMessages(transport, CONFIG, {
		sinceUid: null,
		sinceDate: new Date("2026-12-01T00:00:00Z"),
		limit: 2,
	});
	assertEqual(result.uids, [4, 5], "取最新的两个 UID，而不是最旧的两个");
	assertEqual(result.lastUid, 5, "进度记到最新 UID");
});

test("登录失败给出中文提示", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@NO [AUTHENTICATIONFAILED] Invalid credentials",
	]);
	try {
		await imapTestConnection(transport, CONFIG);
		assert(false, "应当抛错");
	} catch (error) {
		assert(error instanceof ImapError, "应是 ImapError");
		const failure = describeImapFailure(error);
		assertEqual(failure.stage, "auth", "阶段是登录");
		assert(failure.message.includes("授权码"), `提示应提到授权码：${failure.message}`);
	}
});

test("读信阶段服务器 NO 会抛错而不是空数据", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"@NO [NONEXISTENT] Unknown Mailbox: INBOX",
	]);
	try {
		await fetchInboxMessages(transport, CONFIG, {
			sinceUid: null,
			sinceDate: new Date("2026-12-01T00:00:00Z"),
			limit: 5,
		});
		assert(false, "应当抛错");
	} catch (error) {
		const failure = describeImapFailure(error);
		assertEqual(failure.stage, "select", "阶段是打开 INBOX");
	}
});
