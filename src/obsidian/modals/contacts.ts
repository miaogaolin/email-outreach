import { App, Modal, Notice } from "obsidian";
import {
	appendContactToContent,
	contactDraftFromContact,
	contactRoleOptions,
	contactTagOptions,
	deleteContactFromContent,
	draftHasEffectiveContact,
	emailMarkOf,
	statusMarkOf,
	emptyContactDraft,
	replaceContactInContent,
} from "../../core/contact-editor";
import { channelDisplayLabel } from "../../core/channel-labels";
import {
	EFFECTIVE_CONTACT_STATUS,
	isInvalidStatus,
	statusOfTag,
	summarizeInvalidStatuses,
} from "../../core/contact-status";
import {
	isDepartedContact,
	parseContacts,
} from "../../core/contact-parser";
import type {
	Contact,
	ContactParseResult,
	CustomerRecord,
} from "../../core/types";
import { appendClickableText } from "../link-text";
import { confirm } from "./confirm";
import { ContactFormModal } from "./contact-form";

export interface ContactManageHost {
	/** 读取客户笔记当前内容。 */
	readCustomerContent(path: string): Promise<string>;
	/** 写回客户笔记内容，并刷新工作台与邮件列表。 */
	writeCustomerContent(path: string, content: string): Promise<void>;
	/** 岗位历史选项。 */
	roleHistory(): string[];
	/** 记住这次填写的岗位，供下次下拉选择。 */
	rememberRole(role: string | null): void;
	/** 保存的联系人里有任意联系方式被标了 `#联系状态/有效沟通`：把客户进度改成 3.有效沟通。 */
	onEffectiveContact(): Promise<void>;
	/** 打开「联网查找联系人」弹窗；写完回调里刷新本弹窗。 */
	startContactSearch: (onWritten: () => void) => void;
}

/** 当前客户笔记的联系人管理：查看、新增、编辑、删除。 */
export class ContactModal extends Modal {
	private content = "";
	private parsed: ContactParseResult = {
		headingFound: false,
		headingLine: null,
		contacts: [],
		warnings: [],
	};
	private bodyEl!: HTMLElement;

	constructor(
		app: App,
		private record: CustomerRecord,
		private host: ContactManageHost,
		private onOpenNote: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-contact-modal");
		contentEl.createEl("h2", { text: `${this.record.name} · 联系人` });
		this.bodyEl = contentEl.createDiv({ cls: "eo-contact-body" });
		void this.reload();
	}

	private async reload(): Promise<void> {
		try {
			this.content = await this.host.readCustomerContent(this.record.path);
		} catch (error) {
			new Notice(
				`读取客户笔记失败：${error instanceof Error ? error.message : String(error)}`,
			);
			return;
		}
		this.parsed = parseContacts(this.content);
		this.render();
	}

	private render(): void {
		this.bodyEl.empty();
		const departedCount = this.parsed.contacts.filter(isDepartedContact).length;
		const activeContacts = this.parsed.contacts.filter(
			(contact) => !isDepartedContact(contact),
		);
		const withEmail = activeContacts.filter(
			(contact) => contact.emails.length > 0,
		).length;
		const invalidMarks = this.parsed.contacts.flatMap((contact) =>
			(contact.statuses ?? []).filter((mark) => isInvalidStatus(mark.status)),
		);
		this.bodyEl.createEl("p", {
			cls: "eo-muted",
			text: this.parsed.headingFound
				? `解析自第 ${this.parsed.headingLine} 行的联系人区段，共 ${activeContacts.length} 个联系人${
						departedCount > 0
							? `（另有 ${departedCount} 个备注含「离职」，不计入也不联系）`
							: ""
					}，其中 ${withEmail} 个有邮箱${
						invalidMarks.length > 0
							? `；已标记失效的联系方式 ${invalidMarks.length} 个（${summarizeInvalidStatuses(invalidMarks)}）`
							: ""
					}。`
				: "没有找到联系人区段，点「新增联系人」会自动创建 ## Contact 区段。",
		});

		const list = this.bodyEl.createDiv({ cls: "eo-contact-list" });
		if (this.parsed.contacts.length === 0) {
			list.createDiv({ cls: "eo-empty", text: "还没有联系人。" });
		}
		for (const contact of this.parsed.contacts) {
			this.renderCard(list, contact);
		}

		if (this.parsed.warnings.length > 0) {
			const warnings = this.bodyEl.createDiv({ cls: "eo-warning-box" });
			warnings.createEl("h4", { text: "解析提示" });
			for (const warning of this.parsed.warnings) {
				warnings.createDiv({
					text: `第 ${warning.line} 行：${warning.message}（${warning.text}）`,
				});
			}
		}

		const buttons = this.bodyEl.createDiv({ cls: "eo-modal-buttons" });
		buttons
			.createEl("button", { text: "+ 新增联系人" })
			.addEventListener("click", () => this.openForm(null));
		buttons
			.createEl("button", { text: "联网查找联系人" })
			.addEventListener("click", () =>
				this.host.startContactSearch(() => void this.reload()),
			);
		buttons
			.createEl("button", { text: "打开客户文件" })
			.addEventListener("click", () => {
				this.close();
				this.onOpenNote();
			});
		buttons
			.createEl("button", { cls: "mod-cta", text: "关闭" })
			.addEventListener("click", () => this.close());
	}

