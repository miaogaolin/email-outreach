import {
	ItemView,
	Notice,
	type HoverParent,
	type HoverPopover,
	type WorkspaceLeaf,
} from "obsidian";
import {
	emailAttachments,
	emailDisplayStatus,
	emailUpdatedAt,
	formatEmailTime,
} from "../core/ai-file";
import { mergeColumnWidths } from "../core/column-widths";
import {
	batchAcceptCandidates,
	filterEmailRows,
	matchesCustomerFilter,
	type EmailCustomerFilter,
} from "../core/email-list";
import {
	summarizeRunStatuses,
	statusLabel,
} from "../core/run-status";
import { pruneSelection, rangeSelectionAction, selectionSummary } from "../core/selection";
import { formatBeijingTime } from "../core/send-time";
import type { EmailDisplayStatus, EmailRow } from "../core/types";
import { EMAIL_DISPLAY_STATUSES } from "../core/types";
import type { OutreachPluginApi } from "./plugin-api";
import {
	attachColumnResize,
	type ColumnResizer,
} from "./column-resize";
import { confirm } from "./modals/confirm";
import { PreviewController } from "./preview-popover";
import {
	attachInternalLinkHoverPreview,
	closeHoverPreview,
} from "./hover-preview";
import { captureViewScroll, restoreViewScroll } from "./scroll-preserve";

const STATUS_LABELS: Record<EmailDisplayStatus | "all", string> = {
	all: "全部状态",
	Generated: "待审核",
	Accepted: "已验收",
	Sent: "已发送",
	Cancelled: "已取消",
	Rejected: "已拒绝",
};

/**
 * 邮件列表的列定义：id 用于保存列宽，width 是新用户的默认宽度。
 * 顺序即渲染顺序；`__select` 是勾选列，渲染时特殊处理。
 */
const EMAIL_COLUMNS = [
	{ id: "__select", label: "选择", width: 40 },
	{ id: "customer", label: "客户", width: 170 },
	{ id: "contact", label: "联系人", width: 110 },
	{ id: "email", label: "邮箱", width: 210 },
	{ id: "summary", label: "中文摘要", width: 320 },
	{ id: "time", label: "建议发送时间（北京）", width: 175 },
	{ id: "status", label: "状态", width: 90 },
	{ id: "send", label: "发送", width: 120 },
	{ id: "updated", label: "更新时间", width: 110 },
	{ id: "versions", label: "版本", width: 56 },
] as const;

export class EmailListView extends ItemView implements HoverParent {
	hoverPopover: HoverPopover | null = null;
	private disposeHoverPreview: (() => void) | null = null;
	private statusFilter: EmailDisplayStatus | "all" = "all";
	private search = "";
	private customerFilter: EmailCustomerFilter | null = null;
	private showDuplicatePending = false;
	private preview = new PreviewController();

	// 批量删除：选中键只对当前可见行有意义，筛选变化后自动裁剪。
	private selected = new Set<string>();
	private busy = false;
	private acceptButton: HTMLButtonElement | null = null;
	private deleteButton: HTMLButtonElement | null = null;
	private selectAllInput: HTMLInputElement | null = null;
	private visibleKeys: string[] = [];
	/** Shift+区间选择的起点：上一次普通点击的复选框（行键）。 */
	private selectionAnchor: string | null = null;
	private rowElements = new Map<
		string,
		{ tr: HTMLTableRowElement; checkbox: HTMLInputElement }
	>();

