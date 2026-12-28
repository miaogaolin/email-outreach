import { mergeColumnWidths } from "../core/column-widths";
import type { ContactCounts } from "../core/contact-parser";
import { rangeSelectionAction, selectionSummary } from "../core/selection";
import type { CustomerRecord } from "../core/types";
import { attachColumnResize } from "./column-resize";

export interface CustomerRow {
	key: string;
	name: string;
	record: CustomerRecord;
}

export interface CustomerColumn {
	id: string;
	label: string;
	width?: number;
	/** 表头 tooltip，例如解释「开发状态」两行分别是什么。 */
	title?: string;
	render: (row: CustomerRow) => string | Node | null;
}

/**
 * 表格渲染完成后留下的控制器。勾选和联系人数量只更新对应的单元格，
 * 不重新构建整张表——客户多时整表重绘会让复选框明显卡顿。
 */
export interface CustomerTableHandle {
	updateSelection(selected: Set<string>): void;
	/** null 表示读取失败（显示「—」）；初始未加载时显示「…」。 */
	setContactCount(key: string, counts: ContactCounts | null): void;
	isConnected(): boolean;
	/** 表格即将移除时调用：断开列宽 ResizeObserver。 */
	destroy(): void;
}

export interface CustomerTableOptions {
	columns: CustomerColumn[];
	rows: CustomerRow[];
	selected: Set<string>;
	onToggle: (key: string, checked: boolean) => void;
	/**
	 * Shift+点击的区间选择：把区间内可勾选的行整段设为选中或取消。
	 * 不传则不启用区间选择，Shift+点击退化成普通点击。
	 */
	onToggleRange?: (keys: string[], select: boolean) => void;
	/** keys 只包含有有效联系人的行，没有联系人的客户不会被全选。 */
	onToggleAll: (checked: boolean, keys: string[]) => void;
	/** 联系人数量（有效数 + 总条目数）；null 表示还没读取完成。 */
	contactCount: (row: CustomerRow) => ContactCounts | null;
	onOpenContacts: (row: CustomerRow) => void;
	sort?: { columnId: string; dir: 1 | -1 } | null;
	onSort?: (columnId: string) => void;
	emptyText?: string;
	/** 用户保存过的列宽（按列 id）；缺省时用各列默认宽度。 */
	columnWidths?: Record<string, number> | null;
	/** 拖完列宽后落盘；不传则本次调整不保存。 */
	onColumnWidthsChange?: (widths: Record<string, number>) => void;
}

const SELECT_COLUMN_WIDTH = 40;
const CONTACTS_COLUMN_WIDTH = 76;
/** 固定列的宽度键：加前缀避免和客户属性同名。 */
export const SELECT_COLUMN_ID = "__select";
export const CONTACTS_COLUMN_ID = "__contacts";

const EMPTY_HANDLE: CustomerTableHandle = {
	updateSelection() {},
	setContactCount() {},
	isConnected: () => false,
	destroy() {},
};

