/**
 * 工作台常驻搜索：对客户（文件名）和官网属性做大小写不敏感的模糊匹配。
 * 纯函数，不依赖 Obsidian，方便单测。
 */

import { fuzzyScore } from "./path-suggest";
import { isWebsiteProperty, parseWebsiteValue } from "./website";

export interface SearchableCustomer {
	/** 客户名（即客户笔记的文件名，不含扩展名）。 */
	name: string;
	/** 客户笔记 frontmatter。 */
	fm: Record<string, unknown>;
}

function textValues(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(textValues);
	if (typeof value === "string") {
		const text = value.trim();
		return text ? [text] : [];
	}
	if (typeof value === "number" && Number.isFinite(value)) {
		return [String(value)];
	}
	return [];
}

/** 找出 frontmatter 里所有官网属性值（原始文本 + 归一化后的链接）。 */
export function websiteSearchTexts(
	fm: Record<string, unknown>,
): string[] {
	const texts: string[] = [];
	for (const [key, value] of Object.entries(fm)) {
		if (!isWebsiteProperty(key)) continue;
		for (const text of textValues(value)) {
			texts.push(text);
			const link = parseWebsiteValue(text);
			if (link && link.href !== text) texts.push(link.href);
		}
	}
	return texts;
}

/** 客户是否匹配搜索词：只匹配客户名（文件名）和官网，空查询 = 全部匹配。 */
export function matchesWorkbenchSearch(
	customer: SearchableCustomer,
	query: string,
): boolean {
	const trimmed = query.trim();
	if (!trimmed) return true;
	if (fuzzyScore(trimmed, customer.name) !== null) return true;
	return websiteSearchTexts(customer.fm).some(
		(text) => fuzzyScore(trimmed, text) !== null,
	);
}

/** 按搜索词过滤客户列表，保持原顺序。 */
export function filterCustomersBySearch<T extends SearchableCustomer>(
	customers: T[],
	query: string,
): T[] {
	const trimmed = query.trim();
	if (!trimmed) return customers.slice();
	return customers.filter((customer) =>
		matchesWorkbenchSearch(customer, trimmed),
	);
}
