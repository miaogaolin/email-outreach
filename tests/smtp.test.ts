import {
	SmtpError,
	describeSmtpFailure,
	dotEncode,
	parseCapabilities,
	parseReply,
	sendMail,
	testSmtpConnection,
	type SmtpConfig,
	type SmtpTransport,
} from "../src/core/smtp";
import { base64OfUtf8 } from "../src/core/base64";
import { assert, assertEqual, suite, test } from "./harness";

/** 脚本化传输层：按顺序吐出预设应答，记录写出去的命令。 */
class ScriptedTransport implements SmtpTransport {
	written: string[] = [];
	upgraded = false;
	closed = false;
	private replies: string[];

	constructor(replies: string[]) {
		this.replies = [...replies];
	}

	async write(text: string): Promise<void> {
		this.written.push(text);
	}

	async read(): Promise<string> {
		const next = this.replies.shift();
		if (next === undefined) throw new Error("脚本应答用完");
		return next;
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

const CONFIG: SmtpConfig = {
	host: "smtp.example.com",
	port: 587,
	security: "starttls",
	username: "zoe@example.com",
	password: "secret",
	timeoutMs: 5000,
	clientName: "example.com",
};

const PLAIN_CAPS =
	"250-smtp.example.com\r\n250-SIZE 35882577\r\n250-STARTTLS\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME";
const LOGIN_CAPS =
	"250-smtp.example.com\r\n250-SIZE 35882577\r\n250-STARTTLS\r\n250 AUTH LOGIN";

function config(overrides: Partial<SmtpConfig> = {}): SmtpConfig {
	return { ...CONFIG, ...overrides };
}

const MESSAGE = ["From: Zoe <zoe@example.com>", "Subject: Hi", "", "body", ""].join(
	"\r\n",
);

suite("SMTP 协议");

test("parseReply 取状态码并合并多行文本", () => {
	const reply = parseReply("250-first\r\n250-second\r\n250 done\r\n");
	assertEqual(reply.code, 250, "状态码");
	assertEqual(reply.lines.length, 3, "三行");
	assert(reply.text.includes("done"), "文本合并");
});

test("parseCapabilities 解析 SIZE / AUTH / STARTTLS", () => {
	const caps = parseCapabilities(parseReply(PLAIN_CAPS));
	assertEqual(caps.size, 35882577, "SIZE");
	assertEqual(caps.auth, ["PLAIN", "LOGIN"], "AUTH 机制");
	assertEqual(caps.starttls, true, "支持 STARTTLS");
});

test("dotEncode 转义行首点号并统一 CRLF", () => {
	const encoded = dotEncode("line1\n.leading\n..two\nend");
	assertEqual(
		encoded,
		"line1\r\n..leading\r\n...two\r\nend\r\n",
		"行首点号加倍、结尾补 CRLF",
	);
});

test("完整开始到结束：STARTTLS + AUTH PLAIN + 单收件人", async () => {
	const transport = new ScriptedTransport([
		"220 smtp.example.com ESMTP ready",
		PLAIN_CAPS,
		"220 2.0.0 Ready to start TLS",
		PLAIN_CAPS,
		"235 2.7.0 Authentication successful",
		"250 2.1.0 Ok",
		"250 2.1.5 Ok",
		"354 End data with <CR><LF>.<CR><LF>",
		"250 2.0.0 Ok: queued as 12345",
		"221 2.0.0 Bye",
	]);

	const result = await sendMail(transport, {
		config: config(),
		envelope: { from: "zoe@example.com", recipients: ["buyer@example.com"] },
		message: MESSAGE,
	});

	assertEqual(result.recipients, ["buyer@example.com"], "收件人");
	assertEqual(result.reply.code, 250, "最终应答");
	assertEqual(transport.upgraded, true, "触发了 STARTTLS");
	assertEqual(transport.closed, true, "关闭连接");

	const commands = transport.commands();
	assertEqual(commands[0], "EHLO example.com", "EHLO 用发件域");
	assertEqual(commands[1], "STARTTLS", "第二条是 STARTTLS");
	assert(
		commands.some((line) => line.startsWith(`AUTH PLAIN ${base64OfUtf8("\u0000zoe@example.com\u0000secret")}`)),
		"AUTH PLAIN 带 SASL-IR",
	);
	assert(
		commands.some((line) =>
			line.startsWith("MAIL FROM:<zoe@example.com> SIZE=")),
		`MAIL FROM 带 SIZE（实际：${commands.join(" | ")}）`,
	);
	assertEqual(commands.includes("QUIT"), true, "最后 QUIT");
	assert(
		transport.written.includes(".\r\n"),
		"DATA 结束写入单点号行",
	);
});

test("AUTH LOGIN 走三段式，凭据 base64 编码", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		LOGIN_CAPS,
		"220 go ahead",
		LOGIN_CAPS,
		"334 VXNlcm5hbWU6",
		"334 UGFzc3dvcmQ6",
		"235 authenticated",
		"250 ok",
		"250 ok",
		"354 send data",
		"250 queued",
		"221 bye",
	]);

