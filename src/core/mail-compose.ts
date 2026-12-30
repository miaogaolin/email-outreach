/**
 * 把一封 `EmailRecord` 组装成「可发送的邮件」：收件人、附件清单、纯文本与 HTML 正文。
 *
 * 语义（位置即语义）：
 * - 邮件块 `- attachments:` 里的条目 → 普通附件（即使是图片）；
 * - 正文 `![[图片]]` → 内嵌在正文该位置；签名 HTML 里的 `![[图片]]` 同理；
 * - 签名默认附加在 HTML 正文末尾，纯文本 part 用自动推导的文字版。
 *
 * 纯函数：vault 相关读取（文件是否存在、大小、图片解析）由调用方注入。
 */

import {
	MAX_ATTACHMENTS,
	MAX_ATTACHMENT_MB,
	attachmentDisplayName,
	stripMissingBodyImages,
	parseAttachmentLinks,
	normalizeAttachmentPath,
} from "./attachments";
import {
	bodyWikiLinkDisplayText,
	extractBodyWikiLinks,
} from "./body-links";
import { escapeHtml, markdownToEmailHtml, stripImageEmbeds } from "./markdown-html";
import { isImagePath } from "./mime-types";
import {
	SIGNATURE_TEXT_SEPARATOR,
	type PreparedSignature,
} from "./signature";
import type { EmailRecord } from "./types";

export interface MailComposeInput {
	record: EmailRecord;
	/** 抄送地址（已由调用方按联系人资料派生；这里再校验与去重）。 */
	cc?: string[];
	/** 把 `![[x]]` 的 target 解析成 vault 路径；解析不到返回 null。 */
	resolveImagePath?: (target: string) => string | null;
	/** 文件大小（字节）；文件不存在返回 null。 */
	statFile?: (path: string) => number | null;
	/** 设置里的签名（`prepareSignature` 的结果）；null / 未启用表示不附加。 */
	signature?: PreparedSignature | null;
}

export interface ComposeInlineImage {
	path: string;
	name: string;
	cid: string;
}

export interface ComposeSuccess {
	ok: true;
	to: string[];
	cc: string[];
	subject: string;
	textBody: string;
	htmlBody: string;
	/** 普通附件（vault 相对路径，已去重）。 */
	attachments: string[];
	/** 正文/签名内嵌图（作为 multipart/related 的 part）。 */
	inlineImages: ComposeInlineImage[];
	warnings: string[];
}

export interface ComposeFailure {
	ok: false;
	reason: string;
}

export type ComposeResult = ComposeSuccess | ComposeFailure;

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const SIGNATURE_IMAGE_RE = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;

export function isValidEmail(value: string): boolean {
	return EMAIL_RE.test(value.trim());
}

/** 从 `Name <a@b>` / `<a@b>` / `a@b` 里取出地址。 */
export function extractEmail(value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	const angle = /<([^<>]+)>/.exec(trimmed);
	const candidate = (angle?.[1] ?? trimmed).trim().replace(/^mailto:/i, "");
	return isValidEmail(candidate) ? candidate : null;
}

const MB = 1024 * 1024;

