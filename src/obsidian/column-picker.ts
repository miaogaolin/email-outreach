import { setIcon } from "obsidian";
import {
	columnPreferencesFromState,
	reorderShownColumns,
	resolveColumnPickerState,
	toggleColumnInState,
	type ColumnPickerState,
} from "../core/column-preferences";
import type { ColumnPreference } from "./settings";

export interface ColumnPickerOptions {
	anchor: HTMLElement;
	allKeys: string[];
	current: ColumnPreference[] | null;
	defaultKeys: string[];
	/** null 表示恢复默认（清除用户偏好）。 */
	onChange: (preferences: ColumnPreference[] | null) => void;
	onClose?: () => void;
}

/**
 * 工作台属性菜单：交互对齐 Obsidian Bases 的属性选择。
 *
 * - 显示的属性按表格列顺序排在前面，拖拽手柄可排序。
 * - 隐藏的属性在下面，勾选后直接放到最前面。
 * - 改动即时生效并落盘，没有单独的保存按钮。
 */
export class ColumnPicker {
	private readonly options: ColumnPickerOptions;
	private readonly el: HTMLElement;
	private readonly scrollEl: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly doc: Document;
	private readonly win: Window;
	private anchor: HTMLElement;
	private state: ColumnPickerState;
	private query = "";
	private closed = false;

	private readonly handlePointerDown = (event: PointerEvent): void => {
		const target = event.target;
		if (!(target instanceof Node)) return;
		if (this.el.contains(target)) return;
		// 交给「属性」按钮自己的点击事件去切换开关，避免先关再开。
		if (target instanceof Element && target.closest(".eo-columns-trigger")) {
			return;
		}
		this.close();
	};

