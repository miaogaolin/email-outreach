/**
 * 极简 Markdown → 邮件 HTML。
 *
 * 只覆盖开发邮件实际会用的写法：段落、段内换行、粗体、斜体、行内代码、
 * 删除线、链接、裸链接、无序/有序列表、引用、标题、图片（`![[…]]` /
 * `![alt](path)`，由调用方解析成 cid）。
 *
 * 刻意不支持：表格、嵌套列表、HTML 直通、脚注。宁可少渲染，也不要把
 * 客户笔记里的奇怪语法原样塞进邮件。
 */

import { isImagePath } from "./mime-types";

export interface MarkdownImageRef {
	/** 可以直接放进 `src` 的值，例如 `cid:eo-image-1`。 */
	src: string;
	alt: string;
}

/** 把正文里的图片引用换成可发送的地址；返回 null 表示这张图找不到。 */
export type MarkdownImageResolver = (target: string) => MarkdownImageRef | null;

export interface MarkdownLinkRef {
	/** 写进 `href` 的地址；空值表示只输出显示文字。 */
	href?: string | null;
	/** 覆盖显示文字。 */
	label?: string;
	/** 弹窗预览用：点击时按 data-href 打开 vault 文件。 */
	internal?: boolean;
	dataHref?: string;
}

/** 把 `[[文件]]` 渲染成链接（预览用）；不传时退化为显示文字（邮件用）。 */
export type MarkdownLinkResolver = (
	target: string,
	alias: string | null,
) => MarkdownLinkRef | null;

const SAFE_URL_RE = /^(https?:\/\/|mailto:)/i;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const QUOTE_RE = /^>\s?/;
const UL_RE = /^[-*+]\s+/;
const OL_RE = /^\d+[.)]\s+/;
const FENCE_RE = /^```/;

const BODY_STYLE =
	"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;" +
	"font-size:14px;line-height:1.6;color:#222;";

export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export function safeHref(raw: string): string | null {
	const trimmed = raw.trim();
	return SAFE_URL_RE.test(trimmed) ? trimmed : null;
}

function renderImage(options: {
	target: string;
	alt: string;
	resolveImage?: MarkdownImageResolver;
}): string {
	const resolved = options.resolveImage?.(options.target) ?? null;
	if (!resolved) return escapeHtml(options.alt || options.target);
	return `<img src="${escapeHtml(resolved.src)}" alt="${escapeHtml(
		resolved.alt || options.alt || "",
	)}" style="max-width:100%;height:auto;border:0;">`;
}