export function composeMail(input: MailComposeInput): ComposeResult {
	const { record } = input;
	const warnings: string[] = [];

	const toEmail = extractEmail(record.email);
	if (!toEmail) {
		return {
			ok: false,
			reason: record.email.trim()
				? `收件邮箱格式无效：${record.email}`
				: "这封邮件没有收件邮箱",
		};
	}
	const subject = record.subject.trim();
	if (!subject) return { ok: false, reason: "Subject 为空" };
	const rawBody = record.body ?? "";
	if (!rawBody.trim()) return { ok: false, reason: "Body 为空" };

	const cc: string[] = [];
	const seenCc = new Set<string>([toEmail.toLowerCase()]);
	for (const raw of input.cc ?? []) {
		const text = (raw ?? "").trim();
		if (!text) continue;
		const address = extractEmail(text);
		if (!address) {
			return { ok: false, reason: `抄送邮箱格式无效：${text}` };
		}
		const key = address.toLowerCase();
		if (seenCc.has(key)) continue;
		seenCc.add(key);
		cc.push(address);
	}

	const resolveImage = input.resolveImagePath ?? ((): string | null => null);
	const inlineImages: ComposeInlineImage[] = [];
	const cidByTarget = new Map<string, string>();

	const registerImage = (target: string): string | null => {
		const existing = cidByTarget.get(target);
		if (existing) return existing;
		// 只有图片才走内嵌图；`![[某笔记.md]]` / `![[附件.pdf]]` 退化为文字。
		if (!isImagePath(target)) return null;
		const resolved = resolveImage(target);
		if (!resolved) return null;
		const path = normalizeAttachmentPath(resolved) || resolved;
		if (!isImagePath(path)) return null;
		const cid = `eo-image-${inlineImages.length + 1}`;
		inlineImages.push({ path, name: attachmentDisplayName(path), cid });
		cidByTarget.set(target, cid);
		return cid;
	};

	// 1. 正文图片：先删掉解析不到的，再按位置渲染成 cid 引用。
	const cleaned = stripMissingBodyImages(rawBody, resolveImage);
	for (const target of cleaned.removed) {
		warnings.push(`正文图片找不到，已移除：${target}`);
	}
	const bodyHtml = markdownToEmailHtml(cleaned.body, (target) => {
		const cid = registerImage(target);
		if (!cid) return null;
		return { src: `cid:${cid}`, alt: attachmentDisplayName(target) };
	});
	// 正文里的双链提醒：`![[非图片]]` 按文字发送，`[[...]]` 找不到同样记 warning。
	for (const ref of extractBodyWikiLinks(cleaned.body)) {
		if (!ref.target) continue;
		const display = bodyWikiLinkDisplayText(ref);
		const resolved = resolveImage(ref.target);
		if (ref.embed) {
			const image =
				isImagePath(ref.target) ||
				Boolean(resolved && isImagePath(resolved));
			if (!image) {
				warnings.push(
					`正文 ![[${display}]] 不是图片，将按文字发送：${ref.target}`,
				);
			}
		} else if (!resolved) {
			warnings.push(`正文引用找不到，将按文字发送：${display}`);
		}
	}

	// 2. 附件：全部按普通附件发送，图片也一样。
	const attachments: string[] = [];
	let totalBytes = 0;
	for (const path of parseAttachmentLinks(record.extraMeta["attachments"])) {
		if (input.statFile) {
			const size = input.statFile(path);
			if (size === null) {
				warnings.push(`附件找不到，已跳过：${path}`);
				continue;
			}
			if (size === 0) warnings.push(`附件是空文件：${path}`);
			totalBytes += size;
		}
		attachments.push(path);
	}

	// 3. 签名：附加在 HTML 末尾；签名里的图片走内嵌图通道。
	const signature = input.signature?.enabled ? input.signature : null;
	let signatureHtml = "";
	if (signature) {
		signatureHtml = signature.html.replace(
			SIGNATURE_IMAGE_RE,
			(match, target: string) => {
				const value = String(target).trim();
				if (!isImagePath(value)) return match;
				const cid = registerImage(value);
				if (!cid) {
					warnings.push(`签名图片找不到，已移除：${value}`);
					return "";
				}
				return `<img src="cid:${cid}" alt="${escapeHtml(
					attachmentDisplayName(value),
				)}" style="max-width:100%;height:auto;border:0;">`;
			},
		);
	}

	if (input.statFile) {
		for (const image of inlineImages) {
			const size = input.statFile(image.path);
			if (size !== null) totalBytes += size;
		}
	}

	const partCount = attachments.length + inlineImages.length;
	if (partCount > MAX_ATTACHMENTS) {
		return {
			ok: false,
			reason: `附件数量超过上限（${partCount}/${MAX_ATTACHMENTS}），请在邮件块里减少 attachments 或正文图片`,
		};
	}
	if (totalBytes > MAX_ATTACHMENT_MB * MB) {
		return {
			ok: false,
			reason: `附件总大小 ${(totalBytes / MB).toFixed(1)} MB 超过上限 ${MAX_ATTACHMENT_MB} MB`,
		};
	}

	let textBody = stripImageEmbeds(cleaned.body);
	let htmlBody = bodyHtml;
	if (signature) {
		if (signature.text) {
			textBody = `${textBody}\n\n${SIGNATURE_TEXT_SEPARATOR}\n${signature.text}`;
		}
		htmlBody = `${bodyHtml}\n<div style="margin-top:16px;"></div>\n${signatureHtml}`;
	}

	return {
		ok: true,
		to: [toEmail],
		cc,
		subject,
		textBody,
		htmlBody,
		attachments,
		inlineImages,
		warnings,
	};
}
