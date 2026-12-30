import {
	ImapError,
	decodeModifiedUtf7,
	describeImapFailure,
	fetchInboxMessage,
	fetchInboxMessages,
	findSentMailbox,
	formatImapDate,
	imapTestConnection,
	parseCapabilities,
	parseExistsCount,
	parseMailboxList,
	parseUidSearch,
	quoteImapString,
	searchInboxByAddress,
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


function headerScript(
	uid: number,
	subject: string,
	from = "cotizaciones@csihonduras.com",
): string[] {
	return batchHeaderScript([{ uid, subject, from }]);
}

/** 一条批量 `UID FETCH a,b,c` 的应答（一个 @OK 结束）。 */
function batchHeaderScript(
	items: Array<{ uid: number; subject: string; from?: string }>,
): string[] {
	const out: string[] = [];
	items.forEach((item, index) => {
		const header = `Subject: ${item.subject}\r\nFrom: ${item.from ?? "cotizaciones@csihonduras.com"}\r\n`;
		out.push(
			`* ${index + 1} FETCH (UID ${item.uid} BODY[HEADER.FIELDS (FROM TO SUBJECT DATE)] {${header.length}}`,
			`~${header}`,
			")",
		);
	});
	out.push("@OK FETCH completed");
	return out;
}

test("按地址列收件箱邮件：只取信头、新的在前、mailboxCount 来自 EXISTS", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1 ID",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 2 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 42 77",
		"@OK SEARCH completed",
		...batchHeaderScript([
			{ uid: 77, subject: "newer" },
			{ uid: 42, subject: "older" },
		]),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
	});
	assertEqual(
		result.hits.map((item) => item.uid),
		[77, 42],
		"新的在前",
	);
	assertEqual(result.hits[0]!.mailbox, "INBOX", "记下文件夹");
	assert(
		result.hits[0]!.headerRaw.includes("newer"),
		`取回信头：${result.hits[0]!.headerRaw}`,
	);
	assertEqual(result.mailboxCount, 2, "EXISTS 数量");
	const commands = transport.commands();
	assert(
		commands.some((item) =>
			item.includes('UID SEARCH FROM "cotizaciones@csihonduras.com"'),
		),
		`按 FROM 搜：${commands.join(" | ")}`,
	);
	assert(
		commands.some((item) =>
			item.includes(
				"UID FETCH 77,42 (BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)])",
			),
		),
		`一条命令批量取信头且用 BODY.PEEK：${commands.join(" | ")}`,
	);
	assert(!commands.some((item) => item.includes("STORE")), "全程不发 UID STORE");
	assert(!commands.some((item) => /BODY\[\]/.test(item)), "不用 BODY[]");
});

test("地址搜不到时按域名再试", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 10 EXISTS",
		"@OK SELECT completed",
		"* SEARCH",
		"@OK SEARCH completed",
		"* SEARCH 9",
		"@OK SEARCH completed",
		...batchHeaderScript([{ uid: 9, subject: "form" }]),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
	});
	assertEqual(result.hits.length, 1, "域名查到 1 封");
	assert(
		result.attempts.some(
			(item) => item.count === 0 && item.label.includes("FROM cotizaciones@csihonduras.com"),
		),
		`记下空的第一条：${JSON.stringify(result.attempts)}`,
	);
	assert(
		transport
			.commands()
			.some((item) => item.includes('UID SEARCH FROM "csihonduras.com"')),
		"第二条查域名",
	);
});

test("服务端搜索全空：兜底扫最近 90 天信头自己核对", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 30 EXISTS",
		"@OK SELECT completed",
		"* SEARCH",
		"@OK SEARCH completed",
		"* SEARCH",
		"@OK SEARCH completed",
		"* SEARCH 20 21",
		"@OK SEARCH completed",
		...batchHeaderScript([
			{ uid: 21, subject: "hi from him" },
			{ uid: 20, subject: "newsletter", from: "news@other.com" },
		]),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
	});
	assertEqual(result.hits.length, 1, "只有 From 匹配的那封被收下");
	assertEqual(result.hits[0]!.uid, 21, "收下的是匹配的 UID");
	assert(
		transport
			.commands()
			.some((item) => item.includes("UID SEARCH SINCE ")),
		"兜底用 SINCE 扫",
	);
});

