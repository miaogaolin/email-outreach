/**
 * 邮件正文里的 Obsidian 双链：`![[...]]`（嵌入）与 `[[...]]`（链接）。
 *
 * 这里只做纯文本解析、检查与光标处的补全 token 计算；附件路径解析、
 * 预览渲染与发送渲染分别由调用方注入。
 */

import { isImagePath } from "./mime-types";

export interface BodyWikiLinkRef {
	/** 原始写法，例如 `![[附件/手套.png|手套]]`。 */
	raw: string;
	/** `[[...]]` 内的原文（含 alias / #heading）。 */
	inner: string;
	/** 去掉 `|alias` 与 `#heading` 后的目标。 */
	target: string;
	alias: string | null;
	heading: string | null;
	embed: boolean;
	/** 在正文里的起止下标（end 不含）。 */
	start: number;
	end: number;
}

const BODY_WIKI_LINK_RE = /(!?)\[\[([^\]\n]+)\]\]/g;

export function parseWikiLinkInner(inner: string): {
	target: string;
	alias: string | null;
	heading: string | null;
} {
	const pipe = inner.indexOf("|");
	const beforePipe = pipe >= 0 ? inner.slice(0, pipe) : inner;
	const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() || null : null;
	const hash = beforePipe.indexOf("#");
	const target = (hash >= 0 ? beforePipe.slice(0, hash) : beforePipe).trim();
	const heading = hash >= 0 ? beforePipe.slice(hash + 1).trim() || null : null;
	return { target, alias, heading };
}

export function extractBodyWikiLinks(body: string): BodyWikiLinkRef[] {
	const out: BodyWikiLinkRef[] = [];
	for (const match of body.matchAll(BODY_WIKI_LINK_RE)) {
		const raw = match[0];
		const inner = match[2] ?? "";
		const start = match.index ?? 0;
		const embed = match[1] === "!";
		const parsed = parseWikiLinkInner(inner);
		out.push({
			raw,
			inner,
			target: parsed.target,
			alias: parsed.alias,
			heading: parsed.heading,
			embed,
			start,
			end: start + raw.length,
		});
	}
	return out;
}

/** 双链在正文/邮件里的显示文字：优先 alias，其次去掉目录的路径。 */
export function bodyWikiLinkDisplayText(
	ref: Pick<BodyWikiLinkRef, "target" | "alias" | "heading" | "inner">,
	options: { basename?: boolean } = {},
): string {
	if (ref.alias) return ref.alias;
	const target = options.basename
		? ref.target.split("/").pop() ?? ref.target
		: ref.target;
	if (target) return target;
	if (ref.heading) return `#${ref.heading}`;
	return ref.inner;
}

export interface BodyWikiLinkCheck {
	ref: BodyWikiLinkRef;
	resolvedPath: string | null;
	isImage: boolean;
	level: "ok" | "warning";
	message: string;
}

/**
 * 给验收弹窗用：逐个说明正文里的 `![[...]]` / `[[...]]` 会怎么渲染。
 * `resolve` 返回 vault 路径或 null（由调用方接 Obsidian 的链接解析）。
 */
export function analyzeBodyWikiLinks(
	body: string,
	resolve: (target: string) => string | null,
): BodyWikiLinkCheck[] {
	const checks: BodyWikiLinkCheck[] = [];
	for (const ref of extractBodyWikiLinks(body)) {
		const display = bodyWikiLinkDisplayText(ref);
		const resolvedPath = ref.target ? resolve(ref.target) : null;
		const isImage =
			Boolean(resolvedPath && isImagePath(resolvedPath)) ||
			(!resolvedPath && isImagePath(ref.target));
		if (ref.embed) {
			if (resolvedPath && isImage) {
				checks.push({
					ref,
					resolvedPath,
					isImage: true,
					level: "ok",
					message: `内嵌图片：${display}（发送时嵌入正文）`,
				});
				continue;
			}
			if (resolvedPath && !isImage) {
				checks.push({
					ref,
					resolvedPath,
					isImage: false,
					level: "warning",
					message: `![[${display}]] 不是图片，邮件里会按文字显示；如需作为附件请写进上方附件字段`,
				});
				continue;
			}
			checks.push({
				ref,
				resolvedPath: null,
				isImage,
				level: "warning",
				message: isImage
					? `正文图片找不到：${display}（发送时会被移除）`
					: `正文引用找不到：${display}（邮件里会按文字显示）`,
			});
			continue;
		}
		if (resolvedPath) {
			checks.push({
				ref,
				resolvedPath,
				isImage,
				level: "ok",
				message: isImage
					? `图片链接：${display}（邮件里显示为文字/链接）`
					: `文件链接：${display} → ${resolvedPath}`,
			});
		} else {
			checks.push({
				ref,
				resolvedPath: null,
				isImage,
				level: "warning",
				message: `正文引用找不到：${display}（邮件里会按文字显示）`,
			});
		}
	}
	return checks;
}

export interface WikiLinkToken {
	/** `![[` 或 `[[` 的起始下标。 */
	start: number;
	/** 当前光标位置（替换范围到这里；如果紧跟 `]]` 会一起替换掉）。 */
	end: number;
	embed: boolean;
	query: string;
}

const OPEN_WIKI_RE = /(!?)\[\[([^\[\]\n]*)$/;

/** 光标前是不是正在输入双链（`[[` 或 `![[`）；不是返回 null。 */
export function wikiLinkTokenAt(text: string, caret: number): WikiLinkToken | null {
	const pos = Math.max(0, Math.min(caret, text.length));
	const before = text.slice(0, pos);
	const match = OPEN_WIKI_RE.exec(before);
	if (!match) return null;
	const query = match[2] ?? "";
	const start = pos - match[0].length;
	let end = pos;
	if (text.slice(end, end + 2) === "]]") end += 2;
	return {
		start,
		end,
		embed: match[1] === "!",
		query: query.replace(/\|.*$/, "").trim(),
	};
}

/** 选中候选后写回正文：保留原先是 `![[` 还是 `[[`，不改变其它文本。 */
export function replaceWikiLinkToken(
	text: string,
	caret: number,
	target: string,
	forceEmbed?: boolean,
): { text: string; caret: number } {
	const token = wikiLinkTokenAt(text, caret);
	if (!token) return { text, caret };
	const embed = forceEmbed ?? token.embed;
	const insert = `${embed ? "!" : ""}[[${target}]]`;
	const next = text.slice(0, token.start) + insert + text.slice(token.end);
	return { text: next, caret: token.start + insert.length };
}
