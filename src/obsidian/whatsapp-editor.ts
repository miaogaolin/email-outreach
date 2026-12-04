import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import type { Range } from "@codemirror/state";
import { whatsAppLinkInLines } from "../core/whatsapp-line";

/**
 * Live Preview / 源码模式下的 WhatsApp 链接。
 *
 * 阅读视图由 Markdown 后处理器负责（`whatsapp-links.ts`）；`registerMarkdownPostProcessor`
 * 不会在 Live Preview 里执行，所以编辑器里要用 CodeMirror 扩展追加一个内联 widget。
 * 两者都只改渲染结果，不改文件内容。
 */

class WhatsAppLinkWidget extends WidgetType {
	constructor(private readonly href: string) {
		super();
	}

	eq(other: WidgetType): boolean {
		return other instanceof WhatsAppLinkWidget && other.href === this.href;
	}

	toDOM(): HTMLElement {
		const anchor = document.createElement("a");
		anchor.className = "eo-wa-link";
		anchor.setAttribute("href", this.href);
		anchor.setAttribute("target", "_blank");
		anchor.setAttribute("rel", "noopener");
		anchor.setAttribute("aria-label", "在 WhatsApp 中打开");
		anchor.textContent = "打开聊天";
		return anchor;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

function buildDecorations(view: EditorView): DecorationSet {
	const lines = view.state.doc.toString().split("\n");
	const ranges: Range<Decoration>[] = [];
	const seen = new Set<number>();
	for (const visible of view.visibleRanges) {
		const firstLine = view.state.doc.lineAt(visible.from).number;
		const lastLine = view.state.doc.lineAt(visible.to).number;
		for (let number = firstLine; number <= lastLine; number++) {
			if (seen.has(number)) continue;
			seen.add(number);
			const link = whatsAppLinkInLines(lines, number - 1);
			if (!link) continue;
			const line = view.state.doc.line(number);
			ranges.push(
				Decoration.widget({
					widget: new WhatsAppLinkWidget(link.href),
					side: 1,
				}).range(line.from + link.end),
			);
		}
	}
	return Decoration.set(ranges, true);
}

export const whatsAppEditorExtension = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;

		constructor(view: EditorView) {
			this.decorations = buildDecorations(view);
		}

		update(update: ViewUpdate): void {
			if (update.docChanged || update.viewportChanged) {
				this.decorations = buildDecorations(update.view);
			}
		}
	},
	{
		decorations: (value) => value.decorations,
	},
);