export function renderCustomerTable(
	container: HTMLElement,
	options: CustomerTableOptions,
): CustomerTableHandle {
	container.empty();
	container.addClass("eo-table-container");

	if (options.rows.length === 0) {
		container.createDiv({
			cls: "eo-empty",
			text: options.emptyText ?? "没有符合条件的客户",
		});
		return EMPTY_HANDLE;
	}

	const table = container.createEl("table", { cls: "eo-table" });
	const thead = table.createEl("thead");
	const headRow = thead.createEl("tr");

	const selectAll = headRow.createEl("th", { cls: "eo-col-select" });
	selectAll.setAttr("title", "全选当前结果；按住 Shift 点击行复选框可选中一段区间");
	const selectAllInput = selectAll.createEl("input", {
		type: "checkbox",
		attr: { "aria-label": "全选当前结果" },
	});
	const contactsHead = headRow.createEl("th", {
		cls: "eo-col-contacts",
		text: "联系人",
	});
	contactsHead.setAttr(
		"title",
		"数字只数有效联系人（有可用邮箱或带 #Contact 标签的渠道）；备注含「离职」的不计入；悬停看总条目数",
	);

	const headerCells: HTMLElement[] = [selectAll, contactsHead];
	for (const column of options.columns) {
		const th = headRow.createEl("th", {
			text: column.label,
			cls: options.onSort ? "eo-sortable" : undefined,
		});
		if (column.title) th.setAttr("title", column.title);
		headerCells.push(th);
		if (options.sort?.columnId === column.id) {
			th.createSpan({
				cls: "eo-sort-indicator",
				text: options.sort.dir === 1 ? " ▲" : " ▼",
			});
		}
		if (options.onSort) {
			th.addEventListener("click", () => options.onSort?.(column.id));
		}
	}

	// 列宽按「列 id」保存。选择列/联系人列的 id 与属性名隔离，避免撞键。
	const resizeColumns = [
		{
			id: SELECT_COLUMN_ID,
			label: "选择",
			width: SELECT_COLUMN_WIDTH,
			defaultWidth: SELECT_COLUMN_WIDTH,
		},
		{
			id: CONTACTS_COLUMN_ID,
			label: "联系人",
			width: CONTACTS_COLUMN_WIDTH,
			defaultWidth: CONTACTS_COLUMN_WIDTH,
		},
		...options.columns.map((column) => ({
			id: column.id,
			label: column.label,
			width: column.width ?? 130,
			defaultWidth: column.width ?? 130,
		})),
	];
	const mergedWidths = mergeColumnWidths(
		resizeColumns.map((column) => ({ id: column.id, width: column.width })),
		options.columnWidths,
	);

	const rowElements = new Map<string, HTMLTableRowElement>();
	const rowCheckboxes = new Map<string, HTMLInputElement>();
	const contactButtons = new Map<string, HTMLButtonElement>();
	const contactCountByKey = new Map<string, ContactCounts | null>();
	const hasUsableContacts = (counts: ContactCounts | null): boolean =>
		counts !== null && counts.usable > 0;
	const isSelectableKey = (key: string): boolean =>
		hasUsableContacts(contactCountByKey.get(key) ?? null);
	const selectableKeys = (): string[] =>
		options.rows
			.map((row) => row.key)
			.filter((key) => isSelectableKey(key));

	// 区间选择的起点：上一次普通点击的复选框。整表重绘（筛选/排序/搜索）
	// 时随渲染函数一起失效，不会指到旧顺序里的行。
	let anchorKey: string | null = null;
	const tbody = table.createEl("tbody");
	for (const row of options.rows) {
		const tr = tbody.createEl("tr", { cls: "eo-row" });
		rowElements.set(row.key, tr);
		const initialCounts = options.contactCount(row);
		contactCountByKey.set(row.key, initialCounts);
		const selectable = hasUsableContacts(initialCounts);
		if (selectable && options.selected.has(row.key)) tr.addClass("is-selected");

		const selectCell = tr.createEl("td", { cls: "eo-col-select" });
		const checkbox = selectCell.createEl("input", {
			type: "checkbox",
			attr: { "aria-label": `选择 ${row.name}` },
		});
		checkbox.checked = selectable && options.selected.has(row.key);
		// 还没读到联系人数量、或确定没有有效联系人时，不显示复选框。
		checkbox.hidden = !selectable;
		checkbox.addEventListener("click", (event) => {
			event.stopPropagation();
			if (event.shiftKey && anchorKey !== null && options.onToggleRange) {
				const action = rangeSelectionAction(
					selectableKeys(),
					options.selected,
					anchorKey,
					row.key,
				);
				if (action) {
					// 不 preventDefault：取消默认动作会在事件结束后把点击的那个
					// 复选框还原。区间结果由回调里的 updateSelection 统一同步。
					options.onToggleRange(action.keys, action.select);
					return;
				}
			}
			anchorKey = row.key;
			options.onToggle(row.key, checkbox.checked);
		});
		rowCheckboxes.set(row.key, checkbox);

		const contactsCell = tr.createEl("td", { cls: "eo-col-contacts" });
		const countButton = contactsCell.createEl("button", {
			cls: "eo-contact-count",
			attr: {
				type: "button",
				title: "点击查看联系人",
				"aria-label": `查看 ${row.name} 的联系人`,
			},
		});
		renderContactCount(countButton, initialCounts, true);
		countButton.addEventListener("click", (event) => {
			event.stopPropagation();
			options.onOpenContacts(row);
		});
		contactButtons.set(row.key, countButton);

		for (const column of options.columns) {
			const td = tr.createEl("td");
			const value = column.render(row);
			if (value instanceof Node) {
				td.appendChild(value);
			} else if (value !== null) {
				td.setText(value);
			}
		}
	}

	const applySelectionSummary = (): void => {
		const keys = selectableKeys();
		const summary = selectionSummary(keys, options.selected);
		selectAllInput.checked = summary.checked;
		selectAllInput.indeterminate = summary.indeterminate;
		selectAllInput.disabled = keys.length === 0;
	};
	applySelectionSummary();

	selectAllInput.addEventListener("change", () => {
		anchorKey = null;
		options.onToggleAll(selectAllInput.checked, selectableKeys());
	});

	// 行都建好后再接列宽：填充列需要给每一行补一个单元格。
	const resizer = attachColumnResize(table, headerCells, {
		columns: resizeColumns.map((column) => ({
			...column,
			width: mergedWidths[column.id] ?? column.width,
		})),
		onChange: (widths) => options.onColumnWidthsChange?.(widths),
	});

	return {
		updateSelection(selected: Set<string>): void {
			for (const [key, checkbox] of rowCheckboxes) {
				const selectable = isSelectableKey(key);
				const checked = selectable && selected.has(key);
				if (checkbox.checked !== checked) checkbox.checked = checked;
				rowElements
					.get(key)
					?.classList.toggle("is-selected", checked);
			}
			const summary = selectionSummary(selectableKeys(), selected);
			selectAllInput.checked = summary.checked;
			selectAllInput.indeterminate = summary.indeterminate;
			selectAllInput.disabled = selectableKeys().length === 0;
		},
		setContactCount(key: string, counts: ContactCounts | null): void {
			const button = contactButtons.get(key);
			if (button) renderContactCount(button, counts);
			contactCountByKey.set(key, counts);
			const checkbox = rowCheckboxes.get(key);
			const selectable = hasUsableContacts(counts);
			if (checkbox) {
				checkbox.hidden = !selectable;
				if (!selectable) {
					checkbox.checked = false;
				} else {
					checkbox.checked = options.selected.has(key);
				}
			}
			rowElements
				.get(key)
				?.classList.toggle(
					"is-selected",
					selectable && options.selected.has(key),
				);
			applySelectionSummary();
		},
		isConnected: () => table.isConnected,
		destroy: () => resizer.destroy(),
	};
}

function renderContactCount(
	button: HTMLButtonElement,
	counts: ContactCounts | null,
	loading = false,
): void {
	if (counts === null) {
		button.setText(loading ? "…" : "—");
		button.classList.toggle("is-loading", loading);
		button.classList.remove("is-zero");
		if (!loading) button.setAttr("title", "联系人读取失败");
		return;
	}
	button.setText(String(counts.usable));
	button.classList.remove("is-loading");
	button.classList.toggle("is-zero", counts.usable === 0);
	if (counts.total === 0) {
		button.setAttr("title", "没有解析到联系人，点击查看");
	} else if (counts.usable === 0) {
		button.setAttr(
			"title",
			`没有有效联系人（共 ${counts.total} 个条目），点击查看`,
		);
	} else {
		button.setAttr(
			"title",
			`有效 ${counts.usable} / 共 ${counts.total}，点击查看联系人`,
		);
	}
}
