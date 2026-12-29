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
export const SEARCH_MATERIAL_MAX_CHARS = 12000;
/** 单条来源摘要最多多少字。 */
export const SEARCH_SNIPPET_MAX_CHARS = 1200;
/** 从页面正文里最多抽几行「像联系方式」的内容。 */
export const SEARCH_CONTACT_LINES_MAX = 8;

const EMAIL_LINE_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_LINE_RE = /\+?\d[\d\s().-]{5,}\d/;
const CHANNEL_LINE_RE = /(linkedin\.com\/|wa\.me\/|whatsapp|wechat|telegram|t\.me\/)/i;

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

/**
 * 页面正文里挑出像联系方式的行（邮箱 / 电话 / 领英 / WhatsApp 等渠道），
 * 去重、去掉过长行。用来把「联系页」里的关键信息带进提示词，而不整页塞进去。
 */
export function extractContactLines(content: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const rawLine of (content ?? "").split(/\r?\n/)) {
		const line = collapse(rawLine);
		if (!line || line.length > 300) continue;
		if (
			!EMAIL_LINE_RE.test(line) &&
			!CHANNEL_LINE_RE.test(line) &&
			!PHONE_LINE_RE.test(line)
		) {
			continue;
		}
		const key = line.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(line);
		if (out.length >= SEARCH_CONTACT_LINES_MAX) break;
	}
	return out;
}

/** 把一条 Search API 结果拼成提示词用的摘要：`summary`（模型可读）+ 正文里的联系方式行。 */
function hitSnippetOf(entry: Record<string, unknown>): string {
	const summary = collapse(asString(entry.summary) ?? asString(entry.snippet) ?? "");
	const content = asString(entry.content) ?? "";
	const lines = extractContactLines(content).filter(
		(line) => !summary.includes(line),
	);
	const parts = [summary, ...lines].filter((part) => part !== "");
	return parts.join("\n").slice(0, SEARCH_SNIPPET_MAX_CHARS);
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
		const snippet = collapse(hit.snippet).slice(0, SEARCH_SNIPPET_MAX_CHARS);
		const lines = [`[${included + 1}] ${collapse(hit.title) || hit.url} — ${hit.url}`];
		if (snippet) lines.push(`    ${snippet}`);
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
