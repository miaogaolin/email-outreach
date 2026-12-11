/**
 * 把一封 `EmailRecord` 组装成「可发送的邮件」：收件人、抄送/密送、附件清单、
 * 纯文本与 HTML 正文。
 *
 * 纯函数：vault 相关的读取（文件是否存在、附件大小、图片路径解析）都由
 * 调用方通过回调注入，方便单测，也保证 `src/core/**` 不碰 Obsidian。
 */

import { stripImageEmbeds, markdownToEmailHtml } from "./markdown-html";
import { isImagePath } from "./mime-types";
import type { EmailRecord } from "./types";

export interface MailComposeDefaults {
	/** 全局默认抄送，逗号/分号分隔。 */
	cc: string;
	bcc: string;
	/** 默认附件目录（目录下所有文件都随邮件发出；空表示不扫描）。 */
	attachmentsDir: string;
	/** 额外默认附件（文件或目录路径，逗号/分号分隔）。 */
	defaultAttachments: string;
	maxAttachments: number;
	maxAttachmentMb: number;
	/** 发件地址：从抄送/密送里剔除，避免自己发给自己。 */
	fromEmail: string;
}

export interface MailComposeInput {
	record: EmailRecord;
	defaults: MailComposeDefaults;
	/** 默认附件目录里实际存在的文件（vault 相对路径）。 */
	dirFiles?: string[];
	/** 把 `![[x]]` 的 target 解析成 vault 路径；解析不到返回 null。 */
	resolveImagePath?: (target: string) => string | null;
	/** 文件大小（字节）；文件不存在返回 null。 */
	statFile?: (path: string) => number | null;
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
	bcc: string[];
	subject: string;
	textBody: string;
	htmlBody: string;
	/** 普通附件（vault 相对路径，已去重）。 */
	attachments: string[];
	/** 正文内嵌图（作为 multipart/related 的 part）。 */
	inlineImages: ComposeInlineImage[];
	warnings: string[];
}

export interface ComposeFailure {
	ok: false;
	reason: string;
}

export type ComposeResult = ComposeSuccess | ComposeFailure;

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const LIST_SPLIT_RE = /[,;，；\n]/;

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

/** 解析逗号/分号/换行分隔的邮箱列表；非法项丢弃。 */
export function parseEmailList(raw: string | null | undefined): string[] {
	const out: string[] = [];
	for (const item of (raw ?? "").split(LIST_SPLIT_RE)) {
		const email = extractEmail(item);
		if (email) out.push(email);
	}
	return out;
}

/** 解析附件路径列表：支持裸路径、`[[path]]`、`![[path|别名]]`、`![](path)`。 */
export function parseAttachmentPaths(raw: string | null | undefined): string[] {
	const out: string[] = [];
	for (const item of (raw ?? "").split(LIST_SPLIT_RE)) {
		let value = item.trim();
		if (!value) continue;
		const wiki = /^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(value);
		if (wiki) {
			value = wiki[1] ?? "";
		} else {
			const md = /^!?\[[^\]]*\]\(([^)\s]+)\)$/.exec(value);
			if (md) value = md[1] ?? "";
		}
		value = value.trim().replace(/^["']|["']$/g, "");
		if (value) out.push(normalizeVaultPath(value));
	}
	return out;
}

export function normalizeVaultPath(path: string): string {
	return path
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/\/{2,}/g, "/")
		.replace(/\/+$/, "");
}

