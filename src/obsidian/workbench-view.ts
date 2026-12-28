import {
	ItemView,
	type App,
	type HoverParent,
	type HoverPopover,
	type WorkspaceLeaf,
} from "obsidian";
import {
	applyFilters,
	collectPropertyKeys,
	countActiveConditions,
	describeFilterConfig,
	inferPropertyType,
} from "../core/filters";
import type { CustomerGeneration } from "../core/generation";
import type { CustomerRecord } from "../core/types";
import type { ColumnPreference } from "./settings";
import type { OutreachPluginApi } from "./plugin-api";
import {
	renderCustomerTable,
	type CustomerColumn,
	type CustomerRow,
	type CustomerTableHandle,
} from "./table";
import { renderRunBar, type RunBarHandle } from "./run-bar";
import { fillContactCounts } from "./contact-counts";
import { summarizeRunStatuses, statusLabel } from "../core/run-status";
import { ColumnPicker } from "./column-picker";
import { FilterModal } from "./modals/filter";
import { DEV_STATUS_COLUMN_ID, renderDevStatusCell } from "./dev-status-cell";
import { renderWebsiteCell } from "./website-cell";
import { isWebsiteProperty } from "../core/website";
import { captureViewScroll, restoreViewScroll } from "./scroll-preserve";
import { filterCustomersBySearch } from "../core/workbench-search";
import {
	attachInternalLinkHoverPreview,
	closeHoverPreview,
} from "./hover-preview";

const DEFAULT_COLUMNS = [
	"客户类型",
	"地区",
	"fit",
	"indent",
	"potential",
	"risk",
	"跟进次数",
	"最近联系时间",
];

function formatCell(value: unknown): string {
	if (value === undefined || value === null) return "";
	if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
	return String(value);
}

function compareValues(a: unknown, b: unknown): number {
	if (typeof a === "number" && typeof b === "number") return a - b;
	const left = formatCell(a);
	const right = formatCell(b);
	const leftNumber = Number(left);
	const rightNumber = Number(right);
	const bothNumeric =
		left.trim() !== "" &&
		right.trim() !== "" &&
		Number.isFinite(leftNumber) &&
		Number.isFinite(rightNumber);
	if (bothNumeric) return leftNumber - rightNumber;
	return left.localeCompare(right, "zh-CN");
}

