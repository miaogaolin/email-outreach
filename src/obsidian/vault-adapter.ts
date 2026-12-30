import { App, TFile, TFolder, normalizePath } from "obsidian";
import { joinPath } from "../core/filenames";
import {
	captureMarkdownPositions,
	restoreMarkdownPositions,
} from "./scroll-preserve";

export interface FrontmatterRecord {
	[key: string]: unknown;
}

export class VaultAdapter {
	constructor(private app: App) {}

	getFile(path: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return file instanceof TFile ? file : null;
	}

	exists(path: string): boolean {
		return this.app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
	}

	isFolder(path: string): boolean {
		const item = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return item instanceof TFolder;
	}

	async read(path: string): Promise<string> {
		const file = this.getFile(path);
		if (!file) throw new Error(`文件不存在：${path}`);
		return this.app.vault.cachedRead(file);
	}

	async write(path: string, content: string): Promise<void> {
		const normalized = normalizePath(path);
		const existing = this.getFile(normalized);
		if (existing) {
			// 文件可能正开在阅读视图里：写入后 Obsidian 会重新加载它，
			// 位置被滚回开头时补回去，避免勾选提醒后页面跳回顶部。
			const positions = captureMarkdownPositions(this.app, normalized);
			await this.app.vault.modify(existing, content);
			restoreMarkdownPositions(positions);
			return;
		}
		const parent = normalized.split("/").slice(0, -1).join("/");
		if (parent) await this.ensureFolder(parent);
		await this.app.vault.create(normalized, content);
	}

	async ensureFolder(path: string): Promise<void> {
		const normalized = normalizePath(path).replace(/\/+$/, "");
		if (!normalized) return;
		if (this.isFolder(normalized)) return;
		const parts = normalized.split("/");
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (this.isFolder(current)) continue;
			if (this.exists(current)) {
				throw new Error(`路径已被文件占用：${current}`);
			}
			try {
				await this.app.vault.createFolder(current);
			} catch (error) {
				// A concurrent creation is fine; a real failure is not.
				if (!this.isFolder(current)) throw error;
			}
		}
	}

	listMarkdown(dir: string): TFile[] {
		const normalized = normalizePath(dir).replace(/\/+$/, "");
		if (!normalized) return [];
		const prefix = `${normalized}/`;
		return this.app.vault
			.getMarkdownFiles()
			.filter((file) => file.path.startsWith(prefix))
			.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
	}

	/** 目录下的全部文件（含非 Markdown），默认附件目录用。 */
	listFiles(dir: string): TFile[] {
		const normalized = normalizePath(dir).replace(/\/+$/, "");
		if (!normalized) return [];
		const prefix = `${normalized}/`;
		return this.app.vault
			.getFiles()
			.filter((file) => file.path.startsWith(prefix))
			.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
	}

	/** 读取二进制内容（附件/图片）。 */
	async readBinary(path: string): Promise<ArrayBuffer> {
		const file = this.getFile(path);
		if (!file) throw new Error(`文件不存在：${path}`);
		return this.app.vault.readBinary(file);
	}

	/**
	 * 写入二进制内容（收件箱附件 / 内嵌图落盘）。
	 * 已存在就覆盖；父目录不存在先建。Markdown 不走这里。
	 */
	async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
		const normalized = normalizePath(path);
		const existing = this.getFile(normalized);
		const buffer = bytes.buffer.slice(
			bytes.byteOffset,
			bytes.byteOffset + bytes.byteLength,
		) as ArrayBuffer;
		if (existing) {
			await this.app.vault.modifyBinary(existing, buffer);
			return;
		}
		const parent = normalized.split("/").slice(0, -1).join("/");
		if (parent) await this.ensureFolder(parent);
		await this.app.vault.createBinary(normalized, buffer);
	}

	/**
	 * 把一个可能不完整的链接（`文件名.png`、`附件/x.png`、`[[x]]`）解析成 vault 路径。
	 * 先按路径直取，再交给 Obsidian 的链接解析（与 wikilink 语义一致）。
	 */
	resolveLinkPath(target: string, sourcePath: string): string | null {
		const trimmed = target.trim();
		if (!trimmed) return null;
		try {
			const normalized = normalizePath(trimmed.replace(/\\/g, "/"));
			if (this.getFile(normalized)) return normalized;
		} catch {
			// 非法路径直接走链接解析。
		}
		const resolved = this.app.metadataCache.getFirstLinkpathDest(
			trimmed,
			sourcePath,
		);
		return resolved ? resolved.path : null;
	}

	/** 文件字节数；不存在返回 null。 */
	fileSize(path: string): number | null {
		const file = this.getFile(path);
		if (!file) return null;
		return typeof file.stat?.size === "number" ? file.stat.size : null;
	}

	getFrontmatter(path: string): FrontmatterRecord | null {
		const file = this.getFile(path);
		if (!file) return null;
		const cache = this.app.metadataCache.getFileCache(file);
		if (!cache?.frontmatter) return null;
		const result: FrontmatterRecord = {};
		for (const [key, value] of Object.entries(cache.frontmatter)) {
			if (key === "position") continue;
			result[key] = value;
		}
		return result;
	}

	async updateFrontmatter(
		path: string,
		mutate: (frontmatter: FrontmatterRecord) => void,
	): Promise<void> {
		const file = this.getFile(path);
		if (!file) throw new Error(`文件不存在：${path}`);
		const positions = captureMarkdownPositions(this.app, file.path);
		await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
			const record = frontmatter as FrontmatterRecord;
			delete record.position;
			mutate(record);
		});
		restoreMarkdownPositions(positions);
	}

	async rename(oldPath: string, newPath: string): Promise<void> {
		const file = this.getFile(oldPath);
		if (!file) throw new Error(`文件不存在：${oldPath}`);
		await this.app.fileManager.renameFile(file, normalizePath(newPath));
	}

	async openFile(path: string): Promise<void> {
		const file = this.getFile(path);
		if (!file) throw new Error(`文件不存在：${path}`);
		await this.app.workspace.getLeaf(false).openFile(file);
	}

	async writeStateFile(relativePath: string, content: string): Promise<string> {
		const path = normalizePath(relativePath);
		const adapter = this.app.vault.adapter;
		const dir = path.split("/").slice(0, -1).join("/");
		if (dir) {
			try {
				await adapter.mkdir(dir);
			} catch {
				// already exists
			}
		}
		await adapter.write(path, content);
		return path;
	}

	async readStateFile(relativePath: string): Promise<string | null> {
		const path = normalizePath(relativePath);
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(path))) return null;
		return adapter.read(path);
	}

	/** 追加一段文本；文件不存在时创建。用于逐条写入 AI 请求日志。 */
	async appendStateFile(relativePath: string, content: string): Promise<string> {
		const path = normalizePath(relativePath);
		const adapter = this.app.vault.adapter;
		const dir = path.split("/").slice(0, -1).join("/");
		if (dir) {
			try {
				await adapter.mkdir(dir);
			} catch {
				// already exists
			}
		}
		if (await adapter.exists(path)) {
			await adapter.append(path, content);
		} else {
			await adapter.write(path, content);
		}
		return path;
	}

	async deleteStateFile(relativePath: string): Promise<void> {
		const path = normalizePath(relativePath);
		const adapter = this.app.vault.adapter;
		if (await adapter.exists(path)) await adapter.remove(path);
	}

	async writeStateJson(dir: string, fileName: string, data: unknown): Promise<string> {
		return this.writeStateFile(
			joinPath(dir, ".state", fileName),
			JSON.stringify(data, null, 2),
		);
	}
}
