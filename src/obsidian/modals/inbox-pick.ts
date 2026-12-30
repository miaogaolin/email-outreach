/**
 * 「插入收件箱邮件」弹窗：顶部选联系人邮箱 + 「也包含我发给他的邮件」→ 邮件列表 → 预览（可改正文）→ 插入到光标。
 *
 * 选邮箱不换页：一个下拉框固定在顶上，换邮箱直接刷新下面的列表。
 * 收件箱只读（IMAP 查询在宿主里做，见 `main.ts`）。附件与 `cid:` 内嵌图只在点「插入到光标」时
 * 落盘，并且只写最终文本里引用了的那几个文件。
 */

import { App, Modal, Notice } from "obsidian";
import {
	formatInboxTime,
	renderInboxInsertBlock,
	type InboxFile,
	type InboxHeaderSummary,
	type ParsedInboxMessage,
} from "../../core/inbox-message";

export interface InboxPickEmailOption {
	name: string;
	email: string;
	/** 失效状态的中文说明（空串＝没有失效标记）。 */
	statusLabel: string;
}

export interface InboxPickMessage {
	/** 邮件所在的文件夹（INBOX 或已发送的原始名）。 */
	mailbox: string;
	/** 文件夹的可读名（INBOX 为空串，不显示角标）。 */
	mailboxLabel: string;
	uid: number;
	summary: InboxHeaderSummary;
}

export interface InboxPickAttempt {
	label: string;
	count: number;
	error?: string;
}

export interface InboxPickListResult {
	messages: InboxPickMessage[];
	warnings: string[];
	/** INBOX 里的邮件总数（拿不到为 null）。 */
	mailboxCount: number | null;
	/** 依次试过的查询（都没命中时看是哪一步空）。 */
	attempts: InboxPickAttempt[];
}

export interface InboxPickHost {
	/** 弹窗标题里的客户名。 */
	customerName: string;
	/** 当前笔记路径（记「上次选的邮箱」用的键）。 */
	customerPath: string;
	/** 客户地区时区；空串 → 北京时间。 */
	timezone: string;
	/** 只查最近几天的说明（空结果提示里用）。 */
	lookbackDays: number;
	contactEmails: InboxPickEmailOption[];
	/** 上次给这个客户选的邮箱；没有为 null。 */
	lastEmail: string | null;
	rememberEmail(email: string): void;
	/** 查某个地址的邮件（信头摘要；含 INBOX 与可选的已发送文件夹）。 */
	listMessages(
		address: string,
		includeRecipients: boolean,
		token: { canceled: boolean },
	): Promise<InboxPickListResult>;
	/** 按 mailbox + UID 取整封并解析（去签名 / 内嵌图 / 附件）。 */
	loadMessage(
		mailbox: string,
		uid: number,
		token: { canceled: boolean },
	): Promise<ParsedInboxMessage>;
	/** 写入一个附件 / 内嵌图，返回最终 vault 路径（重名时自动加序号）。 */
	saveFile(file: InboxFile): Promise<string>;
}

function wikiPathsInText(text: string): Set<string> {
	const out = new Set<string>();
	for (const match of (text ?? "").matchAll(
		/!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g,
	)) {
		const target = (match[1] ?? "").trim();
		if (target) out.add(target);
	}
	return out;
}

function replacePathInText(text: string, from: string, to: string): string {
	const escape = (value: string): string =>
		value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(
		`(!?\\[\\[)${escape(from)}(\\|[^\\]]*)?(\\]\\])`,
		"g",
	);
	return text.replace(pattern, `$1${to}$2$3`);
}

export class InboxPickModal extends Modal {
	private step: "list" | "preview" = "list";
	private selectedEmail = "";
	private includeRecipients = false;
	private messages: InboxPickMessage[] = [];
	private listWarnings: string[] = [];
	private listAttempts: InboxPickAttempt[] = [];
	private mailboxCount: number | null = null;
	private parsed: ParsedInboxMessage | null = null;
	private previewWarnings: string[] = [];
	private bodyText = "";
	private checkedAttachments = new Map<string, boolean>();
	private messageTimeText = "";
	private status = "";
	private error = "";
	private busy = false;
	private token: { canceled: boolean } = { canceled: false };

