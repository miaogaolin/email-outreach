import { App, Modal, Notice } from "obsidian";
import {
	appendContactToContent,
	replaceContactInContent,
} from "../../core/contact-editor";
import {
	USER_TEXT_MAX_CHARS,
	buildContactSearchProposals,
	candidateToDraft,
	defaultSelection,
	findExistingOwner,
	mergeContactCandidate,
	relocateContact,
	validateContactSearchResult,
	type ContactSearchProposal,
} from "../../core/contact-search";
import { isDepartedContact, parseContacts } from "../../core/contact-parser";
import {
	buildContactSearchUserPrompt,
	type KnowledgeBundle,
} from "../../core/prompt";
import { parseJsonLoose } from "../../core/schema";
import { findWebsiteInFrontmatter } from "../../core/website";
import {
	buildSearchQueries,
	formatSearchMaterial,
	type SearchHit,
} from "../../core/web-search";
import type { CustomerRecord } from "../../core/types";
import { CanceledError, type CancelToken } from "../ai-client";

export interface ContactSearchCustomerPayload {
	frontmatterText: string;
	contactSection: string;
	bodyExcerpt: string;
	bodyTruncated: boolean;
}

export interface ContactSearchHost {
	readCustomerContent(path: string): Promise<string>;
	writeCustomerContent(path: string, content: string): Promise<void>;
	rememberRole(role: string | null): void;
	/** AI 指令文件（业务知识）；没配置或读不到返回 null。 */
	loadKnowledge(): Promise<KnowledgeBundle | null>;
	/** 客户资料（frontmatter 摘要 / 联系人区段 / 正文摘录）。 */
	loadCustomerPayload(
		record: CustomerRecord,
	): Promise<ContactSearchCustomerPayload>;
	/** 联网搜索一批查询；单条失败只进 warnings。 */
	runWebSearch(
		queries: string[],
		token: CancelToken,
	): Promise<{ hits: SearchHit[]; warnings: string[] }>;
	/** 用主模型抽取候选，返回模型原文。 */
	requestExtraction(args: {
		user: string;
		token: CancelToken;
		label: string;
	}): Promise<string>;
}

/**
 * 手动触发的「联网查找联系人」弹窗：
 * 用户粘贴自己找到的内容 → 联网搜索（DeepSeek 官方）→ AI 抽取候选 →
 * 复选框列表（新增默认全选、更新已有联系人默认不选）→ 只写勾中的项。
 */
export class ContactSearchModal extends Modal {
	private userText = "";
	private phase: "idle" | "running" | "done" | "error" = "idle";
	private statusText = "";
	private warnings: string[] = [];
	private errors: string[] = [];
	private proposals: ContactSearchProposal[] = [];
	private selected: boolean[] = [];
	private token: CancelToken | null = null;
	private textareaEl: HTMLTextAreaElement | null = null;
	private statusEl!: HTMLElement;
	private resultsEl!: HTMLElement;
	private footerEl!: HTMLElement;

	constructor(
		app: App,
		private record: CustomerRecord,
		private host: ContactSearchHost,
		private onWritten?: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("eo-modal", "eo-contact-search");
		contentEl.createEl("h2", { text: `${this.record.name} · 联网查找联系人` });
		const website = findWebsiteInFrontmatter(this.record.fm);
		contentEl.createEl("p", {
			cls: "eo-muted",
			text:
				"把你自己找到的资料粘在下面，再点「开始查找」：插件会用 DeepSeek 联网搜索补全，整理出候选联系人。" +
				"新增的联系人默认勾选；已有联系人的补充信息默认不勾选，确认后才会改。" +
				(website ? `当前客户官网：${website}` : "当前客户没有填官网（搜索查询只用公司名）。"),
		});

		const wrap = contentEl.createDiv({ cls: "eo-form-field" });
		wrap.createEl("label", { text: "你自己找到的内容（可空）" });
		const textarea = wrap.createEl("textarea", {
			cls: "eo-contact-search-text",
			placeholder:
				"粘贴官网联系页、展会名录、LinkedIn 摘要、邮件签名……（最多 " +
				USER_TEXT_MAX_CHARS +
				" 字，超出会截断）",
		});
		textarea.rows = 8;
		this.textareaEl = textarea;
		textarea.addEventListener("input", () => {
			this.userText = textarea.value;
		});

		const actions = contentEl.createDiv({ cls: "eo-modal-buttons" });
		this.startButton = actions.createEl("button", {
			cls: "mod-cta",
			text: "开始查找",
		});
		this.startButton.addEventListener("click", () => void this.start());
		this.cancelButton = actions.createEl("button", { text: "取消" });
		this.cancelButton.addEventListener("click", () => this.cancel());
		actions
			.createEl("button", { text: "关闭" })
			.addEventListener("click", () => this.close());
		this.cancelButton.toggle(false);

		this.statusEl = contentEl.createDiv({ cls: "eo-contact-search-status" });
		this.resultsEl = contentEl.createDiv({ cls: "eo-contact-search-results" });
		this.footerEl = contentEl.createDiv({ cls: "eo-modal-buttons" });
		this.renderStatus();
		this.renderFooter();
	}

