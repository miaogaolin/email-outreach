/**
 * Node socket 版 SMTP 传输层（只在 Obsidian 桌面版可用）。
 *
 * Obsidian 桌面版把插件跑在带 Node 的渲染进程里，`require("net")` / `require("tls")`
 * 可以直接用；移动端没有 socket，这里会抛出明确的中文错误而不是静默失败。
 *
 * 协议本身在 `src/core/smtp.ts`，这里只负责：建连接、TLS 升级、把字节流
 * 拆成「一条完整应答」、以及把网络错误翻译成人话。
 */

import type { SmtpConfig, SmtpTransport } from "../core/smtp";

interface NodeSocket {
	write(data: string): boolean;
	end?(): void;
	destroy(): void;
	setEncoding(encoding: string): void;
	on(event: string, handler: (...args: unknown[]) => void): void;
	once(event: string, handler: (...args: unknown[]) => void): void;
	removeListener?(event: string, handler: (...args: unknown[]) => void): void;
	removeAllListeners?(event?: string): void;
	setTimeout?(ms: number, handler?: () => void): void;
	destroyed?: boolean;
}

interface NetModule {
	connect(options: { host: string; port: number }): NodeSocket;
}

interface TlsModule {
	connect(options: Record<string, unknown>): NodeSocket;
}

const DEFAULT_TIMEOUT_MS = 20000;

