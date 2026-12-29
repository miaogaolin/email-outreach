import { requestUrl } from "obsidian";
import {
	buildSearchApiBody,
	buildSearchEndpoint,
	isRetryableSearchStatus,
	mergeSearchHits,
	parseSearchResults,
	searchErrorMessage,
	type SearchHit,
} from "../core/web-search";
import { CanceledError, type CancelToken } from "./ai-client";
import type { Settings } from "./settings";

/**
 * 联网搜索来源。目前只有 DeepSeek 官方 Search API
 * （`POST {base}/v1/tools/search`，Bearer 鉴权，复用 AI 的地址与 Key）；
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

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1200, 2400];

class SearchHttpError extends Error {
	constructor(
		message: string,
		readonly retryable: boolean,
	) {
		super(message);
		this.name = "SearchHttpError";
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const timer = window.setTimeout(() => {
			if (settled) return;
			settled = true;
			reject(new Error(`联网搜索超时（${Math.round(timeoutMs / 1000)} 秒）`));
		}, timeoutMs);
		promise.then(
			(value) => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				reject(error);
			},
		);
	});
}

/** DeepSeek 官方 Search API（文本搜索）。 */
export class DeepSeekSearchProvider implements SearchProvider {
	readonly id = "deepseek";
	readonly label = "DeepSeek 官方联网搜索";

	constructor(private getSettings: () => Settings) {}

	async search(
		query: string,
		options: { token?: CancelToken } = {},
	): Promise<SearchHit[]> {
		const trimmed = (query ?? "").trim();
		if (!trimmed) return [];
		const settings = this.getSettings();
		const endpoint = buildSearchEndpoint(settings.apiBaseUrl);
		if (!endpoint) throw new Error("未设置 AI API 地址，无法联网搜索");
		const key = settings.apiKey.trim();
		if (!key) throw new Error("未设置 API Key，无法联网搜索");
		const body = JSON.stringify(buildSearchApiBody(trimmed));
		const timeoutMs = Math.min(60000, Math.max(10000, settings.timeoutMs));

		let lastError: Error | null = null;
		for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
			if (options.token?.canceled) throw new CanceledError();
			try {
				return await this.requestOnce(endpoint, key, body, timeoutMs);
			} catch (error) {
				if (error instanceof CanceledError) throw error;
				lastError = error instanceof Error ? error : new Error(String(error));
				// 408 / 429 / 5xx 与网络错误按官方建议等一会重试；其它 4xx 不重试
				const retryable =
					error instanceof SearchHttpError ? error.retryable : true;
				if (!retryable || attempt >= MAX_ATTEMPTS - 1) break;
				await delay(RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!);
			}
		}
		throw lastError ?? new Error("联网搜索失败");
	}

	private async requestOnce(
		endpoint: string,
		key: string,
		body: string,
		timeoutMs: number,
	): Promise<SearchHit[]> {
		const response = await withTimeout(
			requestUrl({
				url: endpoint,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${key}`,
				},
				body,
				throw: false,
			}),
			timeoutMs,
		);
		if (response.status >= 200 && response.status < 300) {
			let data: unknown = null;
			try {
				data = response.json;
			} catch {
				data = null;
			}
			return parseSearchResults(data).hits;
		}
		throw new SearchHttpError(
			searchErrorMessage(response.status, response.text ?? ""),
			isRetryableSearchStatus(response.status),
		);
	}
}

export function searchProviders(getSettings: () => Settings): SearchProvider[] {
	return [new DeepSeekSearchProvider(getSettings)];
}

export function defaultSearchProvider(
	getSettings: () => Settings,
): SearchProvider {
	return searchProviders(getSettings)[0]!;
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
	let emptyCount = 0;
	let errorCount = 0;
	let firstError = "";
	for (const query of queries) {
		if (token?.canceled) throw new CanceledError();
		try {
			const hits = await provider.search(query, { token });
			if (hits.length === 0) emptyCount++;
			collected.push(...hits);
		} catch (error) {
			if (error instanceof CanceledError) throw error;
			errorCount++;
			if (!firstError) {
				firstError = error instanceof Error ? error.message : String(error);
			}
		}
	}
	// 面向用户的提示不暴露内部查询语句（site:… contact email）与每条查询的结果；
	// 只有整体没拿到任何结果、或部分查询失败时才给一句汇总提示。
	if (collected.length === 0) {
		if (errorCount > 0) {
			warnings.push(
				`联网搜索暂时不可用${firstError ? `：${firstError}` : ""}。将只使用你自己粘贴的内容。`,
			);
		} else if (emptyCount > 0) {
			warnings.push("联网搜索没有找到结果，将只使用你自己粘贴的内容。");
		}
	} else if (errorCount > 0) {
		warnings.push("部分联网搜索失败，已使用其余搜索结果。");
	}
	return { hits: mergeSearchHits(collected), warnings };
}
