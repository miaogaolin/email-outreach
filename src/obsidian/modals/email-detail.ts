import { App, Modal, Notice, TFile } from "obsidian";
import {
	currentEmailVersion,
	emailAttachments,
	emailDisplayStatus,
	emailUpdatedAt,
	versionSnapshotText,
	type EmailDraftValues,
} from "../../core/ai-file";
import {
	normalizeAttachmentPath,
	parseAttachmentLinks,
	toAttachmentLinks,
} from "../../core/attachments";
import { analyzeBodyWikiLinks } from "../../core/body-links";
import { emailEditIntent } from "../../core/prompt";
import {
	describeManualSendTime,
	formatBeijingTime,
	normalizeManualSendTime,
	suggestedTimeUtc,
} from "../../core/send-time";
import type { CustomerAIFile, EmailRow } from "../../core/types";
import type { ContactStatusValue } from "../../core/contact-status";
import { BodyLiveEditor } from "../body-live-editor";
import { AttachmentPathSuggest } from "../path-suggest";
import { confirm } from "./confirm";

/** 「重新生成」过程中回传给弹窗的进度事件。 */
export interface RegenerateProgressEvent {
	/** 正在做什么，一句短说明。 */
	step: string;
	/** 补充信息：依据哪一版、模型、错误原因等。 */
	detail?: string;
	/** 0–1 的确定进度；缺省表示进度不确定（显示滚动条）。 */
	fraction?: number;
}

export interface EmailDetailHost {
	app: App;
	getRow(key: string): EmailRow | null;
	getAIFile(path: string): CustomerAIFile | null;
	saveEmailDraft(row: EmailRow, draft: EmailDraftValues): Promise<void>;
	/** 保存邮件块的附件元数据（`- attachments:` 双链行）。 */
	saveEmailMeta(row: EmailRow, patch: { attachments?: string }): Promise<void>;
	/** 手动发送一封；失败不抛错。 */
	sendEmail(row: EmailRow): Promise<{ ok: boolean; reason: string | null; skipped?: boolean }>;
	/** 当前能否发送（已验收 / 未发送 / 邮箱有效）。 */
	isEmailSendable(row: EmailRow): boolean;
	/** 该邮件当前会抄送哪些邮箱（只读展示）。 */
	ccEmailsForRow(row: EmailRow): Promise<string[]>;
	/** 失效状态（未标记返回 null）。 */
	emailInvalidStatus(row: EmailRow): ContactStatusValue | null;
	/** 设置里是否启用了邮件签名。 */
	signatureEnabled(): boolean;
	/** 最近一次失败原因。 */
	getSendFailure(key: string): string | null;
	/** 返回是否真的写入了新版本（配置不全等情况返回 false）。 */
	regenerateEmail(
		row: EmailRow,
		comment: string,
		onProgress?: (event: RegenerateProgressEvent) => void,
	): Promise<boolean>;
	acceptEmail(
		row: EmailRow,
		draft?: EmailDraftValues,
		options?: { skipConfirm?: boolean; silent?: boolean },
	): Promise<boolean>;
	rejectEmail(row: EmailRow): Promise<void>;
	openFile(path: string): void;
	refreshEmails(): Promise<void>;
}

const STATUS_LABELS: Record<string, string> = {
	Generated: "待审核",
	Accepted: "已验收",
	Sent: "已发送",
	Cancelled: "已取消",
	Rejected: "已拒绝",
};

function normalizeText(value: string): string {
	return value.replace(/\r\n?/g, "\n").trim();
}

/** `YYYY-MM-DD HH:mm` → `<input type="datetime-local">` 的 `YYYY-MM-DDTHH:mm`。 */
function toDateTimeLocalValue(value: string | null): string {
	const normalized = normalizeManualSendTime(value);
	return normalized ? normalized.replace(" ", "T") : "";
}

export class EmailDetailModal extends Modal {
	private row: EmailRow;
	private subjectInput: HTMLInputElement | null = null;
	private bodyEditor: BodyLiveEditor | null = null;
	private timeInput: HTMLInputElement | null = null;
	private timePreviewEl: HTMLElement | null = null;
	private commentInput: HTMLTextAreaElement | null = null;
	private attachmentsInput: HTMLInputElement | null = null;
	private attachmentSuggest: AttachmentPathSuggest | null = null;
	private attachmentPaths: string[] = [];
	private attachmentsListEl: HTMLElement | null = null;
	private bodyChecksEl: HTMLElement | null = null;
	private actionButton: HTMLButtonElement | null = null;
	private acceptButton: HTMLButtonElement | null = null;
	private dirtyEl: HTMLElement | null = null;
	private ccValueEl: HTMLElement | null = null;
	private ccEmails: string[] = [];
	private progressEl: HTMLElement | null = null;
	private progressStepEl: HTMLElement | null = null;
	private progressDetailEl: HTMLElement | null = null;
	private progressTimeEl: HTMLElement | null = null;
	private progressBarEl: HTMLElement | null = null;
	private buttons: HTMLButtonElement[] = [];
	private busy = false;
	private closed = false;
	private elapsedTimer: number | null = null;
	private startedAt = 0;

