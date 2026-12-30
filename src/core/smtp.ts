/**
 * 自研 SMTP 会话（协议层）。
 *
 * 设计约束：
 * - 纯 TS，不 import "obsidian"，也不 import "net"/"tls"：socket 由
 *   `src/obsidian/smtp-transport.ts` 注入，测试用脚本化假传输层驱动。
 * - 只实现发送开发邮件真正用到的子集：EHLO/HELO、STARTTLS、AUTH PLAIN/LOGIN、
 *   MAIL/RCPT/DATA、QUIT。不做管道化、不做 ETRN/DSN。
 * - 所有失败都包成 `SmtpError`，带上阶段、服务器应答和「是否值得重试」。
 */

import { base64OfUtf8, utf8Encode } from "./base64";

export type SmtpSecurity = "starttls" | "tls" | "none";

export type SmtpStage =
	| "greeting"
	| "ehlo"
	| "starttls"
	| "auth"
	| "mail"
	| "rcpt"
	| "data"
	| "quit";

export interface SmtpConfig {
	host: string;
	port: number;
	security: SmtpSecurity;
	username: string;
	password: string;
	/** 单步超时（毫秒）；<=0 表示不超时。 */
	timeoutMs: number;
	/** EHLO/HELO 里报的客户端名，默认取发件域。 */
	clientName: string;
}

/** socket 抽象：读到的必须是「一个完整的 SMTP 应答」。 */
export interface SmtpTransport {
	write(text: string): Promise<void>;
	/** 读取下一个完整应答（多行应答合并返回，含行尾 CRLF）。 */
	read(): Promise<string>;
	/** STARTTLS：把连接升级成 TLS。 */
	startTls(): Promise<void>;
	close(): Promise<void>;
}

export interface SmtpEnvelope {
	from: string;
	/** 信封收件人（本插件只发单收件人，保留数组以便将来扩展）。 */
	recipients: string[];
}

export interface SmtpReply {
	code: number;
	lines: string[];
	text: string;
}

export interface SmtpCapabilities {
	/** 服务端声明的最大邮件字节数；没声明或非法为 null。 */
	size: number | null;
	/** 大写机制名，例如 ["PLAIN", "LOGIN"]。 */
	auth: string[];
	starttls: boolean;
}

export interface SmtpSendOptions {
	config: SmtpConfig;
	envelope: SmtpEnvelope;
	/** 完整 MIME 报文（`buildMimeMessage` 的产物）。 */
	message: string;
	/** 调试用：逐条记录命令与应答，AUTH 参数会打码。 */
	onTrace?: (line: string) => void;
}

export interface SmtpSendResult {
	/** DATA 结束后的 250 应答。 */
	reply: SmtpReply;
	/** 实际投递的收件人（去重后）。 */
	recipients: string[];
}

const CRLF = "\r\n";
const REPLY_LINE_RE = /^(\d{3})([ -])/;

export class SmtpError extends Error {
	readonly stage: SmtpStage;
	readonly code: number | null;
	readonly response: string;
	/** true = 重试也没用（5xx / 配置错误）；false = 可重试（4xx / 网络）。 */
	readonly permanent: boolean;
	/** rcpt 阶段被拒的具体收件人地址；其它阶段为 null。 */
	readonly recipient: string | null;

	constructor(
		stage: SmtpStage,
		code: number | null,
		response: string,
		permanent: boolean,
		recipient: string | null = null,
	) {
		super(`SMTP ${stage} 失败${code ? `（${code}）` : ""}：${response}`);
		this.name = "SmtpError";
		this.stage = stage;
		this.code = code;
		this.response = response;
		this.permanent = permanent;
		this.recipient = recipient;
	}
}

/** 单行解析：取第一行状态码；多行应答（`250-` 续行）合并成 `text`。 */
export function parseReply(raw: string): SmtpReply {
	const lines = raw
		.split(/\r\n|\n/)
		.filter((line) => line.trim().length > 0);
	let code = 0;
	for (const line of lines) {
		const match = REPLY_LINE_RE.exec(line);
		if (!match) continue;
		code = Number(match[1]);
		break;
	}
	return { code, lines, text: lines.map((line) => line.trim()).join(" ") };
}

