import { Compartment, EditorState, type Range } from "@codemirror/state";
import {
	Decoration,
	EditorView,
	ViewPlugin,
	WidgetType,
} from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { TFile, type App, type HoverParent } from "obsidian";
import {
	extractBodyWikiLinks,
	type BodyWikiLinkRef,
} from "../core/body-links";
import { buildBodyPreview } from "../core/body-preview";
import { isImagePath } from "../core/mime-types";
import { suggestPaths, type PathEntry } from "../core/path-suggest";
import { wikiLinkTokenAt } from "../core/body-links";
import { vaultPathEntries } from "./path-suggest";
import {
	attachInternalLinkHoverPreview,
	closeHoverPreview,
} from "./hover-preview";

export interface BodyLiveEditorOptions {
	app: App;
	/** 编辑器挂载的容器。 */
	parent: HTMLElement;
	value: string;
	/** 邮件块所在的 AI 文件路径，用于解析双链。 */
	sourcePath: string;
	/** 正文变化时回调（刷新双链提醒 / dirty 状态）。 */
	onChange?: (value: string) => void;
	/** 点击内部链接时打开 vault 文件。 */
	onOpenFile?: (path: string) => void;
}

function resolveVaultFile(
	app: App,
	target: string,
	sourcePath: string,
): TFile | null {
	const trimmed = target.trim();
	if (!trimmed) return null;
	const direct = app.vault.getAbstractFileByPath(trimmed);
	if (direct instanceof TFile) return direct;
	const dest = app.metadataCache.getFirstLinkpathDest(trimmed, sourcePath);
	return dest instanceof TFile ? dest : null;
}

function displayLabel(ref: BodyWikiLinkRef, file: TFile | null): string {
	if (ref.alias) return ref.alias;
	if (file) return file.basename;
	const target = ref.target.split("/").pop() ?? ref.target;
	return target || ref.inner;
}

class ImageEmbedWidget extends WidgetType {
	constructor(
		private readonly src: string,
		private readonly alt: string,
		private readonly revealAt: number,
		private readonly view: EditorView,
	) {
		super();
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof ImageEmbedWidget &&
			other.src === this.src &&
			other.alt === this.alt &&
			other.revealAt === this.revealAt
		);
	}

	toDOM(): HTMLElement {
		const wrap = document.createElement("span");
		wrap.className = "eo-lp-embed";
		wrap.title = "点击编辑双链源码";
		const img = document.createElement("img");
		img.className = "eo-lp-image";
		img.src = this.src;
		img.alt = this.alt;
		img.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.view.dispatch({ selection: { anchor: this.revealAt } });
			this.view.focus();
		});
		wrap.appendChild(img);
		return wrap;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

class FileEmbedWidget extends WidgetType {
	constructor(
		private readonly label: string,
		private readonly missing: boolean,
		private readonly revealAt: number,
		private readonly view: EditorView,
	) {
		super();
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof FileEmbedWidget &&
			other.label === this.label &&
			other.missing === this.missing &&
			other.revealAt === this.revealAt
		);
	}

	toDOM(): HTMLElement {
		const pill = document.createElement("span");
		pill.className = this.missing
			? "eo-lp-file-pill is-missing"
			: "eo-lp-file-pill";
		pill.textContent = `📎 ${this.label}`;
		pill.title = this.missing
			? "找不到文件；点击编辑双链源码"
			: "非图片嵌入，邮件里按文字显示；点击编辑双链源码";
		pill.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.view.dispatch({ selection: { anchor: this.revealAt } });
			this.view.focus();
		});
		return pill;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

class InternalLinkWidget extends WidgetType {
	constructor(
		private readonly label: string,
		private readonly openPath: string | null,
		private readonly revealAt: number,
		private readonly view: EditorView,
		private readonly onOpenFile?: (path: string) => void,
	) {
		super();
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof InternalLinkWidget &&
			other.label === this.label &&
			other.openPath === this.openPath &&
			other.revealAt === this.revealAt
		);
	}

	toDOM(): HTMLElement {
		const anchor = document.createElement("a");
		anchor.className = this.openPath
			? "internal-link eo-lp-wikilink"
			: "eo-lp-wikilink is-missing";
		anchor.href = "#";
		if (this.openPath) anchor.setAttribute("data-href", this.openPath);
		anchor.textContent = this.label;
		anchor.title = this.openPath
			? `打开 ${this.openPath}`
			: "找不到文件；邮件里按文字显示";
		anchor.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			if (this.openPath && this.onOpenFile) this.onOpenFile(this.openPath);
			else {
				this.view.dispatch({ selection: { anchor: this.revealAt } });
				this.view.focus();
			}
		});
		return anchor;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

