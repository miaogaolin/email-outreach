import {
	AIError,
	CanceledError,
	type AIClient,
	type CancelToken,
} from "./ai-client";
import {
	WEB_SEARCH_SYSTEM_PROMPT,
	buildWebSearchUserPrompt,
	mergeSearchHits,
	parseSearchSources,
	type SearchHit,
} from "../core/web-search";

/**
 * 联网搜索来源。目前只有 DeepSeek 官方联网（chat 接口 + 联网工具）；
 * 以后要接别的来源，在这里加一个 `SearchProvider` 实现并登记到
 * `searchProviders()`，弹窗与设置页的测试按钮都不用改。
 */
export interface SearchProvider {
	id: string;
	label: string;
	search(query: string, options?: { token?: CancelToken }): Promise<SearchHit[]>;
}

export interface WebSearchRunResult {
	hits: SearchHit[];
	warnings: string[];
}

/** 服务端是不是在报「不认识 tools / web_search 这类字段」，用于决定要不要回退。 */
function isUnsupportedWebSearchError(message: string): boolean {
	return /web_search|\btools?\b|unknown (field|param)|unsupported|not support/i.test(
		message,
	);
}

/** DeepSeek 官方联网：复用 AI 的地址 / Key / 模型，在 chat 请求里带联网工具。 */
export class DeepSeekSearchProvider implements SearchProvider {
	readonly id = "deepseek";
	readonly label = "DeepSeek 官方联网";

	constructor(private client: AIClient) {}

	async search(
		query: string,
		options: { token?: CancelToken } = {},
	): Promise<SearchHit[]> {
		const trimmed = query.trim();
		if (!trimmed) return [];
		const user = buildWebSearchUserPrompt(trimmed);
		const meta = {
			kind: "contact-search-web" as const,
			label: `联网搜索 · ${trimmed.slice(0, 40)}`,
		};
		let raw: string;
		try {
			raw = await this.client.complete(
				WEB_SEARCH_SYSTEM_PROMPT,
				user,
				options.token,
				meta,
				{ tools: [{ type: "web_search" }] },
			);
		} catch (error) {
			if (error instanceof CanceledError) throw error;
			if (
				!(error instanceof AIError) ||
				!isUnsupportedWebSearchError(error.message)
			) {
				throw error;
			}
			// 服务端不认 tools 参数时，用 enable_search 字段再试一次；两次都失败原样抛错。
			raw = await this.client.complete(
				WEB_SEARCH_SYSTEM_PROMPT,
				user,
				options.token,
				meta,
				{ extraBody: { enable_search: true } },
			);
		}
		return parseSearchSources(raw).hits;
	}
}

export function searchProviders(client: AIClient): SearchProvider[] {
	return [new DeepSeekSearchProvider(client)];
}

export function defaultSearchProvider(client: AIClient): SearchProvider {
	return searchProviders(client)[0]!;
}

/**
 * 跑一批查询并合并去重。单个查询失败只记 warning 不抛出（调用方还可以
 * 用用户粘贴的内容继续抽取）；取消则向上抛。
 */
export async function runWebSearch(
	provider: SearchProvider,
	queries: readonly string[],
	token?: CancelToken,
): Promise<WebSearchRunResult> {
	const collected: SearchHit[] = [];
	const warnings: string[] = [];
	for (const query of queries) {
		if (token?.canceled) throw new CanceledError();
		try {
			const hits = await provider.search(query, { token });
			if (hits.length === 0) {
				warnings.push(`联网搜索没有返回结果：${query}`);
			}
			collected.push(...hits);
		} catch (error) {
			if (error instanceof CanceledError) throw error;
			warnings.push(
				`联网搜索失败：${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	return { hits: mergeSearchHits(collected), warnings };
}
