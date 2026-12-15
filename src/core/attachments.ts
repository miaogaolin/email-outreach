/**
 * 附件：路径归一化、AI 选择结果解析、正文图片清理、候选清单构建。
 *
 * 语义约定（与发送时的呈现形式一一对应）：
 * - 邮件块 `- attachments:` 里的条目 → 作为**普通附件**发送（即使是图片）；
 * - 正文 `![[图片]]` / `![alt](path)` → **内嵌在正文该位置**。
 *
 * 纯函数：文件是否存在由调用方注入 `resolve` 回调，`src/core` 不碰 vault。
 */

import { isImagePath } from "./mime-types";

/** 单封邮件最多的附件数（普通附件 + 正文/签名内嵌图一起算）。 */
export const MAX_ATTACHMENTS = 10;
/** 单封邮件附件原始字节上限（MB）。base64 后会放大 ~33%。 */
export const MAX_ATTACHMENT_MB = 20;
/** 交给 AI 的候选清单最多列多少条，避免提示词膨胀。 */
export const CATALOG_LIMIT = 80;

/** 能被当作附件的扩展名（知识库里只认这些引用，避免把正文双链当附件）。 */
const FILE_EXT_RE =
	/\.(pdf|png|jpe?g|gif|webp|svg|bmp|tiff?|heic|zip|rar|7z|docx?|xlsx?|pptx?|csv|txt|dwg|step|stp|iges|igs)$/i;

const LIST_SPLIT_RE = /[,;，；\n]/;

/** 是不是可以作为附件的文件路径（排除 Markdown 笔记）。 */
export function isAttachmentFilePath(path: string): boolean {
	const cleaned = normalizeAttachmentPath(path).split("#")[0]?.trim() ?? "";
	if (!cleaned || /\.md$/i.test(cleaned)) return false;
	return FILE_EXT_RE.test(cleaned);
}

/**
 * 归一化一条附件路径：去掉 `[[ ]]` / `![[ ]]` / `![..](..)` 包装、`./`、反斜杠，
 * 压缩重复斜杠。返回空串表示这条不是有效路径。
 */
export function normalizeAttachmentPath(raw: string): string {
	let value = (raw ?? "").trim();
	if (!value) return "";
	const wiki = /^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(value);
	if (wiki) {
		value = wiki[1] ?? "";
	} else {
		const markdown = /^!?\[[^\]]*\]\(([^)\s]+)\)$/.exec(value);
		if (markdown) value = markdown[1] ?? "";
	}
	return value
		.replace(/^["']|["']$/g, "")
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/\/{2,}/g, "/")
		.replace(/\/+$/, "")
		.trim();
}

/** 路径 → 邮件块里的双链写法。 */
export function toAttachmentLinks(paths: string[]): string[] {
	return paths
		.map((path) => normalizeAttachmentPath(path))
		.filter((path) => path !== "")
		.map((path) => `[[${path}]]`);
}

/** 从邮件块 `- attachments:` 的值里解析出路径（支持手写双链）。 */
export function parseAttachmentLinks(value: string | null | undefined): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of (value ?? "").split(LIST_SPLIT_RE)) {
		const path = normalizeAttachmentPath(item);
		if (!path) continue;
		const key = path.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(path);
	}
	return out;
}

export function attachmentDisplayName(path: string): string {
	return path.split("/").pop() ?? path;
}

export interface ParsedAIAttachments {
	/** 已校验存在、归一化后的路径。 */
	paths: string[];
	warnings: string[];
}

/**
 * 解析 AI 返回的 `attachments`：容忍字符串数组 / 单个字符串 / `{path}` 对象。
 * 不存在或超过上限的条目丢弃并给出 warning（附件问题不阻断这封邮件）。
 */
export function parseAIAttachments(
	value: unknown,
	resolve?: (path: string) => string | null,
): ParsedAIAttachments {
	const rawList: string[] = [];
	if (typeof value === "string") {
		rawList.push(value);
	} else if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item === "string") {
				rawList.push(item);
				continue;
			}
			if (item && typeof item === "object") {
				const record = item as Record<string, unknown>;
				const candidate = record["path"] ?? record["file"] ?? record["name"];
				if (typeof candidate === "string") rawList.push(candidate);
			}
		}
	}

	const warnings: string[] = [];
	const seen = new Set<string>();
	const paths: string[] = [];
	for (const raw of rawList) {
		const normalized = normalizeAttachmentPath(raw);
		if (!normalized) continue;
		const key = normalized.toLowerCase();
		if (seen.has(key)) continue;
		if (resolve) {
			const resolved = resolve(normalized);
			if (!resolved) {
				warnings.push(`附件找不到，已跳过：${normalized}`);
				continue;
			}
			const path = normalizeAttachmentPath(resolved) || normalized;
			seen.add(key);
			paths.push(path);
		} else {
			seen.add(key);
			paths.push(normalized);
		}
		if (paths.length >= MAX_ATTACHMENTS) {
			warnings.push(`附件超过 ${MAX_ATTACHMENTS} 个，多余的已丢弃`);
			break;
		}
	}
	return { paths, warnings };
}

