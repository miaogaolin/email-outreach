import { App, Modal, setTooltip } from "obsidian";
import { channelDisplayLabel, channelKey } from "../../core/channel-labels";
import { CONTACT_NAME_OPTIONS } from "../../core/contact-name";
import { buildCombo } from "../combo-input";
import {
	detectLinkPlatformTag,
	phoneChannelTagOptions,
	phoneWhatsAppLink,
	validateContactDraft,
	type ContactChannelDraft,
	type ContactDraft,
	type ContactDraftValue,
	type ContactEmailDraft,
} from "../../core/contact-editor";
import {
	CONTACT_STATUS_OPTIONS,
	EFFECTIVE_CONTACT_STATUS,
	statusOfTag,
	tagOfStatus,
} from "../../core/contact-status";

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

/** 联系人新增 / 编辑表单。 */
export class ContactFormModal extends Modal {
	private draft: ContactDraft;
	private errorEl!: HTMLElement;
	private emailRowsEl!: HTMLElement;
	private phoneRowsEl!: HTMLElement;
	private linkRowsEl!: HTMLElement;
	private extraRowsEl!: HTMLElement;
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
			emails: options.draft.emails.map((row) => ({ ...row })),
			phones: options.draft.phones.map((row) => ({
				...row,
				tags: [...(row.tags ?? [])],
			})),
			links: options.draft.links.map((row) => ({
				...row,
				tags: [...(row.tags ?? [])],
			})),
			extraChannels: options.draft.extraChannels.map((row) => ({ ...row })),
		};
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-contact-form");
		contentEl.createEl("h2", { text: this.options.title });

		const nameInput = this.nameField(contentEl);
		const roleInput = this.roleField(contentEl);
		const noteInput = this.textField(
			contentEl,
			"备注",
			this.draft.note,
			"显示在 姓名(职位) 后面，可空；含「离职」会视为已离职，不计数也不联系",
		);
		this.emailRowsEl = this.emailSection(contentEl);
		this.phoneRowsEl = this.valueSection(contentEl, "电话", "phones", "+56 9 1234 5678");
		this.linkRowsEl = this.valueSection(contentEl, "链接", "links", "https://linkedin.com/in/…");
		this.extraRowsEl = this.extraSection(contentEl);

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
				emails: this.collectEmails(),
				phones: this.collectRows("phones"),
				links: this.collectRows("links"),
				extraChannels: this.collectExtraChannels(),
			});
		});
		nameInput.focus();
	}

	/**
	 * 姓名：必填，但下拉里先把「无姓名」「官网公共」两个常用选项放在最前面，
	 * 也可以直接打字写真实姓名（或选新的写法）。
	 */
	private nameField(container: HTMLElement): HTMLInputElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: "姓名" });
		const name = this.draft.name.trim();
		const combo = buildCombo(wrap, {
			suggestions: CONTACT_NAME_OPTIONS,
			values: name ? [name] : [],
			placeholder: "必填，例如 Don Swope；不知道就选「无姓名」或「官网公共」",
			onChange: () => {},
		});
		wrap.createDiv({
			cls: "eo-muted",
			text:
				"不知道对方姓名选「无姓名」；info@ / sales@ 这类公司公共邮箱选「官网公共」。" +
				"这两种情况 AI 会用对方公司/团队名称称呼，不会编造姓名。",
		});
		return combo.input;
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

	/** 岗位：下拉框与输入框合并成一个控件，可下拉选历史岗位，也可直接输入新的。 */
	private roleField(container: HTMLElement): HTMLInputElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: "岗位" });
		const role = this.draft.role ?? "";
		const combo = buildCombo(wrap, {
			suggestions: this.options.roleOptions,
			values: role ? [role] : [],
			placeholder: "可空（留空会写成空小括号），可下拉选或直接输入新的",
			onChange: () => {},
		});
		return combo.input;
	}

	/** 邮箱：每行一个输入框 + 失效状态下拉（无标记 / 失效 / 不存在 / 已满 / 拒收）+ 有效沟通复选框。 */
	private emailSection(container: HTMLElement): HTMLElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: "邮箱" });
		wrap.createDiv({
			cls: "eo-muted",
			text: "勾选「有效沟通」保存后会把客户进度改为 3.有效沟通；下拉选择失效类状态（失效 / 不存在 / 已满 / 拒收）后该邮箱不会再生成、验收或发送。",
		});
		const rows = wrap.createDiv({ cls: "eo-contact-rows" });
		const add = wrap.createEl("button", {
			cls: "eo-contact-add",
			type: "button",
			text: "+ 添加邮箱",
		});
		add.addEventListener("click", () => {
			this.draft.emails.push({ value: "", mark: "" });
			this.renderEmailRows(rows);
		});
		this.renderEmailRows(rows);
		return rows;
	}

	/**
	 * 邮箱失效状态下拉：无标记 / 失效 / 不存在 / 已满 / 拒收（不含有效沟通，
	 * 那是单独的复选框）。
	 */
	private statusSelect(
		line: HTMLElement,
		value: string,
		onChange: (value: string) => void,
	): HTMLSelectElement {
		const options = CONTACT_STATUS_OPTIONS.filter(
			(option) => statusOfTag(option.tag) !== EFFECTIVE_CONTACT_STATUS,
		);
		const select = line.createEl("select", { cls: "eo-tag-select" });
		for (const option of options) {
			select.createEl("option", {
				text: option.label,
				attr: { value: option.tag },
			});
		}
		const isEffective = statusOfTag(value) === EFFECTIVE_CONTACT_STATUS;
		if (
			value &&
			!isEffective &&
			!options.some((option) => option.tag === value)
		) {
			select.createEl("option", { text: value, attr: { value } });
		}
		select.value = isEffective ? "" : value;
		select.addEventListener("change", () => onChange(select.value));
		return select;
	}

	/**
	 * 电话 / 链接 / 其它渠道只有「有效沟通」一个可选项（失效类状态只跟邮箱走），
	 * 所以用复选框代替下拉框：勾选 = 标有效沟通，取消 = 无标记。
	 */
	private statusToggle(
		line: HTMLElement,
		value: string,
		onChange: (value: string) => void,
	): HTMLInputElement {
		const effectiveTag = tagOfStatus(EFFECTIVE_CONTACT_STATUS);
		const label = line.createEl("label", { cls: "eo-link-platform-toggle" });
		const checkbox = label.createEl("input", { type: "checkbox" });
		label.createSpan({ text: "有效沟通" });
		setTooltip(
			label,
			"勾选表示这个联系方式可以联系（有效沟通），保存后客户进度会改为 3.有效沟通；取消勾选表示未确认可以联系。",
		);
		checkbox.checked = statusOfTag(value) === EFFECTIVE_CONTACT_STATUS;
		checkbox.addEventListener("change", () => {
			onChange(checkbox.checked ? effectiveTag : "");
		});
		return checkbox;
	}

	private renderEmailRows(rowsEl: HTMLElement): void {
		rowsEl.empty();
		this.draft.emails.forEach((row: ContactEmailDraft, index: number) => {
			const line = rowsEl.createDiv({ cls: "eo-contact-row" });
			const main = line.createDiv({ cls: "eo-contact-row-main" });
			const input = main.createEl("input", { cls: "eo-form-input", type: "text" });
			input.value = row.value;
			input.placeholder = "buyer@example.com";
			input.addEventListener("input", () => {
				this.draft.emails[index]!.value = input.value;
			});
			const meta = line.createDiv({ cls: "eo-contact-row-meta" });
			let effectiveCheckbox!: HTMLInputElement;
			const invalidSelect = this.statusSelect(meta, row.mark, (value) => {
				this.draft.emails[index]!.mark = value;
				if (value !== "") effectiveCheckbox.checked = false;
			});
			effectiveCheckbox = this.statusToggle(meta, row.mark, (value) => {
				this.draft.emails[index]!.mark = value;
				if (value !== "") invalidSelect.value = "";
			});
			const remove = main.createEl("button", {
				cls: "eo-contact-remove",
				type: "button",
				text: "×",
			});
			remove.addEventListener("click", () => {
				this.draft.emails.splice(index, 1);
				this.renderEmailRows(rowsEl);
			});
		});
	}

	private collectEmails(): ContactEmailDraft[] {
		return this.draft.emails
			.map((row) => ({ value: row.value.trim(), mark: row.mark.trim() }))
			.filter((row) => row.value !== "");
	}

	/** 电话 / 链接：每行一个输入框 + 渠道标签（电话可多选）+ 有效沟通复选框。 */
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
			this.draft[kind].push({ value: "", tags: [], mark: "" });
			this.renderRows(kind, rows);
		});
		this.renderRows(kind, rows);
		return rows;
	}

	/** 其它渠道：把归不到电话/链接的 `#Contact/...` 行也列出来，可改内容与有效沟通标记。 */
	private extraSection(container: HTMLElement): HTMLElement {
		const wrap = container.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: "其它渠道" });
		wrap.createDiv({
			cls: "eo-muted",
			text: "微信/Telegram 等渠道行；渠道标签原样保留，只改内容与状态。",
		});
		const rows = wrap.createDiv({ cls: "eo-contact-rows" });
		this.renderExtraRows(rows);
		return rows;
	}

	private renderExtraRows(rowsEl: HTMLElement): void {
		rowsEl.empty();
		this.draft.extraChannels.forEach(
			(row: ContactChannelDraft, index: number) => {
				const line = rowsEl.createDiv({ cls: "eo-contact-row" });
				const main = line.createDiv({ cls: "eo-contact-row-main" });
				const input = main.createEl("input", {
					cls: "eo-form-input",
					type: "text",
				});
				input.value = row.content;
				input.placeholder = "渠道内容（可空）";
				input.addEventListener("input", () => {
					this.draft.extraChannels[index]!.content = input.value;
				});
				const meta = line.createDiv({ cls: "eo-contact-row-meta" });
				meta.createSpan({
					cls: "eo-muted",
					text: channelDisplayLabel(row.tag),
				});
				this.statusToggle(meta, row.mark, (value) => {
					this.draft.extraChannels[index]!.mark = value;
				});
				const remove = main.createEl("button", {
					cls: "eo-contact-remove",
					type: "button",
					text: "×",
				});
				remove.addEventListener("click", () => {
					this.draft.extraChannels.splice(index, 1);
					this.renderExtraRows(rowsEl);
				});
			},
		);
	}

	private collectExtraChannels(): ContactChannelDraft[] {
		return this.draft.extraChannels
			.map((row) => ({
				tag: row.tag.trim(),
				content: row.content.trim(),
				mark: row.mark.trim(),
			}))
			.filter((row) => row.tag !== "");
	}

	private renderRows(kind: "phones" | "links", rowsEl?: HTMLElement): void {
		const container =
			rowsEl ?? (kind === "phones" ? this.phoneRowsEl : this.linkRowsEl);
		if (!container) return;
		container.empty();
		this.draft[kind].forEach((row, index) => {
			const line = container.createDiv({ cls: "eo-contact-row" });
			const main = line.createDiv({ cls: "eo-contact-row-main" });
			const input = main.createEl("input", { cls: "eo-form-input", type: "text" });
			input.value = row.value;
			input.placeholder = this.placeholders[kind];
			const meta = line.createDiv({ cls: "eo-contact-row-meta" });
			const tagSlot = meta.createSpan({ cls: "eo-tag-slot" });
			let updateTagControl = (): void => {};
			let updateVerifyLink = (): void => {};

			if (kind === "phones") {
				// 电话可对应多个联系平台（WhatsApp / WeChat / Telegram ...），用复选框多选。
				tagSlot.addClass("eo-channel-multi");
				const verify = meta.createEl("a", {
					cls: "external-link eo-contact-verify-link eo-hidden",
					text: "验证 WhatsApp",
					attr: { href: "#", target: "_blank", rel: "noopener" },
				});
				setTooltip(verify, "打开 wa.me 人工确认该号码是否有 WhatsApp 账号");
				verify.addEventListener("click", (event) => event.stopPropagation());
				updateVerifyLink = () => {
					const href = phoneWhatsAppLink(row.value, row.tags);
					if (href) {
						verify.setAttribute("href", href);
						verify.removeClass("eo-hidden");
					} else {
						verify.setAttribute("href", "#");
						verify.addClass("eo-hidden");
					}
				};
				for (const tag of phoneChannelTagOptions(
					this.options.tagOptions,
					row.tags,
				)) {
					const key = channelKey(tag);
					const label = tagSlot.createEl("label", {
						cls: "eo-link-platform-toggle",
					});
					const checkbox = label.createEl("input", { type: "checkbox" });
					const name = channelDisplayLabel(tag);
					label.createSpan({ text: name });
					setTooltip(
						label,
						`勾选表示该号码可用于 ${name} 联系（可多选；提醒与渠道破冰会用到）。`,
					);
					checkbox.checked = key
						? row.tags.some((item) => channelKey(item) === key)
						: row.tags.includes(tag);
					checkbox.addEventListener("change", () => {
						const others = row.tags.filter((item) =>
							key
								? channelKey(item) !== key
								: item !== tag,
						);
						row.tags = checkbox.checked ? [...others, tag] : others;
						updateVerifyLink();
					});
				}
				updateVerifyLink();
			} else {
				let mode: "none" | "checkbox" | "select" = "none";
				let platform: string | null = null;
				let select: HTMLSelectElement | null = null;
				let checkbox: HTMLInputElement | null = null;
				const buildSelect = (): void => {
					tagSlot.empty();
					select = tagSlot.createEl("select", { cls: "eo-tag-select" });
					select.createEl("option", { text: "无", attr: { value: "" } });
					for (const tag of this.options.tagOptions) {
						select.createEl("option", {
							text: channelDisplayLabel(tag),
							attr: { value: tag },
						});
					}
					const current = row.tags[0] ?? "";
					if (current && !this.options.tagOptions.includes(current)) {
						select.createEl("option", {
							text: channelDisplayLabel(current),
							attr: { value: current },
						});
					}
					select.value = current;
					select.addEventListener("change", () => {
						row.tags = select?.value ? [select.value] : [];
					});
					mode = "select";
					platform = null;
					checkbox = null;
				};
				const buildCheckbox = (detectedTag: string): void => {
					tagSlot.empty();
					const key = channelKey(detectedTag);
					// 链接换个平台时，把之前识别出的其它平台标签清掉（与旧行为一致）。
					row.tags = key
						? row.tags.filter((item) => channelKey(item) === key)
						: row.tags.filter((item) => item === detectedTag);
					const label = tagSlot.createEl("label", {
						cls: "eo-link-platform-toggle",
					});
					checkbox = label.createEl("input", { type: "checkbox" });
					const name = channelDisplayLabel(detectedTag);
					label.createSpan({ text: name });
					setTooltip(
						label,
						`勾选表示该链接可用于 ${name} 联系（提醒与渠道破冰会用到）；取消勾选表示不归入 ${name}。`,
					);
					checkbox.checked = row.tags.some((item) =>
						key ? channelKey(item) === key : item === detectedTag,
					);
					checkbox.addEventListener("change", () => {
						const others = row.tags.filter((item) =>
							key ? channelKey(item) !== key : item !== detectedTag,
						);
						row.tags = checkbox?.checked ? [...others, detectedTag] : others;
					});
					mode = "checkbox";
					platform = detectedTag;
					select = null;
				};
				updateTagControl = () => {
					const detected = detectLinkPlatformTag(row.value);
					if (detected) {
						if (mode !== "checkbox" || platform !== detected) {
							buildCheckbox(detected);
						} else if (checkbox) {
							const key = channelKey(detected);
							checkbox.checked = row.tags.some((item) =>
								key ? channelKey(item) === key : item === detected,
							);
						}
					} else if (mode !== "select") {
						buildSelect();
					} else if (select) {
						select.value = row.tags[0] ?? "";
					}
				};
				updateTagControl();
			}

			input.addEventListener("input", () => {
				row.value = input.value;
				if (kind === "phones") updateVerifyLink();
				else updateTagControl();
			});
			this.statusToggle(meta, row.mark, (value) => {
				row.mark = value;
			});
			const remove = main.createEl("button", {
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
			.map((row) => ({
				value: row.value.trim(),
				tags: (row.tags ?? [])
					.map((tag) => tag.trim())
					.filter(Boolean),
				mark: row.mark.trim(),
			}))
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