	private startButton!: HTMLButtonElement;
	private cancelButton!: HTMLButtonElement;

	onClose(): void {
		if (this.token) this.token.canceled = true;
		this.contentEl.empty();
	}

	private cancel(): void {
		if (this.token) {
			this.token.canceled = true;
			this.token = null;
		}
		this.phase = "idle";
		this.statusText = "已取消";
		this.renderStatus();
		this.setRunning(false);
	}

	private setRunning(running: boolean): void {
		this.startButton.toggle(!running);
		this.cancelButton.toggle(running);
	}

	private renderStatus(): void {
		this.statusEl.empty();
		if (this.statusText) {
			this.statusEl.createDiv({ cls: "eo-muted", text: this.statusText });
		}
		if (this.warnings.length > 0) {
			const box = this.statusEl.createDiv({ cls: "eo-warning-box" });
			box.createEl("strong", { text: "提示" });
			for (const warning of this.warnings) {
				box.createDiv({ text: warning });
			}
		}
		if (this.errors.length > 0) {
			const box = this.statusEl.createDiv({ cls: "eo-warning-box" });
			box.createEl("strong", { text: "没有成功" });
			for (const error of this.errors) {
				box.createDiv({ text: error });
			}
		}
	}

	private renderFooter(): void {
		this.footerEl.empty();
		if (this.proposals.length === 0) return;
		const count = this.selected.filter(Boolean).length;
		this.footerEl
			.createEl("button", { text: "全选" })
			.addEventListener("click", () => {
				this.selected = this.proposals.map(() => true);
				this.renderResults();
				this.renderFooter();
			});
		this.footerEl
			.createEl("button", { text: "全不选" })
			.addEventListener("click", () => {
				this.selected = this.proposals.map(() => false);
				this.renderResults();
				this.renderFooter();
			});
		const submit = this.footerEl.createEl("button", {
			cls: "mod-cta",
			text: `写入选中的 ${count} 项`,
		});
		submit.disabled = count === 0;
		submit.addEventListener("click", () => void this.write());
	}

