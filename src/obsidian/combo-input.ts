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
	const list = combo.createDiv({ cls: "eo-combo-list" });
	list.hide();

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

	const renderList = (): void => {
		if (!open) return;
		list.empty();
		const rows = items();
		if (rows.length === 0) {
			list.createDiv({ cls: "eo-combo-empty", text: "没有匹配的值" });
			return;
		}
		if (highlight >= rows.length) highlight = rows.length - 1;
		rows.forEach((item, index) => {
			const option = list.createDiv({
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
	};

	const openList = (): void => {
		open = true;
		highlight = -1;
		list.show();
		renderList();
	};
	const closeList = (): void => {
		if (!open) return;
		open = false;
		highlight = -1;
		list.hide();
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