test("勾选「也包含我发给他的邮件」会额外查已发送文件夹", async () => {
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
		"* SEARCH",
		"@OK SEARCH completed",
		"* SEARCH",
		"@OK SEARCH completed",
		"* SEARCH",
		"@OK SEARCH completed",
		'* LIST (\\HasNoChildren) "/" "INBOX"',
		'* LIST (\\HasNoChildren \\Sent) "/" "Sent Messages"',
		"@OK LIST completed",
		"* 2 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 5",
		"@OK SEARCH completed",
		...batchHeaderScript([{ uid: 5, subject: "my outreach" }]),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
		includeRecipients: true,
	});
	assertEqual(result.hits.length, 1, "已发送里命中 1 封");
	assertEqual(result.hits[0]!.mailbox, "Sent Messages", "记下命中文件夹");
	const commands = transport.commands();
	assert(
		commands.some(
			(item) =>
				item.includes('UID SEARCH OR FROM "cotizaciones@csihonduras.com" TO') ||
				item.includes('UID SEARCH FROM "cotizaciones@csihonduras.com"'),
		),
		`INBOX 查往来：${commands.join(" | ")}`,
	);
	assert(
		commands.some((item) => item.includes('SELECT "Sent Messages"')),
		"打开了已发送",
	);
	assert(
		commands.some(
			(item) => item.includes('UID SEARCH TO "cotizaciones@csihonduras.com"'),
		),
		`已发送里按 TO 搜：${commands.join(" | ")}`,
	);
});

test("批量取信头失败时退回逐封取", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 2 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 4 5",
		"@OK SEARCH completed",
		"@NO [CANNOT] Invalid sequence set",
		...headerScript(5, "S: 5"),
		...headerScript(4, "S: 4"),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
	});
	assertEqual(result.hits.map((item) => item.uid), [5, 4], "退回逐封后仍按新在前");
	assert(
		transport
			.commands()
			.some((item) => item.includes("UID FETCH 4 (BODY.PEEK[HEADER.FIELDS")),
		"退回了逐封取",
	);
});

test("最新 N 封上限：只取最新两个 UID 的信头", async () => {
	const transport = new ScriptedImapTransport([
		"* OK IMAP4rev1 ready",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK LOGIN completed",
		"* CAPABILITY IMAP4rev1",
		"@OK CAPABILITY completed",
		"@OK ID completed",
		"* 5 EXISTS",
		"@OK SELECT completed",
		"* SEARCH 1 2 3 4 5",
		"@OK SEARCH completed",
		...batchHeaderScript([
			{ uid: 5, subject: "S: 5" },
			{ uid: 4, subject: "S: 4" },
		]),
		"@OK LOGOUT completed",
	]);
	const result = await searchInboxByAddress(transport, CONFIG, {
		address: "cotizaciones@csihonduras.com",
		limit: 2,
	});
	assertEqual(result.hits.map((item) => item.uid), [5, 4], "只留最新两个");
	assert(!transport.commands().some((item) => item.includes("UID FETCH 1 ")), "老邮件不取信头");
});

test("按 UID 取整封邮件（BODY.PEEK[]，可指定文件夹）", async () => {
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
		"* 1 FETCH (UID 77 BODY[] {9}",
		"~raw body!",
		")",
		"@OK FETCH completed",
		"@OK LOGOUT completed",
	]);
	const raw = await fetchInboxMessage(transport, CONFIG, 77, "Sent Messages");
	assertEqual(raw, "raw body!", "拿到整封原文");
	const commands = transport.commands();
	assert(
		commands.some((item) => item.includes('SELECT "Sent Messages"')),
		`按指定文件夹打开：${commands.join(" | ")}`,
	);
	assert(
		commands.some((item) => item.includes("UID FETCH 77 (BODY.PEEK[])")),
		`取整封也用 BODY.PEEK[]：${commands.join(" | ")}`,
	);
	assert(!commands.some((item) => item.includes("STORE")), "全程不发 UID STORE");
});

test("文件夹列表解析：\Sent 标记与中文文件夹名", () => {
	assertEqual(decodeModifiedUtf7("&XfJT0ZAB-"), "已发送", "modified UTF-7 解码");
	assertEqual(decodeModifiedUtf7("INBOX"), "INBOX", "纯 ASCII 原样");
	const list = parseMailboxList(
		'* LIST (\\HasNoChildren) "/" "INBOX"\r\n' +
			'* LIST () "/" "&XfJT0ZAB-"\r\n' +
			"@OK LIST completed\r\n",
	);
	assertEqual(list.length, 2, "解析出两个文件夹");
	assertEqual(list[1]!.name, "&XfJT0ZAB-", "保留服务器原始名");
	assertEqual(findSentMailbox(list)?.name, "&XfJT0ZAB-", "按「已发送」认出已发送");
	const flagged = parseMailboxList('* LIST (\\Sent) "/" "Outbox-Custom"\r\n');
	assertEqual(findSentMailbox(flagged)?.name, "Outbox-Custom", "优先用 \\Sent 标记");
	assertEqual(parseExistsCount("* 123 EXISTS\r\n"), 123, "EXISTS 数量");
	assertEqual(parseExistsCount("* OK done\r\n"), null, "没有 EXISTS 返回 null");
});