function requireModule(name: string): unknown {
	if (typeof require !== "function") {
		throw new Error(
			"SMTP 发送需要 Obsidian 桌面版：移动端没有原始网络 socket。",
		);
	}
	try {
		return require(name);
	} catch (error) {
		throw new Error(
			`无法加载 Node 模块 ${name}：${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/** 把 Node 的网络错误翻译成能指导用户操作的句子。 */
export function describeNetworkError(
	error: unknown,
	host: string,
	port: number,
): string {
	const code =
		typeof error === "object" && error !== null
			? String((error as { code?: unknown }).code ?? "")
			: "";
	const raw = error instanceof Error ? error.message : String(error);
	if (code === "ECONNREFUSED") {
		return `连接被拒绝：${host}:${port}（检查端口，或服务器未开 SMTP）`;
	}
	if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
		return `域名解析失败：${host}`;
	}
	if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") {
		return `连接超时：${host}:${port}（可能被防火墙拦截）`;
	}
	if (code === "ECONNRESET") {
		return `连接被重置：${host}:${port}`;
	}
	if (
		code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
		code === "SELF_SIGNED_CERT_IN_CHAIN" ||
		code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
		code === "ERR_TLS_CERT_ALTNAME_INVALID"
	) {
		return `TLS 证书校验失败：${host}（${code}）`;
	}
	if (/certificate/i.test(raw)) return `TLS 证书校验失败：${raw}`;
	return `${host}:${port} 连接失败：${raw}`;
}

/** 找到「一条完整 SMTP 应答」的结束位置（多行应答的最后一行以 `ddd ` 开头）。 */
export function findReplyEnd(buffer: string): number {
	let index = 0;
	while (index < buffer.length) {
		const lineEnd = buffer.indexOf("\r\n", index);
		if (lineEnd < 0) return -1;
		const line = buffer.slice(index, lineEnd);
		const match = /^(\d{3})([ -])/.exec(line);
		index = lineEnd + 2;
		if (!match) continue;
		if (match[2] === " ") return index;
	}
	return -1;
}

export class NodeSmtpTransport implements SmtpTransport {
	private socket: NodeSocket | null = null;
	private buffer = "";
	private closed = false;
	private pending: {
		resolve: (value: string) => void;
		reject: (error: Error) => void;
		timer: ReturnType<typeof setTimeout> | null;
	} | null = null;
	private dataHandler: ((chunk: unknown) => void) | null = null;
	private errorHandler: ((error: unknown) => void) | null = null;
	private closeHandler: (() => void) | null = null;

	private constructor(private config: SmtpConfig) {}

	/** 建立连接：`tls` 模式直接 TLS 握手，其它模式先明文。 */
	static async connect(config: SmtpConfig): Promise<NodeSmtpTransport> {
		const transport = new NodeSmtpTransport(config);
		await transport.openSocket();
		return transport;
	}

	private requireModule(name: string): unknown {
		return requireModule(name);
	}

	private async openSocket(): Promise<void> {
		const host = this.config.host.trim();
		const port = this.config.port;
		if (!host) throw new Error("SMTP 主机地址为空");
		const net = this.requireModule("net") as NetModule;

		if (this.config.security === "tls") {
			const tls = this.requireModule("tls") as TlsModule;
			const socket = tls.connect({
				host,
				port,
				servername: host,
				rejectUnauthorized: true,
				minVersion: "TLSv1.2",
			});
			this.socket = socket;
			this.attach(socket);
			await this.waitFor(socket, "secureConnect", host, port);
			return;
		}

		const socket = net.connect({ host, port });
		this.socket = socket;
		this.attach(socket);
		await this.waitFor(socket, "connect", host, port);
	}

	private waitFor(
		socket: NodeSocket,
		event: string,
		host: string,
		port: number,
	): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const timeoutMs =
				this.config.timeoutMs > 0 ? this.config.timeoutMs : DEFAULT_TIMEOUT_MS;
			let settled = false;
			const onReady = (): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			};
			const onError = (error: unknown): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				reject(new Error(describeNetworkError(error, host, port)));
			};
			const timer = setTimeout(() => {
				onError(
					Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }),
				);
			}, timeoutMs);
			socket.once(event, onReady);
			socket.once("error", onError);
		});
	}

	private attach(socket: NodeSocket): void {
		socket.setEncoding("utf8");
		this.dataHandler = (chunk: unknown): void => this.onData(String(chunk));
		this.errorHandler = (error: unknown): void => {
			this.failPending(
				new Error(
					describeNetworkError(
						error,
						this.config.host.trim(),
						this.config.port,
					),
				),
			);
		};
		this.closeHandler = (): void => {
			if (this.closed) return;
			this.closed = true;
			this.failPending(new Error("SMTP 连接在应答完成前被关闭"));
		};
		socket.on("data", this.dataHandler);
		socket.on("error", this.errorHandler);
		socket.on("close", this.closeHandler);
	}

	private detach(socket: NodeSocket): void {
		if (this.dataHandler && socket.removeListener) {
			socket.removeListener("data", this.dataHandler);
		}
		if (this.errorHandler && socket.removeListener) {
			socket.removeListener("error", this.errorHandler);
		}
		if (this.closeHandler && socket.removeListener) {
			socket.removeListener("close", this.closeHandler);
		}
		this.dataHandler = null;
		this.errorHandler = null;
		this.closeHandler = null;
	}

	private onData(chunk: string): void {
		this.buffer += chunk;
		if (!this.pending) return;
		const end = findReplyEnd(this.buffer);
		if (end <= 0) return;
		const text = this.buffer.slice(0, end);
		this.buffer = this.buffer.slice(end);
		const { resolve, timer } = this.pending;
		this.pending = null;
		if (timer) clearTimeout(timer);
		resolve(text);
	}

	private failPending(error: Error): void {
		const pending = this.pending;
		if (!pending) return;
		this.pending = null;
		if (pending.timer) clearTimeout(pending.timer);
		pending.reject(error);
	}

	async write(text: string): Promise<void> {
		const socket = this.socket;
		if (!socket || this.closed) throw new Error("SMTP 连接已关闭");
		socket.write(text);
	}

	async read(): Promise<string> {
		if (this.closed) throw new Error("SMTP 连接已关闭");
		const end = findReplyEnd(this.buffer);
		if (end > 0) {
			const text = this.buffer.slice(0, end);
			this.buffer = this.buffer.slice(end);
			return text;
		}
		const timeoutMs =
			this.config.timeoutMs > 0 ? this.config.timeoutMs : DEFAULT_TIMEOUT_MS;
		return new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending = null;
				reject(new Error(`等待服务器应答超时（${timeoutMs}ms）`));
			}, timeoutMs);
			this.pending = { resolve, reject, timer };
		});
	}

	/** STARTTLS：把已有明文连接升级成 TLS。 */
	async startTls(): Promise<void> {
		const socket = this.socket;
		if (!socket) throw new Error("SMTP 连接尚未建立");
		const tls = this.requireModule("tls") as TlsModule;
		const host = this.config.host.trim();
		const leftover = this.buffer;
		this.detach(socket);
		// 明文 socket 上的 data 监听必须摘掉，否则会把密文当应答喂进来。
		socket.removeAllListeners?.("data");
		const secured = tls.connect({
			socket,
			servername: host,
			rejectUnauthorized: true,
			minVersion: "TLSv1.2",
		});
		this.socket = secured;
		this.buffer = leftover;
		this.attach(secured);
		await this.waitFor(secured, "secureConnect", host, this.config.port);
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.failPending(new Error("SMTP 连接已关闭"));
		const socket = this.socket;
		this.socket = null;
		if (!socket) return;
		this.detach(socket);
		try {
			socket.end?.();
			socket.destroy();
		} catch {
			// 关闭失败没有补救价值。
		}
	}
}

/** 按设置建立传输层；失败时抛出可直接展示给用户的中文错误。 */
export function createSmtpTransport(config: SmtpConfig): Promise<SmtpTransport> {
	return NodeSmtpTransport.connect(config);
}