	await sendMail(transport, {
		config: config(),
		envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
		message: MESSAGE,
	});

	const commands = transport.commands();
	const start = commands.indexOf("AUTH LOGIN");
	assert(start >= 0, "发出 AUTH LOGIN");
	assertEqual(commands[start + 1], base64OfUtf8("zoe@example.com"), "用户名");
	assertEqual(commands[start + 2], base64OfUtf8("secret"), "密码");
});

test("认证失败 535 判为永久错误", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		PLAIN_CAPS,
		"220 go ahead",
		PLAIN_CAPS,
		"535 5.7.8 Authentication credentials invalid",
	]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config(),
			envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
			message: MESSAGE,
		});
	} catch (error) {
		captured = error;
	}
	assert(captured instanceof SmtpError, "抛出 SmtpError");
	const failure = describeSmtpFailure(captured);
	assertEqual(failure.stage, "auth", "阶段 auth");
	assertEqual(failure.permanent, true, "5xx 不重试");
	assertEqual(transport.closed, true, "失败也会关闭连接");
});

test("收件人被拒 421 判为可重试", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		PLAIN_CAPS,
		"220 go ahead",
		PLAIN_CAPS,
		"235 ok",
		"250 ok",
		"421 4.3.0 Try again later",
	]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config(),
			envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
			message: MESSAGE,
		});
	} catch (error) {
		captured = error;
	}
	const failure = describeSmtpFailure(captured);
	assertEqual(failure.stage, "rcpt", "阶段 rcpt");
	assertEqual(failure.permanent, false, "4xx 可重试");
});

test("rcpt 阶段失败时错误里带出被拒的收件人", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		PLAIN_CAPS,
		"220 go ahead",
		PLAIN_CAPS,
		"235 ok",
		"250 ok",
		"250 ok",
		"550 5.1.1 User unknown",
	]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config(),
			envelope: {
				from: "zoe@example.com",
				recipients: ["a@b.com", "bad@b.com"],
			},
			message: MESSAGE,
		});
	} catch (error) {
		captured = error;
	}
	const error = captured instanceof SmtpError ? captured : null;
	assert(error !== null, "抛出 SmtpError");
	assertEqual(error?.recipient, "bad@b.com", "记录真正被拒的收件人");
	assertEqual(error?.stage, "rcpt", "阶段 rcpt");
});

test("EHLO 被拒时降级 HELO", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		"500 5.5.1 Command unrecognized",
		"250 hello",
		"250 ok",
		"250 ok",
		"354 go",
		"250 queued",
		"221 bye",
	]);
	await sendMail(transport, {
		config: config({ security: "none", username: "", password: "" }),
		envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
		message: MESSAGE,
	});
	const commands = transport.commands();
	assert(commands[0]?.startsWith("EHLO "), "先 EHLO");
	assert(commands[1]?.startsWith("HELO "), "再 HELO");
});

