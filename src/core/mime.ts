/**
 * MIME 报文构建（零依赖）。
 *
 * 结构规则：
 * - 无附件无内嵌图 → `multipart/alternative`(text, html)
 * - 仅内嵌图 → `multipart/related`(alternative, inline 图)
 * - 仅附件 → `multipart/mixed`(alternative, 附件)
 * - 两者都有 → `multipart/mixed`(related, 附件)
 *
 * 全部 CRLF；正文与附件都用 base64（76 列折行），避免 quoted-printable
 * 在西语长段落上产生软换行，也避免 8bit 内容被老服务器改写。
 */

import { base64Encode, utf8Encode } from "./base64";

const CRLF = "\r\n";

export interface MimeAddress {
	name: string;
	email: string;
}

export interface MimePartAttachment {
	name: string;
	mimeType: string;
	bytes: Uint8Array;
	/** 有 cid = 内嵌图（HTML 里用 `cid:…` 引用）；没有 = 普通附件。 */
	cid?: string | null;
}

export interface MimeMessageInput {
	from: MimeAddress;
	to: string[];
	cc?: string[];
	/** 密送只进信封，不写进头部。 */
	bcc?: string[];
	replyTo?: string | null;
	subject: string;
	text: string;
	html?: string | null;
	attachments?: MimePartAttachment[];
	date?: Date;
	messageId?: string;
	/** 测试用：固定边界串，保证输出可断言。 */
	makeBoundary?: () => string;
	/** 测试用：固定 Message-ID 随机段。 */
	makeId?: () => string;
}

interface MimeEntity {
	headers: string[];
	body: string;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

/** RFC 5322 日期；时区用本机偏移。 */
export function formatRfc5322Date(date: Date): string {
	const offsetMinutes = -date.getTimezoneOffset();
	const sign = offsetMinutes >= 0 ? "+" : "-";
	const absolute = Math.abs(offsetMinutes);
	const zone = `${sign}${pad2(Math.floor(absolute / 60))}${pad2(absolute % 60)}`;
	return `${DAY_NAMES[date.getDay()]}, ${pad2(date.getDate())} ${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())} ${zone}`;
}

function isAsciiPrintable(value: string): boolean {
	return /^[\x20-\x7e]*$/.test(value);
}

/**
 * RFC 2047 编码。按码点切片，保证每个 encoded-word 都能独立解码；
 * 双字节字符不会被劈成两半。
 */
export function encodeHeaderText(value: string): string {
	const singleLine = value.replace(/[\r\n]+/g, " ").trim();
	if (isAsciiPrintable(singleLine)) return singleLine;
	const chunks: string[] = [];
	let current = "";
	let bytes = 0;
	for (const char of singleLine) {
		const charBytes = utf8Encode(char).length;
		if (bytes + charBytes > 45 && current) {
			chunks.push(current);
			current = "";
			bytes = 0;
		}
		current += char;
		bytes += charBytes;
	}
	if (current) chunks.push(current);
	return chunks
		.map((chunk) => `=?UTF-8?B?${base64Encode(utf8Encode(chunk), 0)}?=`)
		.join(`${CRLF} `);
}

function quoteIfNeeded(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return "";
	if (!isAsciiPrintable(trimmed)) return `"${encodeHeaderText(trimmed)}"`;
	if (/[",;:<>@\\]/.test(trimmed)) {
		return `"${trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
	}
	return trimmed;
}

export function formatAddress(address: MimeAddress): string {
	const email = address.email.trim();
	const name = quoteIfNeeded(address.name);
	return name ? `${name} <${email}>` : `<${email}>`;
}

/** 逗号列表折行：每行尽量不超过 78 字符。 */
function foldAddressList(values: string[]): string {
	const lines: string[] = [];
	let current = "";
	for (const value of values) {
		if (!current) {
			current = value;
			continue;
		}
		if (current.length + 2 + value.length > 78) {
			lines.push(`${current},`);
			current = value;
			continue;
		}
		current = `${current}, ${value}`;
	}
	if (current) lines.push(current);
	return lines.join(`${CRLF} `);
}

/** RFC 2231 参数编码（`filename*=UTF-8''…`）。 */
export function rfc2231Encode(value: string): string {
	const bytes = utf8Encode(value);
	let out = "";
	for (const byte of bytes) {
		const char = String.fromCharCode(byte);
		if (/[A-Za-z0-9!#$&+\-.^_`|~]/.test(char)) {
			out += char;
		} else {
			out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
		}
	}
	return out;
}