class BulletWidget extends WidgetType {
	constructor(
		private readonly revealAt: number,
		private readonly view: EditorView,
	) {
		super();
	}


eq(other: WidgetType): boolean {
		return other instanceof BulletWidget && other.revealAt === this.revealAt;
	}

	toDOM(): HTMLElement {
		const bullet = document.createElement("span");
		bullet.className = "eo-lp-bullet";
		bullet.textContent = "•";
		bullet.title = "点击编辑列表源码";
		bullet.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.view.dispatch({ selection: { anchor: this.revealAt } });
			this.view.focus();
		});
		return bullet;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

class HorizontalRuleWidget extends WidgetType {
	constructor(
		private readonly revealAt: number,
		private readonly view: EditorView,
	) {
		super();
	}


eq(other: WidgetType): boolean {
		return (
			other instanceof HorizontalRuleWidget &&
			other.revealAt === this.revealAt
		);
	}

	toDOM(): HTMLElement {
		const rule = document.createElement("span");
		rule.className = "eo-lp-hr";
		rule.title = "点击编辑分隔线源码";
		rule.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.view.dispatch({ selection: { anchor: this.revealAt } });
			this.view.focus();
		});
		return rule;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

/**
 * 审核弹窗的正文「类 Live Preview」编辑器。
 *
 * 直接在一处编辑 Markdown；光标不在双链/强调范围内时把 `![[图片]]`
 * 渲染成图片、`[[文件]]` 渲染成内部链接，光标移入后自动露出源码方便修改。
 * 输入 `[[` / `![[` 时在编辑器内弹出模糊选择。
 */
export class BodyLiveEditor {
	private readonly root: HTMLElement;
	private readonly editable = new Compartment();
	private readonly view: EditorView;
	private panel: HTMLElement | null = null;
	private items: PathEntry[] = [];
	private activeIndex = 0;
	private tokenStart = 0;
	private tokenEnd = 0;
	private tokenEmbed = false;
	private readonly hoverParent: HoverParent = { hoverPopover: null };
	private disposeHoverPreview: (() => void) | null = null;

	constructor(private readonly options: BodyLiveEditorOptions) {
		this.root = document.createElement("div");
		this.root.className = "eo-live-editor";
		this.options.parent.appendChild(this.root);

		const owner = this;
		const decorationsPlugin = ViewPlugin.fromClass(
			class {
				decorations: DecorationSet;

				constructor(view: EditorView) {
					this.decorations = owner.buildDecorations(view);
				}

				update(update: ViewUpdate): void {
					if (
						update.docChanged ||
						update.selectionSet ||
						update.viewportChanged
					) {
						this.decorations = owner.buildDecorations(update.view);
					}
				}
			},
			{
				decorations: (value) => value.decorations,
			},
		);

		this.disposeHoverPreview = attachInternalLinkHoverPreview(
			this.root,
			options.app,
			this.hoverParent,
			{ sourcePath: options.sourcePath },
		);
		this.view = new EditorView({
			parent: this.root,
			state: EditorState.create({
				doc: options.value,
				extensions: [
					EditorView.lineWrapping,
					this.editable.of(EditorView.editable.of(true)),
					decorationsPlugin,
					EditorView.updateListener.of((update) => {
						if (update.docChanged) {
							options.onChange?.(update.state.doc.toString());
						}
						if (update.docChanged || update.selectionSet) {
							owner.refreshSuggestions(update.view);
						}
					}),
					EditorView.domEventHandlers({
						keydown: (event, view) =>
							owner.handleSuggestKey(event, view),
						blur: () => {
							window.setTimeout(() => owner.hideSuggestions(), 120);
							return false;
						},
					}),
				],
			}),
		});
	}

	// ------------------------------------------------------------- public API

	getValue(): string {
		return this.view.state.doc.toString();
	}

	setValue(value: string): void {
		this.view.dispatch({
			changes: { from: 0, to: this.view.state.doc.length, insert: value },
			selection: { anchor: value.length },
		});
	}

