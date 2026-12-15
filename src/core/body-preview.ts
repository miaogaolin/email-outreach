/**
 * 审核弹窗正文的「类 Live Preview」装饰规则（纯函数，不依赖 Obsidian / DOM）。
 *
 * 与 `markdown-html.ts` 保持同一套语义：粗体、斜体（分隔符后不能是空格）、
 * 删除线、行内代码、`[文字](url)` 链接、标题、引用、分隔线、无序/有序列表。
 * Obsidian 层只负责把这里返回的区间翻译成 Decoration / Widget。
 *
 * 双链与图片（`![[…]]`、`[[…]]`、`![](...)`）由 Obsidian 层解析并作为
 * `reserved` 传入，本函数不会重复装饰这些区间。
 */

import { safeHref } from "./markdown-html";

export interface PreviewRange {
	from: number;
	to: number;
}

export type BodyPreviewDecoration =
	/** 整行样式（标题 / 引用），装饰加在行首位置。 */
	| { kind: "line"; from: number; className: string }
	/** 行内样式，只覆盖内部文字，不改变可见文本。 */
	| { kind: "mark"; from: number; to: number; className: string }
	/** 隐藏语法分隔符（光标移入时由调用方决定是否露出源码）。 */
	| { kind: "hide"; from: number; to: number }
	/** 无序列表标记，替换成圆点 widget。 */
	| { kind: "bullet"; from: number; to: number }
	/** 整行分隔线，替换成 <hr> widget。 */
	| { kind: "hr"; from: number; to: number };

export interface BodyPreviewOptions {
	text: string;
	selections?: PreviewRange[];
	/** 已被上层（双链 / 图片）占用的区间。 */
	reserved?: PreviewRange[];
}

const HEADING_RE = /^(#{1,6})\s+/;
const QUOTE_RE = /^>\s?/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const UL_RE = /^(\s*)([-*+]\s+)/;
const OL_RE = /^(\s*)(\d+[.)]\s+)/;
const FENCE_RE = /^```/;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const BOLD_RE = /(\*\*|__)([^\n*_]+?)\1/g;
const STRIKE_RE = /~~([^\n~]+?)~~/g;
const ITALIC_RE = /(\*|_)([^\s*_][^\n*_]*?)\1/g;

interface LineInfo {
	start: number;
	end: number;
	text: string;
	fence: boolean;
}

function scanLines(text: string): LineInfo[] {
	const lines: LineInfo[] = [];
	let offset = 0;
	let inFence = false;
	for (const line of text.split("\n")) {
		const start = offset;
		offset += line.length + 1;
		const marker = FENCE_RE.test(line.trimStart());
		lines.push({
			start,
			end: start + line.length,
			text: line,
			fence: inFence || marker,
		});
		if (marker) inFence = !inFence;
	}
	return lines;
}

export function buildBodyPreview(
	options: BodyPreviewOptions,
): BodyPreviewDecoration[] {
	const text = options.text;
	const selections = options.selections ?? [];
	const occupied: PreviewRange[] = [...(options.reserved ?? [])];
	const out: BodyPreviewDecoration[] = [];

	const touches = (from: number, to: number): boolean =>
		selections.some((range) => range.from <= to && range.to >= from);
	const overlaps = (from: number, to: number): boolean =>
		occupied.some((item) => item.from < to && item.to > from);

	const lines = scanLines(text);

	// 1. 行级：标题 / 引用 / 分隔线 / 列表
	for (const line of lines) {
		if (line.fence) continue;
		const lineActive = selections.some(
			(range) => range.from <= line.end && range.to >= line.start,
		);

		const heading = HEADING_RE.exec(line.text);
		if (heading) {
			const level = Math.min(3, heading[1]?.length ?? 1);
			out.push({
				kind: "line",
				from: line.start,
				className: `eo-lp-h${level}`,
			});
			if (!lineActive) {
				out.push({
					kind: "hide",
					from: line.start,
					to: line.start + heading[0].length,
				});
			}
			continue;
		}

		const quote = QUOTE_RE.exec(line.text);
		if (quote) {
			out.push({ kind: "line", from: line.start, className: "eo-lp-quote" });
			if (!lineActive) {
				out.push({
					kind: "hide",
					from: line.start,
					to: line.start + quote[0].length,
				});
			}
			continue;
		}

		if (HR_RE.test(line.text.trim())) {
			if (!touches(line.start, line.end)) {
				out.push({ kind: "hr", from: line.start, to: line.end });
				occupied.push({ from: line.start, to: line.end });
			}
			continue;
		}

		const ul = UL_RE.exec(line.text);
		if (ul) {
			const from = line.start + (ul[1]?.length ?? 0);
			const to = from + (ul[2]?.length ?? 0);
			if (!touches(from, to) && !overlaps(from, to)) {
				out.push({ kind: "bullet", from, to });
				occupied.push({ from, to });
			}
			continue;
		}

		const ol = OL_RE.exec(line.text);
		if (ol) {
			const from = line.start + (ol[1]?.length ?? 0);
			const to = from + (ol[2]?.length ?? 0);
			if (!overlaps(from, to)) {
				out.push({
					kind: "mark",
					from,
					to,
					className: "eo-lp-ol-marker",
				});
			}
		}
	}

	// 2. 行内：代码 / 链接 / 粗体 / 删除线 / 斜体（光标移入范围内时保留源码）
	for (const line of lines) {
		if (line.fence) continue;
		const lineText = line.text;
		const lineStart = line.start;

		const apply = (
			regex: RegExp,
			delimiterLength: number,
			className: string,
		): void => {
			for (const match of lineText.matchAll(regex)) {
				const index = match.index ?? 0;
				const from = lineStart + index;
				const to = from + match[0].length;
				if (touches(from, to) || overlaps(from, to)) continue;
				const innerFrom = from + delimiterLength;
				const innerTo = to - delimiterLength;
				if (innerTo <= innerFrom) continue;
				out.push({
					kind: "mark",
					from: innerFrom,
					to: innerTo,
					className,
				});
				out.push({ kind: "hide", from, to: innerFrom });
				out.push({ kind: "hide", from: innerTo, to });
				occupied.push({ from, to });
			}
		};

		apply(INLINE_CODE_RE, 1, "eo-lp-code");

		// 链接：只隐藏 `[` 与 `](url)`，标签内部仍可继续套强调规则。
		for (const match of lineText.matchAll(LINK_RE)) {
			const index = match.index ?? 0;
			const label = match[1] ?? "";
			const url = match[2] ?? "";
			const from = lineStart + index;
			const to = from + match[0].length;
			if (touches(from, to) || overlaps(from, to)) continue;
			const labelFrom = from + 1;
			const labelTo = labelFrom + label.length;
			if (labelTo >= to) continue;
			out.push({ kind: "hide", from, to: labelFrom });
			out.push({ kind: "hide", from: labelTo, to });
			occupied.push({ from, to: labelFrom });
			occupied.push({ from: labelTo, to });
			if (safeHref(url)) {
				out.push({
					kind: "mark",
					from: labelFrom,
					to: labelTo,
					className: "eo-lp-link",
				});
			}
		}

		apply(BOLD_RE, 2, "eo-lp-bold");
		apply(STRIKE_RE, 2, "eo-lp-strike");
		apply(ITALIC_RE, 1, "eo-lp-em");
	}

	return out;
}