	private async start(): Promise<void> {
		if (this.phase === "running") return;
		this.token = { canceled: false };
		const token = this.token;
		this.phase = "running";
		this.proposals = [];
		this.selected = [];
		this.errors = [];
		this.warnings = [];
		this.resultsEl.empty();
		this.renderFooter();
		this.setRunning(true);
		this.statusText = "准备中…";
		this.renderStatus();

		try {
			const rawText = (this.textareaEl?.value ?? this.userText ?? "").trim();
			let userText = rawText;
			if (userText.length > USER_TEXT_MAX_CHARS) {
				userText = userText.slice(0, USER_TEXT_MAX_CHARS);
				this.warnings.push(
					`粘贴的内容超过 ${USER_TEXT_MAX_CHARS} 字，已截断到前面部分`,
				);
			}

			const content = await this.host.readCustomerContent(this.record.path);
			const contacts = parseContacts(content).contacts;
			const payload = await this.host.loadCustomerPayload(this.record);
			const knowledge = await this.host.loadKnowledge();

			const queries = buildSearchQueries({
				customerName: this.record.name,
				website: findWebsiteInFrontmatter(this.record.fm),
			});
			let hits: SearchHit[] = [];
			if (queries.length > 0) {
				this.statusText = `联网搜索中…（${queries.length} 条查询）`;
				this.renderStatus();
				const result = await this.host.runWebSearch(queries, token);
				hits = result.hits;
				this.warnings.push(...result.warnings);
			}
			if (token.canceled) return;
			const material = formatSearchMaterial(hits);
			if (material.truncated) {
				this.warnings.push(
					`搜索材料过长，只保留前 ${material.included} 条来源的摘要`,
				);
			}
			const searchMaterial = material.text;

			const combinedMaterial = [userText, searchMaterial]
				.filter((part) => part.trim() !== "")
				.join("\n\n");
			if (!combinedMaterial) {
				this.phase = "error";
				this.errors.push(
					"没有可用材料：联网搜索没有返回结果，你也没有粘贴内容。可以先粘贴资料再试。",
				);
				this.setRunning(false);
				this.statusText = "";
				this.renderStatus();
				return;
			}

			this.statusText = "AI 正在整理候选联系人…";
			this.renderStatus();
			const user = buildContactSearchUserPrompt({
				knowledge,
				customer: {
					name: this.record.name,
					path: this.record.path,
					frontmatterText: payload.frontmatterText,
					contactSection: payload.contactSection,
					bodyExcerpt: payload.bodyExcerpt,
					bodyTruncated: payload.bodyTruncated,
				},
				contacts,
				userText,
				searchMaterial,
			});

			let validation = await this.extract(user, token, combinedMaterial, contacts);
			if (!validation.ok) {
				// 校验没过：带上错误再要一次（与邮件生成的修复流程同款）
				this.statusText = "候选校验没过，正在让 AI 重新整理一次…";
				this.renderStatus();
				const repair = [
					user,
					"",
					"## 上次返回的问题（请只修这些问题，仍然只输出一个 JSON 对象）",
					...validation.errors,
				].join("\n");
				validation = await this.extract(repair, token, combinedMaterial, contacts);
			}
			if (token.canceled) return;
			this.warnings.push(...validation.warnings);
			if (!validation.ok) {
				this.phase = "error";
				this.errors.push(...validation.errors);
				this.setRunning(false);
				this.statusText = "";
				this.renderStatus();
				return;
			}

			const proposals = buildContactSearchProposals(validation, contacts);
			this.proposals = proposals;
			this.selected = defaultSelection(proposals);
			this.phase = "done";
			this.setRunning(false);
			this.statusText =
				proposals.length === 0
					? "没有找到可写入的联系人（材料里可能没有新的邮箱 / 电话 / 链接）。"
					: `找到 ${proposals.filter((item) => item.kind === "new").length} 位新联系人、${
							proposals.filter((item) => item.kind === "update").length
						} 位已有联系人的补充信息。勾选后点下面的按钮写入。`;
			this.renderStatus();
			this.renderResults();
			this.renderFooter();
		} catch (error) {
			if (error instanceof CanceledError || token.canceled) {
				this.phase = "idle";
				this.statusText = "已取消";
				this.setRunning(false);
				this.renderStatus();
				return;
			}
			this.phase = "error";
			this.errors.push(
				error instanceof Error ? error.message : String(error),
			);
			this.setRunning(false);
			this.statusText = "";
			this.renderStatus();
		}
	}

	private async extract(
		user: string,
		token: CancelToken,
		material: string,
		contacts: ReturnType<typeof parseContacts>["contacts"],
	) {
		const raw = await this.host.requestExtraction({
			user,
			token,
			label: `联网查找联系人 · ${this.record.name}`,
		});
		let parsed: unknown = null;
		try {
			parsed = parseJsonLoose(raw);
		} catch (error) {
			return {
				ok: false,
				errors: [
					`AI 返回的内容不是合法 JSON：${
						error instanceof Error ? error.message : String(error)
					}`,
				],
				warnings: [] as string[],
				contacts: [],
				updates: [],
			};
		}
		return validateContactSearchResult(parsed, { contacts, material });
	}

	private renderResults(): void {
		this.resultsEl.empty();
		const news = this.proposals
			.map((proposal, index) => ({ proposal, index }))
			.filter((item) => item.proposal.kind === "new");
		const updates = this.proposals
			.map((proposal, index) => ({ proposal, index }))
			.filter((item) => item.proposal.kind === "update");

		if (news.length > 0) {
			this.resultsEl.createEl("h4", { text: `新增联系人 ${news.length} 位` });
			const list = this.resultsEl.createDiv({ cls: "eo-contact-search-list" });
			for (const item of news) this.renderCard(list, item.proposal, item.index);
		}
		if (updates.length > 0) {
			this.resultsEl.createEl("h4", {
				text: `更新已有联系人 ${updates.length} 位（默认不勾选，勾了才会改）`,
			});
			const list = this.resultsEl.createDiv({ cls: "eo-contact-search-list" });
			for (const item of updates)
				this.renderCard(list, item.proposal, item.index);
		}
	}