	// 局部重绘用：搜索/状态变化只换计数与表格，输入框不丢焦点。
	private tableContainer: HTMLElement | null = null;
	private countEl: HTMLElement | null = null;
	private dedupeWrap: HTMLElement | null = null;
	private dedupeLabelEl: HTMLElement | null = null;
	/** 当前表格的列宽控制器：重画前断开 ResizeObserver。 */
	private tableResizer: ColumnResizer | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OutreachPluginApi,
	) {
		super(leaf);
	}

	getViewType(): string {
		return "email-outreach-emails";
	}

	getDisplayText(): string {
		return "开发邮件列表";
	}

	getIcon(): string {
		return "mail";
	}

	async onOpen(): Promise<void> {
		this.disposeHoverPreview = attachInternalLinkHoverPreview(
			this.contentEl,
			this.app,
			this,
		);
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.disposeHoverPreview?.();
		this.disposeHoverPreview = null;
		closeHoverPreview(this);
		this.preview.destroy();
		this.tableResizer?.destroy();
		this.tableResizer = null;
	}

	async refresh(): Promise<void> {
		try {
			await this.plugin.emailStore.refresh();
		} catch (error) {
			console.error("[email-outreach] 刷新邮件列表失败", error);
		}
		// 外部刷新（勾选提醒、验收、生成完成）不改变用户看到的位置；
		// 位置在重画前一刻取，避免读盘期间用户滚动被拉回去。
		const scroll = captureViewScroll(this.contentEl);
		// 刷新不清空客户筛选 / 搜索 / 状态，只重画内容。
		this.render();
		restoreViewScroll(this.contentEl, scroll);
	}

	/** 由工作台「开发状态」单元格调用；null 表示回到全部客户。 */
	setCustomerFilter(filter: EmailCustomerFilter | null): void {
		this.customerFilter = filter;
		this.render();
	}

	private render(): void {
		const container = this.contentEl;
		container.empty();
		container.addClass("eo-email-list");

		const header = container.createDiv({ cls: "eo-header" });
		header.createEl("h2", { text: "开发邮件列表" });
		const actions = header.createDiv({ cls: "eo-header-actions" });

		const searchInput = actions.createEl("input", {
			type: "search",
			attr: { placeholder: "搜索客户 / 联系人 / 邮箱 / 摘要" },
			value: this.search,
		});
		searchInput.addEventListener("input", () => {
			this.search = searchInput.value;
			this.renderBody();
		});

		const statusSelect = actions.createEl("select");
		for (const status of ["all", ...EMAIL_DISPLAY_STATUSES] as const) {
			statusSelect.createEl("option", {
				value: status,
				text: STATUS_LABELS[status],
			});
		}
		statusSelect.value = this.statusFilter;
		statusSelect.addEventListener("change", () => {
			this.statusFilter = statusSelect.value as EmailDisplayStatus | "all";
			this.renderBody();
		});

		const dedupeWrap = actions.createEl("label", {
			cls: "eo-filter-excluded eo-dedupe-toggle",
		});
		const dedupeInput = dedupeWrap.createEl("input", { type: "checkbox" });
		dedupeInput.checked = this.showDuplicatePending;
		dedupeInput.addEventListener("change", () => {
			this.showDuplicatePending = dedupeInput.checked;
			this.renderBody();
		});
		this.dedupeLabelEl = dedupeWrap.createSpan({ text: "显示重复待审" });
		this.dedupeWrap = dedupeWrap;
		dedupeWrap.style.display = "none";

		this.acceptButton = actions.createEl("button", {
			text: "批量验收通过",
			cls: "mod-cta eo-accept-emails",
		});
		this.acceptButton.disabled = true;
		this.acceptButton.setAttr(
			"title",
			"把勾选的待审邮件批量标记为已验收（会生成发送提醒）",
		);
		this.acceptButton.addEventListener("click", () => {
			void this.acceptSelected();
		});

		this.deleteButton = actions.createEl("button", {
			text: "删除选中",
			cls: "mod-warning eo-delete-emails",
		});
		this.deleteButton.disabled = true;
		this.deleteButton.setAttr(
			"title",
			"永久删除勾选的邮件（含修改历史和发送提醒）",
		);
		this.deleteButton.addEventListener("click", () => {
			void this.deleteSelected();
		});

		actions
			.createEl("button", { text: "刷新" })
			.addEventListener("click", () => void this.refresh());		actions
			.createEl("button", { text: "客户工作台" })
			.addEventListener("click", () => this.plugin.openWorkbench());

		if (this.customerFilter) {
			const chipRow = container.createDiv({ cls: "eo-filter-row eo-customer-filter" });
			chipRow.createSpan({ text: `客户：${this.customerFilter.name}` });
			chipRow
				.createEl("button", {
					text: "×",
					attr: { type: "button", "aria-label": "清除客户筛选" },
				})
				.addEventListener("click", () => this.setCustomerFilter(null));
		}

		this.renderRunBanner(container);
		this.renderSendBanner(container);
		this.countEl = container.createDiv({ cls: "eo-muted eo-list-count" });
		this.tableContainer = container.createDiv({ cls: "eo-table-wrap" });
		this.renderBody();
	}

	private renderSendBanner(container: HTMLElement): void {
		const status = this.plugin.getSendStatus();
		if (
			status.pending === 0 &&
			status.unsendable === 0 &&
			status.legacy === 0 &&
			status.suppressed === 0 &&
			status.dormant === 0
		) {
			return;
		}
		const banner = container.createDiv({ cls: "eo-send-banner" });
		const parts: string[] = [`待发送 ${status.pending} 封`];
		if (status.nextAt) {
			parts.push(`下一封到期：${status.nextAt.toLocaleString()}`);
		}
		if (status.unsendable > 0) {
			parts.push(`${status.unsendable} 封缺可换算的发送时间，不会自动发`);
		}
		if (status.legacy > 0) {
			parts.push(`${status.legacy} 封旧已验收邮件不会自动发送，可手动发送`);
		}
		if (status.suppressed > 0) {
			parts.push(
				`${status.suppressed} 封邮箱已失效，不会发送${
					status.suppressedSummary
						? `（${status.suppressedSummary}）`
						: ""
				}`,
			);
		}
		if (status.dormant > 0) {
			parts.push(
				`${status.dormant} 封因客户已在后续阶段暂停自动发送（可手动发送）`,
			);
		}
		banner.createSpan({ text: parts.join(" · ") });
		const due = banner.createEl("button", { text: "发送到期邮件" });
		due.setAttr("title", "把已验收且时间已到的邮件发出去（不受自动发送开关限制）");
		due.addEventListener("click", () => {
			due.disabled = true;
			void this.plugin
				.sendDueEmails()
				.catch((error: unknown) =>
					new Notice(
						`发送失败：${error instanceof Error ? error.message : String(error)}`,
					),
				)
				.finally(() => {
					due.disabled = false;
				});
		});
	}

	/** 行内发送：先确认收件人与附件，再走真实发送路径。 */
	private async sendRow(row: EmailRow): Promise<void> {
		const record = row.record;
		const attachments = emailAttachments(record)
			.map((path) => path.split("/").pop() ?? path)
			.join("、");
		const confirmed = await confirm(this.app, {
			title: "发送开发邮件",
			confirmText: "立即发送",
			build: (el) => {
				el.createEl("p", { text: `收件人：${record.email}` });
				el.createEl("p", { text: `主题：${record.subject}` });
				if (attachments) {
					el.createEl("p", { text: `附件：${attachments}` });
				}
				el.createEl("p", {
					cls: "eo-muted",
					text: "发送成功后会把邮件标记为已发送，更新客户「最近联系时间」，未开发的进度会提升为「2.初步开发」。",
				});
			},
		});
		if (!confirmed) return;
		await this.plugin.sendEmail(row);
		await this.refresh();
	}

	private renderRunBanner(container: HTMLElement): void {
		const run = this.plugin.getLastRunStatus();
		if (!run) return;
		const summary = summarizeRunStatuses(run.customers);
		if (summary.attention.length === 0) return;
		const banner = container.createDiv({ cls: "eo-run-banner" });
		const names = summary.attention
			.slice(0, 5)
			.map((status) => `${status.customerName}（${statusLabel(status)}）`)
			.join("、");
		const more =
			summary.attention.length > 5
				? ` 等 ${summary.attention.length} 家`
				: "";
		banner.setText(
			`上次执行有 ${summary.attention.length} 家客户没有生成邮件：${names}${more}。可回到客户工作台查看「开发状态」列。`,
		);
		const button = banner.createEl("button", { text: "客户工作台" });
		button.addEventListener("click", () => this.plugin.openWorkbench());
	}

	private renderBody(): void {
		this.preview.hide();
		this.tableResizer?.destroy();
		this.tableResizer = null;
		const target = this.tableContainer;
		if (!target) return;
		target.empty();
		this.rowElements = new Map();
		this.selectAllInput = null;
		this.selectionAnchor = null;

		const result = filterEmailRows(this.plugin.emailStore.getRows(), {
			status: this.statusFilter,
			search: this.search,
			customer: this.customerFilter,
			showDuplicatePending: this.showDuplicatePending,
		});
		const rows = result.visible;
		this.visibleKeys = rows.map((row) => row.key);
		// 筛选/刷新后只保留仍然可见的勾选，避免删除看不见的邮件。
		this.selected = pruneSelection(this.selected, this.visibleKeys);

		const countParts = [`共 ${rows.length} 封邮件`];
		if (this.customerFilter) countParts.push(`客户：${this.customerFilter.name}`);
		if (result.hiddenDuplicateCount > 0) {
			countParts.push(
				this.showDuplicatePending
					? `已显示 ${result.hiddenDuplicateCount} 封旧待审`
					: `已隐藏 ${result.hiddenDuplicateCount} 封同邮箱旧待审`,
			);
		}
		this.countEl?.setText(countParts.join(" · "));

		if (this.dedupeWrap && this.dedupeLabelEl) {
			const relevant =
				result.hiddenDuplicateCount > 0 || this.showDuplicatePending;
			this.dedupeWrap.style.display = relevant ? "" : "none";
			this.dedupeLabelEl.setText(
				result.hiddenDuplicateCount > 0
					? `显示重复待审（${result.hiddenDuplicateCount}）`
					: "显示重复待审",
			);
		}

		if (rows.length === 0) {
			this.renderEmptyState(target, result.hiddenDuplicateCount);
			this.syncSelectionUi();
			return;
		}

		const table = target.createEl("table", { cls: "eo-table eo-email-table" });
		const head = table.createEl("thead").createEl("tr");
		const headerCells: HTMLElement[] = [];
		for (const column of EMAIL_COLUMNS) {
			if (column.id === "__select") {
				const selectTh = head.createEl("th", { cls: "eo-col-select" });
				selectTh.setAttr(
					"title",
					"全选当前筛选结果；按住 Shift 点击行复选框可选中一段区间",
				);
				headerCells.push(selectTh);
				this.selectAllInput = selectTh.createEl("input", {
					type: "checkbox",
					attr: { "aria-label": "全选当前邮件" },
				});
				this.selectAllInput.addEventListener("change", () => {
					this.selectionAnchor = null;
					if (this.selectAllInput?.checked) {
						for (const key of this.visibleKeys) this.selected.add(key);
					} else {
						this.selected.clear();
					}
					this.syncSelectionUi();
				});
				continue;
			}
			headerCells.push(head.createEl("th", { text: column.label }));
		}

		// 列宽和客户列表一样可以拖，并且记在设置里（按列 id）。
		const storedWidths = this.plugin.settings.columnWidths.emails;
		const mergedWidths = mergeColumnWidths(
			EMAIL_COLUMNS.map((column) => ({ id: column.id, width: column.width })),
			storedWidths,
		);

		const body = table.createEl("tbody");
		for (const row of rows) {
			const tr = body.createEl("tr", { cls: "eo-row" });
			tr.addEventListener("click", () => {
				this.plugin.openEmailDetail(row.key);
			});
			if (this.selected.has(row.key)) tr.addClass("is-selected");

			const selectCell = tr.createEl("td", { cls: "eo-col-select" });
			selectCell.addEventListener("click", (event) => event.stopPropagation());
			const checkbox = selectCell.createEl("input", {
				type: "checkbox",
				attr: {
					"aria-label": `选择 ${row.customerName} 的邮件 ${row.record.id}`,
				},
			});
			checkbox.checked = this.selected.has(row.key);
			checkbox.addEventListener("click", (event) => {
				event.stopPropagation();
				if (
					event.shiftKey &&
					this.selectionAnchor !== null
				) {
					const action = rangeSelectionAction(
						this.visibleKeys,
						this.selected,
						this.selectionAnchor,
						row.key,
					);
					if (action) {
						// 不 preventDefault：取消默认动作会在事件结束后把点击的
						// 复选框还原；下面 syncSelectionUi 会按选区统一同步。
						for (const key of action.keys) {
							if (action.select) this.selected.add(key);
							else this.selected.delete(key);
						}
						this.syncSelectionUi();
						return;
					}
				}
				this.selectionAnchor = row.key;
				if (checkbox.checked) this.selected.add(row.key);
				else this.selected.delete(row.key);
				this.syncSelectionUi();
			});
			this.rowElements.set(row.key, { tr, checkbox });

			const customerCell = tr.createEl("td");
			if (row.customerLink) {
				const link = customerCell.createEl("a", {
					cls: "internal-link",
					text: row.customerName || row.customerLink,
					attr: {
						href: "#",
						"data-href": row.customerLink,
						"data-source-path": row.filePath,
					},
				});
				link.setAttr("title", `打开客户：${row.customerLink}`);
				link.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					this.openCustomer(row);
				});
			} else {
				customerCell.setText(row.customerName || "（未关联客户）");
			}

			tr.createEl("td", { text: row.record.contact });
			const emailCell = tr.createEl("td");
			emailCell.createSpan({ text: row.record.email });
			const invalidStatus = this.plugin.emailInvalidStatus(row);
			if (invalidStatus) {
				const badge = emailCell.createSpan({
					cls: "eo-invalid-badge",
					text:
						invalidStatus === "失效" ? "失效" : `失效·${invalidStatus}`,
				});
				badge.setAttr(
					"title",
					`客户笔记里这个邮箱标了 #联系状态/${invalidStatus}：不会自动发送，也不能验收`,
				);
			}

			const summaryCell = tr.createEl("td", { cls: "eo-summary-cell" });
			const attachments = emailAttachments(row.record);
			if (attachments.length > 0) {
				const badge = summaryCell.createSpan({
					cls: "eo-attachment-badge",
					text: `📎 ${attachments.length}`,
				});
				badge.setAttr(
					"title",
					`附件：${attachments
						.map((path) => path.split("/").pop() ?? path)
						.join("、")}`,
				);
			}
			summaryCell.createSpan({
				text: row.record.summaryZh || "（无摘要）",
			});
			const beijingTime = formatBeijingTime(
				row.record.suggestedTime,
				row.record.timezone,
			);
			const timeTitle = [
				row.record.suggestedTime
					? `客户当地时间 ${row.record.suggestedTime}${row.record.timezone ? ` · ${row.record.timezone}` : ""}`
					: "",
				row.record.timeReason ?? "",
			]
				.filter(Boolean)
				.join("\n");
			this.preview.attach(summaryCell, (popover) => {
				popover.createEl("div", {
					cls: "eo-preview-subject",
					text: row.record.subject,
				});
				const meta = popover.createDiv({ cls: "eo-preview-meta" });
				meta.setText(
					`${row.record.languageLabel || row.record.language} · ${
						beijingTime ? `北京时间 ${beijingTime}` : "未建议时间"
					}`,
				);
				if (timeTitle) meta.setAttr("title", timeTitle);
				const excerpt = popover.createEl("pre", { cls: "eo-preview-body" });
				excerpt.setText(
					row.record.body.length > 500
						? `${row.record.body.slice(0, 500)}…`
						: row.record.body,
				);
			});

			const timeCell = tr.createEl("td", {
				text: beijingTime ? `北京时间 ${beijingTime}` : "—",
			});
			if (timeTitle) timeCell.setAttr("title", timeTitle);
			const displayStatus = emailDisplayStatus(row.record);
			const statusCell = tr.createEl("td");
			statusCell.createSpan({
				cls: `eo-status eo-status-${displayStatus.toLowerCase()}`,
				text: STATUS_LABELS[displayStatus] ?? displayStatus,
			});

			// 发送状态：已发送显示时间；可发的给行内发送按钮。
			const sendCell = tr.createEl("td", { cls: "eo-send-cell" });
			sendCell.addEventListener("click", (event) => event.stopPropagation());
			if (row.record.sent) {
				const sentAt = formatEmailTime(
					row.record.sentAt ?? row.record.updatedAt,
				);
				const badge = sendCell.createSpan({
					cls: "eo-send-sent",
					text: sentAt ? `已发 ${sentAt}` : "已发送",
				});
				if (row.record.sentAt) {
					badge.setAttr("title", `发送时间：${row.record.sentAt}`);
				}
			} else if (invalidStatus) {
				sendCell.createSpan({
					cls: "eo-muted eo-invalid-send",
					text: "邮箱已失效",
				});
			} else if (this.plugin.isEmailSendable(row)) {
				const failure = this.plugin.getSendFailure(row.key);
				const due = this.plugin.isEmailDue(row);
				const attachmentHint =
					attachments.length > 0 ? `（附件 ${attachments.length} 个）` : "";
				const button = sendCell.createEl("button", {
					text: failure ? "重试" : due ? "发送" : "提前发送",
					cls: failure ? "eo-send-button is-error" : "eo-send-button",
				});
				const legacyHint =
					row.record.autoSend === true
						? ""
						: "（旧已验收邮件不会自动发送，需手动发送）";
				button.setAttr(
					"title",
					failure
						? `上次发送失败：${failure}${legacyHint}`
						: due
							? `立即发送这封邮件${attachmentHint}${legacyHint}`
							: `建议发送时间还没到，仍可手动先发${attachmentHint}${legacyHint}`,
				);
				button.addEventListener("click", () => void this.sendRow(row));
			} else {
				sendCell.createSpan({
					cls: "eo-muted",
					text: row.record.status === "Accepted" ? "不可发" : "—",
				});
			}
			const updatedAt = emailUpdatedAt(row.record);
			const updatedCell = tr.createEl("td", {
				cls: "eo-updated-cell",
				text: updatedAt ? formatEmailTime(updatedAt) : "—",
			});
			if (updatedAt) updatedCell.setAttr("title", updatedAt);
			tr.createEl("td", { text: String(row.record.versions.length) });
		}
		// 行都建好后再接列宽：填充列需要给每一行补一个单元格。
		this.tableResizer = attachColumnResize(table, headerCells, {
			columns: EMAIL_COLUMNS.map((column) => ({
				id: column.id,
				label: column.label,
				width: mergedWidths[column.id] ?? column.width,
				defaultWidth: column.width,
			})),
			onChange: (widths) => {
				this.plugin.settings.columnWidths.emails = widths;
				void this.plugin.saveSettings();
			},
		});
		this.syncSelectionUi();
	}

	/** 同步全选框、行选中样式与删除按钮；勾选时只更新界面，不整表重绘。 */
	private syncSelectionUi(): void {
		const summary = selectionSummary(this.visibleKeys, this.selected);
		if (this.selectAllInput) {
			this.selectAllInput.checked = summary.checked;
			this.selectAllInput.indeterminate = summary.indeterminate;
		}
		for (const [key, element] of this.rowElements) {
			const checked = this.selected.has(key);
			if (element.checkbox.checked !== checked) {
				element.checkbox.checked = checked;
			}
			element.tr.classList.toggle("is-selected", checked);
		}
		if (this.acceptButton) {
			const selectedRows = this.plugin.emailStore
				.getRows()
				.filter((row) => this.selected.has(row.key));
			const acceptCount = batchAcceptCandidates(selectedRows).length;
			// 按钮上的数字是勾选的邮件数量（行数），不是客户文件数。
			const emailCount = summary.selectedCount;
			this.acceptButton.disabled = this.busy || acceptCount === 0;
			this.acceptButton.setText(
				emailCount > 0
					? `批量验收通过（${emailCount} 封）`
					: "批量验收通过",
			);
		}
		if (!this.deleteButton) return;
		const count = this.selected.size;
		this.deleteButton.disabled = this.busy || count === 0;
		this.deleteButton.setText(
			count > 0 ? `删除选中（${count}）` : "删除选中",
		);
	}

	/** 批量验收：只对未发送、未验收的选中邮件生效，单个弹框确认后逐封执行。 */
	private async acceptSelected(): Promise<void> {
		if (this.busy) return;
		if (this.plugin.isRunning()) {
			new Notice("生成任务正在运行，完成后再验收邮件。");
			return;
		}
		const rows = this.plugin.emailStore
			.getRows()
			.filter((row) => this.selected.has(row.key));
		const candidates = batchAcceptCandidates(rows);
		if (candidates.length === 0) {
			this.syncSelectionUi();
			return;
		}
		const skipped = rows.length - candidates.length;

		this.busy = true;
		this.syncSelectionUi();
		try {
			const confirmed = await confirm(this.app, {
				title: "批量验收通过",
				confirmText: `确认验收（${candidates.length} 封）`,
				build: (container) => {
					container.createEl("p", {
						text: `将把 ${candidates.length} 封邮件标记为已验收。`,
					});
					container.createEl("p", {
						text: "验收通过代表邮件内容审核通过，不代表已经发送。会为每封邮件生成发送提醒，已过期的建议发送时间会自动重算，必要时写入客户「AI开发信息」双链。",
					});
					if (skipped > 0) {
						container.createEl("p", {
							cls: "eo-muted",
							text: `已验收或已发送的 ${skipped} 封会自动跳过。`,
						});
					}
					const list = container.createEl("ul");
					for (const row of candidates.slice(0, 5)) {
						list.createEl("li", {
							text: `${row.customerName} · 邮件 ${row.record.id} · ${
								row.record.contact || row.record.email || "（无联系人）"
							}`,
						});
					}
					if (candidates.length > 5) {
						container.createEl("p", {
							cls: "eo-muted",
							text: `等 ${candidates.length} 封`,
						});
					}
				},
			});
			if (!confirmed) return;
			await this.plugin.acceptEmails(rows);
			for (const row of candidates) this.selected.delete(row.key);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
			await this.refresh();
		} finally {
			this.busy = false;
			this.syncSelectionUi();
		}
	}

	private async deleteSelected(): Promise<void> {
		if (this.busy) return;
		if (this.plugin.isRunning()) {
			new Notice("生成任务正在运行，完成后再删除邮件。");
			return;
		}
		const rows = this.plugin.emailStore
			.getRows()
			.filter((row) => this.selected.has(row.key));
		if (rows.length === 0) {
			this.syncSelectionUi();
			return;
		}

		const fileCount = new Set(rows.map((row) => row.filePath)).size;
		const acceptedCount = rows.filter(
			(row) => row.record.status === "Accepted",
		).length;

		this.busy = true;
		this.syncSelectionUi();
		try {
			const confirmed = await confirm(this.app, {
				title: "删除开发邮件",
				confirmText: "永久删除",
				cancelText: "取消",
				danger: true,
				build: (container) => {
					container.createEl("p", {
						text: `将从 ${fileCount} 个 AI 开发信息文件中永久删除 ${rows.length} 封邮件。`,
					});
					container.createEl("p", {
						text: "每封邮件的修改历史和对应的发送提醒会一起删除，列表里的这些行也会消失。此操作不能撤销，只能从 Git 历史或备份恢复。",
					});
					if (acceptedCount > 0) {
						container.createEl("p", {
							cls: "eo-warning-box",
							text: `其中 ${acceptedCount} 封已验收，发送提醒会被一并移除。`,
						});
					}
					const list = container.createEl("ul");
					for (const row of rows.slice(0, 5)) {
						list.createEl("li", {
							text: `${row.customerName} · 邮件 ${row.record.id} · ${
								row.record.contact || row.record.email || "（无联系人）"
							}`,
						});
					}
					if (rows.length > 5) {
						container.createEl("p", {
							cls: "eo-muted",
							text: `等 ${rows.length} 封`,
						});
					}
				},
			});
			if (!confirmed) return;
			await this.plugin.deleteEmails(rows);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
			await this.refresh();
		} finally {
			this.busy = false;
			this.syncSelectionUi();
		}
	}

	private renderEmptyState(target: HTMLElement, hiddenCount: number): void {
		const empty = target.createDiv({ cls: "eo-empty" });
		const addButton = (label: string, handler: () => void): void => {
			const button = empty.createEl("button", { text: label });
			button.addEventListener("click", handler);
		};

		if (this.customerFilter) {
			const allForCustomer = this.plugin.emailStore
				.getRows()
				.filter((row) => matchesCustomerFilter(row, this.customerFilter));
			if (allForCustomer.length === 0) {
				empty.setText("这个客户还没有开发邮件");
				addButton("清除客户筛选", () => this.setCustomerFilter(null));
				return;
			}
			if (allForCustomer.every((row) => row.record.status === "Rejected")) {
				empty.setText("这个客户只有已拒绝的邮件");
				if (this.statusFilter === "Rejected") {
					addButton("清除客户筛选", () => this.setCustomerFilter(null));
				} else {
					addButton("查看已拒绝", () => {
						this.statusFilter = "Rejected";
						this.render();
					});
				}
				return;
			}
			if (allForCustomer.every((row) => row.record.status === "Cancelled")) {
				empty.setText("这个客户只有已取消的邮件");
				if (this.statusFilter === "Cancelled") {
					addButton("清除客户筛选", () => this.setCustomerFilter(null));
				} else {
					addButton("查看已取消", () => {
						this.statusFilter = "Cancelled";
						this.render();
					});
				}
				return;
			}
			if (hiddenCount > 0) {
				empty.setText(
					`有 ${hiddenCount} 封旧待审被合并（同一邮箱只显示最新的待审）`,
				);
				addButton("显示重复待审", () => {
					this.showDuplicatePending = true;
					this.render();
				});
				return;
			}
			empty.setText("这个客户在当前搜索/状态筛选下没有邮件");
			addButton("清除客户筛选", () => this.setCustomerFilter(null));
			return;
		}

		if (hiddenCount > 0) {
			empty.setText(`有 ${hiddenCount} 封旧待审被合并（同一邮箱只显示最新的待审）`);
			addButton("显示重复待审", () => {
				this.showDuplicatePending = true;
				this.render();
			});
			return;
		}
		empty.setText(
			"还没有生成邮件。先在客户工作台勾选客户并执行「生成开发邮件」。",
		);
	}

	/** 客户列是双链：点开客户笔记，而不是进入邮件详情。 */
	private openCustomer(row: EmailRow): void {
		const target = this.app.metadataCache.getFirstLinkpathDest(
			row.customerLink,
			row.filePath,
		);
		if (!target) {
			new Notice(`找不到客户文件：${row.customerName || row.customerLink}`);
			return;
		}
		void this.plugin.openFile(target.path);
	}
}