export class WorkbenchView extends ItemView implements HoverParent {
	hoverPopover: HoverPopover | null = null;
	private disposeHoverPreview: (() => void) | null = null;
	private appRef: App;
	private plugin: OutreachPluginApi;
	private sortState: { key: string; dir: 1 | -1 } | null;
	/** 每次重绘递增；异步补联系人数量时用它丢弃过期结果。 */
	private renderToken = 0;
	/** 常驻搜索词：只模糊匹配客户名（文件名）与官网。 */
	private search = "";
	/** 当前表格的控制器：重绘前断开列宽 ResizeObserver。 */
	private tableHandle: CustomerTableHandle | null = null;
	/** 属性选择菜单（挂在 body 上，不随表格重绘销毁）。 */
	private columnPicker: ColumnPicker | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: OutreachPluginApi) {
		super(leaf);
		this.plugin = plugin;
		this.appRef = plugin.app;
		this.sortState = plugin.settings.builtinSort;
	}

	getViewType(): string {
		return "email-outreach-workbench";
	}

	getDisplayText(): string {
		return "客户开发工作台";
	}

	getIcon(): string {
		return "users";
	}

	async onOpen(): Promise<void> {
		this.disposeHoverPreview = attachInternalLinkHoverPreview(
			this.contentEl,
			this.app,
			this,
		);
		this.render();
		// 首次启动时 AI 开发信息文件可能还没读完：先画一版，读完再重绘，
		// 否则「开发状态」会短暂全部显示「从未」。
		void this.plugin.refreshEmailList().then(() => this.render());
	}

	async onClose(): Promise<void> {
		// 视图关闭后不再往已销毁的表格里补数据。
		this.disposeHoverPreview?.();
		this.disposeHoverPreview = null;
		closeHoverPreview(this);
		this.renderToken++;
		this.tableHandle?.destroy();
		this.tableHandle = null;
		this.columnPicker?.close();
		this.columnPicker = null;
	}

	refresh(): void {
		// 外部刷新（勾选提醒、验收、生成完成）不改变用户看到的位置。
		const scroll = captureViewScroll(this.contentEl);
		this.render();
		restoreViewScroll(this.contentEl, scroll);
	}

	private render(): void {
		const token = ++this.renderToken;
		this.tableHandle?.destroy();
		this.tableHandle = null;
		const container = this.contentEl;
		container.empty();
		container.addClass("eo-workbench");

		const plugin = this.plugin;
		const records = plugin.repo.list();

		const header = container.createDiv({ cls: "eo-header" });
		header.createEl("h2", { text: "客户开发工作台" });
		const headerActions = header.createDiv({ cls: "eo-header-actions" });
		const addButton = (label: string, handler: () => void): void => {
			headerActions
				.createEl("button", { text: label })
				.addEventListener("click", handler);
		};

		// 顺序与邮件列表一致：搜索 → 筛选 → 其它操作按钮，全部在同一行。
		const searchInput = headerActions.createEl("input", {
			type: "search",
			cls: "eo-workbench-search",
			attr: { "aria-label": "搜索客户或官网" },
		});
		searchInput.value = this.search;
		searchInput.addEventListener("input", () => {
			this.search = searchInput.value;
			this.render();
			const next = container.querySelector<HTMLInputElement>(
				".eo-workbench-search",
			);
			if (next) {
				next.focus();
				const end = next.value.length;
				next.setSelectionRange(end, end);
			}
		});
		const activeConditions = countActiveConditions(plugin.settings.builtinFilters);
		headerActions
			.createEl("button", {
				cls: activeConditions > 0 ? "eo-filter-open active" : "eo-filter-open",
				text:
					activeConditions > 0 ? `筛选 (${activeConditions})` : "筛选",
				attr: { "aria-label": "打开筛选弹窗" },
			})
			.addEventListener("click", () => {
				void this.openFilterModal(records);
			});
		addButton("刷新", () => {
			plugin.repo.invalidate();
			this.render();
		});
		const columnsButton = headerActions.createEl("button", {
			cls: "eo-columns-trigger",
			text: "属性",
			attr: { "aria-label": "选择工作台显示的属性" },
		});
		columnsButton.addEventListener("click", () => {
			this.toggleColumnPicker(columnsButton, records);
		});
		if (this.columnPicker) this.columnPicker.setAnchor(columnsButton);
		addButton("邮件列表", () => plugin.openEmailList());

		// 最近生成时间来自 AI 开发信息文件。一次渲染只建一次索引，
		// 并且必须用全量客户，否则 basename 唯一性判断会失真。
		const generation = plugin.getGenerationReport();
		const now = new Date();
		const { included, excluded, hiddenByGeneration } = applyFilters(
			records,
			plugin.settings.builtinFilters,
			{
				tags: plugin.settings.excludeTags,
				progressPrefixes: plugin.settings.excludeProgressPrefixes,
			},
			{
				generation: {
					filter: plugin.settings.generationFilter,
					of: (record) => generation.byCustomer.get(record.path),
					now,
				},
			},
		);
		const searched = filterCustomersBySearch(included, this.search);
		const rows: CustomerRow[] = this.sortRows(
			searched.map((record) => ({
				key: record.path,
				name: record.name,
				record,
			})),
			generation.byCustomer,
		);

		// 筛选条件变化后，已经不可见的客户不能继续留在选区里，
		// 否则用户无法取消勾选，只能删掉筛选条件。
		const selected = plugin.pruneSelection(rows.map((row) => row.key));
		// 已缓存为「无有效联系人」的行不参与勾选，清掉上次遗留的选区。
		let prunedKnownNoContact = false;
		for (const row of rows) {
			const counts = plugin.repo.getContactCount(row.record);
			if (counts && counts.usable === 0 && selected.has(row.key)) {
				selected.delete(row.key);
				prunedKnownNoContact = true;
			}
		}
		if (prunedKnownNoContact) plugin.setSelected(selected);
		this.renderRunBanner(container);
		const tableContainer = container.createDiv({ cls: "eo-table-wrap" });
		const columns = this.buildColumns(records, generation.byCustomer, now);
		let runBar: RunBarHandle | null = null;
		const applySelection = (): void => {
			plugin.setSelected(selected);
			table.updateSelection(selected);
			runBar?.updateSelectedCount(selected.size);
		};
		const table = renderCustomerTable(tableContainer, {
			columns,
			rows,
			selected,
			onToggle: (key, checked) => {
				if (checked) selected.add(key);
				else selected.delete(key);
				applySelection();
			},
			onToggleRange: (keys, select) => {
				for (const key of keys) {
					if (select) selected.add(key);
					else selected.delete(key);
				}
				applySelection();
			},
			onToggleAll: (checked, keys) => {
				for (const key of keys) {
					if (checked) selected.add(key);
					else selected.delete(key);
				}
				applySelection();
			},
			contactCount: (row) => plugin.repo.getContactCount(row.record),
			onOpenContacts: (row) => {
				void plugin.openContacts(row.record);
			},
			sort: this.sortState
				? { columnId: this.sortState.key, dir: this.sortState.dir }
				: null,
			onSort: (key) => {
				const current = this.sortState;
				const next =
					current && current.key === key
						? { key, dir: (current.dir === 1 ? -1 : 1) as 1 | -1 }
						: { key, dir: 1 as 1 | -1 };
				this.sortState = next;
				plugin.settings.builtinSort = next;
				void plugin.saveSettings();
				this.render();
			},
			emptyText:
				records.length === 0
					? "客户目录为空：请先在插件设置里指定客户目录"
					: "没有符合筛选条件的客户",
			columnWidths: plugin.settings.columnWidths.customers,
			onColumnWidthsChange: (widths) => {
				// 保留暂时隐藏的列的宽度：重新勾选时还能沿用。
				plugin.settings.columnWidths.customers = {
					...plugin.settings.columnWidths.customers,
					...widths,
				};
				void plugin.saveSettings();
			},
		});
		this.tableHandle = table;
		fillContactCounts(
			plugin.repo,
			rows,
			table,
			() => token === this.renderToken,
			(key, counts) => {
				if (counts && counts.usable === 0 && selected.has(key)) {
					selected.delete(key);
					applySelection();
				}
			},
		);

		const footer = container.createDiv({ cls: "eo-footer" });
		const info = footer.createDiv({ cls: "eo-muted eo-workbench-info" });
		const infoParts = [`共 ${rows.length} 家`];
		if (hiddenByGeneration > 0) {
			infoParts.push(`因生成时间隐藏 ${hiddenByGeneration} 家`);
		}
		if (excluded.length > 0) infoParts.push(`已排除 ${excluded.length} 家`);
		if (generation.unmatchedFiles.length > 0) {
			infoParts.push(
				`有 ${generation.unmatchedFiles.length} 个 AI 文件无法对应客户`,
			);
		}
		infoParts.push(`筛选：${this.filterSummaryText()}`);
		infoParts.push(
			`排序：${
				this.sortState
					? `${this.sortState.key === DEV_STATUS_COLUMN_ID ? "开发状态" : this.sortState.key} ${this.sortState.dir === 1 ? "升序" : "降序"}`
					: "默认"
			}`,
		);
		info.setText(infoParts.join(" · "));
		const taskContainer = footer.createDiv({ cls: "eo-taskbar-container" });
		runBar = renderRunBar(taskContainer, {
			selectedCount: selected.size,
			running: plugin.isRunning(),
			onRun: () => {
				void plugin.runTasks(records);
			},
		});
	}

	private renderRunBanner(container: HTMLElement): void {
		const run = this.plugin.getLastRunStatus();
		if (!run) return;
		const summary = summarizeRunStatuses(run.customers);
		if (
			summary.generatedCustomers === 0 &&
			summary.attention.length === 0
		) {
			return;
		}
		const banner = container.createDiv({ cls: "eo-run-banner" });
		const parts: string[] = [];
		if (summary.generatedCustomers > 0) {
			parts.push(
				`已生成 ${summary.generatedEmailCount} 封（${summary.generatedCustomers} 家）`,
			);
		}
		if (summary.attention.length > 0) {
			const names = summary.attention
				.slice(0, 8)
				.map((status) => `${status.customerName}（${statusLabel(status)}）`)
				.join("、");
			const more =
				summary.attention.length > 8
					? ` 等 ${summary.attention.length} 家`
					: "";
			parts.push(`未生成邮件：${names}${more}`);
		}
		banner.setText(`上次执行：${parts.join("；")}。`);
	}

	private sortRows(
		rows: CustomerRow[],
		index: Map<string, CustomerGeneration>,
	): CustomerRow[] {
		const sort = this.sortState;
		if (!sort) return rows;
		const sorted = [...rows];
		if (sort.key === DEV_STATUS_COLUMN_ID) {
			// 升序 = 从未 / 最久未生成的在前，正好是「该开发谁」的顺序。
			const msOf = (row: CustomerRow): number => {
				const info = index.get(row.record.path);
				if (!info || info.state === "never") return Number.NEGATIVE_INFINITY;
				if (info.lastGeneratedMs !== null) return info.lastGeneratedMs;
				return Number.POSITIVE_INFINITY;
			};
			sorted.sort((a, b) => {
				const left = msOf(a);
				const right = msOf(b);
				if (left === right) return a.name.localeCompare(b.name, "zh-CN");
				return (left < right ? -1 : 1) * sort.dir;
			});
			return sorted;
		}
		sorted.sort((a, b) => {
			if (sort.key === "name") {
				return a.name.localeCompare(b.name, "zh-CN") * sort.dir;
			}
			return (
				compareValues(a.record.fm[sort.key], b.record.fm[sort.key]) * sort.dir
			);
		});
		return sorted;
	}

	private buildColumns(
		records: CustomerRecord[],
		index: Map<string, CustomerGeneration>,
		now: Date,
	): CustomerColumn[] {
		const preferences = this.plugin.settings.builtinColumns;
		const keys = preferences
			? preferences.filter((item) => item.visible).map((item) => item.key)
			: DEFAULT_COLUMNS.filter((key) =>
					records.some((record) => record.fm[key] !== undefined),
				);
		const columns: CustomerColumn[] = [
			{
				id: "name",
				label: "客户",
				width: 220,
				render: (row) => {
					const link = document.createElement("a");
					link.textContent = row.name;
					link.className = "internal-link";
					link.href = "#";
					link.setAttribute("data-href", row.record.path);
					link.addEventListener("click", (event) => {
						event.preventDefault();
						event.stopPropagation();
						void this.plugin.openFile(row.record.path);
					});
					return link;
				},
			},
			{
				id: DEV_STATUS_COLUMN_ID,
				label: "开发状态",
				width: 180,
				title:
					"主行：最近一次有效生成的时间（来自 AI 开发信息文件）\n" +
					"副行：上次未解决的提醒（无可用联系人 / 未找到合适联系人 / 上次失败）\n" +
					"点击单元格查看这个客户的开发邮件；点表头排序",
				render: (row) =>
					renderDevStatusCell(row, this.plugin, index, now),
			},
		];
		for (const key of keys) {
			if (key === "name") continue;
			const website = isWebsiteProperty(key);
			columns.push({
				id: key,
				label: key,
				width: website
					? 190
					: inferPropertyType(records, key) === "number"
						? 70
						: 130,
				render: (row) =>
					website
						? (renderWebsiteCell(row.record.fm[key]) ??
							formatCell(row.record.fm[key]))
						: formatCell(row.record.fm[key]),
			});
		}
		return columns;
	}

	private filterSummaryText(): string {
		return describeFilterConfig(this.plugin.settings.builtinFilters);
	}

	private async openFilterModal(records: CustomerRecord[]): Promise<void> {
		const modal = new FilterModal(this.appRef, {
			settings: this.plugin.settings,
			records,
			onChange: () => {
				void this.plugin.saveSettings();
				this.refresh();
			},
		});
		modal.open();
	}

	private toggleColumnPicker(
		anchor: HTMLElement,
		records: CustomerRecord[],
	): void {
		if (this.columnPicker) {
			this.columnPicker.close();
			return;
		}
		const allKeys = collectPropertyKeys(records);
		const defaultKeys = DEFAULT_COLUMNS.filter((key) =>
			allKeys.includes(key),
		);
		this.columnPicker = new ColumnPicker({
			anchor,
			allKeys,
			current: this.plugin.settings.builtinColumns,
			defaultKeys,
			onChange: (preferences: ColumnPreference[] | null) => {
				this.plugin.settings.builtinColumns = preferences;
				void this.plugin.saveSettings();
				this.refresh();
			},
			onClose: () => {
				this.columnPicker = null;
			},
		});
	}
}
