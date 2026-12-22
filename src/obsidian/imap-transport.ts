/**
 * Node socket 版 IMAP 传输层（只在 Obsidian 桌面版可用）。
 *
 * 与 `smtp-transport.ts` 同款：`net`/`tls` 懒加载 + `typeof require !== "function"` 守卫，
 * 移动端给明确中文错误。协议本身在 `src/core/imap.ts`，这里只负责建连接、TLS 升级、
 * 按行 / 按字节切数据、以及把网络错误翻成人话。
 *
 * 连接用 `binary`（latin1）解码：IMAP 字面量 `{n}` 是字节数，1 字节 = 1 字符才能
 * 精确切分；退信解析只依赖 ASCII 字段，所以不做 utf-8 解码。
 */

import type { ImapConfig, ImapTransport } from "../core/imap";
import { describeNetworkError } from "./smtp-transport";

interface NodeSocket {
	write(data: string): boolean;
	end?(): void;
	destroy(): void;
	setEncoding(encoding: string): void;
	on(event: string, handler: (...args: unknown[]) => void): void;
	once(event: string, handler: (...args: unknown[]) => void): void;
	removeListener?(event: string, handler: (...args: unknown[]) => void): void;
	removeAllListeners?(event?: string): void;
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
			"IMAP 收件检查需要 Obsidian 桌面版：移动端没有原始网络 socket。",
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

export class NodeImapTransport implements ImapTransport {
	private socket: NodeSocket | null = null;
	private buffer = "";
	private closed = false;
	private waiters: Array<() => void> = [];
	private errorHandler: ((error: unknown) => void) | null = null;
	private closeHandler: (() => void) | null = null;
	private dataHandler: ((chunk: unknown) => void) | null = null;
	private lastError: Error | null = null;

	private constructor(private config: ImapConfig) {}

	static async connect(config: ImapConfig): Promise<NodeImapTransport> {
		const transport = new NodeImapTransport(config);
		await transport.openSocket();
		return transport;
	}

	private async openSocket(): Promise<void> {
		const host = this.config.host.trim();
		const port = this.config.port;
		if (!host) throw new Error("IMAP 主机地址为空");
		if (this.config.security === "tls") {
			const tls = requireModule("tls") as TlsModule;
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
		const net = requireModule("net") as NetModule;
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
			const timeoutMs = this.timeoutMs();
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
				onError(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
			}, timeoutMs);
			socket.once(event, onReady);
			socket.once("error", onError);
		});
	}

	private timeoutMs(): number {
		return this.config.timeoutMs > 0 ? this.config.timeoutMs : DEFAULT_TIMEOUT_MS;
	}

	private attach(socket: NodeSocket): void {
		// binary = 1 字节 1 字符，字面量按字节数切分才准。
		socket.setEncoding("binary");
		this.dataHandler = (chunk: unknown): void => {
			this.buffer += String(chunk);
			this.wake();
		};
		this.errorHandler = (error: unknown): void => {
			this.lastError = new Error(
				describeNetworkError(error, this.config.host.trim(), this.config.port),
			);
			this.wake();
		};
		this.closeHandler = (): void => {
			this.closed = true;
			this.lastError = this.lastError ?? new Error("IMAP 连接在应答完成前被关闭");
			this.wake();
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

	private wake(): void {
		const waiters = this.waiters;
		this.waiters = [];
		for (const waiter of waiters) waiter();
	}

	private waitForData(): Promise<void> {
		const timeoutMs = this.timeoutMs();
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				reject(new Error(`等待 IMAP 服务器应答超时（${timeoutMs}ms）`));
			}, timeoutMs);
			this.waiters.push(() => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			});
		});
	}

	async write(text: string): Promise<void> {
		const socket = this.socket;
		if (!socket || this.closed) throw new Error("IMAP 连接已关闭");
		socket.write(text);
	}

	/** 读一行（含行尾 CRLF）。 */
	async readLine(): Promise<string> {
		for (;;) {
			const end = this.buffer.indexOf("\r\n");
			if (end >= 0) {
				const line = this.buffer.slice(0, end + 2);
				this.buffer = this.buffer.slice(end + 2);
				return line;
			}
			if (this.closed) {
				throw this.lastError ?? new Error("IMAP 连接已关闭");
			}
			if (this.lastError) throw this.lastError;
			await this.waitForData();
		}
	}

	/** 读恰好 bytes 个字节（字面量正文）。 */
	async readLiteral(bytes: number): Promise<string> {
		const size = Math.max(0, bytes);
		for (;;) {
			if (this.buffer.length >= size) {
				const body = this.buffer.slice(0, size);
				this.buffer = this.buffer.slice(size);
				return body;
			}
			if (this.closed) {
				throw this.lastError ?? new Error("IMAP 连接已关闭");
			}
			if (this.lastError) throw this.lastError;
			await this.waitForData();
		}
	}

	/** STARTTLS：把已有明文连接升级成 TLS。 */
	async startTls(): Promise<void> {
		const socket = this.socket;
		if (!socket) throw new Error("IMAP 连接尚未建立");
		const tls = requireModule("tls") as TlsModule;
		const host = this.config.host.trim();
		const leftover = this.buffer;
		this.detach(socket);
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
		const socket = this.socket;
		this.socket = null;
		this.wake();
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
export function createImapTransport(config: ImapConfig): Promise<ImapTransport> {
	return NodeImapTransport.connect(config);
}
