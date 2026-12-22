import { App, Modal } from "obsidian";
import {
	FILTER_OP_LABELS,
	collectPropertyKeys,
	conditionValues,
	distinctValues,
	pickFilterSuggestions,
	supportsMultipleValues,
	type FilterCondition,
	type FilterOp,
} from "../../core/filters";
import type { GenerationFilter, GenerationFilterMode } from "../../core/generation";
import type { CustomerRecord } from "../../core/types";
import type { Settings } from "../settings";

export interface FilterModalOptions {
	/** 直接在插件设置上改，弹窗里每次改动都即时生效。 */
	settings: Settings;
	records: CustomerRecord[];
	/** 条件变化后由宿主保存设置并重画工作台表格。 */
	onChange: () => void;
}

interface ComboItem {
	label: string;
	value: string;
	create: boolean;
}

/**
 * 客户筛选弹窗：属性条件 + 最近生成。
 *
 * 交互对齐 Obsidian Bases 的筛选弹窗——改动即时生效、弹窗不关闭；
 * 值选择是「输入 + 已选」一体的控件，候选随输入过滤，输入没命中时可直接新建。
 */
export class FilterModal extends Modal {
	private readonly settings: Settings;
	private readonly records: CustomerRecord[];
	private readonly onChange: () => void;
	private keys: string[] = [];

