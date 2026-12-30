/**
 * 收件箱邮件 → 笔记里可以插入的块。
 *
 * 纯 TS（不 import "obsidian"，不用 Node 的 Buffer）：
 * - `parseHeaderSummary`：只解信头（列表用，不下载正文）；
 * - `parseInboxMessage`：把整封邮件解成「主题 / 发件人 / 正文 / 附件 / 内嵌图」，
 *   正文去掉签名与引用历史，HTML 正文转 Markdown，`cid:` 内嵌图换成 `![[attachments/…]]`；
 * - `stripSignatureAndQuotes`：签名与引用历史的裁剪规则（可单测）；
 * - `renderInboxInsertBlock`：最终插入到光标处的 Markdown 文本。
 *
 * 附件与内嵌图都只在这里产出「路径 + 字节」，落盘由 `src/obsidian` 层做。
 */

import { sanitizeFileName } from "./filenames";
import { htmlToMarkdown } from "./html-to-markdown";
import {
	decodeBytesWithCharset,
	decodeEncodedWords,
	decodeTransferEncoding,
	latin1Bytes,
	parseHeaders,
	splitHeaderBody,
} from "./mime-text";

/** 单封邮件最多带走多少个文件（附件 + 内嵌图一起算）。 */
export const MAX_INBOX_ATTACHMENTS = 10;
/** 单个文件原始字节上限（MB）。 */
export const MAX_INBOX_ATTACHMENT_MB = 20;

/** 默认落盘目录（vault 约定）。 */
export const DEFAULT_INBOX_ATTACHMENTS_DIR = "attachments";

export interface InboxFile {
	/** vault 路径（`attachments/<文件名>`）。 */
	path: string;
	fileName: string;
	contentType: string;
	bytes: Uint8Array;
	/** 是 `cid:` 内嵌图（不是普通附件）。 */
	inline: boolean;
}

export interface InboxHeaderSummary {
	subject: string;
	fromName: string;
	fromEmail: string;
	to: string;
	/** Date 头的毫秒时间；解析不了给 0。 */
	dateMs: number;
}

export interface ParsedInboxMessage extends InboxHeaderSummary {
	/** 去掉签名与引用历史后的正文（Markdown 文本，内嵌图已写成 `![[…]]`）。 */
	body: string;
	bodySource: "plain" | "html";
	/** 正文里已经嵌出来的内嵌图（不进 `- 附件：` 行）。 */
	embeddedPaths: string[];
	/** `- 附件：` 行里的路径（普通附件 + 正文没用到的内嵌图）。 */
	attachmentPaths: string[];
	/** 所有可落盘的文件（含正文里嵌出的内嵌图）。 */
	files: InboxFile[];
	warnings: string[];
	removedSignature: boolean;
	removedQuote: boolean;
}

// --------------------------------------------------------------- 信头解码

function headerValue(headers: Map<string, string>, key: string): string {
	const raw = headers.get(key) ?? "";
	if (!raw) return "";
	// 有些中文邮件直接把 GBK 字节写进信头（不用 RFC2047），先按字节解一次。
	const bytesDecoded = /[\u0080-\u00ff]/.test(raw)
		? decodeBytesWithCharset(latin1Bytes(raw))
		: raw;
	return decodeEncodedWords(bytesDecoded).replace(/\s+/g, " ").trim();
}