	constructor(
		app: App,
		row: EmailRow,
		private host: EmailDetailHost,
	) {
		super(app);
		this.row = row;
	}

	onOpen(): void {
		this.render();
		void this.loadCc();
	}

	private async loadCc(): Promise<void> {
		let cc: string[] = [];
		try {
			cc = await this.host.ccEmailsForRow(this.row);
		} catch {
			cc = [];
		}
		this.ccEmails = cc;
		if (this.ccValueEl) {
			this.ccValueEl.setText(cc.join("、") || "—");
		}
	}

	private async afterAction(): Promise<void> {
		await this.host.refreshEmails();
		if (this.closed) return;
		const updated = this.host.getRow(this.row.key);
		if (!updated) {
			this.close();
			return;
		}
		this.row = updated;
		this.render();
		void this.loadCc();
	}

	// ------------------------------------------------------------ dirty state

	private isTimeDirty(): boolean {
		const record = this.row.record;
		const raw = this.timeInput?.value.trim() ?? "";
		if (!raw) return Boolean(record.suggestedTime);
		const normalized = normalizeManualSendTime(raw);
		if (!normalized) return true;
		return normalized !== (record.suggestedTime ?? null);
	}

	/** 读取弹窗里的整份草稿：Subject / Body / 附件 / 发送时间。 */
	private readDraft(): EmailDraftValues {
		const record = this.row.record;
		const subject = this.subjectInput?.value.trim() ?? "";
		const body = this.bodyEditor?.getValue() ?? "";
		const attachments = this.attachmentMetaValue();
		const normalized = normalizeManualSendTime(this.timeInput?.value ?? "");
		const timeChanged = this.isTimeDirty() && Boolean(normalized);
		const suggestedTime = normalized ?? record.suggestedTime ?? "";
		return {
			subject,
			body,
			attachments,
			suggestedTime,
			timezone: record.timezone,
			timeReason: timeChanged
				? describeManualSendTime(suggestedTime, record.timezone)
				: record.timeReason,
		};
	}

	private isDirty(): boolean {
		if (!this.subjectInput || !this.bodyEditor) return false;
		const record = this.row.record;
		const draft = this.readDraft();
		return (
			normalizeText(draft.subject) !== normalizeText(record.subject) ||
			normalizeText(draft.body) !== normalizeText(record.body) ||
			draft.attachments.trim() !== (record.extraMeta["attachments"] ?? "") ||
			this.isTimeDirty()
		);
	}

	/** 动作前校验；返回错误文案，null 表示可以继续。 */
	private validateDraft(): string | null {
		const record = this.row.record;
		const subject = this.subjectInput?.value.trim() ?? "";
		const body = this.bodyEditor?.getValue() ?? "";
		if (!subject || !body.trim()) return "Subject 和 Body 都不能为空";
		const rawTime = this.timeInput?.value.trim() ?? "";
		if (this.isTimeDirty()) {
			const normalized = normalizeManualSendTime(rawTime);
			if (!rawTime) return "请填写发送时间";
			if (!normalized) return "发送时间格式不正确";
			const utc = suggestedTimeUtc(normalized, record.timezone);
			if (utc === null) return "发送时间无法按客户时区换算";
			if (utc.getTime() <= Date.now()) {
				return "发送时间必须晚于当前时间";
			}
		}
		if (this.attachmentsDirty()) {
			for (const path of this.attachmentPaths) {
				if (!this.resolveAttachmentQuery(path)) {
					return `找不到附件：${path}`;
				}
			}
		}
		return null;
	}

	private updateTimePreview(): void {
		const el = this.timePreviewEl;
		if (!el) return;
		const record = this.row.record;
		const zone = record.timezone ?? "Asia/Shanghai";
		const normalized = normalizeManualSendTime(this.timeInput?.value ?? "");
		if (!normalized) {
			el.setText("请选择有效的日期和时间");
			return;
		}
		const beijing = formatBeijingTime(normalized, record.timezone);
		el.setText(
			beijing
				? `客户当地时间（${zone}）→ 北京时间 ${beijing}`
				: `客户当地时间（${zone}）`,
		);
	}

	private isReadOnly(): boolean {
		return (
			this.row.record.sent || this.row.record.status === "Cancelled"
		);
	}

	private acceptDisabled(): boolean {
		const record = this.row.record;
		if (this.isReadOnly()) return true;
		if (record.status === "Accepted" && !this.isDirty()) return true;
		return false;
	}