function renderInline(
	raw: string,
	resolveImage?: MarkdownImageResolver,
	resolveLink?: MarkdownLinkResolver,
): string {
	let out = "";
	let index = 0;
	while (index < raw.length) {
		const rest = raw.slice(index);

		// 行内代码优先，避免代码里的 `*` 被当成强调。
		const code = /^`([^`]+)`/.exec(rest);
		if (code) {
			out += `<code style="background:#f4f4f4;padding:1px 4px;border-radius:3px;">${escapeHtml(
				code[1] ?? "",
			)}</code>`;
			index += code[0].length;
			continue;
		}

		const mdImage = /^!\[([^\]]*)\]\(([^)\s]+)\)/.exec(rest);
		if (mdImage) {
			out += renderImage({
				target: mdImage[2] ?? "",
				alt: mdImage[1] ?? "",
				resolveImage,
			});
			index += mdImage[0].length;
			continue;
		}

		const wikiImage = /^!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/.exec(rest);
		if (wikiImage) {
			out += renderImage({
				target: wikiImage[1] ?? "",
				alt: wikiImage[2] ?? "",
				resolveImage,
			});
			index += wikiImage[0].length;
			continue;
		}

		const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
		if (link) {
			const href = safeHref(link[2] ?? "");
			const label = renderInline(link[1] ?? "", resolveImage, resolveLink);
			out += href
				? `<a href="${escapeHtml(href)}">${label}</a>`
				: label;
			index += link[0].length;
			continue;
		}

		// 普通 wikilink：邮件里没有 vault，退化成它的显示文本；弹窗预览可传 resolveLink 渲染成可点击链接。
		const wiki = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(rest);
		if (wiki) {
			const rawTarget = wiki[1] ?? "";
			const hash = rawTarget.indexOf("#");
			const target = (hash >= 0 ? rawTarget.slice(0, hash) : rawTarget).trim();
			const alias = wiki[2]?.trim() || null;
			const fallback = alias ?? (rawTarget.trim() || target);
			const resolved = resolveLink ? resolveLink(target, alias) : null;
			const href = resolved?.href ? safeHref(resolved.href) : null;
			if (resolved) {
				const label = escapeHtml(resolved.label ?? fallback);
				if (href || resolved.internal) {
					const hrefAttr = resolved.internal ? "#" : href;
					const cls = resolved.internal ? ' class="internal-link"' : "";
					const data = resolved.dataHref
						? ` data-href="${escapeHtml(resolved.dataHref)}"`
						: "";
					out += `<a href="${escapeHtml(hrefAttr ?? "#")}"${cls}${data}>${label}</a>`;
				} else {
					out += label;
				}
			} else {
				out += escapeHtml(fallback);
			}
			index += wiki[0].length;
			continue;
		}

		const bold = /^(\*\*|__)([\s\S]+?)\1/.exec(rest);
		if (bold) {
			out += `<strong>${renderInline(bold[2] ?? "", resolveImage, resolveLink)}</strong>`;
			index += bold[0].length;
			continue;
		}

		const strike = /^~~([\s\S]+?)~~/.exec(rest);
		if (strike) {
			out += `<del>${renderInline(strike[1] ?? "", resolveImage, resolveLink)}</del>`;
			index += strike[0].length;
			continue;
		}

		// 斜体要求分隔符后不是空格，避免把 `* 项目` 当成斜体。
		const italic = /^(\*|_)([^\s*_][\s\S]*?)\1/.exec(rest);
		if (italic) {
			out += `<em>${renderInline(italic[2] ?? "", resolveImage, resolveLink)}</em>`;
			index += italic[0].length;
			continue;
		}

		const url = /^https?:\/\/[^\s<>"'）)，。；]+/i.exec(rest);
		if (url) {
			out += `<a href="${escapeHtml(url[0])}">${escapeHtml(url[0])}</a>`;
			index += url[0].length;
			continue;
		}

		out += escapeHtml(raw[index] ?? "");
		index++;
	}
	return out;
}

function renderListItem(
	text: string,
	resolveImage?: MarkdownImageResolver,
	resolveLink?: MarkdownLinkResolver,
): string {
	return `<li>${renderInline(text, resolveImage, resolveLink)}</li>`;
}

/**
 * 渲染成完整 HTML 文档片段（不含 `<html>` 外壳）。
 * 邮件客户端对裸片段容忍度更高，Gmail 也会自动补全。
 */
