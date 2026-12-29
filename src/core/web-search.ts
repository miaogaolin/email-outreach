import { parseWebsiteValue } from "./website";

/**
 * 联网查找联系人用到的搜索纯逻辑：拼查询、拼 DeepSeek Search API 的地址与
 * 请求体、解析返回、合并去重、渲染成提示词材料。不依赖 Obsidian，也不发请求
 * （发请求在 `src/obsidian/web-search.ts`）。
 *
 * 官方接口：`POST https://api.deepseek.com/v1/tools/search`
 * - 请求体：`{ type: "text", query, count, need_content }`
 * - 响应：`{ type: "text", results: [{ title, url, snippet, summary, content, ... }] }`
 * - 按成功请求计费（返回 200 且 results 非空才计费），与返回条数无关
 */

export interface SearchHit {
	title: string;
	url: string;
	snippet: string;
}

/** 一次搜索向 Search API 要几条结果（`count`，官方允许 1–50）。 */
export const SEARCH_MAX_HITS = 8;
/** 一次运行最多发几条查询（每条都是一次计费请求）。 */
export const SEARCH_MAX_QUERIES = 2;
/** 渲染进提示词的搜索材料最多多少字。 */
export const SEARCH_MATERIAL_MAX_CHARS = 24000;
/** 单条来源摘要最多多少字（summary + 正文摘录 + 联系方式行；联系方式行不会被截掉）。 */
export const SEARCH_SNIPPET_MAX_CHARS = 4200;
/** 官方 `summary` 给模型的部分最多取多少字（留出位置给正文摘录与联系方式行）。 */
export const SEARCH_SUMMARY_MAX_CHARS = 1200;
/** 页面正文摘录最多多少字（让人名、岗位、部门这些不在联系方式旁边的信息也能给到模型）。 */
export const SEARCH_CONTENT_MAX_CHARS = 1600;
/** 从页面正文里最多抽几条带上下文的联系方式行。 */
export const SEARCH_CONTACT_LINES_MAX = 12;
/** 单条来源最多保留多少个邮箱 / 渠道链接 / 电话。 */
export const SEARCH_HIGHLIGHT_EMAILS_MAX = 12;
export const SEARCH_HIGHLIGHT_CHANNELS_MAX = 12;
export const SEARCH_HIGHLIGHT_PHONES_MAX = 8;
/** 联系方式上下文行最多保留多少字。 */
export const SEARCH_CONTEXT_MAX_CHARS = 240;

