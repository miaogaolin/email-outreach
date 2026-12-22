import { App, Modal } from "obsidian";
import { channelDisplayLabel } from "../../core/channel-labels";
import {
	validateContactDraft,
	type ContactDraft,
	type ContactDraftValue,
} from "../../core/contact-editor";

export interface ContactFormOptions {
	/** 弹窗标题：「新联系人」或「编辑联系人」。 */
	title: string;
	draft: ContactDraft;
	/** 岗位下拉选项（历史岗位 + 当前笔记里已有的岗位）。 */
	roleOptions: string[];
	/** 渠道标签下拉选项（固定渠道 + 笔记里已用过的标签）。 */
	tagOptions: string[];
	/** 返回 null 表示成功，返回字符串表示错误信息（弹窗保持打开）。 */
	onSubmit: (draft: ContactDraft) => Promise<string | null>;
}

let datalistSeq = 0;

function parseLines(value: string): string[] {
	return value
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

/** 联系人新增 / 编辑表单。 */
export class ContactFormModal extends Modal {
	private draft: ContactDraft;
	private errorEl!: HTMLElement;
	private phoneRowsEl!: HTMLElement;
	private linkRowsEl!: HTMLElement;
	private placeholders: Record<"phones" | "links", string> = {
		phones: "+56 9 1234 5678",
		links: "https://linkedin.com/in/…",
	};

	constructor(
		app: App,
		private options: ContactFormOptions,
	) {
		super(app);
		this.draft = {
			name: options.draft.name,
			role: options.draft.role,
			note: options.draft.note,
			emails: options.draft.emails.slice(),
			phones: options.draft.phones.map((row) => ({ ...row })),
			links: options.draft.links.map((row) => ({ ...row })),
			extraChannels: options.draft.extraChannels.map((row) => ({ ...row })),
		};
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-contact-form");
		contentEl.createEl("h2", { text: this.options.title });

		const nameInput = this.textField(
			contentEl,
			"姓名",
			this.draft.name,
			"必填，例如 Don Swope",
		);
		const roleInput = this.roleField(contentEl);
		const noteInput = this.textField(
			contentEl,
			"备注",
			this.draft.note,
			"显示在 姓名(职位) 后面，可空",
		);
		const emailArea = this.areaField(
			contentEl,
			"邮箱",
			this.draft.emails.join("\n"),
			"每行一个邮箱",
		);

		this.phoneRowsEl = this.valueSection(contentEl, "电话", "phones", "+56 9 1234 5678");
		this.linkRowsEl = this.valueSection(contentEl, "链接", "links", "https://linkedin.com/in/…");

		this.errorEl = contentEl.createDiv({ cls: "eo-warning-box eo-hidden" });

		const buttons = contentEl.createDiv({ cls: "eo-modal-buttons" });
		buttons
			.createEl("button", { text: "取消" })
			.addEventListener("click", () => this.close());
		const save = buttons.createEl("button", { cls: "mod-cta", text: "保存" });
		save.addEventListener("click", () => {
			void this.submit({
				name: nameInput.value,
				role: roleInput.value.trim() || null,
				note: noteInput.value.trim(),
				emails: parseLines(emailArea.value),
				phones: this.collectRows("phones"),
				links: this.collectRows("links"),
				extraChannels: this.draft.extraChannels,
			});
		});
		nameInput.focus();
	}

	private textField(
		container: HTMLElement,
		label: string,
		value: string,
		placeholder: string,
	): HTMLInputElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: label });
		const input = wrap.createEl("input", { cls: "eo-form-input", type: "text" });
		input.value = value;
		input.placeholder = placeholder;
		return input;
	}

	private areaField(
		container: HTMLElement,
		label: string,
		value: string,
		placeholder: string,
	): HTMLTextAreaElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: label });
		const area = wrap.createEl("textarea", { cls: "eo-form-input" });
		area.value = value;
		area.placeholder = placeholder;
		area.rows = 2;
		return area;
	}

	/** 岗位：可从历史选项里选，也可以直接输入新的。 */
	private roleField(container: HTMLElement): HTMLInputElement {
		const input = this.textField(
			container,
			"岗位",
			this.draft.role ?? "",
			"可空（留空会写成空小括号），可下拉选或直接输入新的",
		);
		const listId = `eo-role-options-${++datalistSeq}`;
		input.setAttribute("list", listId);
		const datalist = container.createEl("datalist");
		datalist.id = listId;
		for (const role of this.options.roleOptions) {
			datalist.createEl("option", { attr: { value: role } });
		}
		return input;
	}

	/** 电话 / 链接：每行一个输入框 + 渠道标签下拉框（可不选）。 */
	private valueSection(
		container: HTMLElement,
		label: string,
		kind: "phones" | "links",
		placeholder: string,
	): HTMLElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: label });
		const rows = wrap.createDiv({ cls: "eo-contact-rows" });
		this.placeholders[kind] = placeholder;
		const add = wrap.createEl("button", {
			cls: "eo-contact-add",
			type: "button",
			text: `+ 添加${label}`,
		});
		add.addEventListener("click", () => {
			this.draft[kind].push({ value: "", tag: "" });
			this.renderRows(kind, rows);
		});
		this.renderRows(kind, rows);
		return rows;
	}

	private renderRows(kind: "phones" | "links", rowsEl?: HTMLElement): void {
		const container =
			rowsEl ?? (kind === "phones" ? this.phoneRowsEl : this.linkRowsEl);
		if (!container) return;
		container.empty();
		this.draft[kind].forEach((row, index) => {
			const line = container.createDiv({ cls: "eo-contact-row" });
			const input = line.createEl("input", { cls: "eo-form-input", type: "text" });
			input.value = row.value;
			input.placeholder = this.placeholders[kind];
			input.addEventListener("input", () => {
				this.draft[kind][index]!.value = input.value;
			});
			const select = line.createEl("select", { cls: "eo-tag-select" });
			select.createEl("option", { text: "无", attr: { value: "" } });
			for (const tag of this.options.tagOptions) {
				select.createEl("option", {
					text: channelDisplayLabel(tag),
					attr: { value: tag },
				});
			}
			if (row.tag && !this.options.tagOptions.includes(row.tag)) {
				select.createEl("option", {
					text: channelDisplayLabel(row.tag),
					attr: { value: row.tag },
				});
			}
			select.value = row.tag;
			select.addEventListener("change", () => {
				this.draft[kind][index]!.tag = select.value;
			});
			const remove = line.createEl("button", {
				cls: "eo-contact-remove",
				type: "button",
				text: "×",
			});
			remove.addEventListener("click", () => {
				this.draft[kind].splice(index, 1);
				this.renderRows(kind);
			});
		});
	}

	private collectRows(kind: "phones" | "links"): ContactDraftValue[] {
		return this.draft[kind]
			.map((row) => ({ value: row.value.trim(), tag: row.tag.trim() }))
			.filter((row) => row.value !== "");
	}

	private async submit(draft: ContactDraft): Promise<void> {
		const errors = validateContactDraft(draft);
		if (errors.length > 0) {
			this.showErrors(errors);
			return;
		}
		const error = await this.options.onSubmit(draft);
		if (error) {
			this.showErrors([error]);
			return;
		}
		this.close();
	}

	private showErrors(errors: string[]): void {
		this.errorEl.empty();
		this.errorEl.removeClass("eo-hidden");
		for (const message of errors) this.errorEl.createDiv({ text: message });
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