export function markdownToEmailHtml(
	markdown: string,
	resolveImage?: MarkdownImageResolver,
	resolveLink?: MarkdownLinkResolver,
): string {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const blocks: string[] = [];
	let paragraph: string[] = [];

	const flushParagraph = (): void => {
		if (paragraph.length === 0) return;
		const html = paragraph
			.map((line) => renderInline(line, resolveImage, resolveLink))
			.join("<br>");
		blocks.push(`<p style="margin:0 0 12px;">${html}</p>`);
		paragraph = [];
	};

	let index = 0;
	while (index < lines.length) {
		const line = lines[index] ?? "";
		const trimmed = line.trim();

		if (!trimmed) {
			flushParagraph();
			index++;
			continue;
		}

		if (FENCE_RE.test(trimmed)) {
			flushParagraph();
			index++;
			const code: string[] = [];
			while (index < lines.length && !FENCE_RE.test((lines[index] ?? "").trim())) {
				code.push(lines[index] ?? "");
				index++;
			}
			index++;
			blocks.push(
				`<pre style="background:#f6f6f6;padding:8px;border-radius:4px;overflow-x:auto;margin:0 0 12px;"><code>${escapeHtml(
					code.join("\n"),
				)}</code></pre>`,
			);
			continue;
		}

		const heading = HEADING_RE.exec(trimmed);
		if (heading) {
			flushParagraph();
			const level = Math.min(3, Math.max(1, (heading[1] ?? "#").length));
			const margin = level === 1 ? "0 0 12px" : "0 0 8px";
			blocks.push(
				`<h${level} style="margin:${margin};font-size:${
					level === 1 ? 18 : level === 2 ? 16 : 15
				}px;">${renderInline(heading[2] ?? "", resolveImage, resolveLink)}</h${level}>`,
			);
			index++;
			continue;
		}

		if (HR_RE.test(trimmed)) {
			flushParagraph();
			blocks.push('<hr style="border:0;border-top:1px solid #e5e5e5;margin:16px 0;">');
			index++;
			continue;
		}

		if (QUOTE_RE.test(trimmed)) {
			flushParagraph();
			const quote: string[] = [];
			while (index < lines.length && QUOTE_RE.test((lines[index] ?? "").trim())) {
				quote.push((lines[index] ?? "").trim().replace(QUOTE_RE, ""));
				index++;
			}
			blocks.push(
				`<blockquote style="margin:0 0 12px;padding-left:12px;border-left:3px solid #ddd;color:#555;">${quote
					.map((item) => renderInline(item, resolveImage, resolveLink))
					.join("<br>")}</blockquote>`,
			);
			continue;
		}

		if (UL_RE.test(trimmed)) {
			flushParagraph();
			const items: string[] = [];
			while (index < lines.length && UL_RE.test((lines[index] ?? "").trim())) {
				items.push((lines[index] ?? "").trim().replace(UL_RE, ""));
				index++;
			}
			blocks.push(
				`<ul style="margin:0 0 12px;padding-left:22px;">${items
					.map((item) => renderListItem(item, resolveImage, resolveLink))
					.join("")}</ul>`,
			);
			continue;
		}

		if (OL_RE.test(trimmed)) {
			flushParagraph();
			const items: string[] = [];
			while (index < lines.length && OL_RE.test((lines[index] ?? "").trim())) {
				items.push((lines[index] ?? "").trim().replace(OL_RE, ""));
				index++;
			}
			blocks.push(
				`<ol style="margin:0 0 12px;padding-left:22px;">${items
					.map((item) => renderListItem(item, resolveImage, resolveLink))
					.join("")}</ol>`,
			);
			continue;
		}

		paragraph.push(trimmed);
		index++;
	}
	flushParagraph();

	return `<div style="${BODY_STYLE}">${blocks.join("\n")}</div>`;
}

/**
 * 纯文本 part：保留原始 Markdown，图片嵌入去掉；
 * 非图片的 `![[文件]]` 与普通 `[[文件]]` 改成显示文字（与 HTML 渲染一致）。
 */
export function stripImageEmbeds(markdown: string): string {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const kept: string[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		const standaloneEmbed = /^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(trimmed);
		if (standaloneEmbed && isImagePath(standaloneEmbed[1] ?? "")) {
			continue;
		}
		if (/^!\[[^\]]*\]\([^)\s]+\)$/.test(trimmed)) continue;
		kept.push(
			line
				.replace(
					/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
					(_match, target: string, alias?: string) => {
						const value = String(target ?? "").trim();
						if (isImagePath(value)) return "";
						return String(alias ?? value).trim();
					},
				)
				.replace(/!\[[^\]]*\]\([^)\s]+\)/g, "")
				.replace(
					/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
					(_match, target: string, alias?: string) =>
						(alias ?? target ?? "").trim(),
				),
		);
	}
	return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