function asciiFallbackName(name: string): string {
	const replaced = name
		.replace(/[^\x20-\x7e]/g, "_")
		.replace(/["\\]/g, "_")
		.trim();
	return replaced || "attachment";
}

function base64EntityBody(bytes: Uint8Array): string {
	return base64Encode(bytes, 76);
}

function textEntity(text: string, subtype: "plain" | "html"): MimeEntity {
	return {
		headers: [
			`Content-Type: text/${subtype}; charset=UTF-8`,
			"Content-Transfer-Encoding: base64",
		],
		body: base64EntityBody(utf8Encode(text)),
	};
}

function attachmentEntity(attachment: MimePartAttachment): MimeEntity {
	const name = attachment.name.trim() || "attachment";
	const cid = (attachment.cid ?? "").trim();
	const headers = [
		`Content-Type: ${attachment.mimeType}; name="${asciiFallbackName(name)}"`,
		"Content-Transfer-Encoding: base64",
	];
	if (cid) {
		headers.push(`Content-ID: <${cid}>`);
		headers.push(
			`Content-Disposition: inline; filename="${asciiFallbackName(name)}"; filename*=UTF-8''${rfc2231Encode(name)}`,
		);
	} else {
		headers.push(
			`Content-Disposition: attachment; filename="${asciiFallbackName(name)}"; filename*=UTF-8''${rfc2231Encode(name)}`,
		);
	}
	return { headers, body: base64EntityBody(attachment.bytes) };
}

function serializeEntity(entity: MimeEntity): string {
	return `${entity.headers.join(CRLF)}${CRLF}${CRLF}${entity.body}`;
}

function multipartEntity(
	subtype: "mixed" | "alternative" | "related",
	boundary: string,
	children: MimeEntity[],
): MimeEntity {
	const parts = children.map(
		(child) => `--${boundary}${CRLF}${serializeEntity(child)}`,
	);
	const body = `${parts.join(CRLF)}${CRLF}--${boundary}--`;
	const contentType =
		subtype === "related"
			? `multipart/related; boundary="${boundary}"; type="text/html"`
			: `multipart/${subtype}; boundary="${boundary}"`;
	return { headers: [`Content-Type: ${contentType}`], body };
}

function defaultBoundary(): string {
	return `----eo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultId(): string {
	return `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
}

/** 组装完整邮件报文（含头与全部 part）。 */
export function buildMimeMessage(input: MimeMessageInput): string {
	const makeBoundary = input.makeBoundary ?? defaultBoundary;
	const used = new Set<string>();
	const boundary = (): string => {
		let candidate = makeBoundary();
		let attempt = 1;
		while (used.has(candidate)) candidate = `${makeBoundary()}-${attempt++}`;
		used.add(candidate);
		return candidate;
	};

	const attachments = input.attachments ?? [];
	const inline = attachments.filter((item) => (item.cid ?? "").trim() !== "");
	const regular = attachments.filter((item) => (item.cid ?? "").trim() === "");

	const html = (input.html ?? "").trim();
	const text = input.text ?? "";
	const textPart = textEntity(text, "plain");

	let root: MimeEntity;
	if (html) {
		const htmlPart = textEntity(html, "html");
		root = multipartEntity("alternative", boundary(), [textPart, htmlPart]);
		if (inline.length > 0) {
			root = multipartEntity("related", boundary(), [
				root,
				...inline.map(attachmentEntity),
			]);
		}
	} else {
		root = textPart;
		if (inline.length > 0) {
			// 没有 HTML 时内嵌图退化成普通附件，避免出现没人引用的 cid。
			regular.push(
				...inline.map((item) => ({ ...item, cid: null })),
			);
		}
	}
	if (regular.length > 0) {
		root = multipartEntity("mixed", boundary(), [
			root,
			...regular.map(attachmentEntity),
		]);
	}

	const domain = input.from.email.split("@")[1]?.trim() || "localhost";
	const messageId =
		input.messageId?.trim() ||
		`<${(input.makeId ?? defaultId)()}@${domain}>`;
	const headers: string[] = [
		`From: ${formatAddress(input.from)}`,
		`To: ${foldAddressList(input.to)}`,
	];
	if (input.cc && input.cc.length > 0) {
		headers.push(`Cc: ${foldAddressList(input.cc)}`);
	}
	const replyTo = input.replyTo?.trim();
	if (replyTo) headers.push(`Reply-To: <${replyTo}>`);
	headers.push(`Subject: ${encodeHeaderText(input.subject)}`);
	headers.push(`Date: ${formatRfc5322Date(input.date ?? new Date())}`);
	headers.push(`Message-ID: ${messageId}`);
	headers.push("MIME-Version: 1.0");
	headers.push(...root.headers);

	return `${headers.join(CRLF)}${CRLF}${CRLF}${root.body}${CRLF}`;
}

/** 供调试/测试：把 HTML 正文里的 `cid:` 引用列出来。 */
export function listInlineCids(html: string): string[] {
	const found = new Set<string>();
	for (const match of html.matchAll(/src="cid:([^"]+)"/g)) {
		if (match[1]) found.add(match[1]);
	}
	return [...found];
}