const EMAIL_GLOBAL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAILTO_RE = /mailto:([^"'?<>\s)]+)/gi;
const CHANNEL_URL_RE =
	/(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:linkedin\.com|wa\.me|whatsapp\.com|t\.me|instagram\.com|facebook\.com|twitter\.com|x\.com)\/[^\s"'<>()\]]*/gi;
const PHONE_GLOBAL_RE = /\+?\d[\d\s().-]{5,}\d/g;
/** 邮箱形状的误报（图片倍图、静态资源）：`icon@2x.png` 这种不能算邮箱。 */
const FILE_EXT_TLDS = new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"svg",
	"ico",
	"css",
	"js",
	"json",
	"woff",
	"woff2",
	"ttf",
	"avif",
]);

function collapse(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function asString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 归一成可用的 http(s) 地址；不是 http(s) 或解析不了返回 null。 */
export function normalizeSearchUrl(raw: string | null | undefined): string | null {
	const value = (raw ?? "").trim();
	if (!value) return null;
	let candidate = value;
	if (candidate.startsWith("//")) candidate = `https:${candidate}`;
	try {
		const url = new URL(candidate);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		return url.toString();
	} catch {
		return null;
	}
}

/** 客户官网的域名（去掉协议与 `www.`）；没有官网或不是网址返回空串。 */
export function websiteDomain(raw: string | null | undefined): string {
	const link = parseWebsiteValue(raw ?? "");
	if (!link) return "";
	try {
		return new URL(link.href).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return "";
	}
}

/**
 * 拼搜索查询（最多 2 条，不发 AI 请求）：
 * ① 有官网时用官方支持的 `site:` 限定在客户官网找联系页，没有官网就用公司名找；
 * ② 公司名 + 采购/联系人关键词（找 LinkedIn、名录等站外来源）。
 */
export function buildSearchQueries(info: {
	customerName: string;
	website?: string | null;
}): string[] {
	const name = collapse(info.customerName ?? "");
	const domain = websiteDomain(info.website ?? "");
	const out: string[] = [];
	const push = (query: string): void => {
		const text = collapse(query);
		if (!text) return;
		if (out.length >= SEARCH_MAX_QUERIES) return;
		if (out.some((item) => item.toLowerCase() === text.toLowerCase())) return;
		out.push(text);
	};
	if (domain) push(`site:${domain} contact email`);
	else if (name) push(`"${name}" contact email`);
	if (name) push(`"${name}" purchasing manager OR procurement OR buyer email`);
	return out;
}

/** Search API 的地址：与 chat 端点同源（`{base}/v1/tools/search`）。 */
export function buildSearchEndpoint(baseUrl: string): string {
	const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
	if (!trimmed) return "";
	const base = trimmed.replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
	if (/\/v1$/i.test(base)) return `${base}/tools/search`;
	return `${base}/v1/tools/search`;
}

/** Search API 的请求体（`type` 固定 text；`need_content` 让返回带页面正文）。 */
export function buildSearchApiBody(
	query: string,
	options: { count?: number; needContent?: boolean } = {},
): Record<string, unknown> {
	const count = Math.min(50, Math.max(1, Math.round(options.count ?? SEARCH_MAX_HITS)));
	return {
		type: "text",
		query: query.trim(),
		count,
		need_content: options.needContent ?? true,
	};
}

/** 解码常见 HTML 实体（邮箱常被写成 `&#64;` / `&commat;`）。 */
export function decodeHtmlEntities(text: string): string {
	return (text ?? "")
		.replace(/&#(\d+);/g, (_match, code: string) => {
			const point = Number(code);
			return Number.isFinite(point) && point > 0 && point < 0x10ffff
				? String.fromCodePoint(point)
				: "";
		})
		.replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => {
			const point = Number.parseInt(code, 16);
			return Number.isFinite(point) && point > 0 && point < 0x10ffff
				? String.fromCodePoint(point)
				: "";
		})
		.replace(/&commat;/gi, "@")
		.replace(/&period;/gi, ".")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&");
}

/**
 * 把常见邮箱混淆写法归一回来：`sales [at] acme [dot] com`、`sales(at)acme.com`、
 * `sales @ acme . com`、`&#64;` 都变回 `sales@acme.com`；`mailto:` 前缀也拆掉。
 * 用来做匹配与校验，不改变原文展示。
 */