test("要求 STARTTLS 但服务器不提供时直接失败", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		"250-smtp.example.com\r\n250 AUTH PLAIN",
	]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config(),
			envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
			message: MESSAGE,
		});
	} catch (error) {
		captured = error;
	}
	const failure = describeSmtpFailure(captured);
	assertEqual(failure.stage, "starttls", "阶段 starttls");
	assertEqual(failure.permanent, true, "配置问题不重试");
});

test("有用户名但服务器没广告 AUTH 时报错", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		"250-smtp.example.com\r\n250 STARTTLS",
	]);
	let captured: unknown = null;
	try {
		await testSmtpConnection(transport, config({ security: "none" }));
	} catch (error) {
		captured = error;
	}
	const failure = describeSmtpFailure(captured);
	assertEqual(failure.stage, "auth", "阶段 auth");
	assert(failure.message.includes("AUTH"), "提示认证机制缺失");
});

test("正文里的点号行被转义，收件人去重", async () => {
	const transport = new ScriptedTransport([
		"220 ready",
		PLAIN_CAPS,
		"220 go ahead",
		PLAIN_CAPS,
		"235 ok",
		"250 ok",
		"250 ok",
		"250 ok",
		"354 go",
		"250 queued",
		"221 bye",
	]);
	await sendMail(transport, {
		config: config(),
		envelope: {
			from: "zoe@example.com",
			recipients: ["a@b.com", "A@B.com", "c@d.com"],
		},
		message: "Subject: x\r\n\r\n.hidden\r\nend\r\n",
	});
	const rcpts = transport
		.commands()
		.filter((line) => line.startsWith("RCPT TO:"));
	assertEqual(rcpts.length, 2, "大小写去重后两个收件人");
	const dataPayload = transport.written.find((item) => item.includes(".hidden"));
	assert(dataPayload?.includes("\r\n..hidden") === true, "行首点号加倍");
});

test("服务器广告 SIZE 且编码后超限时，MAIL FROM 前就报永久错误", async () => {
	const tiny = "250-smtp.example.com\r\n250-SIZE 200\r\n250 AUTH PLAIN";
	const transport = new ScriptedTransport(["220 ready", tiny, "235 ok"]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config({ security: "none" }),
			envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
			message: `Subject: ${"x".repeat(400)}\r\n\r\nbody\r\n`,
		});
	} catch (error) {
		captured = error;
	}
	const failure = describeSmtpFailure(captured);
	assertEqual(failure.stage, "mail", "阶段 mail");
	assertEqual(failure.permanent, true, "永久错误");
	assert(
		failure.message.includes("附件过大"),
		`要给出附件过大提示（实际：${failure.message}）`,
	);
	assert(
		!transport.commands().some((line) => line.startsWith("MAIL FROM")),
		"没有真的发 MAIL FROM",
	);
});

test("服务器没广告 SIZE 时不做预检", async () => {
	const noSize = "250-smtp.example.com\r\n250 AUTH PLAIN";
	const transport = new ScriptedTransport([
		"220 ready",
		noSize,
		"235 ok",
		"250 ok",
		"250 ok",
		"354 go",
		"250 queued",
		"221 bye",
	]);
	await sendMail(transport, {
		config: config({ security: "none" }),
		envelope: { from: "zoe@example.com", recipients: ["a@b.com"] },
		message: `Subject: ${"x".repeat(400)}\r\n\r\nbody\r\n`,
	});
	assert(
		transport.commands().some((line) => line.startsWith("MAIL FROM")),
		"正常发 MAIL FROM",
	);
});

test("空收件人列表直接失败", async () => {
	const transport = new ScriptedTransport([]);
	let captured: unknown = null;
	try {
		await sendMail(transport, {
			config: config(),
			envelope: { from: "zoe@example.com", recipients: [] },
			message: MESSAGE,
		});
	} catch (error) {
		captured = error;
	}
	assert(captured instanceof SmtpError, "抛出 SmtpError");
	assertEqual(transport.closed, true, "连接被关闭");
});