	setReadOnly(readonly: boolean): void {
		this.view.dispatch({
			effects: this.editable.reconfigure(
				EditorView.editable.of(!readonly),
			),
		});
		this.root.classList.toggle("is-readonly", readonly);
	}

	focus(): void {
		this.view.focus();
	}

	destroy(): void {
		this.disposeHoverPreview?.();
		this.disposeHoverPreview = null;
		closeHoverPreview(this.hoverParent);
		this.hideSuggestions();
		this.view.destroy();
		this.root.remove();
	}

	// ------------------------------------------------------------ decorations

	private buildDecorations(view: EditorView): DecorationSet {
		const text = view.state.doc.toString();
		const ranges: Range<Decoration>[] = [];
		const occupied: Array<{ from: number; to: number }> = [];
		const selections = view.state.selection.ranges;
		const touches = (from: number, to: number): boolean =>
			selections.some((range) => range.from <= to && range.to >= from);
		const overlapsOccupied = (from: number, to: number): boolean =>
			occupied.some((item) => item.from < to && item.to > from);

		const addReplacement = (
			from: number,
			to: number,
			widget: WidgetType,
		): void => {
			if (from >= to || touches(from, to) || overlapsOccupied(from, to)) return;
			ranges.push(Decoration.replace({ widget }).range(from, to));
			occupied.push({ from, to });
		};

		const reserved: Array<{ from: number; to: number }> = [];

		// 1. 正文双链：![[...]] 与 [[...]]
		for (const ref of extractBodyWikiLinks(text)) {
			reserved.push({ from: ref.start, to: ref.end });
			if (!ref.target) continue;
			const file = resolveVaultFile(
				this.options.app,
				ref.target,
				this.options.sourcePath,
			);
			const label = displayLabel(ref, file);
			if (ref.embed) {
				if (file && isImagePath(file.path)) {
					let src = "";
					try {
						src = this.options.app.vault.getResourcePath(file);
					} catch {
						src = "";
					}
					if (src) {
						addReplacement(
							ref.start,
							ref.end,
							new ImageEmbedWidget(src, label, ref.end, view),
						);
						continue;
					}
				}
				addReplacement(
					ref.start,
					ref.end,
					new FileEmbedWidget(label, !file, ref.end, view),
				);
			} else {
				addReplacement(
					ref.start,
					ref.end,
					new InternalLinkWidget(
						ref.alias ?? ref.target,
						file?.path ?? null,
						ref.end,
						view,
						this.options.onOpenFile,
					),
				);
			}
		}

		// 2. Markdown 图片 ![alt](path)
		for (const match of text.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) {
			const from = match.index ?? 0;
			const to = from + match[0].length;
			reserved.push({ from, to });
			const target = (match[2] ?? "").trim();
			const file = resolveVaultFile(
				this.options.app,
				target,
				this.options.sourcePath,
			);
			if (!file || !isImagePath(file.path)) continue;
			let src = "";
			try {
				src = this.options.app.vault.getResourcePath(file);
			} catch {
				src = "";
			}
			if (!src) continue;
			addReplacement(
				from,
				to,
				new ImageEmbedWidget(
					src,
					(match[1] ?? "").trim() || file.basename,
					to,
					view,
				),
			);
		}

		// 3. 行级/行内 Markdown 规则（标题、引用、分隔线、列表、链接、强调…）统一交给 core 计算，这里只翻译成装饰与 widget。
		for (const decoration of buildBodyPreview({
			text,
			selections: selections.map((range) => ({
				from: range.from,
				to: range.to,
			})),
			reserved,
		})) {
			switch (decoration.kind) {
				case "line":
					ranges.push(
						Decoration.line({ class: decoration.className }).range(
							decoration.from,
						),
					);
					break;
				case "mark":
					ranges.push(
						Decoration.mark({ class: decoration.className }).range(
							decoration.from,
							decoration.to,
						),
					);
					break;
				case "hide":
					if (
						touches(decoration.from, decoration.to) ||
						overlapsOccupied(decoration.from, decoration.to)
					) {
						break;
					}
					ranges.push(
						Decoration.replace({}).range(
							decoration.from,
							decoration.to,
						),
					);
					occupied.push({ from: decoration.from, to: decoration.to });
					break;
				case "bullet":
					if (
						touches(decoration.from, decoration.to) ||
						overlapsOccupied(decoration.from, decoration.to)
					) {
						break;
					}
					ranges.push(
						Decoration.replace({
							widget: new BulletWidget(decoration.to, view),
						}).range(decoration.from, decoration.to),
					);
					occupied.push({ from: decoration.from, to: decoration.to });
					break;
				case "hr":
					if (
						touches(decoration.from, decoration.to) ||
						overlapsOccupied(decoration.from, decoration.to)
					) {
						break;
					}
					ranges.push(
						Decoration.replace({
							widget: new HorizontalRuleWidget(decoration.to, view),
						}).range(decoration.from, decoration.to),
					);
					occupied.push({ from: decoration.from, to: decoration.to });
					break;
			}
		}

		return Decoration.set(ranges, true);
	}