export function normalizeContactText(text: string): string {
	let out = decodeHtmlEntities(text ?? "")
		.replace(/\s*[\[\(\{]\s*at\s*[\]\)\}]\s*/gi, "@")
		.replace(/\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*/gi, ".")
		.replace(/mailto:/gi, "");
	// `sales @ acme . com`：只在 本地部分@域名.后缀 的形状下收紧空格
	out = out.replace(
		/([A-Za-z0-9._%+'-]+)\s*@\s*([A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)+)/g,
		(_match, user: string, host: string) =>
			`${user}@${host.replace(/\s*\.\s*/g, ".")}`,
	);
	return out;
}

/** 邮箱形状的字符串是不是文件（`icon@2x.png`）而不是邮箱。 */
export function isFileShapedEmail(value: string): boolean {
	const tld = value.split(".").pop()?.toLowerCase() ?? "";
	return FILE_EXT_TLDS.has(tld);
}

const URL_ANY_RE = /https?:\/\/[^\s"'<>)\]]+/gi;

export interface LooseContacts {
	/** 去掉邮箱 / 电话 / 链接后的剩余文字。 */
	text: string;
	emails: string[];
	phones: string[];
	urls: string[];
}

/** 摘走联系方式后剩下的孤立标签词（`邮箱：`、`Tel:` 这类）。 */
const CONTACT_LABEL_WORD =
	"(?:邮箱|邮件|e-?mail|mail|电话|手机|tel|phone|mobile|传真|fax|网址|网站|官网|主页|website|web|homepage|whatsapp|linkedin|联系方式|contact)";
const DATE_LIKE_RE = /^(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}$/;

function isLikelyDate(value: string): boolean {
	const text = collapse(value);
	if (DATE_LIKE_RE.test(text)) return true;
	// 20250601 这种连写日期不是电话
	const digits = text.replace(/\D/g, "");
	return /^\d{8}$/.test(digits) && /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(digits);
}

function cleanResidualLabels(text: string): string {
	let out = text;
	const withColon = new RegExp(`${CONTACT_LABEL_WORD}\\s*[:：]`, "gi");
	const atEdge = new RegExp(
		`(^|[\\s·•|,，;；/\\\\-])${CONTACT_LABEL_WORD}(?=$|[\\s·•|,，;；/\\\\-])`,
		"gi",
	);
	for (let i = 0; i < 4; i++) {
		const before = out;
		out = out.replace(withColon, " ");
		out = out.replace(atEdge, "$1 ");
		if (out === before) break;
	}
	return out;
}

/**
 * 从一段自由文本里把邮箱 / 电话 / 链接拆出来（用于把写错位置的邮箱从 `name` 或
 * `note` 里挪回对应字段）。混淆写法 `name [at] host [dot] com` 会归一成正常邮箱。
 */
export function stripLooseContacts(text: string): LooseContacts {
	const source = normalizeContactText(text ?? "");
	let rest = source;
	const emails: string[] = [];
	const phones: string[] = [];
	const urls: string[] = [];
	const seenEmails = new Set<string>();
	const seenPhones = new Set<string>();
	const seenUrls = new Set<string>();

	const takeUrls = (match: string): string => {
		const cleaned = match.replace(/[.,;:]+$/g, "");
		const url = normalizeSearchUrl(cleaned);
		if (!url) return match;
		if (!seenUrls.has(url.toLowerCase())) {
			seenUrls.add(url.toLowerCase());
			urls.push(url);
		}
		return " ";
	};
	rest = rest.replace(URL_ANY_RE, takeUrls);
	rest = rest.replace(CHANNEL_URL_RE, takeUrls);

	rest = rest.replace(EMAIL_GLOBAL_RE, (match) => {
		const cleaned = match.replace(/[.,;:]+$/g, "");
		if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(cleaned)) {
			return match;
		}
		if (isFileShapedEmail(cleaned)) return match;
		const key = cleaned.toLowerCase();
		if (!seenEmails.has(key)) {
			seenEmails.add(key);
			emails.push(cleaned);
		}
		return " ";
	});

	rest = rest.replace(PHONE_GLOBAL_RE, (match, offset: number, whole: string) => {
		const value = collapse(match);
		if (isLikelyDate(value)) return match;
		const digits = value.replace(/\D/g, "");
		if (digits.length < 7 || digits.length > 15) return match;
		const around = whole.slice(Math.max(0, offset - 1), offset + match.length + 1);
		if (around.includes("@")) return match;
		if (!seenPhones.has(digits)) {
			seenPhones.add(digits);
			phones.push(value);
		}
		return " ";
	});

	let cleanedText = cleanResidualLabels(rest);
	// 邮箱从 `<a@b.com>` / `(a@b.com)` 里摘走后剩下的空括号
	cleanedText = cleanedText
		.replace(/<\s*>/g, " ")
		.replace(/\(\s*\)/g, " ")
		.replace(/（\s*）/g, " ")
		.replace(/\[\s*\]/g, " ")
		.replace(/\{\s*\}/g, " ");
	cleanedText = collapse(cleanedText)
		.replace(/^[\s:：,，;；|·•\-—/\\]+/, "")
		.replace(/[\s:：,，;；|·•\-—/\\]+$/, "");
	return { text: cleanedText, emails, phones, urls };
}

export interface SearchHighlights {
	emails: string[];
	phones: string[];
	channels: string[];
	/** 带上下文的一行（包含上面某个邮箱 / 链接），让模型看出它属于谁。 */
	lines: string[];
	/** 去掉标签、解实体、归一混淆写法后的整段纯文本（给提示词当正文摘录用）。 */
	plainText: string;
}

/** 页面正文转成给模型看的纯文本（去标签、解实体、归一邮箱混淆写法、折叠空白）。 */
export function plainSearchText(raw: string): string {
	const noTags = (raw ?? "").replace(/<[^>]*>/g, " ");
	return collapse(normalizeContactText(noTags));
}

/** 把匹配位置前后的文字拼成一行上下文，截到 `SEARCH_CONTEXT_MAX_CHARS`。 */
function contextAround(
	text: string,
	start: number,
	end: number,
): string {
	const before = text.slice(Math.max(0, start - 110), start);
	const after = text.slice(end, Math.min(text.length, end + 110));
	const raw = `${before}${text.slice(start, end)}${after}`;
	const line = collapse(raw).replace(/^[\s,;:|-]+|[\s,;:|-]+$/g, "");
	if (line.length <= SEARCH_CONTEXT_MAX_CHARS) return line;
	return line.slice(0, SEARCH_CONTEXT_MAX_CHARS).trim();
}

/**
 * 从 Search API 返回的页面正文里挑出联系方式：邮箱 / 渠道链接 / 电话，
 * 以及包着它们的上下文行。
 *
 * 不能按「行」切：真实页面常常是一整行压缩 HTML、或者整段没有换行；
 * 所以先解实体 + 拆掉标签 + 归一混淆，再全局匹配。邮箱优先，不会被
 * 一堆手机号 / 数字挤掉；`icon@2x.png` 这类静态资源不算邮箱。
 */
export function extractContactHighlights(content: string): SearchHighlights {
	const rawContent = content ?? "";
	const emails: string[] = [];
	const seenEmails = new Set<string>();
	const addEmail = (value: string): void => {
		const email = value.trim().replace(/[.,;:]+$/g, "");
		if (!email || emails.length >= SEARCH_HIGHLIGHT_EMAILS_MAX) return;
		if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) return;
		if (isFileShapedEmail(email)) return;
		const key = email.toLowerCase();
		if (seenEmails.has(key)) return;
		seenEmails.add(key);
		emails.push(email);
	};

	// mailto: 里的地址在拆标签时会丢，先单独收一遍
	for (const match of rawContent.matchAll(MAILTO_RE)) {
		let target = match[1] ?? "";
		try {
			target = decodeURIComponent(target);
		} catch {
			// 保持原样
		}
		addEmail(decodeHtmlEntities(target));
	}

	const noTags = rawContent.replace(/<[^>]*>/g, " ");
	const normalized = normalizeContactText(noTags);
	const plain = collapse(normalized);

	const emailMatches: Array<{ value: string; start: number; end: number }> = [];
	for (const match of plain.matchAll(EMAIL_GLOBAL_RE)) {
		const value = (match[0] ?? "").replace(/[.,;:]+$/g, "");
		addEmail(value);
		if (!seenEmails.has(value.toLowerCase())) continue;
		const start = match.index ?? 0;
		emailMatches.push({ value, start, end: start + value.length });
		if (emailMatches.length >= SEARCH_HIGHLIGHT_EMAILS_MAX) break;
	}

	const channels: string[] = [];
	const seenChannels = new Set<string>();
	const channelMatches: Array<{ value: string; start: number; end: number }> = [];
	for (const match of plain.matchAll(CHANNEL_URL_RE)) {
		const value = (match[0] ?? "").replace(/[.,;:]+$/g, "");
		if (!value || channels.length >= SEARCH_HIGHLIGHT_CHANNELS_MAX) continue;
		const url = normalizeSearchUrl(value);
		if (!url) continue;
		const key = url.toLowerCase();
		if (seenChannels.has(key)) continue;
		seenChannels.add(key);
		channels.push(url);
		const start = match.index ?? 0;
		channelMatches.push({ value, start, end: start + value.length });
	}

	const phones: string[] = [];
	const seenPhones = new Set<string>();
	for (const match of plain.matchAll(PHONE_GLOBAL_RE)) {
		if (phones.length >= SEARCH_HIGHLIGHT_PHONES_MAX) break;
		const value = collapse(match[0] ?? "");
		if (isLikelyDate(value)) continue;
		const digits = value.replace(/\D/g, "");
		if (digits.length < 7 || digits.length > 15) continue;
		// 纯数字串里夹着 @ 的是邮箱的一部分，不当电话
		const start = match.index ?? 0;
		const around = plain.slice(Math.max(0, start - 1), start + value.length + 1);
		if (around.includes("@")) continue;
		if (seenPhones.has(digits)) continue;
		seenPhones.add(digits);
		phones.push(value);
	}

	const lines: string[] = [];
	const seenLines = new Set<string>();
	const pushLine = (line: string): void => {
		const key = line.toLowerCase();
		if (!line || seenLines.has(key)) return;
		if (lines.length >= SEARCH_CONTACT_LINES_MAX) return;
		seenLines.add(key);
		lines.push(line);
	};
	for (const item of emailMatches) {
		pushLine(contextAround(plain, item.start, item.end));
	}
	for (const item of channelMatches) {
		pushLine(contextAround(plain, item.start, item.end));
	}
	return { emails, phones, channels, lines, plainText: plain };
}

/** 把一条 Search API 结果拼成提示词用的摘要：`summary` + 正文摘录 + 正文里的全部联系方式。 */
function hitSnippetOf(entry: Record<string, unknown>): string {
	const summary = collapse(asString(entry.summary) ?? (asString(entry.snippet) ?? ""));
	const content = asString(entry.content) ?? "";
	// 联系方式的抽取覆盖 summary + 正文：邮箱只出现在 summary 里、或 summary
	// 被截断时必须还能从「页面上的联系方式」里拿到，不能丢。
	const highlights = extractContactHighlights(
		[summary, content].filter((part) => part.trim() !== "").join("\n"),
	);
	const lineText = highlights.lines.join(" | ");
	// 只有 mailto 没有可见文字、或上下文行没包住的邮箱 / 渠道 / 电话，单独补上
	const extra: string[] = [];
	for (const value of [
		...highlights.emails,
		...highlights.channels,
		...highlights.phones,
	]) {
		if (!lineText.includes(value) && !extra.includes(value)) extra.push(value);
	}
	const contactParts = [...highlights.lines, ...extra];
	const contactBlock =
		contactParts.length > 0 ? `页面上的联系方式：${contactParts.join(" | ")}` : "";
	// 先给联系方式预留预算，任何情况下都不让摘要 / 正文摘录把它挤掉
	const headBudget = Math.max(
		240,
		SEARCH_SNIPPET_MAX_CHARS - (contactBlock ? contactBlock.length + 1 : 0),
	);
	const headParts: string[] = [];
	if (summary) {
		headParts.push(`摘要：${summary.slice(0, SEARCH_SUMMARY_MAX_CHARS)}`);
	}
	const plainContent = plainSearchText(content);
	if (plainContent) {
		// 正文摘录常包含联系人姓名 / 岗位 / 部门，这些信息不在联系方式附近时会丢
		headParts.push(`页面正文：${plainContent.slice(0, SEARCH_CONTENT_MAX_CHARS)}`);
	}
	const head = headParts.join("\n").slice(0, headBudget);
	return [head, contactBlock].filter((part) => part !== "").join("\n");
}

export interface SearchApiParseResult {
	hits: SearchHit[];
	warnings: string[];
}

/**
 * 解析 Search API 的响应体：取 `results`，丢弃非 http(s) URL，按 URL 去重。
 * 每条命中保留 `title` / `url` / `snippet`（`summary` 优先 + 正文里的联系方式行）。
 */
export function parseSearchResults(data: unknown): SearchApiParseResult {
	const warnings: string[] = [];
	if (!isRecord(data) || !Array.isArray(data.results)) {
		return { hits: [], warnings: ["搜索返回内容缺少 results 数组"] };
	}
	const hits: SearchHit[] = [];
	for (const item of data.results) {
		const entry = isRecord(item) ? item : {};
		const rawUrl = asString(entry.url) ?? "";
		const url = normalizeSearchUrl(rawUrl);
		if (!url) {
			warnings.push(`搜索结果 URL 不合法，已跳过：${rawUrl || "（空）"}`);
			continue;
		}
		hits.push({
			title: asString(entry.title) ?? url,
			url,
			snippet: hitSnippetOf(entry),
		});
	}
	return { hits: mergeSearchHits(hits), warnings };
}

/** 搜索失败时给用户看的错误信息（尽量取官方 `error.message`）。 */
export function searchErrorMessage(status: number, bodyText: string): string {
	let detail = "";
	try {
		const parsed = JSON.parse(bodyText);
		if (isRecord(parsed) && isRecord(parsed.error)) {
			detail = asString(parsed.error.message) ?? "";
		}
	} catch {
		detail = bodyText.trim().slice(0, 300);
	}
	if (!detail) detail = bodyText.trim().slice(0, 300);
	const suffix = detail ? `：${detail}` : "";
	if (status === 401) return `DeepSeek Search API 鉴权失败（401）${suffix}`;
	if (status === 402) return `DeepSeek 账户余额不足（402）${suffix}`;
	if (status === 429) return `DeepSeek Search API 超出 QPS 限制（429）${suffix}`;
	return `DeepSeek Search API 返回 ${status}${suffix}`;
}

/** 官方建议：408 / 429 / 5xx 等一会重试；其它 4xx 不要重试。 */
export function isRetryableSearchStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

/** 搜索来源按 URL 去重、清洗空白，最多保留 `limit` 条。 */
export function mergeSearchHits(
	hits: readonly SearchHit[],
	limit: number = SEARCH_MAX_HITS,
): SearchHit[] {
	const out: SearchHit[] = [];
	const seen = new Set<string>();
	for (const hit of hits) {
		const url = normalizeSearchUrl(hit?.url ?? "");
		if (!url) continue;
		if (seen.has(url)) continue;
		seen.add(url);
		out.push({
			title: collapse(hit?.title ?? "") || url,
			url,
			snippet: collapse(hit?.snippet ?? "").slice(0, SEARCH_SNIPPET_MAX_CHARS),
		});
		if (out.length >= Math.max(1, limit)) break;
	}
	return out;
}

/**
 * 把来源渲染成提示词里的 `WEB_RESULTS` 材料：每条 `[n] 标题 — URL` + 缩进摘要。
 * 超出总长上限时截断并标记，避免把整段提示词撑爆。
 */
export function formatSearchMaterial(
	hits: readonly SearchHit[],
	maxChars: number = SEARCH_MATERIAL_MAX_CHARS,
): { text: string; truncated: boolean; included: number } {
	const blocks: string[] = [];
	let used = 0;
	let truncated = false;
	let included = 0;
	for (const hit of hits) {
		const snippet = hit.snippet
			.split(/\r?\n/)
			.map((line) => collapse(line))
			.filter((line) => line !== "")
			.join("\n")
			.slice(0, SEARCH_SNIPPET_MAX_CHARS);
		const lines = [`[${included + 1}] ${collapse(hit.title) || hit.url} — ${hit.url}`];
		if (snippet) {
			lines.push(
				snippet
					.split("\n")
					.map((line) => `    ${line}`)
					.join("\n"),
			);
		}
		const block = lines.join("\n");
		if (used + block.length + 2 > maxChars) {
			truncated = true;
			break;
		}
		blocks.push(block);
		used += block.length + 2;
		included++;
	}
	return { text: blocks.join("\n\n"), truncated, included };
}
