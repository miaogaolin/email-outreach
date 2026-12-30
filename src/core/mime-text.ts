/**
 * 极简 MIME 文本解码（只服务于退信识别，不是通用解析器）。
 *
 * 退信正文在真实邮箱里经常是 `base64` / `quoted-printable` 编码、`gb2312/gbk`
 * 字符集，甚至只有 HTML 部分；只按原始文本扫描会什么都抓不到。这里只做三件事：
 * - 按 `Content-Type` 拆出 `text/*` 部分（支持嵌套 multipart）；
 * - 按 `Content-Transfer-Encoding` 解 base64 / quoted-printable；
 * - 按 `charset` 解码字节（优先 `TextDecoder`，不可用时回落 UTF-8），
 *   并支持 header 里的 RFC2047 encoded-word（`=?gbk?B?…?=`）。
 *
 * 纯 TS，不 import "obsidian"，也不依赖 Node 的 Buffer。
 */

import { base64Decode, utf8Decode } from "./base64";

export function latin1Bytes(text: string): Uint8Array {
	const bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) {
		bytes[i] = text.charCodeAt(i) & 0xff;
	}
	return bytes;
}

function normalizeCharset(value: string | undefined): string {
	const label = (value ?? "")
		.trim()
		.toLowerCase()
		.replace(/^["']|["']$/g, "");
	if (!label) return "utf-8";
	if (label === "utf8") return "utf-8";
	if (label === "gb2312" || label === "gbk" || label === "x-gbk") {
		return "gbk";
	}
	return label;
}

function tryDecode(
	bytes: Uint8Array,
	label: string,
	fatal = false,
): string | null {
	try {
		if (typeof TextDecoder === "undefined") return null;
		return new TextDecoder(label, { fatal }).decode(bytes);
	} catch {
		return null;
	}
}

/**
 * 字节 + charset → 字符串；不抛错。
 * - 声明了 charset 就按声明的解；不认识的字符集回落 UTF-8。
 * - 没声明 charset 时先严格解 UTF-8，不合法多半是没声明的 GBK/GB18030。
 */
export function decodeBytesWithCharset(
	bytes: Uint8Array,
	charset?: string,
): string {
	const declared = (charset ?? "")
		.trim()
		.toLowerCase()
		.replace(/^["']|["']$/g, "");
	if (!declared || declared === "utf-8" || declared === "utf8") {
		const strict = tryDecode(bytes, "utf-8", true);
		if (strict !== null) return strict;
		if (!declared) {
			const gb = tryDecode(bytes, "gb18030");
			if (gb !== null) return gb;
		}
		return utf8Decode(bytes);
	}
	const decoded = tryDecode(bytes, normalizeCharset(declared));
	if (decoded !== null) return decoded;
	const strictUtf8 = tryDecode(bytes, "utf-8", true);
	if (strictUtf8 !== null) return strictUtf8;
	const gb = tryDecode(bytes, "gb18030");
	if (gb !== null) return gb;
	return utf8Decode(bytes);
}

/** quoted-printable → 字节；处理 `=HH` 与软换行 `=` + 换行。 */
export function decodeQuotedPrintableToBytes(text: string): Uint8Array {
	const cleaned = (text ?? "").replace(/=[ \t]*\r?\n/g, "");
	const bytes: number[] = [];
	for (let i = 0; i < cleaned.length; i++) {
		const char = cleaned[i]!;
		if (char === "=" && i + 2 < cleaned.length) {
			const hex = cleaned.slice(i + 1, i + 3);
			if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
				bytes.push(Number.parseInt(hex, 16));
				i += 2;
				continue;
			}
		}
		bytes.push(char.charCodeAt(0) & 0xff);
	}
	return new Uint8Array(bytes);
}

/** 解 header 里的 RFC2047 encoded-word（`=?charset?B/Q?data?=`）。 */
export function decodeEncodedWords(value: string): string {
	const text = value ?? "";
	if (!text.includes("=?")) return text;
	return text
		.replace(
			/=\?([^?]+)\?([bBqQ])\?([\s\S]*?)\?=/g,
			(_match, charset: string, encoding: string, data: string) => {
				try {
					const bytes =
						encoding.toLowerCase() === "b"
							? base64Decode(data)
							: decodeQuotedPrintableToBytes(data.replace(/_/g, " "));
					return decodeBytesWithCharset(bytes, charset);
				} catch {
					return _match;
				}
			},
		)
		// 相邻 encoded-word 之间的折行/空白按 RFC 2047 应忽略。
		.replace(/(\?=)\s+(=\?)/g, "$1$2");
}

/** 去 HTML 标签、解常见实体，保留换行（退信正文里常见整封 HTML）。 */
export function stripHtmlTags(html: string): string {
	return (html ?? "")
		.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#(\d+);/g, (_m, code: string) =>
			String.fromCodePoint(Number.parseInt(code, 10) || 32),
		)
		.replace(/&#x([0-9a-f]+);/gi, (_m, code: string) =>
			String.fromCodePoint(Number.parseInt(code, 16) || 32),
		)
		.replace(/&amp;/gi, "&");
}

export function splitHeaderBody(raw: string): {
	headerBlock: string;
	body: string;
} {
	const text = raw ?? "";
	const match = /\r?\n\r?\n/.exec(text);
	if (!match || match.index === undefined) {
		// 没有空行：第一行像 header 就全当 header，否则整段当正文。
		return /^[!-9;-~]+:/.test(text.trimStart())
			? { headerBlock: text, body: "" }
			: { headerBlock: "", body: text };
	}
	return {
		headerBlock: text.slice(0, match.index),
		body: text.slice(match.index + match[0].length),
	};
}

export function parseHeaders(block: string): Map<string, string> {
	const map = new Map<string, string>();
	let last = "";
	for (const line of (block ?? "").replace(/\r\n?/g, "\n").split("\n")) {
		if (!line) continue;
		if (/^[ \t]/.test(line) && last) {
			map.set(last, `${map.get(last) ?? ""} ${line.trim()}`.trim());
			continue;
		}
		const match = /^([!-9;-~]+)\s*:\s*(.*)$/.exec(line);
		if (!match) continue;
		last = (match[1] ?? "").toLowerCase();
		map.set(last, (match[2] ?? "").trim());
	}
	return map;
}

interface ContentTypeInfo {
	type: string;
	charset?: string;
	boundary?: string;
}

function parseContentType(value: string | undefined): ContentTypeInfo {
	const raw = (value ?? "").trim() || "text/plain";
	const parts = raw.split(";");
	const type = (parts[0] ?? "text/plain").trim().toLowerCase() || "text/plain";
	let charset: string | undefined;
	let boundary: string | undefined;
	for (const part of parts.slice(1)) {
		const match = /^\s*([\w-]+)\s*=\s*(.*)$/.exec(part);
		if (!match) continue;
		const key = (match[1] ?? "").toLowerCase();
		const val = (match[2] ?? "").trim().replace(/^"|"$/g, "");
		if (key === "charset") charset = val;
		if (key === "boundary") boundary = val;
	}
	return { type, charset, boundary };
}

function splitMultipart(body: string, boundary: string): string[] {
	const lines = (body ?? "").replace(/\r\n?/g, "\n").split("\n");
	const parts: string[] = [];
	let current: string[] | null = null;
	const separator = `--${boundary}`;
	for (const line of lines) {
		const trimmed = line.trimEnd();
		if (trimmed === separator || trimmed === `${separator}--`) {
			if (current) parts.push(current.join("\n"));
			current = trimmed === `${separator}--` ? null : [];
			continue;
		}
		if (current) current.push(line);
	}
	if (current) parts.push(current.join("\n"));
	return parts;
}

export function decodeTransferEncoding(body: string, encoding: string): Uint8Array {
	const normalized = (encoding ?? "").trim().toLowerCase();
	if (normalized === "base64") return base64Decode(body);
	if (normalized === "quoted-printable") {
		return decodeQuotedPrintableToBytes(body);
	}
	return latin1Bytes(body);
}

function collectText(
	headers: Map<string, string>,
	body: string,
	out: string[],
	depth: number,
): void {
	if (depth > 4) return;
	const contentType = parseContentType(headers.get("content-type"));
	if (contentType.type.startsWith("multipart/") && contentType.boundary) {
		for (const chunk of splitMultipart(body, contentType.boundary)) {
			const { headerBlock, body: partBody } = splitHeaderBody(chunk);
			collectText(parseHeaders(headerBlock), partBody, out, depth + 1);
		}
		return;
	}
	if (!contentType.type.startsWith("text/")) return;
	const bytes = decodeTransferEncoding(
		body,
		headers.get("content-transfer-encoding") ?? "",
	);
	const text = decodeBytesWithCharset(bytes, contentType.charset);
	out.push(
		contentType.type === "text/html" ? stripHtmlTags(text) : text,
	);
}

/** 取出邮件里所有 `text/*` 部分并解码成可读文本（按出现顺序）。 */
export function extractMimeText(raw: string): string[] {
	const out: string[] = [];
	const { headerBlock, body } = splitHeaderBody(raw);
	collectText(parseHeaders(headerBlock), body, out, 0);
	return out;
}

/** 解码后的完整信头（每行 `name: value`，encoded-word 已解开）。 */
export function decodedHeaderText(raw: string): string {
	const { headerBlock } = splitHeaderBody(raw);
	const headers = parseHeaders(headerBlock);
	const lines: string[] = [];
	for (const [key, value] of headers) {
		// 有些中文退信直接把 GBK 字节写进 Subject（不用 RFC2047），也顺手解开。
		const decodedValue = /[\u0080-\u00ff]/.test(value)
			? decodeBytesWithCharset(latin1Bytes(value))
			: value;
		lines.push(`${key}: ${decodeEncodedWords(decodedValue)}`);
	}
	return `${lines.join("\n")}\n`;
}
