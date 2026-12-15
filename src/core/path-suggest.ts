/**
 * 设置页「文件路径」输入框的候选路径：模糊匹配当前 vault 的文件与目录。
 *
 * 纯函数：候选清单由调用方从 vault 读好传进来，`src/core` 不碰 Obsidian API。
 * 匹配规则：
 * - 大小写不敏感，按字符顺序模糊匹配（"ai" 能匹配 "AI 邮件开发"、"Email Instructions"）；
 * - 查询里带 `/` 时，先按目录前缀缩小范围（"客户/abc" 只在 `3. Project/客户/` 下找）；
 * - 优先匹配文件名本身 / 路径前缀，越短越靠前；
 * - 目录也是候选（用户可选中目录继续往里输），文件夹字段只列目录。
 */

export type PathKind = "file" | "folder";

export interface PathEntry {
	/** vault 内的相对路径，不含开头斜杠；文件夹不带结尾斜杠。 */
	path: string;
	kind: PathKind;
}

/**
 * - `file`：文件字段。匹配的文件 + 目录（选中目录会补 `/` 继续往里选）；
 * - `folder`：目录字段，只列目录；
 * - `both`：文件和目录都列。
 */
export type PathSuggestMode = "file" | "folder" | "both";

export interface PathSuggestOptions {
	mode?: PathSuggestMode;
	/** 只保留这些扩展名的文件（如 `["md"]`）；不传 = 任意文件。 */
	extensions?: string[];
	limit?: number;
}

export interface PathSuggestion extends PathEntry {
	score: number;
}

const DEFAULT_LIMIT = 50;
const SEPARATOR_RE = /[\s/\\\-_.,()[\]]/;

/** 归一化用户输入：去首尾空白 / 引号 / 双链 / 开头斜杠，反斜杠转 `/`。 */
export function normalizePathQuery(raw: string): string {
	let value = (raw ?? "").trim();
	const link = /^!?\[\[([^\]]+)\]\]$/.exec(value);
	if (link) value = (link[1] ?? "").split("|")[0]!.split("#")[0]!.trim();
	return value
		.replace(/\\/g, "/")
		.replace(/^\.\/+/, "")
		.replace(/^\/+/, "")
		.replace(/\/{2,}/g, "/");
}

/** 字符顺序模糊匹配打分；匹配不上返回 null。 */
export function fuzzyScore(query: string, target: string): number | null {
	const q = query.toLowerCase();
	const t = target.toLowerCase();
	if (!q) return 0;
	if (q === t) return 1000;
	let score = 0;
	let ti = 0;
	let prev = -2;
	for (let i = 0; i < q.length; i++) {
		const ch = q[i]!;
		const found = t.indexOf(ch, ti);
		if (found === -1) return null;
		score += 10;
		if (found === prev + 1) score += 8;
		if (found === 0 || SEPARATOR_RE.test(t[found - 1] ?? "")) score += 12;
		score -= Math.min(found, 60) * 0.1;
		prev = found;
		ti = found + 1;
	}
	return score;
}

function matchesExtensions(path: string, extensions?: string[]): boolean {
	if (!extensions || extensions.length === 0) return true;
	const lower = path.toLowerCase();
	return extensions.some((ext) => {
		const suffix = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
		return lower.endsWith(suffix);
	});
}

function allowsEntry(entry: PathEntry, options: PathSuggestOptions): boolean {
	const mode = options.mode ?? "both";
	if (entry.kind === "file") {
		if (mode === "folder") return false;
		return matchesExtensions(entry.path, options.extensions);
	}
	// 目录：file 模式也保留，方便用户选中目录继续往里输入
	return true;
}

function scoreEntry(
	entry: PathEntry,
	query: string,
	dirScope: string,
): number | null {
	const lowerPath = entry.path.toLowerCase();
	const base = lowerPath.slice(lowerPath.lastIndexOf("/") + 1);
	const matchQuery = query;
	if (!matchQuery) {
		// 空查询：按目录层级 + 路径排序
		if (dirScope && !lowerPath.startsWith(dirScope)) return null;
		const depth = lowerPath.split("/").length;
		return -depth * 10 - lowerPath.length * 0.01;
	}
	const full = fuzzyScore(matchQuery, lowerPath);
	if (full === null) return null;
	let score = full;
	if (base === matchQuery.toLowerCase()) score += 200;
	else if (base.startsWith(matchQuery.toLowerCase())) score += 120;
	else if (base.includes(matchQuery.toLowerCase())) score += 60;
	if (lowerPath.startsWith(matchQuery.toLowerCase())) score += 80;
	if (dirScope) score += 100;
	score -= lowerPath.length * 0.15;
	return score;
}

/**
 * 从候选清单里挑出模糊匹配查询的路径，按相关度排序。
 * 空查询返回层级最浅的前若干条（方便直接浏览根目录）。
 */
export function suggestPaths(
	rawQuery: string,
	entries: PathEntry[],
	options: PathSuggestOptions = {},
): PathSuggestion[] {
	const limit = options.limit ?? DEFAULT_LIMIT;
	const query = normalizePathQuery(rawQuery);
	const candidates = entries.filter((entry) => allowsEntry(entry, options));
	if (candidates.length === 0) return [];

	const slash = query.lastIndexOf("/");
	let dirScope = "";
	let nameQuery = query;
	let pool = candidates;
	if (slash >= 0) {
		const prefix = query.slice(0, slash + 1).toLowerCase();
		const inScope = candidates.filter((entry) =>
			entry.path.toLowerCase().startsWith(prefix),
		);
		if (inScope.length > 0) {
			dirScope = prefix;
			nameQuery = query.slice(slash + 1);
			pool = inScope;
		}
	}

	const scored: PathSuggestion[] = [];
	for (const entry of pool) {
		const score = scoreEntry(entry, nameQuery, dirScope);
		if (score === null) continue;
		scored.push({ ...entry, score });
	}
	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return a.path.localeCompare(b.path);
	});
	return scored.slice(0, limit);
}

/**
 * 选中候选后写进输入框的文本：
 * 文件字段里选中目录时补一个 `/`，让用户接着输入子路径；其它情况直接写路径。
 */
export function pathSuggestionInsertText(
	entry: PathEntry,
	mode: PathSuggestMode = "both",
): string {
	if (entry.kind === "folder" && mode !== "folder") return `${entry.path}/`;
	return entry.path;
}