	private readonly handleKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		this.close();
	};

	private readonly handleResize = (): void => {
		if (!this.closed) this.position();
	};

	constructor(options: ColumnPickerOptions) {
		this.options = options;
		this.anchor = options.anchor;
		this.doc = options.anchor.ownerDocument;
		this.win = this.doc.defaultView ?? window;
		this.state = resolveColumnPickerState(
			options.allKeys,
			options.current,
			options.defaultKeys,
		);

		this.el = this.doc.body.createDiv({ cls: "eo-property-menu" });
		this.el.setAttr("role", "dialog");
		this.el.setAttr("aria-label", "选择工作台显示的属性");

		const searchWrap = this.el.createDiv({ cls: "eo-property-search" });
		this.searchInput = searchWrap.createEl("input", {
			type: "search",
			attr: { placeholder: "搜索属性", "aria-label": "搜索属性" },
		});
		this.searchInput.value = this.query;
		this.searchInput.addEventListener("input", () => {
			this.query = this.searchInput.value;
			this.renderList();
			this.position();
		});

		this.scrollEl = this.el.createDiv({ cls: "eo-property-scroll" });

		const footer = this.el.createDiv({ cls: "eo-property-footer" });
		footer
			.createEl("button", {
				text: "恢复默认",
				attr: { type: "button" },
			})
			.addEventListener("click", () => this.reset());

		this.renderList();
		this.position();

		this.doc.addEventListener("pointerdown", this.handlePointerDown, true);
		this.doc.addEventListener("keydown", this.handleKeyDown, true);
		this.win.addEventListener("resize", this.handleResize);
		this.win.setTimeout(() => {
			if (!this.closed) this.searchInput.focus();
		}, 0);
	}

	/** 工作台整页重绘后按钮会换新，位置仍跟着新的「属性」按钮。 */
	setAnchor(anchor: HTMLElement): void {
		this.anchor = anchor;
		this.position();
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.doc.removeEventListener("pointerdown", this.handlePointerDown, true);
		this.doc.removeEventListener("keydown", this.handleKeyDown, true);
		this.win.removeEventListener("resize", this.handleResize);
		this.el.remove();
		this.options.onClose?.();
	}

	private position(): void {
		if (this.closed) return;
		const rect = this.anchor.getBoundingClientRect();
		const width = Math.min(280, Math.max(180, this.win.innerWidth - 16));
		this.el.style.width = `${width}px`;
		const left = Math.min(
			Math.max(8, rect.left),
			Math.max(8, this.win.innerWidth - width - 8),
		);
		this.el.style.left = `${left}px`;
		const height = this.el.offsetHeight || 320;
		const below = rect.bottom + 6;
		const top =
			below + height <= this.win.innerHeight - 8
				? below
				: Math.max(8, rect.top - height - 6);
		this.el.style.top = `${top}px`;
	}

	private renderList(): void {
		this.scrollEl.empty();
		const query = this.query.trim().toLowerCase();
		const matches = (key: string): boolean =>
			query === "" || key.toLowerCase().includes(query);
		const shown = this.state.shown.filter((item) => matches(item.key));
		const hidden = this.state.hidden.filter((item) => matches(item.key));

		if (this.state.shown.length === 0 && this.state.hidden.length === 0) {
			this.scrollEl.createDiv({
				cls: "eo-property-empty",
				text: "没有可显示的属性：请确认客户目录里已有带 frontmatter 的客户笔记。",
			});
			return;
		}
		if (shown.length === 0 && hidden.length === 0) {
			this.scrollEl.createDiv({
				cls: "eo-property-empty",
				text: "没有匹配的属性。",
			});
			return;
		}

		if (shown.length > 0) {
			const section = this.scrollEl.createDiv({ cls: "eo-property-section" });
			section.createDiv({
				cls: "eo-property-section-title",
				text: "显示的属性（拖拽排序）",
			});
			const list = section.createDiv({
				cls: "eo-property-list eo-property-shown-list",
			});
			for (const entry of shown) {
				this.renderRow(list, entry.key, true);
			}
		}
		if (hidden.length > 0) {
			const section = this.scrollEl.createDiv({ cls: "eo-property-section" });
			section.createDiv({
				cls: "eo-property-section-title",
				text: "隐藏的属性（选中后放到最前）",
			});
			const list = section.createDiv({
				cls: "eo-property-list eo-property-hidden-list",
			});
			for (const entry of hidden) {
				this.renderRow(list, entry.key, false);
			}
		}
	}

	private renderRow(
		list: HTMLElement,
		key: string,
		visible: boolean,
	): void {
		const row = list.createDiv({
			cls: visible
				? "eo-property-row is-shown"
				: "eo-property-row is-hidden",
		});
		row.dataset.key = key;

		const grip = row.createSpan({
			cls: "eo-property-grip",
			attr: {
				"aria-label": `拖拽排序 ${key}`,
				title: "拖拽排序",
			},
		});
		if (visible) {
			setIcon(grip, "grip-vertical");
			this.attachDrag(row, grip, list);
		}

		const label = row.createEl("label", { cls: "eo-property-label" });
		const checkbox = label.createEl("input", {
			type: "checkbox",
			attr: {
				"aria-label": `${visible ? "隐藏" : "显示"}属性 ${key}`,
			},
		});
		checkbox.checked = visible;
		checkbox.addEventListener("change", () => {
			this.setVisibility(key, checkbox.checked);
		});
		label.createSpan({ cls: "eo-property-key", text: key });
	}

	private setVisibility(key: string, visible: boolean): void {
		this.state = toggleColumnInState(
			this.state,
			this.options.allKeys,
			key,
			visible,
		);
		this.renderList();
		this.position();
		this.emitChange();
	}

	private reset(): void {
		this.state = resolveColumnPickerState(
			this.options.allKeys,
			null,
			this.options.defaultKeys,
		);
		this.query = "";
		this.searchInput.value = "";
		this.renderList();
		this.position();
		this.options.onChange(null);
	}

	private emitChange(): void {
		this.options.onChange(columnPreferencesFromState(this.state));
	}

	private attachDrag(row: HTMLElement, grip: HTMLElement, list: HTMLElement): void {
		grip.addEventListener("pointerdown", (event: PointerEvent) => {
			if (event.button !== 0) return;
			event.preventDefault();
			event.stopPropagation();
			const pointerId = event.pointerId;
			const host = this.win;
			row.addClass("is-dragging");
			list.addClass("is-sorting");
			try {
				grip.setPointerCapture(pointerId);
			} catch {
				// 旧内核不支持捕获时靠 window 监听兜底。
			}

			const move = (moveEvent: PointerEvent): void => {
				if (moveEvent.pointerId !== pointerId) return;
				const rows = Array.from(
					list.querySelectorAll<HTMLElement>(".eo-property-row"),
				);
				let before: HTMLElement | null = null;
				for (const other of rows) {
					if (other === row) continue;
					const rect = other.getBoundingClientRect();
					if (moveEvent.clientY < rect.top + rect.height / 2) {
						before = other;
						break;
					}
				}
				if (before) {
					if (row.nextElementSibling !== before) {
						list.insertBefore(row, before);
					}
				} else if (list.lastElementChild !== row) {
					list.appendChild(row);
				}
			};

			const finish = (finishEvent: PointerEvent): void => {
				if (finishEvent.pointerId !== pointerId) return;
				host.removeEventListener("pointermove", move);
				host.removeEventListener("pointerup", finish);
				host.removeEventListener("pointercancel", finish);
				row.removeClass("is-dragging");
				list.removeClass("is-sorting");
				if (grip.hasPointerCapture(pointerId)) {
					grip.releasePointerCapture(pointerId);
				}
				if (this.closed) return;
				const domKeys = Array.from(
					list.querySelectorAll<HTMLElement>(".eo-property-row"),
				)
					.map((item) => item.dataset.key ?? "")
					.filter((key) => key !== "");
				this.applyDraggedOrder(domKeys);
			};

			host.addEventListener("pointermove", move);
			host.addEventListener("pointerup", finish);
			host.addEventListener("pointercancel", finish);
		});
	}

	private applyDraggedOrder(domKeys: string[]): void {
		const filtered = new Set(domKeys);
		const queue = [...domKeys];
		const ordered = this.state.shown.map((item) => {
			if (!filtered.has(item.key)) return item.key;
			return queue.shift() ?? item.key;
		});
		const next = reorderShownColumns(this.state, ordered);
		const changed =
			next.shown.length !== this.state.shown.length ||
			next.shown.some(
				(item, index) => item.key !== this.state.shown[index]?.key,
			);
		this.state = next;
		this.renderList();
		if (changed) this.emitChange();
	}
}