	// -------------------------------------------------------------- suggestions

	private refreshSuggestions(view: EditorView): void {
		const text = view.state.doc.toString();
		const head = view.state.selection.main.head;
		const token = wikiLinkTokenAt(text, head);
		if (!token) {
			this.hideSuggestions();
			return;
		}
		const entries = vaultPathEntries(this.options.app).filter(
			(entry) => entry.kind === "file",
		);
		const hits = suggestPaths(token.query, entries, {
			mode: "file",
			limit: 10,
		}).map(({ path, kind }) => ({ path, kind }));
		if (hits.length === 0) {
			this.hideSuggestions();
			return;
		}
		this.items = hits;
		this.activeIndex = 0;
		this.tokenStart = token.start;
		this.tokenEnd = token.end;
		this.tokenEmbed = token.embed;
		this.showSuggestions(view, head, token.embed);
	}

	private showSuggestions(view: EditorView, head: number, embed: boolean): void {
		const panel = this.panel ?? document.body.createDiv({ cls: "eo-wikilink-suggest" });
		this.panel = panel;
		panel.empty();
		const coords = view.coordsAtPos(head);
		const fallback = this.root.getBoundingClientRect();
		const left = coords?.left ?? fallback.left;
		const bottom = coords?.bottom ?? fallback.bottom;
		panel.style.position = "fixed";
		panel.style.left = `${Math.max(8, left)}px`;
		panel.style.top = `${Math.min(bottom + 4, window.innerHeight - 220)}px`;
		panel.style.width = `${Math.max(280, fallback.width)}px`;
		panel.style.zIndex = "1000";
		panel.createDiv({
			cls: "eo-wikilink-suggest-hint",
			text: embed ? "![[ 嵌入文件（图片会内嵌）" : "[[ 引用文件",
		});
		this.items.forEach((item, index) => {
			const row = panel.createDiv({ cls: "eo-wikilink-suggest-item" });
			if (index === this.activeIndex) row.addClass("is-active");
			row.createSpan({ cls: "eo-path-suggest-label", text: item.path });
			row.createSpan({
				cls: "eo-path-suggest-kind",
				text: isImagePath(item.path)
					? "图片"
					: /\.md$/i.test(item.path)
						? "笔记"
						: "文件",
			});
			row.addEventListener("mousedown", (event) => {
				event.preventDefault();
				this.pick(item);
			});
		});
	}

	private setActive(index: number): void {
		if (!this.panel) return;
		this.activeIndex = index;
		const rows = this.panel.querySelectorAll(".eo-wikilink-suggest-item");
		rows.forEach((row, i) => row.classList.toggle("is-active", i === index));
	}

	private handleSuggestKey(event: KeyboardEvent, _view: EditorView): boolean {
		if (!this.panel) return false;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			this.setActive((this.activeIndex + 1) % this.items.length);
			return true;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			this.setActive(
				(this.activeIndex - 1 + this.items.length) % this.items.length,
			);
			return true;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			this.hideSuggestions();
			return true;
		}
		if (event.key === "Enter" || event.key === "Tab") {
			const item = this.items[this.activeIndex];
			if (item) {
				event.preventDefault();
				this.pick(item);
				return true;
			}
		}
		return false;
	}

	private pick(item: PathEntry): void {
		const insert = `${this.tokenEmbed ? "!" : ""}[[${item.path}]]`;
		const caret = this.tokenStart + insert.length;
		this.hideSuggestions();
		this.view.dispatch({
			changes: { from: this.tokenStart, to: this.tokenEnd, insert },
			selection: { anchor: caret },
		});
		this.view.focus();
	}

	private hideSuggestions(): void {
		if (this.panel) {
			this.panel.remove();
			this.panel = null;
		}
		this.items = [];
		this.activeIndex = 0;
	}
}
