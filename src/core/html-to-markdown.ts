/**
 * 极简 HTML → Markdown（只服务于「把收件箱里的邮件正文插进笔记」）。
 *
 * 纯 TS，不碰 DOM：邮件正文常是整封 HTML（Outlook / Gmail / 手机邮件），
 * 这里只保留在笔记里还看得懂的部分：段落、换行、链接、列表、引用、粗斜体、
 * 图片（`cid:` 内嵌图经 `resolveCid` 换成 `![[attachments/…]]`，http(s) 图片保留链接）。
 * 样式、脚本、类名等一律丢掉。
 */

export interface HtmlToMarkdownOptions {
	/** `cid:…` → vault 路径（返回 null 表示这份内嵌图没有落盘）。 */
	resolveCid?: (cid: string) => string | null;
	/** 解析不了的内容（例如找不到的 cid 图片）。 */
	onWarning?: (message: string) => void;
}

const BLOCK_TAGS =
	"p|div|section|article|header|footer|main|aside|table|thead|tbody|tfoot|ul|ol|h[1-6]|pre|center|blockquote";

function decodeEntities(text: string): string {
	return (text ?? "")
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#0*39;|&apos;/gi, "'")
		.replace(/&#(\d+);/g, (match, code: string) => {
			const value = Number.parseInt(code, 10);
			return Number.isFinite(value) && value > 0 && value <= 0x10ffff
				? String.fromCodePoint(value)
				: match;
		})
		.replace(/&#x([0-9a-f]+);/gi, (match, code: string) => {
			const value = Number.parseInt(code, 16);
			return Number.isFinite(value) && value > 0 && value <= 0x10ffff
				? String.fromCodePoint(value)
				: match;
		})
		.replace(/&amp;/gi, "&");
}

function attrOf(tag: string, name: string): string {
	const match = new RegExp(
		`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
		"i",
	).exec(tag ?? "");
	if (!match) return "";
	return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "").trim();
}

function isHttpUrl(url: string): boolean {
	return /^(https?:)?\/\//i.test(url ?? "");
}

/** 图片标签 → Markdown（内嵌图走 `![[…]]`，远端图保留 `![]()`）。 */
function imageMarkdown(
	tag: string,
	options: HtmlToMarkdownOptions,
): string {
	const src = attrOf(tag, "src");
	const alt = attrOf(tag, "alt").replace(/[[\]]/g, " ").trim();
	if (!src) return "";
	if (/^cid:/i.test(src)) {
		const rawCid = src.slice(4);
		let cid = rawCid;
		try {
			cid = decodeURIComponent(rawCid);
		} catch {
			cid = rawCid;
		}
		const resolved = options.resolveCid?.(cid.trim()) ?? null;
		if (resolved) return `![[${resolved}]]`;
		options.onWarning?.(`内嵌图片找不到，已跳过：${src}`);
		return "";
	}
	if (isHttpUrl(src)) {
		return alt ? `![${alt}](${src})` : `![](${src})`;
	}
	options.onWarning?.(`不认识的图片地址，已跳过：${src.slice(0, 60)}`);
	return "";
}

function blockquoteLines(markdown: string): string {
	return markdown
		.split("\n")
		.map((line) => (line.trim() ? `> ${line}` : ">"))
		.join("\n");
}

/**
 * HTML → Markdown。图片与引用先抽成占位符，处理完其它标签再还原，
 * 最后统一压缩空白，避免整封邮件被排成一大段或一堆空行。
 */
export function htmlToMarkdown(
	html: string,
	options: HtmlToMarkdownOptions = {},
): string {
	let text = (html ?? "").replace(/\r\n?/g, "\n");
	if (!text.trim()) return "";

	// 1. 去掉整块不需要的内容。
	text = text
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<!\[if[^\]]*\][\s\S]*?<!\[endif\]>/gi, "")
		.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
		.replace(/<(script|style|title|xml)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
		.replace(/<!DOCTYPE[^>]*>/gi, "");

	// 2. 引用块（递归转换，避免里面的标签被外层规则吃掉）。
	const quotes: string[] = [];
	text = text.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
		const converted = htmlToMarkdown(inner, options);
		quotes.push(blockquoteLines(converted));
		return `\u0000BQ${quotes.length - 1}\u0000`;
	});

	// 3. 图片。
	text = text.replace(/<img\b[^>]*>/gi, (tag: string) => imageMarkdown(tag, options));

	// 4. 链接。
	text = text.replace(
		/<a\b[^>]*>([\s\S]*?)<\/a>/gi,
		(match: string, inner: string) => {
			const href = attrOf(match.slice(0, match.indexOf(">") + 1), "href");
			const label = inner.trim();
			if (!href || /^javascript:/i.test(href)) return inner;
			if (!label) return href;
			if (label === href) return href;
			return `[${inner}](${href})`;
		},
	);

	// 5. 块级 / 行级结构。
	text = text
		.replace(/<br\b[^>]*\/?>/gi, "\n")
		.replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n")
		.replace(/<li\b[^>]*>/gi, "\n- ")
		.replace(/<\/li\s*>/gi, "\n")
		.replace(/<\/t[dh]\s*>/gi, " ")
		.replace(/<\/tr\s*>/gi, "\n")
		.replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), "\n\n")
		.replace(/<\/?(?:b|strong)\b[^>]*>/gi, "**")
		.replace(/<\/?(?:i|em)\b[^>]*>/gi, "*");

	// 6. 剩下的标签全部去掉。
	text = text.replace(/<[^>]+>/g, "");

	// 7. 解实体，还原引用块。
	text = decodeEntities(text);
	text = text.replace(/\u0000BQ(\d+)\u0000/g, (_m, index: string) => {
		const quote = quotes[Number.parseInt(index, 10)];
		return quote ? `\n\n${quote}\n\n` : "";
	});

	// 8. 空白归一：行内多空格压成一个，行尾去空白，空行最多留一个。
	text = text
		.split("\n")
		.map((line) =>
			line
				.replace(/[ \t\u00a0]+/g, " ")
				.replace(/\s+$/, "")
				.trimStart(),
		)
		.join("\n");
	text = text.replace(/\n{3,}/g, "\n\n").trim();
	// 强调标记里侧的空白（`** 粗体 **`）在笔记里渲染不出来，顺手收掉。
	text = text.replace(/\*\*\s*([^*\n]+?)\s*\*\*/g, "**$1**");
	return text;
}