	constructor(app: App, options: FilterModalOptions) {
		super(app);
		this.settings = options.settings;
		this.records = options.records;
		this.onChange = options.onChange;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-filter-modal");
		this.keys = collectPropertyKeys(this.records);

		contentEl.createEl("h2", { text: "筛选客户" });
		contentEl.createEl("p", {
			cls: "eo-muted",
			text: "改动立即生效；公海/共享默认排除，不受筛选条件影响。",
		});
		contentEl.createEl("h3", { text: "属性条件" });
		this.renderConditions(contentEl);
		contentEl.createEl("h3", { text: "最近生成" });
		this.renderGeneration(contentEl);

		const footer = contentEl.createDiv({ cls: "eo-modal-buttons" });
		footer
			.createEl("button", { text: "清空全部条件" })
			.addEventListener("click", () => {
				this.clearAll();
			});
		footer
			.createEl("button", { cls: "mod-cta", text: "完成" })
			.addEventListener("click", () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private notify(): void {
		this.onChange();
	}

	// ------------------------------------------------------------- conditions

	private renderConditions(container: HTMLElement): void {
		const list = container.createDiv({ cls: "eo-filter-conditions" });
		const conditions = this.settings.builtinFilters.conditions;
		conditions.forEach((condition, index) => {
			this.renderConditionRow(list, condition, index);
		});
		if (conditions.length === 0) {
			list.createDiv({
				cls: "eo-empty",
				text: "还没有属性条件：点下面「+ 添加条件」开始筛选。",
			});
		}
		container
			.createEl("button", { cls: "eo-filter-add", text: "+ 添加条件" })
			.addEventListener("click", () => {
				this.settings.builtinFilters.conditions.push({
					key: "",
					op: "eq",
					value: "",
				});
				this.notify();
				this.redraw();
			});
	}

	/** 结构变化（增删行、换属性/操作符）后整块重画弹窗主体。 */
	private redraw(): void {
		const body = this.contentEl;
		body.empty();
		this.onOpen();
	}

	private renderConditionRow(
		list: HTMLElement,
		condition: FilterCondition,
		index: number,
	): void {
		const row = list.createDiv({ cls: "eo-filter-row" });

		const keySelect = row.createEl("select", {
			attr: { "aria-label": "属性" },
		});
		keySelect.createEl("option", { value: "", text: "选择属性" });
		for (const key of this.keys) {
			keySelect.createEl("option", { value: key, text: key });
		}
		if (condition.key && !this.keys.includes(condition.key)) {
			keySelect.createEl("option", { value: condition.key, text: condition.key });
		}
		keySelect.value = condition.key;
		keySelect.addEventListener("change", () => {
			condition.key = keySelect.value;
			// 换了属性，旧条件值不再有意义。
			condition.value = "";
			condition.values = undefined;
			condition.value2 = undefined;
			this.notify();
			this.redraw();
		});

		const opSelect = row.createEl("select", {
			attr: { "aria-label": "条件" },
		});
		for (const [op, label] of Object.entries(FILTER_OP_LABELS)) {
			opSelect.createEl("option", { value: op, text: label });
		}
		opSelect.value = condition.op;
		opSelect.addEventListener("change", () => {
			const nextOp = opSelect.value as FilterOp;
			const previousValues = conditionValues(condition);
			condition.op = nextOp;
			if (supportsMultipleValues(nextOp)) {
				if (previousValues.length > 0) {
					condition.values = previousValues;
					condition.value = "";
				}
			} else if (nextOp === "gt" || nextOp === "lt" || nextOp === "between") {
				condition.value = previousValues[0] ?? condition.value;
				condition.values = undefined;
			}
			this.notify();
			this.redraw();
		});

		this.renderValue(row, condition);

		row
			.createEl("button", {
				cls: "eo-filter-remove",
				text: "×",
				attr: { type: "button", "aria-label": "删除这条条件" },
			})
			.addEventListener("click", () => {
				this.settings.builtinFilters.conditions.splice(index, 1);
				this.notify();
				this.redraw();
			});
	}

	private renderValue(row: HTMLElement, condition: FilterCondition): void {
		if (condition.op === "empty" || condition.op === "not_empty") return;
		const suggestions = condition.key
			? distinctValues(this.records, condition.key)
			: [];
		const multi = supportsMultipleValues(condition.op);
		const cell = row.createDiv({ cls: "eo-filter-value" });
		this.buildCombo(cell, {
			multi,
			suggestions,
			values: conditionValues(condition),
			placeholder: multi
				? "输入或选择值，回车添加"
				: condition.op === "between"
					? "下限"
					: "输入或选择值",
			onChange: (values) => {
				if (multi) {
					condition.values = values;
					condition.value = "";
				} else {
					condition.value = values[0] ?? "";
					condition.values = undefined;
				}
				this.notify();
			},
		});
		if (condition.op === "between") {
			const second = cell.createEl("input", {
				type: "text",
				value: condition.value2 ?? "",
				cls: "eo-combo-input eo-filter-value2",
				attr: { placeholder: "上限" },
			});
			const commit = (): void => {
				condition.value2 = second.value.trim();
				this.notify();
			};
			second.addEventListener("change", commit);
			second.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					commit();
				}
			});
		}
	}

	/**
	 * 「输入 + 已选」一体的值控件：已选值（多选时）以 chip 贴在输入框前面，
	 * 候选列表在下方展开，随输入过滤，输入没命中时可直接新建。
	 */
	private buildCombo(
		cell: HTMLElement,
		options: {
			multi: boolean;
			suggestions: string[];
			values: string[];
			placeholder: string;
			onChange: (values: string[]) => void;
		},
	): void {
		const { multi, suggestions, placeholder, onChange } = options;
		let selected = [...options.values];
		let highlight = -1;
		let dirty = false;

		const combo = cell.createDiv({ cls: "eo-combo" });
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
				const chip = chips.createSpan({ cls: "eo-filter-chip" });
				chip.createSpan({ text: value });
				chip
					.createEl("button", {
						cls: "eo-filter-chip-remove",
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

		let open = false;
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
		// 点控件空白处也能开候选（不用精确点到输入框）。
		combo.addEventListener("click", (event) => {
			const target = event.target as HTMLElement | null;
			if (target === combo || target === chips) input.focus();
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
	}

	// ------------------------------------------------------------- generation

	private renderGeneration(container: HTMLElement): void {
		const filter = this.settings.generationFilter;
		const row = container.createDiv({ cls: "eo-filter-row eo-filter-generation" });

		const modeSelect = row.createEl("select", {
			attr: { "aria-label": "最近生成筛选" },
		});
		const modes: Array<[GenerationFilterMode, string]> = [
			["off", "不限"],
			["stale", "≥ N 天未生成"],
			["fresh", "N 天内生成过"],
			["never", "从未生成"],
		];
		for (const [value, label] of modes) {
			modeSelect.createEl("option", { value, text: label });
		}
		modeSelect.value = filter.mode;
		modeSelect.addEventListener("change", () => {
			filter.mode = modeSelect.value as GenerationFilterMode;
			this.notify();
			this.redraw();
		});

		if (filter.mode === "stale" || filter.mode === "fresh") {
			const daysInput = row.createEl("input", {
				type: "number",
				value: String(filter.days),
				cls: "eo-generation-days",
				attr: { min: "0.5", step: "0.5", "aria-label": "天数" },
			});
			daysInput.addEventListener("change", () => {
				const parsed = Number(daysInput.value);
				filter.days = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
				this.notify();
			});
			row.createSpan({ text: "天" });
		}

		if (filter.mode === "stale") {
			const label = row.createEl("label", { cls: "eo-filter-inline" });
			const checkbox = label.createEl("input", { type: "checkbox" });
			checkbox.checked = filter.includeNever;
			checkbox.addEventListener("change", () => {
				filter.includeNever = checkbox.checked;
				this.notify();
			});
			label.createSpan({ text: "包含从未生成" });
		}

		const quick = container.createDiv({ cls: "eo-filter-presets" });
		const addQuick = (label: string, next: GenerationFilter): void => {
			quick.createEl("button", { text: label }).addEventListener("click", () => {
				this.settings.generationFilter = { ...next };
				this.notify();
				this.redraw();
			});
		};
		addQuick("今日待开发", { mode: "stale", days: 1, includeNever: true });
		addQuick("24h 内已生成", { mode: "fresh", days: 1, includeNever: true });
		addQuick("不限", { mode: "off", days: 1, includeNever: true });
		container.createDiv({
			cls: "eo-muted",
			text: "生成时间由 AI 开发信息文件推导，Base 原生筛选看不到。",
		});
	}

	private clearAll(): void {
		this.settings.builtinFilters.conditions = [];
		this.settings.generationFilter = { mode: "off", days: 1, includeNever: true };
		this.notify();
		this.redraw();
	}
}