export function parseCapabilities(reply: SmtpReply): SmtpCapabilities {
	let size: number | null = null;
	const auth: string[] = [];
	let starttls = false;
	for (const line of reply.lines) {
		const match = /^\d{3}[- ]?(.*)$/.exec(line.trim());
		const body = (match?.[1] ?? "").trim();
		if (!body) continue;
		const [keyword, ...rest] = body.split(/\s+/);
		const upper = (keyword ?? "").toUpperCase();
		if (upper === "SIZE") {
			const value = Number.parseInt(rest[0] ?? "", 10);
			size = Number.isFinite(value) && value > 0 ? value : null;
			continue;
		}
		if (upper === "AUTH") {
			for (const mechanism of rest) {
				const name = mechanism.toUpperCase();
				if (name && !auth.includes(name)) auth.push(name);
			}
			continue;
		}
		if (upper === "STARTTLS") starttls = true;
	}
	return { size, auth, starttls };
}

/**
 * DATA 前的正文转义：统一 CRLF、行首 `.` 加倍、结尾补一个 CRLF。
 * 终止用的单独一行 `.` 由会话层写，不在这里拼，避免正文里的 `.` 行混淆。
 */
export function dotEncode(message: string): string {
	const normalized = message.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
	const lines = normalized
		.split("\n")
		.map((line) => (line.startsWith(".") ? `.${line}` : line));
	return `${lines.join(CRLF)}${CRLF}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	if (!Number.isFinite(ms) || ms <= 0) return promise;
	return new Promise<T>((resolve, reject) => {
		const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
			reject(new Error(`SMTP ${label} 超时（${ms}ms）`));
		}, ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

function errorFromReply(
	stage: SmtpStage,
	reply: SmtpReply,
	recipient?: string,
): SmtpError {
	const permanent = reply.code <= 0 || reply.code >= 500;
	return new SmtpError(
		stage,
		reply.code || null,
		reply.text,
		permanent,
		recipient ?? null,
	);
}

function uniqueRecipients(recipients: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of recipients) {
		const value = raw.trim();
		if (!value) continue;
		const key = value.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out;
}

class SmtpSession {
	private capabilities: SmtpCapabilities = {
		size: null,
		auth: [],
		starttls: false,
	};
	/** AUTH 之后连续的 base64 参数行也要打码。 */
	private maskCommands = 0;

	constructor(
		private transport: SmtpTransport,
		private config: SmtpConfig,
		private onTrace?: (line: string) => void,
	) {}

	private clientName(): string {
		const name = this.config.clientName.trim();
		if (name) return name;
		const domain = this.config.username.split("@")[1]?.trim();
		return domain || "localhost";
	}

	private async readReply(): Promise<SmtpReply> {
		const raw = await withTimeout(
			this.transport.read(),
			this.config.timeoutMs,
			"读取应答",
		);
		const reply = parseReply(raw);
		this.onTrace?.(`< ${reply.text}`);
		return reply;
	}

	private async writeLine(line: string): Promise<void> {
		const masked = this.maskCommands > 0 ? "****" : line;
		this.onTrace?.(`> ${masked}`);
		if (this.maskCommands > 0) this.maskCommands--;
		await this.transport.write(`${line}${CRLF}`);
	}

	/** 发一条命令并读应答；`expected` 为空表示调用方自己判断状态码。 */
	private async command(
		line: string,
		expected: number[] | null,
		recipient?: string,
	): Promise<SmtpReply> {
		await this.writeLine(line);
		const reply = await this.readReply();
		if (expected && expected.length > 0 && !expected.includes(reply.code)) {
			throw errorFromReply(this.stageForCommand(line), reply, recipient);
		}
		return reply;
	}

	private stageForCommand(line: string): SmtpStage {
		const verb = line.split(/\s+/)[0]?.toUpperCase() ?? "";
		if (verb === "EHLO" || verb === "HELO") return "ehlo";
		if (verb === "STARTTLS") return "starttls";
		if (verb === "AUTH") return "auth";
		if (verb === "MAIL") return "mail";
		if (verb === "RCPT") return "rcpt";
		if (verb === "DATA") return "data";
		if (verb === "QUIT") return "quit";
		return "ehlo";
	}

	async open(): Promise<void> {
		const greeting = await this.readReply();
		// 220 = 就绪；25x 是老服务器的「暂时可以继续」，按就绪处理。
		if (greeting.code !== 220 && !(greeting.code >= 220 && greeting.code < 300)) {
			throw new SmtpError(
				"greeting",
				greeting.code || null,
				greeting.text,
				greeting.code >= 500 && greeting.code < 600,
			);
		}

		const ehlo = await this.command(`EHLO ${this.clientName()}`, null);
		if (ehlo.code === 250) {
			this.capabilities = parseCapabilities(ehlo);
			if (this.config.security === "starttls") {
				if (!this.capabilities.starttls) {
					throw new SmtpError(
						"starttls",
						null,
						"服务器没有提供 STARTTLS，请改用 SSL（465）或换成支持 STARTTLS 的端口",
						true,
					);
				}
				await this.command("STARTTLS", [220]);
				await withTimeout(
					this.transport.startTls(),
					this.config.timeoutMs,
					"STARTTLS 握手",
				);
				const again = await this.command(`EHLO ${this.clientName()}`, [250]);
				this.capabilities = parseCapabilities(again);
			}
			return;
		}

		// 老服务器可能只认 HELO：500/502/504 时降级，其它状态码照常报错。
		if ([500, 502, 504].includes(ehlo.code)) {
			await this.command(`HELO ${this.clientName()}`, [250]);
			this.capabilities = { size: null, auth: [], starttls: false };
			if (this.config.security === "starttls") {
				throw new SmtpError(
					"starttls",
					ehlo.code,
					"服务器不支持 EHLO/STARTTLS",
					true,
				);
			}
			return;
		}
		throw errorFromReply("ehlo", ehlo);
	}

	async authenticate(): Promise<void> {
		const { username, password } = this.config;
		if (!username.trim()) {
			if (password.trim()) {
				throw new SmtpError("auth", null, "配置了 SMTP 密码但没填用户名", true);
			}
			return;
		}
		const mechanisms = this.capabilities.auth;
		const has = (name: string): boolean =>
			mechanisms.some((item) => item.toUpperCase() === name);
		if (mechanisms.length === 0) {
			throw new SmtpError(
				"auth",
				null,
				"服务器没有提供 AUTH 机制，请检查端口/加密方式（常见：587 + STARTTLS 或 465 + SSL）",
				true,
			);
		}
		if (has("PLAIN")) {
			await this.authPlain(username, password);
			return;
		}
		if (has("LOGIN")) {
			await this.authLogin(username, password);
			return;
		}
		throw new SmtpError(
			"auth",
			null,
			`服务器只支持这些认证方式：${mechanisms.join("、")}（本插件支持 PLAIN / LOGIN）`,
			true,
		);
	}

	private async authPlain(username: string, password: string): Promise<void> {
		const payload = base64OfUtf8(`\u0000${username}\u0000${password}`);
		this.maskCommands++;
		const first = await this.command(`AUTH PLAIN ${payload}`, null);
		if (first.code === 235) return;
		if (first.code === 334) {
			this.maskCommands++;
			await this.command(payload, [235]);
			return;
		}
		// 有的服务器不接受 SASL-IR：退回「先 AUTH PLAIN，再发凭据」。
		if ([500, 501, 503, 504].includes(first.code)) {
			this.maskCommands++;
			await this.command("AUTH PLAIN", [334]);
			this.maskCommands++;
			await this.command(payload, [235]);
			return;
		}
		throw errorFromReply("auth", first);
	}

	private async authLogin(username: string, password: string): Promise<void> {
		await this.command("AUTH LOGIN", [334]);
		this.maskCommands++;
		await this.command(base64OfUtf8(username), [334]);
		this.maskCommands++;
		await this.command(base64OfUtf8(password), [235]);
	}

	async mailFrom(from: string, message: string): Promise<void> {
		const size = this.capabilities.size;
		const bytes = utf8Encode(message).length;
		// base64 会把附件放大 ~33%；服务器广告了 SIZE 就在 MAIL FROM 前预判，
		// 免得白连到 DATA 阶段才收 552。
		if (size && bytes > size) {
			throw new SmtpError(
				"mail",
				null,
				`附件过大：本封编码后 ${(bytes / (1024 * 1024)).toFixed(1)} MB，服务器上限 ${(size / (1024 * 1024)).toFixed(1)} MB`,
				true,
			);
		}
		const sizeArg = size ? ` SIZE=${bytes}` : "";
		await this.command(`MAIL FROM:<${from}>${sizeArg}`, [250]);
	}

	async rcptTo(recipient: string): Promise<void> {
		await this.command(`RCPT TO:<${recipient}>`, [250, 251], recipient);
	}

	async data(message: string): Promise<SmtpReply> {
		await this.command("DATA", [354]);
		const encoded = dotEncode(message);
		this.onTrace?.(`> <正文 ${encoded.length} 字符>`);
		await withTimeout(
			this.transport.write(encoded),
			this.config.timeoutMs,
			"写入正文",
		);
		await this.transport.write(`.${CRLF}`);
		const reply = await this.readReply();
		if (reply.code !== 250) throw errorFromReply("data", reply);
		return reply;
	}

	async quit(): Promise<void> {
		try {
			await this.command("QUIT", [221, 250]);
		} catch {
			// QUIT 失败不影响「邮件已被接受」的结论。
		}
	}

	capabilitiesSnapshot(): SmtpCapabilities {
		return this.capabilities;
	}
}

/** 发一封邮件。传输层由调用方创建，这里负责关闭。 */
export async function sendMail(
	transport: SmtpTransport,
	options: SmtpSendOptions,
): Promise<SmtpSendResult> {
	const recipients = uniqueRecipients(options.envelope.recipients);
	if (recipients.length === 0) {
		await transport.close();
		throw new SmtpError("rcpt", null, "没有收件人", true);
	}
	const session = new SmtpSession(transport, options.config, options.onTrace);
	try {
		await session.open();
		await session.authenticate();
		await session.mailFrom(options.envelope.from, options.message);
		for (const recipient of recipients) await session.rcptTo(recipient);
		const reply = await session.data(options.message);
		await session.quit();
		return { reply, recipients };
	} finally {
		await transport.close();
	}
}

/** 只测连通性：连接 → EHLO → STARTTLS → AUTH → QUIT，不投递。 */
export async function testSmtpConnection(
	transport: SmtpTransport,
	config: SmtpConfig,
	onTrace?: (line: string) => void,
): Promise<{ capabilities: SmtpCapabilities; authMechanisms: string[] }> {
	const session = new SmtpSession(transport, config, onTrace);
	try {
		await session.open();
		await session.authenticate();
		await session.quit();
		const capabilities = session.capabilitiesSnapshot();
		return { capabilities, authMechanisms: capabilities.auth };
	} finally {
		await transport.close();
	}
}

/** 中文阶段名，用于 Notice / 自检 / 发送日志。 */
export function smtpStageLabel(stage: string): string {
	switch (stage) {
		case "greeting":
			return "连接握手";
		case "ehlo":
			return "EHLO";
		case "starttls":
			return "STARTTLS";
		case "auth":
			return "登录认证";
		case "mail":
			return "发件人";
		case "rcpt":
			return "收件人";
		case "data":
			return "正文投递";
		case "quit":
			return "断开";
		case "suppress":
			return "收件人名单检查";
		default:
			return stage;
	}
}

/** 把任意异常整理成「是否值得重试 + 一句人话」。 */
export function describeSmtpFailure(error: unknown): {
	stage: string;
	code: number | null;
	message: string;
	permanent: boolean;
} {
	if (error instanceof SmtpError) {
		return {
			stage: error.stage,
			code: error.code,
			message: `${smtpStageLabel(error.stage)}失败：${error.response}`,
			permanent: error.permanent,
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	return { stage: "network", code: null, message, permanent: false };
}
