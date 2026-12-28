import { pickFilterSuggestions } from "../core/filters";

export interface ComboItem {
	label: string;
	value: string;
	create: boolean;
}

export interface ComboOptions {
	/** 多选（筛选条件用）还是单选（岗位等）。 */
	multi?: boolean;
	suggestions: string[];
	values: string[];
	placeholder: string;
	onChange: (values: string[]) => void;
	/** 额外 class，用于局部尺寸/布局调整。 */
	cls?: string;
}

export interface ComboHandle {
	el: HTMLElement;
	input: HTMLInputElement;
	/** 外部刷新已选值（同步输入框与候选列表）。 */
	setValues: (values: string[]) => void;
}

/**
 * 「输入 + 已选」一体的值控件：多选时已选值以 chip 贴在输入框前面，
 * 候选列表在下方展开，随输入过滤，输入没命中时可直接新建。
 * 单选时输入框直接显示当前值，同样可以下拉选或直接打字。
 */
export function buildCombo(
	container: HTMLElement,
	options: ComboOptions,
): ComboHandle {
	const multi = options.multi ?? false;
	const { suggestions, placeholder, onChange } = options;
	let selected = [...options.values];
	let highlight = -1;
	let dirty = false;
	let open = false;
	let globalBound = false;
	let observer: MutationObserver | null = null;

	const combo = container.createDiv({
		cls: options.cls ? `eo-combo ${options.cls}` : "eo-combo",
	});
	if (multi) {
		combo.addClass("eo-combo-multi");
	}
	const chips = combo.createDiv({ cls: "eo-combo-chips" });
	const input = combo.createEl("input", {
		type: "text",
		cls: "eo-combo-input",
		value: multi ? "" : (selected[0] ?? ""),
		attr: { placeholder },
	});
	const caret = combo.createSpan({
		cls: "eo-combo-caret",
		text: "▾",
		attr: { "aria-hidden": "true" },
	});
	// 候选列表按需挂到 body 上做 fixed 浮层：不参与弹窗布局，也不会被弹窗的
	// overflow 裁掉或撑出滚动条。
	let list: HTMLElement | null = null;
	const ensureList = (): HTMLElement => {
		if (!list) {
			list = document.body.createDiv({ cls: "eo-combo-list" });
			list.hide();
		}
		return list;
	};

	const setSelected = (next: string[]): void => {
		selected = next;
		onChange(next);
		renderChips();
		renderList();
	};

	const renderChips = (): void => {
		chips.empty();
		if (!multi || selected.length === 0) {
			chips.hide();
			return;
		}
		chips.show();
		for (const value of selected) {
			const chip = chips.createSpan({ cls: "eo-combo-chip" });
			chip.createSpan({ text: value });
			chip
				.createEl("button", {
					cls: "eo-combo-chip-remove",
					text: "×",
					attr: { type: "button", "aria-label": `移除 ${value}` },
				})
				.addEventListener("click", () => {
					setSelected(selected.filter((item) => item !== value));
					input.focus();
				});
		}
	};

	const items = (): ComboItem[] => {
		const query = dirty ? input.value : "";
		const { matches, createValue } = pickFilterSuggestions(
			suggestions,
			query,
			multi ? selected : [],
		);
		// 已选值仍然列出来（带选中标记），点一下就取消。
		const needle = query.trim().toLowerCase();
		const picked = multi
			? selected.filter(
					(value) => needle === "" || value.toLowerCase().includes(needle),
				)
			: [];
		const result: ComboItem[] = [
			...picked.map((value) => ({ label: value, value, create: false })),
			...matches.map((value) => ({ label: value, value, create: false })),
		];
		if (createValue) {
			result.push({
				label: `使用「${createValue}」`,
				value: createValue,
				create: true,
			});
		}
		return result;
	};

	const positionList = (): void => {
		if (!open || !combo.isConnected) return;
		const el = ensureList();
		const rect = combo.getBoundingClientRect();
		const margin = 8;
		const width = Math.min(
			Math.max(rect.width, 160),
			Math.max(160, window.innerWidth - margin * 2),
		);
		el.style.width = `${width}px`;
		el.style.maxHeight = "240px";
		let left = rect.left;
		if (left + width > window.innerWidth - margin) {
			left = window.innerWidth - width - margin;
		}
		if (left < margin) left = margin;

		const spaceBelow = window.innerHeight - rect.bottom - 2 - margin;
		const spaceAbove = rect.top - 2 - margin;
		const naturalHeight = el.offsetHeight;
		const placeAbove =
			naturalHeight > spaceBelow && spaceAbove > spaceBelow;
		const available = Math.max(60, placeAbove ? spaceAbove : spaceBelow);
		el.style.maxHeight = `${Math.min(240, available)}px`;
		const height = el.offsetHeight;
		const top = placeAbove
			? Math.max(margin, rect.top - 2 - height)
			: rect.bottom + 2;
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
	};

	const renderList = (): void => {
		if (!open) return;
		const el = ensureList();
		el.empty();
		const rows = items();
		if (rows.length === 0) {
			el.createDiv({ cls: "eo-combo-empty", text: "没有匹配的值" });
			positionList();
			return;
		}
		if (highlight >= rows.length) highlight = rows.length - 1;
		rows.forEach((item, index) => {
			const option = el.createDiv({
				cls: [
					"eo-combo-option",
					item.create ? "eo-combo-create" : "",
					index === highlight ? "is-highlighted" : "",
					selected.includes(item.value) ? "is-selected" : "",
				]
					.filter(Boolean)
					.join(" "),
			});
			option.createSpan({ text: item.label });
			// mousedown 阻止默认行为：点候选不会让输入框失焦，也不会先收起列表。
			option.addEventListener("mousedown", (event) => {
				event.preventDefault();
				event.stopPropagation();
			});
			option.addEventListener("click", () => activate(item));
		});
		positionList();
	};

	const onDocumentMouseDown = (event: MouseEvent): void => {
		if (!open) return;
		const target = event.target as Node | null;
		if (target && (combo.contains(target) || list?.contains(target))) return;
		closeList();
	};
	const onViewportChange = (): void => {
		if (!open) return;
		if (!combo.isConnected) {
			closeList();
			return;
		}
		positionList();
	};
	const onScroll = (event: Event): void => {
		const target = event.target;
		if (target instanceof Node && list?.contains(target)) return;
		onViewportChange();
	};
	const bindGlobal = (): void => {
		if (globalBound) return;
		globalBound = true;
		document.addEventListener("mousedown", onDocumentMouseDown, true);
		document.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", onViewportChange);
		observer = new MutationObserver(() => {
			if (open && !combo.isConnected) closeList();
		});
		observer.observe(document.body, { childList: true, subtree: true });
	};
	const unbindGlobal = (): void => {
		if (!globalBound) return;
		globalBound = false;
		document.removeEventListener("mousedown", onDocumentMouseDown, true);
		document.removeEventListener("scroll", onScroll, true);
		window.removeEventListener("resize", onViewportChange);
		observer?.disconnect();
		observer = null;
	};

	const openList = (): void => {
		open = true;
		highlight = -1;
		ensureList().show();
		bindGlobal();
		renderList();
	};
	const closeList = (): void => {
		if (!open) return;
		open = false;
		highlight = -1;
		unbindGlobal();
		if (!list) return;
		if (!combo.isConnected) {
			list.remove();
			list = null;
		} else {
			list.hide();
		}
	};

	const activate = (item: ComboItem): void => {
		if (multi) {
			if (item.create) {
				setSelected([...selected, item.value]);
			} else {
				setSelected(
					selected.includes(item.value)
						? selected.filter((value) => value !== item.value)
						: [...selected, item.value],
				);
			}
			input.value = "";
			dirty = false;
			openList();
			input.focus();
			return;
		}
		input.value = item.value;
		dirty = false;
		setSelected([item.value]);
		closeList();
	};

	const commitTyped = (): void => {
		const rows = items();
		if (highlight >= 0 && highlight < rows.length) {
			activate(rows[highlight]!);
			return;
		}
		const text = input.value.trim();
		if (!text) return;
		activate({ label: text, value: text, create: true });
	};

	input.addEventListener("focus", () => {
		dirty = false;
		openList();
	});
	// 选中后焦点仍留在输入框，再点一下也要能重新展开候选。
	input.addEventListener("click", () => {
		if (!open) openList();
	});
	// 点控件空白处也能开候选（不用精确点到输入框）。
	combo.addEventListener("click", (event) => {
		const target = event.target as HTMLElement | null;
		if (target === combo || target === chips) input.focus();
	});
	caret.addEventListener("mousedown", (event) => {
		// 不抢输入框焦点，避免 blur 先提交一次。
		event.preventDefault();
		event.stopPropagation();
	});
	caret.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (open) {
			closeList();
		} else {
			input.focus();
			openList();
		}
	});
	input.addEventListener("input", () => {
		dirty = true;
		highlight = -1;
		openList();
	});
	input.addEventListener("keydown", (event) => {
		const rows = items();
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (!open) openList();
			highlight = rows.length === 0 ? -1 : Math.min(highlight + 1, rows.length - 1);
			renderList();
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			highlight = Math.max(highlight - 1, -1);
			renderList();
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			commitTyped();
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeList();
			return;
		}
		if (event.key === "Backspace" && multi && input.value === "" && selected.length > 0) {
			setSelected(selected.slice(0, -1));
		}
	});
	input.addEventListener("blur", () => {
		// 失焦即提交已输入的内容（多选/数值类都允许直接打字）。
		const text = input.value.trim();
		if (multi) {
			if (text && !selected.includes(text)) {
				setSelected([...selected, text]);
				input.value = "";
			}
		} else if (text !== (selected[0] ?? "")) {
			selected = text ? [text] : [];
			onChange(selected);
		}
		closeList();
	});

	renderChips();

	return {
		el: combo,
		input,
		setValues: (values: string[]): void => {
			selected = [...values];
			if (!multi) {
				dirty = false;
				input.value = selected[0] ?? "";
			}
			renderChips();
			renderList();
		},
	};
}