	private syncAcceptButton(): void {
		const button = this.acceptButton;
		if (!button) return;
		const record = this.row.record;
		button.disabled = this.busy || this.acceptDisabled();
		button.setText(
			record.status === "Accepted" && this.isDirty()
				? "保存修改并重新验收"
				: "验收通过",
		);
	}

	private updateDirtyHint(): void {
		const dirty = this.isDirty();
		if (this.dirtyEl) {
			this.dirtyEl.hidden = !dirty;
			if (dirty) {
				const version = currentEmailVersion(this.row.record);
				this.dirtyEl.setText(
					`有未保存的修改（Subject / Body / 附件 / 发送时间）：点「验收通过」会先保存为新版本 v${version + 1} 再验收；点「保存修改」只保存不改验收状态。填写修改意见提交时，会先保存当前修改再让 AI 按意见改写；不填意见直接提交会重新生成，未保存的修改会被丢弃。`,
				);
			}
		}
		this.updateActionLabel();
	}

	private commentValue(): string {
		return this.commentInput?.value.trim() ?? "";
	}

	/** 合并入口：意见有内容 = 按意见修改；留空 = 重新生成。 */
	private updateActionLabel(): void {
		if (this.actionButton) {
			const modify = emailEditIntent(this.commentValue()) === "modify";
			this.actionButton.setText(modify ? "按意见修改" : "重新生成");
			this.actionButton.setAttr(
				"title",
				modify
					? "先保存当前修改，再让 AI 按修改意见改写"
					: "没有修改意见：直接让 AI 重新生成，未保存的修改会被丢弃",
			);
		}
		this.syncAcceptButton();
	}

	// -------------------------------------------------------------- progress

	private setBusy(busy: boolean): void {
		this.busy = busy;
		for (const button of this.buttons) {
			button.disabled = busy || button.dataset.eoInitialDisabled === "1";
		}
		// 运行期间锁住输入：结果回填时会被覆盖，边跑边改没有意义。
		const readOnly = this.isReadOnly();
		if (this.subjectInput) this.subjectInput.readOnly = busy || readOnly;
		this.bodyEditor?.setReadOnly(busy || readOnly);
		if (this.timeInput) this.timeInput.disabled = busy || readOnly;
		if (this.commentInput) this.commentInput.disabled = busy || readOnly;
		this.syncAcceptButton();
	}

	private startElapsedTimer(): void {
		this.stopElapsedTimer();
		this.startedAt = Date.now();
		const tick = (): void => {
			if (!this.progressTimeEl) return;
			const seconds = (Date.now() - this.startedAt) / 1000;
			this.progressTimeEl.setText(`已等待 ${seconds.toFixed(1)} 秒`);
		};
		tick();
		this.elapsedTimer = window.setInterval(tick, 100);
	}

	private stopElapsedTimer(): void {
		if (this.elapsedTimer !== null) {
			window.clearInterval(this.elapsedTimer);
			this.elapsedTimer = null;
		}
	}

	private showProgress(
		step: string,
		detail = "",
		fraction?: number,
	): void {
		if (!this.progressEl || this.closed) return;
		this.progressEl.hidden = false;
		this.progressEl.removeClass("is-error");
		if (this.progressStepEl) this.progressStepEl.setText(step);
		if (this.progressDetailEl) this.progressDetailEl.setText(detail);
		if (!this.progressBarEl) return;
		if (typeof fraction === "number") {
			const clamped = Math.min(1, Math.max(0, fraction));
			this.progressBarEl.addClass("is-determinate");
			this.progressBarEl.style.width = `${Math.round(clamped * 100)}%`;
		} else {
			this.progressBarEl.removeClass("is-determinate");
			this.progressBarEl.style.width = "";
		}
	}

	private showProgressError(message: string, step = "操作失败"): void {
		if (!this.progressEl || this.closed) return;
		this.progressEl.hidden = false;
		this.progressEl.addClass("is-error");
		if (this.progressStepEl) this.progressStepEl.setText(step);
		if (this.progressDetailEl) this.progressDetailEl.setText(message);
		if (this.progressTimeEl) this.progressTimeEl.setText("");
		if (this.progressBarEl) {
			this.progressBarEl.removeClass("is-determinate");
			this.progressBarEl.style.width = "";
		}
	}

	// ----------------------------------------------------------------- render

	private disposeSuggestions(): void {
		this.attachmentSuggest?.dispose();
		this.attachmentSuggest = null;
		this.attachmentPaths = [];
		this.attachmentsListEl = null;
		this.bodyEditor?.destroy();
		this.bodyEditor = null;
	}

	/**
	 * 失效邮箱提示条（只读）。标记在「管理当前客户联系人」的邮箱行上改，
	 * 入口统一放到联系人编辑里，这里只把后果说清楚。
	 */
	private renderInvalidEmailNotice(container: HTMLElement): void {
		const status = this.host.emailInvalidStatus(this.row);
		if (!status) return;
		const box = container.createDiv({ cls: "eo-invalid-box" });
		box.createSpan({
			text: `收件邮箱已标记失效（${status}）：不会自动发送，也不能验收。标记在客户笔记的联系人行上，可在「管理当前客户联系人」里修改。`,
		});
	}