	constructor(
		app: App,
		private host: InboxPickHost,
		private onInsert: (text: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-inbox-pick");
		const options = this.host.contactEmails;
		const last = this.host.lastEmail?.trim().toLowerCase() ?? "";
		const hasLast = last !== "" && this.hasEmail(last);
		const first = options[0]?.email?.toLowerCase() ?? "";
		this.selectedEmail = hasLast ? last : first;
		this.render();
		if (this.selectedEmail) void this.loadList();
	}

	onClose(): void {
		this.token.canceled = true;
		this.contentEl.empty();
	}

	private hasEmail(email: string): boolean {
		const target = email.trim().toLowerCase();
		return this.host.contactEmails.some(
			(item) => item.email.toLowerCase() === target,
		);
	}

	private emailOptionLabel(option: InboxPickEmailOption): string {
		const name = option.name || "（无姓名）";
		const suffix = option.statusLabel ? `（${option.statusLabel}）` : "";
		return `${name} · ${option.email}${suffix}`;
	}

	private timeTextOf(dateMs: number): string {
		return dateMs > 0 ? formatInboxTime(dateMs, this.host.timezone) : "（时间未知）";
	}

	// ------------------------------------------------------------------ 渲染

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", {
			text: `${this.host.customerName} · 插入收件箱邮件`,
		});
		if (this.host.contactEmails.length === 0) {
			contentEl.createDiv({
				cls: "eo-inbox-pick-empty",
				text: "这个客户笔记里没有解析到联系人邮箱",
			});
			this.renderCloseOnly();
			return;
		}
		this.renderToolbar();
		if (this.step === "list") this.renderListBody();
		else this.renderPreviewBody();
	}

	/** 顶部固定的工具条：邮箱下拉 + 「也包含我发给他的邮件」。 */
	private renderToolbar(): void {
		const toolbar = this.contentEl.createDiv({ cls: "eo-inbox-pick-toolbar" });
		const select = toolbar.createEl("select", {
			cls: "eo-inbox-pick-select dropdown",
		});
		select.disabled = this.busy;
		for (const option of this.host.contactEmails) {
			const item = select.createEl("option", {
				text: this.emailOptionLabel(option),
			});
			item.value = option.email.toLowerCase();
			if (option.email.toLowerCase() === this.selectedEmail) {
				item.selected = true;
			}
		}
		select.addEventListener("change", () => {
			const next = select.value;
			if (next === this.selectedEmail) return;
			this.selectedEmail = next;
			this.host.rememberEmail(next);
			this.step = "list";
			void this.loadList();
		});

		const toggle = toolbar.createEl("label", { cls: "eo-inbox-pick-toggle" });
		const checkbox = toggle.createEl("input", { type: "checkbox" });
		checkbox.checked = this.includeRecipients;
		checkbox.disabled = this.busy;
		checkbox.addEventListener("change", () => {
			this.includeRecipients = checkbox.checked;
			this.step = "list";
			void this.loadList();
		});
		toggle.createSpan({ text: "也包含我发给他的邮件" });
	}

	private renderStatus(parent: HTMLElement): void {
		if (this.status) {
			parent.createDiv({ cls: "eo-inbox-pick-status", text: this.status });
		}
	}

	private renderError(parent: HTMLElement): void {
		if (this.error) {
			parent.createDiv({ cls: "eo-inbox-pick-error", text: this.error });
		}
	}

	private renderListBody(): void {
		const { contentEl } = this;
		this.renderStatus(contentEl);
		this.renderError(contentEl);
		for (const warning of this.listWarnings) {
			contentEl.createDiv({ cls: "eo-inbox-pick-warning", text: warning });
		}

		if (!this.busy && !this.error && this.messages.length === 0) {
			const empty = contentEl.createDiv({ cls: "eo-inbox-pick-empty" });
			const days = this.host.lookbackDays;
			empty.createDiv({
				text:
					this.mailboxCount === null
						? `这个地址在 INBOX 最近 ${days} 天里没有查到邮件`
						: `这个地址在 INBOX 最近 ${days} 天里没有查到邮件（INBOX 共 ${this.mailboxCount} 封）`,
			});
			if (this.listAttempts.length > 0) {
				empty.createDiv({
					cls: "eo-inbox-pick-empty-detail",
					text: `已试：${this.listAttempts
						.map(
							(item) =>
								`${item.label} → ${item.error ? `失败（${item.error}）` : `${item.count} 封`}`,
						)
						.join("；")}`,
				});
			}
			empty.createDiv({
				cls: "eo-inbox-pick-empty-detail",
				text: `提示：只查最近 ${days} 天；勾上「也包含我发给他的邮件」会一并查「已发送」；更早的、已归档或在其它文件夹（比如垃圾邮件）里的邮件查不到。`,
			});
		}

		if (this.messages.length > 0) {
			const listEl = contentEl.createDiv({ cls: "eo-inbox-pick-list" });
			for (const message of this.messages) {
				const row = listEl.createEl("button", { cls: "eo-inbox-pick-mail" });
				row.disabled = this.busy;
				row.createDiv({
					cls: "eo-inbox-pick-mail-subject",
					text: message.summary.subject || "（无主题）",
				});
				const meta = row.createDiv({ cls: "eo-inbox-pick-mail-meta" });
				meta.createSpan({ text: this.timeTextOf(message.summary.dateMs) });
				const who = message.summary.fromName || message.summary.fromEmail;
				if (who) meta.createSpan({ text: `· ${who}` });
				if (message.mailboxLabel) {
					meta.createSpan({
						cls: "eo-inbox-pick-chip",
						text: message.mailboxLabel,
					});
				}
				row.addEventListener("click", () =>
					void this.loadPreview(message.mailbox, message.uid),
				);
			}
		}

		const actions = contentEl.createDiv({ cls: "eo-modal-buttons" });
		actions
			.createEl("button", { text: "关闭" })
			.addEventListener("click", () => this.close());
	}

	private renderCloseOnly(): void {
		const actions = this.contentEl.createDiv({ cls: "eo-modal-buttons" });
		actions
			.createEl("button", { text: "关闭" })
			.addEventListener("click", () => this.close());
	}

	private renderPreviewBody(): void {
		const { contentEl } = this;
		const parsed = this.parsed;
		if (!parsed) return;
		const meta = contentEl.createDiv({ cls: "eo-inbox-pick-meta" });
		meta.createDiv({ text: `主题：${parsed.subject || "（无主题）"}` });
		meta.createDiv({
			text: `发件人：${
				parsed.fromName
					? `${parsed.fromName} <${parsed.fromEmail}>`
					: parsed.fromEmail || "（未知）"
			}`,
		});
		meta.createDiv({ text: `时间：${this.messageTimeText}` });

		const notes: string[] = [];
		if (parsed.removedSignature) notes.push("已去掉签名");
		if (parsed.removedQuote) notes.push("已去掉引用历史");
		if (parsed.embeddedPaths.length > 0) {
			notes.push(
				`正文里 ${parsed.embeddedPaths.length} 张内嵌图已写成双链（会随正文一起落盘）`,
			);
		}
		if (notes.length > 0) {
			contentEl.createDiv({
				cls: "eo-inbox-pick-hint",
				text: `${notes.join("；")}。正文可以继续手动改。`,
			});
		}

		const bodyWrap = contentEl.createDiv({ cls: "eo-form-field" });
		bodyWrap.createEl("label", { text: "正文" });
		const textarea = bodyWrap.createEl("textarea", {
			cls: "eo-inbox-pick-body",
		});
		textarea.rows = 12;
		textarea.value = this.bodyText;
		textarea.addEventListener("input", () => {
			this.bodyText = textarea.value;
		});

		if (parsed.attachmentPaths.length > 0) {
			const filesWrap = contentEl.createDiv({ cls: "eo-form-field" });
			filesWrap.createEl("label", {
				text: "附件（勾选的会写入 attachments/ 并在上面写成双链）",
			});
			for (const path of parsed.attachmentPaths) {
				const row = filesWrap.createDiv({ cls: "eo-inbox-pick-attachment" });
				const box = row.createEl("input", { type: "checkbox" });
				box.checked = this.checkedAttachments.get(path) !== false;
				box.addEventListener("change", () => {
					this.checkedAttachments.set(path, box.checked);
				});
				row.createSpan({ text: ` ${path.split("/").pop() ?? path}` });
			}
		}

		for (const warning of this.previewWarnings) {
			contentEl.createDiv({ cls: "eo-inbox-pick-warning", text: warning });
		}
		this.renderStatus(contentEl);
		this.renderError(contentEl);

		const actions = contentEl.createDiv({ cls: "eo-modal-buttons" });
		const insert = actions.createEl("button", {
			cls: "mod-cta",
			text: "插入到光标",
		});
		insert.disabled = this.busy;
		insert.addEventListener("click", () => void this.insert());
		const back = actions.createEl("button", { text: "返回列表" });
		back.disabled = this.busy;
		back.addEventListener("click", () => {
			this.step = "list";
			this.error = "";
			this.status = "";
			this.render();
		});
		const close = actions.createEl("button", { text: "取消" });
		close.disabled = this.busy;
		close.addEventListener("click", () => this.close());
	}

	// ------------------------------------------------------------------ 动作

	private async loadList(): Promise<void> {
		const token = this.token;
		this.step = "list";
		this.busy = true;
		this.status = `正在读取 ${this.selectedEmail} 的邮件…`;
		this.error = "";
		this.messages = [];
		this.listWarnings = [];
		this.listAttempts = [];
		this.mailboxCount = null;
		this.render();
		try {
			const result = await this.host.listMessages(
				this.selectedEmail,
				this.includeRecipients,
				token,
			);
			if (token.canceled) return;
			this.messages = [...result.messages].sort(
				(a, b) => b.summary.dateMs - a.summary.dateMs,
			);
			this.listWarnings = result.warnings;
			this.listAttempts = result.attempts;
			this.mailboxCount = result.mailboxCount;
		} catch (error) {
			if (token.canceled) return;
			this.error = error instanceof Error ? error.message : String(error);
		} finally {
			if (!token.canceled) {
				this.busy = false;
				this.status = "";
				this.render();
			}
		}
	}

	private async loadPreview(mailbox: string, uid: number): Promise<void> {
		const token = this.token;
		this.busy = true;
		this.error = "";
		this.status = "正在读取整封邮件…";
		this.render();
		try {
			const parsed = await this.host.loadMessage(mailbox, uid, token);
			if (token.canceled) return;
			this.parsed = parsed;
			this.bodyText = parsed.body;
			this.previewWarnings = [...this.listWarnings, ...parsed.warnings];
			this.messageTimeText = this.timeTextOf(parsed.dateMs);
			this.checkedAttachments = new Map(
				parsed.attachmentPaths.map((path) => [path, true]),
			);
			this.step = "preview";
		} catch (error) {
			if (token.canceled) return;
			this.error = error instanceof Error ? error.message : String(error);
		} finally {
			if (!token.canceled) {
				this.busy = false;
				this.status = "";
				this.render();
			}
		}
	}

	private async insert(): Promise<void> {
		const parsed = this.parsed;
		if (!parsed || this.busy) return;
		this.busy = true;
		this.error = "";
		this.status = "正在写入附件…";
		this.render();
		try {
			const attachmentPaths = parsed.attachmentPaths.filter(
				(path) => this.checkedAttachments.get(path) !== false,
			);
			let text = renderInboxInsertBlock({
				subject: parsed.subject,
				fromName: parsed.fromName,
				fromEmail: parsed.fromEmail,
				timeText: this.messageTimeText,
				body: this.bodyText,
				attachmentPaths,
			});
			// 只落盘最终文本里真的引用到的文件（正文里嵌出的内嵌图 + 勾选的附件）。
			const referenced = wikiPathsInText(text);
			const filesByPath = new Map(
				parsed.files.map((file) => [file.path, file] as const),
			);
			for (const path of referenced) {
				const file = filesByPath.get(path);
				if (!file) continue;
				const actual = await this.host.saveFile(file);
				if (actual !== path) text = replacePathInText(text, path, actual);
			}
			this.onInsert(text);
			new Notice(`已把邮件「${parsed.subject || "（无主题）"}」插入到光标`);
			this.close();
		} catch (error) {
			this.error = `插入失败：${error instanceof Error ? error.message : String(error)}`;
			this.busy = false;
			this.status = "";
			this.render();
			new Notice(this.error, 9000);
		}
	}
}