	private renderCard(container: HTMLElement, contact: Contact): void {
		const card = container.createDiv({ cls: "eo-contact-card" });
		const head = card.createDiv({ cls: "eo-contact-head" });
		head.createSpan({ cls: "eo-contact-id", text: contact.id });
		const nameEl = head.createSpan({
			cls: "eo-contact-name",
			text: contact.name || contact.raw,
		});
		nameEl.title = contact.raw;
		if (isDepartedContact(contact)) {
			head.createSpan({
				cls: "eo-badge eo-badge-warn",
				text: "已离职",
			});
		} else if (contact.emails.length === 0) {
			head.createSpan({ cls: "eo-badge eo-badge-warn", text: "无邮箱" });
		}
		const actions = head.createSpan({ cls: "eo-contact-actions" });
		actions
			.createEl("button", { text: "编辑" })
			.addEventListener("click", () => this.openForm(contact));
		actions
			.createEl("button", { cls: "mod-warning", text: "删除" })
			.addEventListener("click", () => void this.remove(contact));

		if (contact.role) {
			card.createDiv({ cls: "eo-contact-role", text: `职位：${contact.role}` });
		}
		for (const email of contact.emails) {
			this.statusLine(card, `邮箱：${email}`, emailMarkOf(contact, email));
		}
		for (const phone of contact.phones) {
			this.statusLine(
				card,
				`电话：${phone}`,
				statusMarkOf(contact, "phone", phone),
			);
		}
		for (const link of contact.links) {
			this.statusLine(
				card,
				`链接：${link}`,
				statusMarkOf(contact, "link", link),
				true,
			);
		}
		for (const channel of contact.channels) {
			this.statusLine(
				card,
				`渠道：${channelDisplayLabel(channel.tag)}${channel.content ? ` ${channel.content}` : ""}`,
				channel.statusTag ?? "",
				/^https?:\/\//i.test(channel.content.trim()),
			);
		}
		for (const note of contact.notes) {
			card.createDiv({ cls: "eo-contact-line eo-muted", text: `备注：${note}` });
		}
	}

	/** 一行联系方式 + 状态徽标（有效沟通 / 失效 / 失效·不存在）。 */
	private statusLine(
		card: HTMLElement,
		label: string,
		mark: string,
		clickable = false,
	): void {
		const line = card.createDiv({ cls: "eo-contact-line" });
		if (clickable) appendClickableText(line, label);
		else line.createSpan({ text: label });
		if (!mark) return;
		const status = statusOfTag(mark);
		const invalid = status ? isInvalidStatus(status) : false;
		line.createSpan({
			cls: invalid ? "eo-badge eo-badge-warn" : "eo-badge",
			text: invalid
				? status === "失效"
					? "失效"
					: `失效·${status}`
				: EFFECTIVE_CONTACT_STATUS,
		});
	}

	private openForm(contact: Contact | null): void {
		const currentRoles = this.parsed.contacts
			.map((item) => item.role ?? "")
			.filter((role) => role !== "");
		const usedTags = this.parsed.contacts.flatMap((item) =>
			item.channels.map((channel) => channel.tag),
		);
		new ContactFormModal(this.app, {
			title: contact ? `编辑联系人 · ${contact.name}` : `新增联系人 · ${this.record.name}`,
			draft: contact ? contactDraftFromContact(contact) : emptyContactDraft(),
			roleOptions: contactRoleOptions(this.host.roleHistory(), currentRoles),
			tagOptions: contactTagOptions(usedTags),
			onSubmit: async (draft) => {
				const latest = await this.host.readCustomerContent(this.record.path);
				const result = contact
					? replaceContactInContent(
							latest,
							{ line: contact.line, raw: contact.raw },
							draft,
						)
					: appendContactToContent(latest, draft);
				if (!result.ok) return result.error ?? "保存失败";
				await this.host.writeCustomerContent(this.record.path, result.content);
				this.host.rememberRole(draft.role);
				if (draftHasEffectiveContact(draft)) {
					await this.host.onEffectiveContact();
				}
				await this.reload();
				new Notice(contact ? "联系人已更新" : "联系人已新增");
				return null;
			},
		}).open();
	}

	private async remove(contact: Contact): Promise<void> {
		const ok = await confirm(this.app, {
			title: "删除联系人",
			confirmText: "删除",
			danger: true,
			build: (container) => {
				container.createEl("p", { text: `将从「${this.record.name}」删除联系人：` });
				container.createEl("p", { text: contact.raw });
				container.createEl("p", {
					cls: "eo-muted",
					text: "已生成的邮件和「发送提醒」不会改动；此后这些邮件可能匹配不到该联系人，后面的联系人编号会顺延。",
				});
			},
		});
		if (!ok) return;
		const latest = await this.host.readCustomerContent(this.record.path);
		const result = deleteContactFromContent(latest, {
			line: contact.line,
			raw: contact.raw,
		});
		if (!result.ok) {
			new Notice(result.error ?? "删除失败");
			return;
		}
		await this.host.writeCustomerContent(this.record.path, result.content);
		await this.reload();
		new Notice("联系人已删除");
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
