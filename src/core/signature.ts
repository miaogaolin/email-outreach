/**
 * 邮件签名：一段用户维护的 HTML，发送时附加到正文末尾。
 *
 * - 签名不进邮件正文（Markdown），只在组装 MIME 时附加，所以改签名后重发老邮件也会用新签名；
 * - 纯文本 part 的签名由 `htmlToPlainText` 从同一段 HTML 推导，不需要维护两份；
 * - 渲染前去掉 `<script>` / `<style>` 与 `on*=`，避免配置里的脚本跑到设置页预览或邮件里。
 */

/** 签名 HTML 的长度上限（字符）。超出截断，防止误粘贴整页文档。 */
export const MAX_SIGNATURE_CHARS = 50 * 1024;

/** 纯文本签名与正文之间的标准分隔（RFC 3676 的签名分隔符）。 */
export const SIGNATURE_TEXT_SEPARATOR = "-- ";

export function normalizeSignatureHtml(raw: string): string {
	let html = (raw ?? "").replace(/\r\n?/g, "\n").trim();
	if (!html) return "";
	if (html.length > MAX_SIGNATURE_CHARS) {
		html = html.slice(0, MAX_SIGNATURE_CHARS);
	}
	html = html.replace(/<script\b[\s\S]*?<\/script>/gi, "");
	html = html.replace(/<style\b[\s\S]*?<\/style>/gi, "");
	html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
	return html.trim();
}

const BLOCK_END_RE = /<\/(p|div|tr|li|h[1-6]|table|tbody|thead|blockquote|caption|section|article)>/gi;

function decodeEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#0*39;|&apos;/gi, "'")
		.replace(/&amp;/gi, "&")
		.replace(/&#(\d+);/g, (_match, code: string) =>
			Number.isFinite(Number(code)) ? String.fromCharCode(Number(code)) : "",
		)
		.replace(/&#x([0-9a-f]+);/gi, (_match, code: string) =>
			Number.isFinite(Number.parseInt(code, 16))
				? String.fromCharCode(Number.parseInt(code, 16))
				: "",
		);
}

/** HTML → 纯文本：块级标签断行、去标签、解实体、去空行。 */
export function htmlToPlainText(html: string): string {
	let text = normalizeSignatureHtml(html);
	if (!text) return "";
	text = text.replace(/<br\s*\/?>/gi, "\n");
	text = text.replace(BLOCK_END_RE, "\n");
	text = text.replace(/<[^>]+>/g, "");
	text = decodeEntities(text);
	return text
		.split("\n")
		.map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
		.filter((line) => line.length > 0)
		.join("\n")
		.trim();
}

export interface PreparedSignature {
	/** 清洗后的 HTML；空串表示不附加签名。 */
	html: string;
	/** 自动推导的纯文本版本。 */
	text: string;
	enabled: boolean;
}

export function prepareSignature(raw: string): PreparedSignature {
	const html = normalizeSignatureHtml(raw);
	if (!html) return { html: "", text: "", enabled: false };
	return { html, text: htmlToPlainText(html), enabled: true };
}

/** 设置页预览用：只保留可安全渲染的部分（已去 script/style/事件属性）。 */
export function signaturePreviewHtml(raw: string): string {
	return normalizeSignatureHtml(raw);
}