	private renderCard(
		container: HTMLElement,
		proposal: ContactSearchProposal,
		index: number,
	): void {
		const card = container.createDiv({
			cls:
				proposal.kind === "update"
					? "eo-contact-search-card is-update"
					: "eo-contact-search-card",
		});
		const head = card.createDiv({ cls: "eo-contact-search-head" });
		const label = head.createEl("label", { cls: "eo-contact-search-check" });
		const checkbox = label.createEl("input", { type: "checkbox" });
		checkbox.checked = Boolean(this.selected[index]);
		checkbox.addEventListener("change", () => {
			this.selected[index] = checkbox.checked;
			this.renderFooter();
		});
		const title =
			proposal.kind === "update"
				? `${proposal.contactName ?? "（无姓名）"}${proposal.draft.role ? `（${proposal.draft.role}）` : ""}`
				: `${proposal.draft.name}${proposal.draft.role ? `（${proposal.draft.role}）` : ""}`;
		label.createSpan({ cls: "eo-contact-search-name", text: title });
		head.createSpan({
			cls: proposal.kind === "update" ? "eo-badge eo-badge-warn" : "eo-badge",
			text:
				proposal.kind === "update"
					? `更新已有联系人${proposal.contactLine ? ` · 第 ${proposal.contactLine} 行` : ""}`
					: "新增联系人",
		});

		if (proposal.kind === "update") {
			for (const change of proposal.changes) {
				card.createDiv({ cls: "eo-contact-search-change", text: change });
			}
			if (proposal.contactRaw) {
				card.createDiv({
					cls: "eo-contact-search-line eo-muted",
					text: `现有：${proposal.contactRaw}`,
				});
			}
		} else {
			for (const email of proposal.emails) {
				card.createDiv({ cls: "eo-contact-search-line", text: `邮箱：${email}` });
			}
			for (const phone of proposal.phones) {
				card.createDiv({ cls: "eo-contact-search-line", text: `电话：${phone}` });
			}
			for (const link of proposal.links) {
				card.createDiv({ cls: "eo-contact-search-line", text: `链接：${link}` });
			}
			if (proposal.draft.note) {
				card.createDiv({
					cls: "eo-contact-search-line eo-muted",
					text: `备注：${proposal.draft.note}`,
				});
			}
		}

		if (proposal.sources.length > 0) {
			const sources = card.createDiv({ cls: "eo-contact-search-line" });
			sources.createSpan({ cls: "eo-muted", text: "来源：" });
			proposal.sources.forEach((url, sourceIndex) => {
				if (sourceIndex > 0) sources.appendText(" ");
				const anchor = sources.createEl("a", {
					text: url.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 60),
					href: url,
				});
				anchor.setAttr("target", "_blank");
				anchor.setAttr("rel", "noopener");
			});
		}
		if (proposal.evidence) {
			card.createDiv({
				cls: "eo-contact-search-line eo-muted",
				text: `证据：${proposal.evidence}`,
			});
		}
	}

	private async write(): Promise<void> {
		const chosen = this.proposals.filter((_, index) => this.selected[index]);
		if (chosen.length === 0) {
			new Notice("请先勾选要写入的联系人");
			return;
		}
		let working: string;
		try {
			working = await this.host.readCustomerContent(this.record.path);
		} catch (error) {
			new Notice(
				`读取客户笔记失败：${error instanceof Error ? error.message : String(error)}`,
			);
			return;
		}
		let updated = 0;
		let added = 0;
		let skipped = 0;

		// 先做更新（用最新内容重新定位 + 重新合并），再做新增
		for (const proposal of chosen.filter((item) => item.kind === "update")) {
			const contactsNow = parseContacts(working).contacts;
			const fresh = relocateContact(contactsNow, proposal);
			if (!fresh || !proposal.merge || isDepartedContact(fresh)) {
				skipped++;
				continue;
			}
			const merged = mergeContactCandidate(fresh, proposal.merge);
			if (!merged) {
				skipped++;
				continue;
			}
			const result = replaceContactInContent(
				working,
				{ line: fresh.line, raw: fresh.raw },
				merged.draft,
			);
			if (!result.ok) {
				skipped++;
				continue;
			}
			working = result.content;
			updated++;
		}

		for (const proposal of chosen.filter((item) => item.kind === "new")) {
			const contactsNow = parseContacts(working).contacts;
			if (proposal.candidate && findExistingOwner(contactsNow, proposal.candidate)) {
				skipped++;
				continue;
			}
			const draft = proposal.candidate
				? candidateToDraft(proposal.candidate)
				: proposal.draft;
			const result = appendContactToContent(working, draft);
			if (!result.ok) {
				skipped++;
				continue;
			}
			working = result.content;
			added++;
		}

		if (updated + added === 0) {
			new Notice("没有写入任何联系人：勾选的项都已经在笔记里，或者定位不到目标联系人", 8000);
			return;
		}
		try {
			await this.host.writeCustomerContent(this.record.path, working);
		} catch (error) {
			new Notice(
				`写入客户笔记失败：${error instanceof Error ? error.message : String(error)}`,
				8000,
			);
			return;
		}
		for (const proposal of chosen) {
			this.host.rememberRole(proposal.draft.role);
		}
		new Notice(
			`已写入：更新 ${updated} 位、新增 ${added} 位${
				skipped > 0 ? `，跳过 ${skipped} 项（已在笔记里或定位不到）` : ""
			}`,
			8000,
		);
		this.onWritten?.();
		this.close();
	}
}