function dedupeEmails(values: string[], exclude: string[]): string[] {
	const blocked = new Set(exclude.map((item) => item.toLowerCase()));
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const key = value.toLowerCase();
		if (blocked.has(key) || seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out;
}

function dedupePaths(values: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const normalized = normalizeVaultPath(value);
		if (!normalized) continue;
		const key = normalized.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(normalized);
	}
	return out;
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

interface ImageRef {
	target: string;
	path: string;
	cid: string;
	name: string;
}

/**
 * 收集正文里的图片引用。
 * 只有「能解析成 vault 路径 + 扩展名像图片」的引用才当内嵌图；
 * `![[某篇笔记]]` 这类嵌入保持纯文本。
 */
function collectBodyImages(
	body: string,
	resolveImagePath: (target: string) => string | null,
	statFile?: (path: string) => number | null,
): { images: ImageRef[]; missing: string[] } {
	const images: ImageRef[] = [];
	const missing: string[] = [];
	const seen = new Map<string, ImageRef>();
	const targets: string[] = [];
	for (const match of body.matchAll(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
		if (match[1]) targets.push(match[1].trim());
	}
	for (const match of body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
		if (match[1]) targets.push(match[1].trim());
	}

	for (const target of targets) {
		if (seen.has(target)) continue;
		const resolved = resolveImagePath(target);
		if (!resolved) {
			if (isImagePath(target)) missing.push(target);
			continue;
		}
		const path = normalizeVaultPath(resolved);
		if (!isImagePath(path)) continue;
		if (statFile && statFile(path) === null) {
			missing.push(path);
			continue;
		}
		const ref: ImageRef = {
			target,
			path,
			cid: `eo-image-${images.length + 1}`,
			name: baseName(path),
		};
		images.push(ref);
		seen.set(target, ref);
	}
	return { images, missing };
}

/**
 * 主入口。任一校验失败都返回 `ok: false` 并且**不发送**：
 * 少发比发错安全，尤其是抄送与附件。
 */
export function composeMail(input: MailComposeInput): ComposeResult {
	const { record, defaults } = input;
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
	const body = record.body ?? "";
	if (!body.trim()) return { ok: false, reason: "Body 为空" };

	const exclude = defaults.fromEmail ? [defaults.fromEmail] : [];
	const metaCc = parseEmailList(record.extraMeta["cc"]);
	const metaBcc = parseEmailList(record.extraMeta["bcc"]);
	const cc = dedupeEmails(
		[...metaCc, ...parseEmailList(defaults.cc)],
		[toEmail, ...exclude],
	);
	const bcc = dedupeEmails(
		[...metaBcc, ...parseEmailList(defaults.bcc)],
		[toEmail, ...cc, ...exclude],
	);

	const attachmentPaths = dedupePaths([
		...parseAttachmentPaths(record.extraMeta["attachments"]),
		...(input.dirFiles ?? []).map(normalizeVaultPath),
		...parseAttachmentPaths(defaults.defaultAttachments),
	]);

	const { images, missing } = collectBodyImages(
		body,
		input.resolveImagePath ?? (() => null),
		input.statFile,
	);
	if (missing.length > 0) {
		return {
			ok: false,
			reason: `正文引用的图片找不到：${missing.join("、")}`,
		};
	}

	// 正文里已经内嵌的图片不再重复作为普通附件。
	const inlinePaths = new Set(images.map((image) => image.path.toLowerCase()));
	const files = attachmentPaths.filter(
		(path) => !inlinePaths.has(path.toLowerCase()),
	);

	const maxAttachments = Math.max(0, defaults.maxAttachments);
	if (files.length + images.length > maxAttachments) {
		return {
			ok: false,
			reason: `附件数量超过上限（${files.length + images.length}/${maxAttachments}），请在设置或邮件里减少附件`,
		};
	}

	if (input.statFile) {
		let totalBytes = 0;
		for (const path of [...files, ...images.map((image) => image.path)]) {
			const size = input.statFile(path);
			if (size === null) {
				return { ok: false, reason: `附件不存在：${path}` };
			}
			totalBytes += size;
			if (size === 0) warnings.push(`附件是空文件：${path}`);
		}
		const limitBytes = Math.max(0, defaults.maxAttachmentMb) * 1024 * 1024;
		if (limitBytes > 0 && totalBytes > limitBytes) {
			return {
				ok: false,
				reason: `附件总大小 ${(totalBytes / 1024 / 1024).toFixed(1)} MB 超过上限 ${defaults.maxAttachmentMb} MB`,
			};
		}
	}

	const imageByTarget = new Map(images.map((image) => [image.target, image]));
	const htmlBody = markdownToEmailHtml(body, (target) => {
		const image = imageByTarget.get(target);
		if (!image) return null;
		return { src: `cid:${image.cid}`, alt: image.name };
	});

	return {
		ok: true,
		to: [toEmail],
		cc,
		bcc,
		subject,
		textBody: stripImageEmbeds(body),
		htmlBody,
		attachments: files,
		inlineImages: images.map((image) => ({
			path: image.path,
			name: image.name,
			cid: image.cid,
		})),
		warnings,
	};
}

/** 发送前的信封收件人（To + Cc + Bcc，去重）。 */
export function envelopeRecipients(draft: {
	to: string[];
	cc: string[];
	bcc: string[];
}): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of [...draft.to, ...draft.cc, ...draft.bcc]) {
		const key = value.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out;
}