/** `张三 <a@b.com>` / `=?utf-8?B?…?= <a@b.com>` / 裸地址 → 名字 + 邮箱。 */
export function parseAddress(value: string): { name: string; email: string } {
	const text = (value ?? "").trim();
	if (!text) return { name: "", email: "" };
	const angle = /^(.*)<([^<>]+)>\s*$/.exec(text);
	if (angle) {
		const name = (angle[1] ?? "")
			.trim()
			.replace(/^["']|["']$/g, "")
			.trim();
		return { name, email: (angle[2] ?? "").trim().toLowerCase() };
	}
	const emailMatch = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(
		text,
	);
	if (emailMatch) return { name: "", email: emailMatch[0].toLowerCase() };
	return { name: text, email: "" };
}

function parseMailDate(value: string): number {
	const text = (value ?? "").replace(/\s+/g, " ").trim();
	if (!text) return 0;
	const parsed = Date.parse(text);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** 列邮件用的信头摘要。 */
export function parseHeaderSummary(rawHeader: string): InboxHeaderSummary {
	const { headerBlock } = splitHeaderBody(rawHeader ?? "");
	const headers = parseHeaders(headerBlock);
	const from = parseAddress(headerValue(headers, "from"));
	return {
		subject: headerValue(headers, "subject"),
		fromName: from.name,
		fromEmail: from.email,
		to: headerValue(headers, "to"),
		dateMs: parseMailDate(headers.get("date") ?? ""),
	};
}

// --------------------------------------------------------------- 信头参数

interface HeaderValue {
	value: string;
	params: Map<string, string>;
}

/** `text/plain; charset=utf-8` / `attachment; filename="a b.pdf"` → 主值 + 参数表。 */
function parseHeaderValue(value: string): HeaderValue {
	const raw = value ?? "";
	const semi = raw.indexOf(";");
	const main = (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
	const params = new Map<string, string>();
	const rest = semi >= 0 ? raw.slice(semi + 1) : "";
	let i = 0;
	while (i < rest.length) {
		while (i < rest.length && /[\s;]/.test(rest[i] ?? "")) i++;
		const eq = rest.indexOf("=", i);
		if (eq < 0) break;
		const key = rest.slice(i, eq).trim().toLowerCase();
		i = eq + 1;
		while (i < rest.length && /\s/.test(rest[i] ?? "")) i++;
		let paramValue = "";
		if (rest[i] === '"') {
			let j = i + 1;
			while (j < rest.length && rest[j] !== '"') {
				if (rest[j] === "\\" && j + 1 < rest.length) j++;
				paramValue += rest[j] ?? "";
				j++;
			}
			i = j + 1;
		} else {
			let j = i;
			while (j < rest.length && rest[j] !== ";") j++;
			paramValue = rest.slice(i, j).trim();
			i = j;
		}
		if (key) params.set(key, paramValue);
	}
	return { value: main, params };
}

/** RFC 2231（`UTF-8''%E4%B8%AD.pdf`）或 RFC 2047（`=?utf-8?B?…?=`）文件名。 */
function decodeParam(value: string): string {
	const raw = (value ?? "").trim();
	if (!raw) return "";
	const rfc2231 = /^([^']*)'([^']*)'(.*)$/.exec(raw);
	if (rfc2231) {
		const encoded = rfc2231[3] ?? "";
		const bytes: number[] = [];
		for (let i = 0; i < encoded.length; i++) {
			const char = encoded[i] ?? "";
			if (char === "%" && i + 2 < encoded.length) {
				const hex = encoded.slice(i + 1, i + 3);
				if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
					bytes.push(Number.parseInt(hex, 16));
					i += 2;
					continue;
				}
			}
			bytes.push(char.charCodeAt(0) & 0xff);
		}
		const charset = (rfc2231[1] ?? "").split("*")[0]?.trim() || undefined;
		return decodeBytesWithCharset(new Uint8Array(bytes), charset).trim();
	}
	const decoded = /[\u0080-\u00ff]/.test(raw)
		? decodeBytesWithCharset(latin1Bytes(raw))
		: raw;
	return decodeEncodedWords(decoded).trim();
}

// --------------------------------------------------------------- MIME 树

interface LeafPart {
	contentType: string;
	charset?: string;
	disposition: string;
	fileName: string;
	contentId: string;
	encoding: string;
	body: string;
}

/** 按 boundary 切 multipart，保留每段原始内容（去掉边界行自带的换行）。 */
function splitMultipartRaw(body: string, boundary: string): string[] {
	const marker = `--${boundary}`;
	const out: string[] = [];
	const text = body ?? "";
	const len = text.length;
	let start = -1;
	let pos = 0;
	for (;;) {
		const nl = text.indexOf("\n", pos);
		const lineEnd = nl === -1 ? len : nl;
		const line = text.slice(pos, lineEnd).replace(/\r$/, "").replace(/[ \t]+$/, "");
		const closing = line === `${marker}--`;
		if (line === marker || closing) {
			if (start >= 0) out.push(text.slice(start, pos).replace(/\r?\n$/, ""));
			if (closing) {
				// 结束边界：最后一段已经收下，不能再把剩余内容当第四段。
				start = -1;
				break;
			}
			start = nl === -1 ? len : nl + 1;
		}
		if (nl === -1) break;
		pos = nl + 1;
	}
	if (start >= 0 && start < len) out.push(text.slice(start));
	return out;
}

function collectLeafParts(raw: string, out: LeafPart[], depth: number): void {
	if (depth > 6) return;
	const { headerBlock, body } = splitHeaderBody(raw ?? "");
	const headers = parseHeaders(headerBlock);
	const contentType = parseHeaderValue(headers.get("content-type") ?? "");
	const type = contentType.value || "text/plain";
	const boundary = contentType.params.get("boundary") ?? "";
	if (type.startsWith("multipart/") && boundary) {
		for (const chunk of splitMultipartRaw(body, boundary)) {
			collectLeafParts(chunk, out, depth + 1);
		}
		return;
	}
	const disposition = parseHeaderValue(headers.get("content-disposition") ?? "");
	const fileNameRaw =
		disposition.params.get("filename*") ??
		disposition.params.get("filename") ??
		contentType.params.get("name*") ??
		contentType.params.get("name") ??
		"";
	const contentId = (headers.get("content-id") ?? "")
		.trim()
		.replace(/^<|>$/g, "")
		.trim()
		.toLowerCase();
	out.push({
		contentType: type,
		charset: contentType.params.get("charset"),
		disposition: disposition.value,
		fileName: decodeParam(fileNameRaw),
		contentId,
		encoding: (headers.get("content-transfer-encoding") ?? "").trim(),
		body,
	});
}

// --------------------------------------------------------------- 附件命名

const EXT_BY_TYPE: Record<string, string> = {
	"application/pdf": "pdf",
	"application/zip": "zip",
	"application/x-rar-compressed": "rar",
	"application/vnd.rar": "rar",
	"application/msword": "doc",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
	"application/vnd.ms-excel": "xls",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
	"application/vnd.ms-powerpoint": "ppt",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/bmp": "bmp",
	"image/svg+xml": "svg",
	"image/heic": "heic",
	"image/tiff": "tiff",
	"text/plain": "txt",
	"text/csv": "csv",
	"message/rfc822": "eml",
};

function extensionForType(contentType: string): string {
	return EXT_BY_TYPE[(contentType ?? "").toLowerCase()] ?? "bin";
}

function hasExtension(name: string): boolean {
	return /\.[A-Za-z0-9]{1,8}$/.test(name);
}

function uniqueFileName(name: string, used: Set<string>): string {
	const key = name.toLowerCase();
	if (!used.has(key)) {
		used.add(key);
		return name;
	}
	const dot = name.lastIndexOf(".");
	const base = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let n = 2; n < 1000; n++) {
		const candidate = `${base}-${n}${ext}`;
		if (!used.has(candidate.toLowerCase())) {
			used.add(candidate.toLowerCase());
			return candidate;
		}
	}
	const fallback = `${base}-${Date.now()}${ext}`;
	used.add(fallback.toLowerCase());
	return fallback;
}

// --------------------------------------------------------------- 去签名 / 去引用

/** 引用历史的开头（中英文常见写法）。 */
const QUOTE_LINE_RES: RegExp[] = [
	/^-{2,}\s*(?:原始邮件|原邮件|Original Message|Original message|Forwarded message|转发的邮件|转发邮件)\s*-*$/,
	/^在[\s\S]{1,300}(?:写道|寫道|写於)[:：]\s*$/,
	/^On\s.{1,300}\swrote:\s*$/i,
	/^_{5,}\s*$/,
];

/** 签名尾巴的开头（RFC 3676 分隔符 + 常见手机/客户端尾注）。 */
const SIGNATURE_LINE_RES: RegExp[] = [
	/^--\s*$/,
	/^(?:发自我的|来自我的|发自)\s*(?:iPhone|iPad|iPod|Android|华为|荣耀|小米|红米|Galaxy|三星|OPPO|vivo|手机|智能手机)/i,
	/^Sent from my .{1,40}$/i,
	/^Get Outlook for (?:iOS|Android)$/i,
	/^Sent from (?:Outlook|Mail for Windows)/i,
];

/** 联系方式行（签名里几乎一定有）：邮箱 / 电话 / 网址 / 地址等开头，或 Outlook 的 mailto/tel 写法。 */
const CONTACT_LINE_RE =
	/^(?:e-?mail|correo(?:\s+electr[oó]nico)?|mail|tel[eé]?f?o?no?|tel\.?|t\.?f\.?n?\.?|phone|mobile|cell|cel|m[oó]vil|whatsapp|web|website|sitio|www|http|fax|direcci[oó]n|address|邮箱|电子邮件|电话|手机|网址)\s*[:：.\-]?\s*\S/i;
const BARE_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const BARE_EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function looksLikeContactLine(line: string): boolean {
	const text = (line ?? "").trim();
	if (!text) return false;
	if (CONTACT_LINE_RE.test(text)) return true;
	if (/\b(?:mailto|tel):/i.test(text)) return true;
	if (BARE_URL_RE.test(text) || BARE_EMAIL_RE.test(text)) return true;
	return false;
}

/** 签名里的姓名 / 公司 / 职位行：短、无句末标点、不是链接。 */
function looksLikeSignatureText(line: string): boolean {
	const text = (line ?? "").trim();
	if (!text) return false;
	if (/^[\uFFFC\u200b\s\-–—]+$/.test(text)) return true;
	if (text.length > 80) return false;
	if (/[.!?。！？,，;；]$/.test(text)) return false;
	if (/[<>@]/.test(text)) return false;
	return true;
}

/**
 * 结尾那一坨签名块（姓名 / 公司 / Email / Tel / Web）的起始行；没有返回 -1。
 * 只在「最后 8 行里出现联系方式行」时才动手，并且从联系方式行往上收短行，
 * 碰到像正文的行（长句、句末标点）就停，不会把正文吃掉。
 */
function trailingSignatureBlockStart(lines: string[]): number {
	let end = lines.length - 1;
	while (end >= 0 && (lines[end] ?? "").trim() === "") end--;
	if (end < 0) return -1;
	let contactIndex = -1;
	const floor = Math.max(0, end - 7);
	for (let i = end; i >= floor; i--) {
		if (looksLikeContactLine(lines[i] ?? "")) {
			contactIndex = i;
			break;
		}
	}
	if (contactIndex < 0) return -1;
	let start = contactIndex;
	let steps = 0;
	for (let i = contactIndex - 1; i >= 0 && steps < 8; i--) {
		const line = (lines[i] ?? "").trim();
		if (line === "") break;
		// 联系方式行（Tel / Web / 地址……）和短文本行（姓名 / 公司 / 职位）都算签名块。
		if (!looksLikeContactLine(line) && !looksLikeSignatureText(line)) break;
		start = i;
		steps += 1;
	}
	return start;
}

export interface StripSignatureOptions {
	/** 我方签名纯文本（`emailSignatureHtml` 经 `htmlToPlainText`）；空则不做兜底。 */
	ownSignatureText?: string;
}

export interface StrippedText {
	text: string;
	removedSignature: boolean;
	removedQuote: boolean;
	warning?: string;
}

/** 结尾整段 `>` 引用块的第一行下标；没有返回 -1。 */
function trailingQuoteStart(lines: string[]): number {
	let i = lines.length - 1;
	while (i >= 0 && (lines[i] ?? "").trim() === "") i--;
	if (i < 0) return -1;
	if (!(lines[i] ?? "").trim().startsWith(">")) return -1;
	let start = i;
	while (i >= 0) {
		const line = (lines[i] ?? "").trim();
		if (line.startsWith(">")) {
			start = i;
			i--;
			continue;
		}
		if (line === "") {
			i--;
			continue;
		}
		break;
	}
	return start;
}

/**
 * 去掉引用历史（我方上一封带签名原文也在里面）与发件人签名尾巴。
 * 顺序：引用 → 签名 → 我方签名兜底；裁完为空就退回原文，绝不把正文裁没。
 */
export function stripSignatureAndQuotes(
	input: string,
	options: StripSignatureOptions = {},
): StrippedText {
	const original = (input ?? "").replace(/\r\n?/g, "\n");
	const trimmedOriginal = original.trim();
	if (!trimmedOriginal) {
		return { text: "", removedSignature: false, removedQuote: false };
	}
	const lines = original.split("\n");

	let quoteCut = -1;
	for (let i = 0; i < lines.length; i++) {
		const line = (lines[i] ?? "").trim();
		if (!line) continue;
		if (QUOTE_LINE_RES.some((re) => re.test(line))) {
			quoteCut = i;
			break;
		}
	}
	const gtStart = trailingQuoteStart(lines);
	if (gtStart >= 0 && (quoteCut < 0 || gtStart < quoteCut)) quoteCut = gtStart;

	let kept = quoteCut >= 0 ? lines.slice(0, quoteCut) : lines.slice();
	const removedQuote = quoteCut >= 0;

	let sigCut = -1;
	for (let i = 0; i < kept.length; i++) {
		const line = (kept[i] ?? "").trim();
		if (!line) continue;
		if (SIGNATURE_LINE_RES.some((re) => re.test(line))) {
			sigCut = i;
			break;
		}
	}
	const blockStart = trailingSignatureBlockStart(kept);
	if (blockStart >= 0 && (sigCut < 0 || blockStart < sigCut)) {
		sigCut = blockStart;
	}
	let removedSignature = false;
	if (sigCut >= 0) {
		kept = kept.slice(0, sigCut);
		removedSignature = true;
	}

	const ownLines = (options.ownSignatureText ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	if (ownLines.length > 0) {
		const tail = kept.map((line) => line.trim()).filter(Boolean);
		if (tail.length >= ownLines.length) {
			const start = tail.length - ownLines.length;
			const matches = ownLines.every(
				(line, index) => tail[start + index] === line,
			);
			if (matches) {
				kept = tail.slice(0, start);
				removedSignature = true;
			}
		}
	}

	// 签名块里常见的占位图（U+FFFC）、零宽字符留在结尾也没意义，顺手清掉。
	while (
		kept.length > 0 &&
		/^[\uFFFC\u200b\u200c\u200d\s]*$/.test(kept[kept.length - 1] ?? "")
	) {
		kept.pop();
	}
	const text = kept
		.join("\n")
		.replace(/[ \t]+$/gm, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (!text) {
		return {
			text: trimmedOriginal,
			removedSignature: false,
			removedQuote: false,
			warning: "去掉签名与引用后正文为空，已保留原文",
		};
	}
	return { text, removedSignature, removedQuote };
}

// --------------------------------------------------------------- 整封解析

export interface ParseInboxMessageOptions {
	ownSignatureText?: string;
	/** 附件落盘目录，默认 `attachments`。 */
	attachmentsDir?: string;
}

/**
 * 整封原始邮件 → 可插入内容。
 * 正文优先 `text/plain`（空/缺失才用 HTML 转 Markdown）；
 * 附件与 `cid:` 内嵌图都解成字节，文件名清洗去重后给 `attachments/<文件名>` 路径。
 */
export function parseInboxMessage(
	raw: string,
	options: ParseInboxMessageOptions = {},
): ParsedInboxMessage {
	const warnings: string[] = [];
	const summary = parseHeaderSummary(raw);
	const dir =
		(options.attachmentsDir ?? DEFAULT_INBOX_ATTACHMENTS_DIR)
			.trim()
			.replace(/^\/+|\/+$/g, "") || DEFAULT_INBOX_ATTACHMENTS_DIR;
	const maxBytes = MAX_INBOX_ATTACHMENT_MB * 1024 * 1024;

	const leaves: LeafPart[] = [];
	collectLeafParts(raw ?? "", leaves, 0);

	const textParts: Array<{ kind: "plain" | "html"; text: string }> = [];
	const files: InboxFile[] = [];
	const byCid = new Map<string, InboxFile>();
	const usedNames = new Set<string>();
	let fileSeq = 0;

	for (const leaf of leaves) {
		const isImage = leaf.contentType.startsWith("image/");
		const hasFileName = leaf.fileName !== "";
		const isAttachment =
			hasFileName ||
			leaf.disposition === "attachment" ||
			leaf.contentType === "message/rfc822";
		const isInlineImage =
			isImage && (leaf.contentId !== "" || leaf.disposition === "inline");
		if (!isAttachment && !isInlineImage) {
			if (
				leaf.contentType === "text/plain" ||
				leaf.contentType === "text/html"
			) {
				const bytes = decodeTransferEncoding(leaf.body, leaf.encoding);
				textParts.push({
					kind: leaf.contentType === "text/html" ? "html" : "plain",
					text: decodeBytesWithCharset(bytes, leaf.charset),
				});
			}
			continue;
		}
		if (files.length >= MAX_INBOX_ATTACHMENTS) {
			warnings.push(
				`附件与内嵌图超过 ${MAX_INBOX_ATTACHMENTS} 个，多余的已跳过`,
			);
			break;
		}
		const bytes = decodeTransferEncoding(leaf.body, leaf.encoding);
		const label = leaf.fileName || (isInlineImage ? "图片" : "附件");
		if (bytes.length > maxBytes) {
			warnings.push(
				`「${label}」超过 ${MAX_INBOX_ATTACHMENT_MB}MB，已跳过`,
			);
			continue;
		}
		const fallbackBase = isInlineImage
			? `图片-${fileSeq + 1}`
			: `附件-${fileSeq + 1}`;
		fileSeq += 1;
		let fileName = sanitizeFileName(leaf.fileName || fallbackBase);
		if (!hasExtension(fileName)) {
			fileName = `${fileName}.${extensionForType(leaf.contentType)}`;
		}
		fileName = uniqueFileName(fileName, usedNames);
		const file: InboxFile = {
			path: `${dir}/${fileName}`,
			fileName,
			contentType: leaf.contentType,
			bytes,
			inline: isInlineImage,
		};
		files.push(file);
		if (leaf.contentId) byCid.set(leaf.contentId, file);
	}

	const embedded = new Set<string>();
	const plain = textParts.find(
		(part) => part.kind === "plain" && part.text.trim() !== "",
	);
	const htmlPart = textParts.find(
		(part) => part.kind === "html" && part.text.trim() !== "",
	);
	let body = "";
	let bodySource: "plain" | "html" = "plain";
	if (plain) {
		body = plain.text.replace(/\r\n?/g, "\n");
	} else if (htmlPart) {
		bodySource = "html";
		body = htmlToMarkdown(htmlPart.text, {
			resolveCid: (cid) => {
				const file = byCid.get(cid.trim().toLowerCase());
				if (!file) return null;
				embedded.add(file.path);
				return file.path;
			},
			onWarning: (message) => warnings.push(message),
		});
	}

	const stripped = stripSignatureAndQuotes(body, {
		ownSignatureText: options.ownSignatureText,
	});
	if (stripped.warning) warnings.push(stripped.warning);

	const embeddedPaths = files
		.filter((file) => embedded.has(file.path))
		.map((file) => file.path);
	const attachmentPaths = files
		.filter((file) => !embedded.has(file.path))
		.map((file) => file.path);

	return {
		...summary,
		body: stripped.text,
		bodySource,
		embeddedPaths,
		attachmentPaths,
		files,
		warnings,
		removedSignature: stripped.removedSignature,
		removedQuote: stripped.removedQuote,
	};
}

// --------------------------------------------------------------- 插入文本

/** 邮件时间 → 客户当地 `YYYY-MM-DD HH:mm`；拿不到时区就按北京时间。 */
export function formatInboxTime(
	dateMs: number,
	timezone?: string | null,
): string {
	const date = new Date(dateMs > 0 ? dateMs : Date.now());
	const zones = [(timezone ?? "").trim(), "Asia/Shanghai"].filter(
		(zone) => zone !== "",
	);
	for (const zone of zones) {
		try {
			const parts = new Intl.DateTimeFormat("en-CA", {
				timeZone: zone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23",
			}).formatToParts(date);
			const pick = (type: string): string =>
				parts.find((part) => part.type === type)?.value ?? "";
			const year = pick("year");
			const month = pick("month");
			const day = pick("day");
			const hour = pick("hour");
			const minute = pick("minute");
			if (!year || !month || !day) continue;
			const hh = hour === "24" ? "00" : hour;
			return `${year}-${month}-${day} ${hh}:${minute}`;
		} catch {
			// 时区名非法：换下一个。
		}
	}
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface InboxInsertBlockInput {
	subject: string;
	fromName?: string;
	fromEmail: string;
	timeText: string;
	body: string;
	attachmentPaths?: string[];
}

/**
 * 生成插入到光标处的 Markdown 块：只有元数据行 + 正文，**不写标题**；
 * `- 附件：` 行没有附件时不写。
 */
export function renderInboxInsertBlock(input: InboxInsertBlockInput): string {
	const subject =
		(input.subject ?? "").replace(/\s+/g, " ").trim() || "（无主题）";
	const timeText = (input.timeText ?? "").trim();
	const fromName = (input.fromName ?? "").replace(/\s+/g, " ").trim();
	const fromEmail = (input.fromEmail ?? "").trim();
	const fromText =
		fromName && fromEmail
			? `${fromName} <${fromEmail}>`
			: fromEmail || fromName;
	const lines: string[] = [];
	if (fromText) lines.push(`- 发件人：${fromText}`);
	lines.push(`- 时间：${timeText}`.trim());
	lines.push(`- 主题：${subject}`);
	const paths = (input.attachmentPaths ?? [])
		.map((path) => path.trim())
		.filter((path) => path !== "");
	if (paths.length > 0) {
		lines.push(`- 附件：${paths.map((path) => `[[${path}]]`).join(", ")}`);
	}
	const bodyText = (input.body ?? "")
		.replace(/\r\n?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	const head = lines.join("\n");
	return bodyText ? `${head}\n\n${bodyText}` : head;
}

/** 光标处插入时的前后空行：行中间插入就前后各留一个空行，空行/文首直接接上。 */
export function padInsertBlock(block: string, cursorLineText: string): string {
	const text = `${block.trim()}\n`;
	if ((cursorLineText ?? "").trim() !== "") return `\n\n${text}\n`;
	return `\n${text}`;
}