export interface BodyImageCleanup {
	body: string;
	/** 被移除的图片引用（解析不到的文件）。 */
	removed: string[];
}

const BODY_WIKI_IMAGE_RE = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const BODY_MD_IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

/**
 * 把正文里「解析不到的图片引用」删掉，避免一封图片写错就永远发不出去。
 * 非图片的嵌入（`![[某篇笔记]]`）保持原样，渲染时退化成文本。
 */
export function stripMissingBodyImages(
	body: string,
	resolve: (target: string) => string | null,
): BodyImageCleanup {
	const removed: string[] = [];
	const replace = (match: string, target: string): string => {
		const value = String(target).trim();
		if (!isImagePath(value)) return match;
		if (resolve(value)) return match;
		removed.push(value);
		return "";
	};
	let next = body
		.replace(BODY_WIKI_IMAGE_RE, (match, target: string) => replace(match, target))
		.replace(BODY_MD_IMAGE_RE, (match, target: string) => replace(match, target));
	if (removed.length > 0) {
		next = next
			.replace(/[ \t]+\n/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim();
	}
	return { body: next, removed };
}

/** 从知识库正文里提取像附件的 `[[…]]` 引用（指令文件里写路径也能被采纳）。 */
export function extractKnowledgeFileRefs(text: string): string[] {
	const out: string[] = [];
	for (const match of text.matchAll(/!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
		const target = (match[1] ?? "").trim();
		if (target && FILE_EXT_RE.test(target)) out.push(target);
	}
	return out;
}

/**
 * 合并候选来源并去重、排序、截断。
 * 目录扫描给公共资料，知识库引用给指令文件里点名的文件。
 */
export function buildAttachmentCatalog(input: {
	dirFiles?: string[];
	knowledgeFiles?: string[];
	limit?: number;
}): string[] {
	const limit = Math.max(1, input.limit ?? CATALOG_LIMIT);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of [...(input.dirFiles ?? []), ...(input.knowledgeFiles ?? [])]) {
		const path = normalizeAttachmentPath(raw);
		if (!path) continue;
		if (/\.md$/i.test(path)) continue;
		const key = path.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(path);
	}
	out.sort((a, b) => a.localeCompare(b, "en"));
	return out.slice(0, limit);
}


export interface AttachmentInputToken {
	/** 当前 token（逗号/分号/换行分隔）在输入框里的起止下标。 */
	start: number;
	end: number;
	/** 归一化后的查询字符串，用于模糊匹配。 */
	query: string;
}

function normalizeAttachmentQuery(raw: string): string {
	let value = raw.trim();
	value = value.replace(/^!?\[\[/, "");
	value = value.replace(/\]\]/g, "");
	value = value.split("|")[0] ?? "";
	return value.replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
}

/** 附件输入框光标所在的单个路径 token（支持逗号分隔多个附件）。 */
export function attachmentInputTokenAt(
	value: string,
	caret: number,
): AttachmentInputToken | null {
	const text = value ?? "";
	const pos = Math.max(0, Math.min(caret, text.length));
	let start = pos;
	while (start > 0 && !LIST_SPLIT_RE.test(text[start - 1] ?? "")) start--;
	while (start < pos && /\s/.test(text[start] ?? "")) start++;
	let end = pos;
	while (end < text.length && !LIST_SPLIT_RE.test(text[end] ?? "")) end++;
	const raw = text.slice(start, end).trim();
	if (!raw) return null;
	return { start, end, query: normalizeAttachmentQuery(raw) };
}

/** 选中候选后替换当前路径 token，写成 `[[path]]`，保留前面的其它附件。 */
export function replaceAttachmentInputToken(
	value: string,
	caret: number,
	path: string,
): { value: string; caret: number } {
	const text = value ?? "";
	const pos = Math.max(0, Math.min(caret, text.length));
	const token = attachmentInputTokenAt(text, pos);
	const normalized = normalizeAttachmentPath(path);
	const link = `[[${normalized}]]`;
	if (!token) {
		const prefix = text.slice(0, pos);
		const suffix = text.slice(pos);
		const separator =
			prefix.trim() && !/[,;，；\n]\s*$/.test(prefix) ? ", " : "";
		const next = `${prefix}${separator}${link}${suffix}`;
		return { value: next, caret: prefix.length + separator.length + link.length };
	}
	const next = text.slice(0, token.start) + link + text.slice(token.end);
	return { value: next, caret: token.start + link.length };
}
