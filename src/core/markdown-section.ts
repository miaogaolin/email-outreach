/**
 * 渲染时定位 Markdown 块所属的一级/二级区段。
 *
 * Obsidian 的 `MarkdownPostProcessorContext.getSectionInfo` 只给出块起始行和
 * 整篇文本，这里从起始行往上找最近的 `#` / `##` 标题；`###` 及更深的子标题
 * 不算区段边界（联系人区段里允许有子标题）。
 */

const HEADING_RE = /^(#{1,6})[ \t]+(.+?)[ \t]*$/;

/** 返回 `lineStart` 之前最近的一级/二级标题文本；找不到返回空字符串。 */
export function nearestSectionHeading(text: string, lineStart: number): string {
	const lines = (text ?? "").replace(/\r\n?/g, "\n").split("\n");
	const start = Math.min(Math.max(lineStart, 0), lines.length);
	for (let index = start - 1; index >= 0; index--) {
		const match = HEADING_RE.exec(lines[index] ?? "");
		if (!match) continue;
		if ((match[1] ?? "").length > 2) continue;
		return (match[2] ?? "").trim();
	}
	return "";
}