	private render(): void {
		const { contentEl } = this;
		this.disposeSuggestions();
		this.bodyChecksEl = null;
		this.subjectInput = null;
		this.timeInput = null;
		this.timePreviewEl = null;
		this.commentInput = null;
		this.attachmentsInput = null;
		this.actionButton = null;
		this.acceptButton = null;
		this.dirtyEl = null;
		this.ccValueEl = null;
		this.progressEl = null;
		this.progressStepEl = null;
		this.progressDetailEl = null;
		this.progressTimeEl = null;
		this.progressBarEl = null;
		this.buttons = [];
		this.busy = false;
		this.stopElapsedTimer();

		contentEl.empty();
		contentEl.addClass("eo-modal");
		contentEl.addClass("eo-email-detail");
		const record = this.row.record;
		const readOnly = this.isReadOnly();
		const displayStatus = emailDisplayStatus(record);

		const header = contentEl.createDiv({ cls: "eo-detail-header" });
		header.createEl("h2", { text: this.row.customerName });
		header.createSpan({
			cls: `eo-status eo-status-${displayStatus.toLowerCase()}`,
			text: STATUS_LABELS[displayStatus] ?? displayStatus,
		});

		const meta = contentEl.createDiv({ cls: "eo-detail-meta" });
		const addMeta = (label: string, value: string): void => {
			const item = meta.createDiv({ cls: "eo-detail-meta-item" });
			item.createSpan({ cls: "eo-muted", text: label });
			item.createSpan({ text: value || "—" });
		};
		addMeta("联系人", record.contact);
		addMeta("邮箱", record.email);
		const ccItem = meta.createDiv({ cls: "eo-detail-meta-item" });
		ccItem.createSpan({ cls: "eo-muted", text: "抄送" });
		this.ccValueEl = ccItem.createSpan({
			text: this.ccEmails.join("、") || "—",
		});
		this.renderInvalidEmailNotice(contentEl);
		addMeta("邮件语言", `${record.languageLabel || ""}（${record.language}）`);
		const beijingTime = formatBeijingTime(
			record.suggestedTime,
			record.timezone,
		);
		addMeta(
			"建议发送时间",
			beijingTime ? `北京时间 ${beijingTime}` : "",
		);
		if (
			beijingTime &&
			record.suggestedTime &&
			record.timezone &&
			record.timezone !== "Asia/Shanghai"
		) {
			addMeta(
				"客户当地时间",
				`${record.suggestedTime} · ${record.timezone}`,
			);
		}
		addMeta("时间理由", record.timeReason ?? "");
		addMeta("中文摘要", record.summaryZh);
		// 附件由 AI 按指令文件规则选择，落成 `- attachments:` 双链行。
		const attachmentPaths = emailAttachments(record);
		addMeta(
			"附件",
			attachmentPaths.length > 0
				? attachmentPaths.map((path) => path.split("/").pop() ?? path).join("、")
				: "",
		);
		if (record.sent) {
			addMeta("发送状态", `已发送 ${record.sentAt ?? ""}`);
		} else if (record.status === "Cancelled") {
			addMeta("发送状态", "已取消（客户已进入后续阶段）");
		} else if (record.status === "Accepted") {
			addMeta(
				"发送状态",
				record.autoSend
					? "待发送（可自动发送）"
					: "待发送（旧邮件，仅手动发送）",
			);
		}
		addMeta(
			"签名",
			this.host.signatureEnabled() ? "已启用（在设置里编辑）" : "未启用",
		);
		const sendFailure = this.host.getSendFailure(this.row.key);
		if (sendFailure) addMeta("上次发送失败", sendFailure);
		// 只有一个「更新时间」：首次生成时是创建时间，之后每次改动都会刷新。
		addMeta("更新时间", emailUpdatedAt(record));

		const subjectGroup = contentEl.createDiv({ cls: "eo-detail-field" });
		subjectGroup.createEl("label", { text: "Subject" });
		this.subjectInput = subjectGroup.createEl("input", {
			type: "text",
		});
		this.subjectInput.value = record.subject;
		this.subjectInput.readOnly = this.isReadOnly();
		this.subjectInput.addEventListener("input", () =>
			this.updateDirtyHint(),
		);

		const bodyGroup = contentEl.createDiv({ cls: "eo-detail-field" });
		bodyGroup.createEl("label", {
			text: "Body（直接编辑，类似 Live Preview：图片/双链原地渲染，光标点进去可改源码；输入 [[ 或 ![[ 可模糊选择）",
		});
		const editorHost = bodyGroup.createDiv({ cls: "eo-live-editor-host" });
		const refreshBody = (): void => {
			this.updateBodyChecks();
			this.updateDirtyHint();
		};
		this.bodyEditor = new BodyLiveEditor({
			app: this.app,
			parent: editorHost,
			value: record.body,
			sourcePath: this.row.filePath,
			onChange: refreshBody,
			onOpenFile: (path) => this.host.openFile(path),
		});
		this.bodyChecksEl = bodyGroup.createDiv({ cls: "eo-body-checks" });
		this.updateBodyChecks();

		// 发送时间：按客户当地时间选择（日历 + 时分），旁边实时显示北京时间对照。
		const timeGroup = contentEl.createDiv({ cls: "eo-detail-field" });
		timeGroup.createEl("label", {
			text: `发送时间（客户当地时间${record.timezone ? ` · ${record.timezone}` : " · 未设时区按北京时间"}）`,
		});
		const timeRow = timeGroup.createDiv({ cls: "eo-detail-time-row" });
		this.timeInput = timeRow.createEl("input", {
			type: "datetime-local",
			attr: { step: "60" },
		});
		this.timeInput.disabled = this.isReadOnly();
		this.timeInput.value = toDateTimeLocalValue(record.suggestedTime);
		this.timePreviewEl = timeRow.createSpan({
			cls: "eo-detail-time-preview",
		});
		this.timeInput.addEventListener("input", () => {
			this.updateTimePreview();
			this.updateDirtyHint();
		});
		this.timeInput.addEventListener("change", () => {
			this.updateTimePreview();
			this.updateDirtyHint();
		});
		this.updateTimePreview();

		// 附件：用户直接搜索/选择文件，保存时再转成邮件块需要的 `[[路径]]` 双链格式。
		const metaGroup = contentEl.createDiv({ cls: "eo-detail-field" });
		metaGroup.createEl("label", {
			text: "附件（直接搜索并选择要附加的文件；写在正文里的 ![[图片]] 才是内嵌图）",
		});
		this.attachmentPaths = emailAttachments(record);
		this.attachmentsListEl = metaGroup.createDiv({
			cls: "eo-attachment-list",
		});
		const metaRow = metaGroup.createDiv({ cls: "eo-detail-meta-inputs" });
		this.attachmentsInput = metaRow.createEl("input", {
			type: "search",
			attr: {
				placeholder: "输入文件名或路径，模糊搜索并选择附件…",
			},
		});
		this.attachmentSuggest = new AttachmentPathSuggest(
			this.app,
			this.attachmentsInput,
			{
				onPick: (path) => {
					this.addAttachment(path);
					this.attachmentsInput?.focus();
				},
			},
		);
		this.attachmentsInput.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			const query = this.attachmentsInput?.value.trim() ?? "";
			if (!query) return;
			const resolved = this.resolveAttachmentQuery(query);
			if (!resolved) {
				new Notice(`找不到附件：${query}`);
				return;
			}
			this.addAttachment(resolved);
			if (this.attachmentsInput) this.attachmentsInput.value = "";
		});
		const saveMetaButton = metaRow.createEl("button", { text: "保存修改" });
		saveMetaButton.disabled = readOnly;
		this.attachmentsInput.disabled = readOnly;
		saveMetaButton.addEventListener("click", () => {
			void (async () => {
				try {
					const error = this.validateDraft();
					if (error) {
						new Notice(error);
						return;
					}
					await this.host.saveEmailDraft(this.row, this.readDraft());
					await this.afterAction();
				} catch (error) {
					new Notice(
						error instanceof Error ? error.message : String(error),
					);
				}
			})();
		});
		this.renderAttachmentsList();
		metaGroup.createDiv({
			cls: "eo-muted",
			text: "附件会在保存时按邮件块要求的双链格式写入元数据；正文支持 Markdown（**粗**、*斜*、列表、链接），发送时自动转 HTML。",
		});

		this.dirtyEl = contentEl.createDiv({
			cls: "eo-warning-box eo-detail-dirty",
		});
		this.dirtyEl.hidden = true;

		const commentGroup = contentEl.createDiv({ cls: "eo-detail-field" });
		commentGroup.createEl("label", {
			text: "修改意见（填写后按意见修改；留空则重新生成）",
		});
		this.commentInput = commentGroup.createEl("textarea", {
			cls: "eo-detail-comment",
		});
		this.commentInput.value = "";
		this.commentInput.rows = 3;
		this.commentInput.disabled = this.isReadOnly();
		this.commentInput.addEventListener("input", () =>
			this.updateActionLabel(),
		);

		const progress = contentEl.createDiv({ cls: "eo-detail-progress" });
		progress.hidden = true;
		const progressHead = progress.createDiv({ cls: "eo-detail-progress-head" });
		this.progressStepEl = progressHead.createSpan({
			cls: "eo-detail-progress-step",
		});
		this.progressTimeEl = progressHead.createSpan({
			cls: "eo-detail-progress-time",
		});
		const progressBar = progress.createDiv({ cls: "eo-progress-bar" });
		this.progressBarEl = progressBar.createDiv({
			cls: "eo-progress-bar-inner",
		});
		this.progressDetailEl = progress.createDiv({
			cls: "eo-detail-progress-detail",
		});
		this.progressEl = progress;

		const actions = contentEl.createDiv({ cls: "eo-detail-actions" });
		const addButton = (
			label: string,
			handler: () => Promise<void> | void,
			cls?: string,
			disabled = false,
		): HTMLButtonElement => {
			const button = actions.createEl("button", { text: label, cls });
			button.disabled = disabled;
			button.dataset.eoInitialDisabled = disabled ? "1" : "0";
			this.buttons.push(button);
			button.addEventListener("click", () => {
				void (async () => {
					try {
						await handler();
					} catch (error) {
						new Notice(
							error instanceof Error ? error.message : String(error),
						);
					}
				})();
			});
			return button;
		};

		this.actionButton = addButton("重新生成", async () => {
			await this.submit();
		});
		this.actionButton.disabled = readOnly;
		if (readOnly) this.actionButton.dataset.eoInitialDisabled = "1";
		if (readOnly) this.bodyEditor.setReadOnly(true);

		this.acceptButton = addButton(
			"验收通过",
			async () => {
				const error = this.validateDraft();
				if (error) {
					new Notice(error);
					return;
				}
				const accepted = await this.host.acceptEmail(
					this.row,
					this.readDraft(),
				);
				if (!accepted) return;
				await this.afterAction();
			},
			"mod-cta",
			this.isReadOnly() ||
				(record.status === "Accepted" && !this.isDirty()),
		);
		this.acceptButton.dataset.eoInitialDisabled = this.isReadOnly()
			? "1"
			: "0";
		this.updateActionLabel();

		addButton(
			"拒绝",
			async () => {
				if (this.isDirty()) {
					const confirmed = await confirm(this.app, {
						title: "有未保存的修改",
						confirmText: "丢弃并拒绝",
						build: (container) => {
							container.createEl("p", {
								text: "弹窗里的修改还没有保存，拒绝会只按已保存版本标记状态，未保存的修改将被丢弃。",
							});
						},
					});
					if (!confirmed) return;
				}
				await this.host.rejectEmail(this.row);
				await this.afterAction();
			},
			"mod-warning",
			record.status === "Rejected" || this.isReadOnly(),
		);

		if (record.status === "Accepted") {
			addButton(
				record.sent ? "已发送" : "立即发送",
				async () => this.sendNow(),
				"mod-cta",
				record.sent || !this.host.isEmailSendable(this.row),
			);
		}

		addButton("打开 AI 文件", () => {
			this.host.openFile(this.row.filePath);
		});

		// AI analysis of the customer, read from the AI file.
		const aiFile = this.host.getAIFile(this.row.filePath);
		if (aiFile?.analysis) {
			const analysis = contentEl.createDiv({ cls: "eo-detail-analysis" });
			analysis.createEl("h3", { text: "客户分析" });
			const list = analysis.createEl("ul");
			list.createEl("li", {
				text: `客户类型：${aiFile.analysis.customerType ?? "未知"}`,
			});
			list.createEl("li", {
				text: `Fit ${aiFile.analysis.fit ?? "—"} · Intent ${aiFile.analysis.intent ?? "—"} · Potential ${aiFile.analysis.potential ?? "—"} · Risk ${aiFile.analysis.risk ?? "—"}`,
			});
			for (const note of aiFile.analysis.riskNotes) {
				list.createEl("li", { text: `风险：${note}` });
			}
		}

		const versions = contentEl.createDiv({ cls: "eo-detail-versions" });
		versions.createEl("h3", { text: `修改历史（${record.versions.length} 版）` });
		for (const version of [...record.versions].reverse()) {
			const details = versions.createEl("details");
			details.createEl("summary", {
				text: `v${version.version} · ${version.at} · ${version.action}${version.userComment ? ` · 意见：${version.userComment}` : ""}`,
			});
			details.createEl("pre", { text: versionSnapshotText(version) });
		}

		const footer = contentEl.createDiv({ cls: "eo-modal-buttons" });
		footer
			.createEl("button", { text: "关闭" })
			.addEventListener("click", () => {
				void (async () => {
					if (this.isDirty()) {
						const confirmed = await confirm(this.app, {
							title: "有未保存的修改",
							confirmText: "丢弃并关闭",
							build: (container) => {
								container.createEl("p", {
									text: "弹窗里的 Subject / Body / 附件 / 发送时间还没有保存，关闭后会被丢弃。",
								});
							},
						});
						if (!confirmed) return;
					}
					this.close();
				})();
			});
	}

	/** 附件元数据统一写回格式：`[[路径]], [[路径]]`。 */
	private attachmentMetaValue(): string {
		return toAttachmentLinks(this.attachmentPaths).join(", ");
	}

	/** 是否与邮件块里已保存的附件不同（列表不同或旧格式需要规范化）。 */
	private attachmentsDirty(): boolean {
		return (
			this.attachmentMetaValue() !==
			(this.row.record.extraMeta["attachments"] ?? "")
		);
	}

	private addAttachment(rawPath: string): void {
		const path = normalizeAttachmentPath(rawPath);
		if (!path) return;
		if (
			this.attachmentPaths.some(
				(existing) => existing.toLowerCase() === path.toLowerCase(),
			)
		) {
			return;
		}
		this.attachmentPaths = [...this.attachmentPaths, path];
		this.renderAttachmentsList();
		this.updateDirtyHint();
	}

	private removeAttachment(path: string): void {
		this.attachmentPaths = this.attachmentPaths.filter(
			(existing) => existing !== path,
		);
		this.renderAttachmentsList();
		this.updateDirtyHint();
	}

	private renderAttachmentsList(): void {
		const listEl = this.attachmentsListEl;
		if (!listEl) return;
		listEl.empty();
		if (this.attachmentPaths.length === 0) {
			listEl.createDiv({
				cls: "eo-muted eo-attachment-empty",
				text: "未选择附件",
			});
			return;
		}
		for (const path of this.attachmentPaths) {
			const chip = listEl.createDiv({ cls: "eo-attachment-chip" });
			const name = path.split("/").pop() ?? path;
			const label = chip.createSpan({
				cls: "eo-attachment-chip-name",
				text: name,
			});
			label.setAttr("title", path);
			if (path !== name) {
				chip.createSpan({
					cls: "eo-attachment-chip-path",
					text: path,
				});
			}
			const remove = chip.createEl("button", {
				cls: "eo-attachment-remove",
				text: "×",
				attr: { type: "button", "aria-label": `移除附件 ${name}` },
			});
			remove.addEventListener("click", () => this.removeAttachment(path));
		}
	}

	/** 输入框回车：把输入的路径/文件名解析成 vault 里的真实文件。 */
	private resolveAttachmentQuery(query: string): string | null {
		const cleaned = normalizeAttachmentPath(query);
		if (!cleaned) return null;
		const direct = this.app.vault.getAbstractFileByPath(cleaned);
		if (direct instanceof TFile) return direct.path;
		const dest = this.app.metadataCache.getFirstLinkpathDest(
			cleaned,
			this.row.filePath,
		);
		return dest instanceof TFile ? dest.path : null;
	}

	/** 正文双链解析：Obsidian 链接解析拿 vault 路径。 */
	private resolveBodyFile(target: string): TFile | null {
		const trimmed = target.trim();
		if (!trimmed) return null;
		const direct = this.app.vault.getAbstractFileByPath(trimmed);
		if (direct instanceof TFile) return direct;
		const dest = this.app.metadataCache.getFirstLinkpathDest(
			trimmed,
			this.row.filePath,
		);
		return dest instanceof TFile ? dest : null;
	}

	/** 实时刷新正文双链提醒（渲染直接发生在编辑区里，不再单独占一块预览区）。 */
	private updateBodyChecks(): void {
		const body = this.bodyEditor?.getValue() ?? "";
		const resolvePath = (target: string): string | null =>
			this.resolveBodyFile(target)?.path ?? null;

		const checksEl = this.bodyChecksEl;
		if (!checksEl) return;
		checksEl.empty();
		const checks = analyzeBodyWikiLinks(body, resolvePath);
		if (checks.length === 0) {
			checksEl.createDiv({
				cls: "eo-muted eo-body-check-empty",
				text: "正文没有双链引用；输入 [[ 或 ![[ 可弹出模糊选择。![[图片]] 会在编辑区直接显示，[[文件]] 显示为可点击链接。",
			});
			return;
		}
		checksEl.createDiv({
			cls: "eo-body-check-title",
			text: `正文双链提醒（${checks.length}）`,
		});
		const list = checksEl.createEl("ul");
		for (const check of checks) {
			const item = list.createEl("li");
			item.addClass(
				check.level === "warning"
					? "eo-body-link-warning"
					: "eo-body-link-ok",
			);
			item.setText(check.message);
		}
	}

	/** 立即发送：先确认收件人/附件，再走真实发送路径。 */
	private async sendNow(): Promise<void> {
		if (this.busy) return;
		const dirty = this.isDirty();
		const draft = this.readDraft();
		if (dirty) {
			const error = this.validateDraft();
			if (error) {
				new Notice(error);
				return;
			}
		}
		const record = this.row.record;
		const subject = dirty ? draft.subject : record.subject;
		const attachmentPaths = dirty
			? parseAttachmentLinks(draft.attachments)
			: emailAttachments(record);
		const attachments = attachmentPaths
			.map((path) => path.split("/").pop() ?? path)
			.join("、");
		const confirmed = await confirm(this.app, {
			title: "发送开发邮件",
			confirmText: "立即发送",
			build: (el) => {
				el.createEl("p", { text: `收件人：${record.email}` });
				el.createEl("p", { text: `主题：${subject}` });
				if (attachments) el.createEl("p", { text: `附件：${attachments}` });
				if (dirty) {
					el.createEl("p", {
						text: `发送前会先保存弹窗里的修改（Subject / Body 保存为 v${record.versions.length + 1}）并重新验收。`,
					});
				}
				el.createEl("p", {
					cls: "eo-muted",
					text: "发送成功后会把邮件标记为已发送，更新客户「最近联系时间」，未开发的进度会提升为「2.初步开发」。",
				});
			},
		});
		if (!confirmed) return;
		this.setBusy(true);
		this.showProgress("正在发送邮件…", record.email);
		this.startElapsedTimer();
		try {
			if (dirty) {
				const accepted = await this.host.acceptEmail(this.row, draft, {
					skipConfirm: true,
				});
				if (!accepted) {
					this.stopElapsedTimer();
					this.setBusy(false);
					if (this.progressEl) this.progressEl.hidden = true;
					return;
				}
				const refreshed = this.host.getRow(this.row.key);
				if (refreshed) this.row = refreshed;
			}
			const outcome = await this.host.sendEmail(this.row);
			this.stopElapsedTimer();
			if (!outcome.ok) {
				this.showProgressError(outcome.reason ?? "未知错误", "发送失败");
				this.setBusy(false);
				new Notice(`发送失败：${outcome.reason ?? "未知错误"}`, 9000);
				return;
			}
			this.showProgress("已发送", "正在刷新…", 1);
			await this.afterAction();
		} catch (error) {
			this.stopElapsedTimer();
			const message = error instanceof Error ? error.message : String(error);
			this.showProgressError(message, "发送失败");
			this.setBusy(false);
			new Notice(message, 9000);
		}
	}

	/**
	 * 合并入口：
	 * - 修改意见有内容 → 先保存当前 Subject / Body（如有改动）作为新版本，再按意见修改；
	 * - 修改意见为空 → 重新生成（未保存的改动需要用户确认丢弃）。
	 */
	private async submit(): Promise<void> {
		if (this.busy) return;
		const comment = this.commentValue();
		const intent = emailEditIntent(comment);
		const error = this.validateDraft();
		if (error) {
			new Notice(error);
			return;
		}
		if (intent === "modify" && this.isDirty()) {
			await this.host.saveEmailDraft(this.row, this.readDraft());
			const updated = this.host.getRow(this.row.key);
			if (updated) this.row = updated;
			this.updateDirtyHint();
		}
		await this.regenerate(comment);
	}

	private async regenerate(comment: string): Promise<void> {		if (this.busy) return;
		const modify = emailEditIntent(comment) === "modify";
		const record = this.row.record;
		const version = currentEmailVersion(record);
		if (this.isDirty()) {
			const confirmed = await confirm(this.app, {
				title: "有未保存的修改",
				confirmText: modify ? "继续修改" : "继续生成",
				build: (container) => {
					container.createEl("p", {
						text: `弹窗里的 Subject / Body 还没有保存。${
							modify
								? "按意见修改只使用输出目录里已保存的内容"
								: "重新生成只使用输出目录里已保存的内容"
						}，未保存的修改会被丢弃。`,
					});
				},
			});
			if (!confirmed) return;
		}
		this.setBusy(true);
		this.showProgress(
			modify ? "正在按修改意见修改邮件…" : "正在重新生成邮件…",
			`依据输出目录里已保存的 v${version}`,
		);
		this.startElapsedTimer();
		try {
			const wrote = await this.host.regenerateEmail(
				this.row,
				comment,
				(event) => this.showProgress(event.step, event.detail, event.fraction),
			);
			this.stopElapsedTimer();
			if (!wrote) {
				this.setBusy(false);
				if (this.progressEl) this.progressEl.hidden = true;
				return;
			}
			this.showProgress("已生成新版本", "正在刷新列表…", 1);
			await this.afterAction();
		} catch (error) {
			this.stopElapsedTimer();
			const message = error instanceof Error ? error.message : String(error);
			this.showProgressError(
				message,
				modify ? "按意见修改失败" : "重新生成失败",
			);
			this.setBusy(false);
			new Notice(message, 9000);
		}
	}

	onClose(): void {
		this.closed = true;
		this.stopElapsedTimer();
		this.disposeSuggestions();
		this.contentEl.empty();
	}
}
