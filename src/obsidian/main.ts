import {
	Notice,
	Plugin,
	TFile,
	MarkdownView,
	type Editor,
	type WorkspaceLeaf,
} from "obsidian";
import {
	analysisRecordToResult,
	addEmailVersion,
	applyEmailDraft,
	cancelUnsentEmailsInContent,
	currentEmailVersion,
	emailAttachments,
	emailHeadingText,
	parseCustomerAIFile,
	removeLegacyMailMetaInContent,
	setEmailStatus,
	setEmailMeta,
	type EmailDraftValues,
	type EmailMetaPatch,
} from "../core/ai-file";
import type { AILogEntry } from "../core/ai-log";
import { buildAttachmentCatalog } from "../core/attachments";
import { normalizeTableColumnWidths } from "../core/column-widths";
import {
	ccEmailsForPrimary,
	describeContactReachCounts,
	findContactByEmail,
	hasEffectiveContactStatus,
	invalidStatusOf,
	isDepartedContact,
	parseContacts,
	selectPrimaryAndCcEmails,
	usableChannels,
	usableEmails,
} from "../core/contact-parser";
import {
	isInvalidStatus,
	setContactStatusInContent,
	summarizeInvalidStatuses,
	type ContactStatusValue,
} from "../core/contact-status";
import {
	advanceProgressValue,
	applyContactLogToFrontmatter,
	applyEffectiveContactProgress,
	CONTACT_LOG_PROGRESS_EFFECTIVE,
	CONTACT_LOG_PROGRESS_KEY,
	CONTACT_LOG_PROGRESS_TARGET,
	formatContactLogDate,
	formatProgressValue,
	isDormantProgress,
} from "../core/contact-log";
import {
	collectPropertyKeys,
	isExcluded,
} from "../core/filters";
import {
	buildGenerationIndex,
	customerGenerationInput,
	formatGenerationAge,
	normalizeGenerationFilter,
	parseGenerationTime,
	withinCooldown,
	type CustomerGeneration,
	type GenerationIndex,
} from "../core/generation";
import {
	batchAcceptCandidates,
} from "../core/email-list";
import {
	AI_FILE_SUFFIX,
	customerNameFromAIFile,
	isoNow,
	normalizeDir,
} from "../core/filenames";
import { guessLanguage, languageLabel } from "../core/language";
import { channelKey } from "../core/channel-labels";
import {
	findChannelGreeting,
	parseChannelGreetings,
} from "../core/channel-greeting";
import { companyEmailDomainFromFrontmatter } from "../core/website";
import {
	CONTACT_SEARCH_SYSTEM_PROMPT,
	DEFAULT_CONTACT_SEARCH_GUIDE,
	EMAIL_SYSTEM_PROMPT,
	resolveContactSearchGuide,
	buildEmailRevisionPrompt,
	buildEmailUserPrompt,
	type KnowledgeBundle,
	type LanguageRequirement,
	type PromptCustomer,
} from "../core/prompt";
import {
	buildEmailReminders,
	cleanupOrphanReminderMarkersInContent,
	isLegacyReminderBlock,
	listEmailReminderTasks,
	markEmailReminderSentInContent,
	reconcileSentEmailRemindersInContent,
	removeEmailReminderFromContent,
	removePendingRemindersInContent,
	stripInsertedWhatsAppLinksInContent,
	uncheckEmailReminderInContent,
	upsertEmailRemindersInContent,
	type EmailReminderSet,
} from "../core/reminder";
import { summarizeRunStatuses, mergeDevStatuses } from "../core/run-status";
import { parseJsonLoose, validateAIResult } from "../core/schema";
import { pruneSelection } from "../core/selection";
import {
	countDormantSends,
	countLegacyAcceptedSends,
	countPendingSends,
	countUnsendableAccepted,
	isDue,
	isSendable,
	nextDueAt,
	selectDueEmails,
} from "../core/send-queue";
import {
	formatBeijingTime,
	isSuggestedTimeExpired,
	planSendTime,
	resolveSendTime,
	sendHistoryFrom,
	sendTimeBrief,
} from "../core/send-time";
import type {
	Contact,
	CustomerAIFile,
	CustomerDevStatus,
	CustomerRecord,
	DevStatusMap,
	EmailRecord,
	EmailRow,
	RunOutcome,
	RunStatusFile,
} from "../core/types";
import {
	parseSingleWikilink,
	shortLinkTarget,
	toWikilink,
} from "../core/wikilinks";
import {
	advanceBounceCursor,
	bounceAccountKey,
	BOUNCE_MAX_MESSAGES_PER_RUN,
	clampBounceLookbackDays,
	firstLookbackDate,
	bounceScanCursor,
	recentlySentRecipients,
	touchBounceCheck,
	type SentRecordLike,
} from "../core/bounce-state";
import { parseBounceReport } from "../core/bounce-report";
import {
	decodeModifiedUtf7,
	describeImapFailure,
	fetchInboxMessage,
	fetchInboxMessages,
	imapTestConnection,
	searchInboxByAddress,
	INBOX_LIST_LIMIT,
	INBOX_LOOKBACK_DAYS,
	type ImapConfig,
} from "../core/imap";
import {
	padInsertBlock,
	parseHeaderSummary,
	parseInboxMessage,
	type InboxFile,
} from "../core/inbox-message";
import {
	lastPickedEmail,
	rememberInboxPick,
} from "../core/inbox-pick-state";
import { htmlToPlainText } from "../core/signature";
import { resolveTimezone } from "../core/send-time";
import { AIClient, CanceledError } from "./ai-client";
import { AILogStore } from "./ai-log-store";
import { MailSender, type SendOutcome } from "./mail-sender";
import { SendScheduler } from "./send-scheduler";
import {
	registerBasesView,
	refreshBasesViews,
} from "./bases-view";
import { CustomerRepo } from "./customer-repo";
import { createImapTransport } from "./imap-transport";
import { migrateAILinks } from "./customer-links";
import { migrateContactStatusTags } from "./status-tags";
import { EmailStore } from "./email-store";
import { EmailListView } from "./email-list-view";
import { registerHoverPreviewSource } from "./hover-preview";
import { InvalidEmailIndex } from "./invalid-email-index";
import { KnowledgeLoader } from "./knowledge-loader";
import type { OutreachPluginApi } from "./plugin-api";
import { Pipeline, attachmentCatalogSources } from "./pipeline";
import {
	DEFAULT_SETTINGS,
	getConfigProblems,
	getImapProblems,
	getSmtpProblems,
	normalizeChannelSettings,
	normalizeSmtpSettings,
	resolveImapAuth,
	type Settings,
} from "./settings";
import { EmailOutreachSettingTab, type SettingsHost } from "./settings-tab";
import { StateStore } from "./state-store";
import { VaultAdapter } from "./vault-adapter";
import { whatsAppEditorExtension } from "./whatsapp-editor";
import { registerWhatsAppLinkDecorator } from "./whatsapp-links";
import { WorkbenchView } from "./workbench-view";
import { confirm, confirmChoice, ProgressModal } from "./modals/confirm";
import { ContactModal } from "./modals/contacts";
import {
	ContactSearchModal,
	type ContactSearchHost,
} from "./modals/contact-search";
import { defaultSearchProvider, runWebSearch } from "./web-search";
import {
	EmailDetailModal,
	type EmailDetailHost,
	type RegenerateProgressEvent,
} from "./modals/email-detail";
import { LanguageModal } from "./modals/language";
import { SelfCheckModal } from "./modals/self-check";
import {
	InboxPickModal,
	type InboxPickEmailOption,
	type InboxPickHost,
} from "./modals/inbox-pick";

const WORKBENCH_VIEW_TYPE = "email-outreach-workbench";
const EMAIL_LIST_VIEW_TYPE = "email-outreach-emails";
const SECRET_KEY = "email-outreach-api-key";
const SMTP_SECRET_KEY = "email-outreach-smtp-password";
const IMAP_SECRET_KEY = "email-outreach-imap-password";

type SecretStorageLike = {
	getSecret(key: string): string | null;
	setSecret(key: string, value: string): void;
	deleteSecret?(key: string): void;
	listSecrets?(): string[];
};

export default class EmailOutreachPlugin
	extends Plugin
	implements OutreachPluginApi, SettingsHost, EmailDetailHost
{
	settings!: Settings;
	repo!: CustomerRepo;
	emailStore!: EmailStore;
	adapter!: VaultAdapter;
	client!: AIClient;
	aiLog!: AILogStore;
	knowledgeLoader!: KnowledgeLoader;
	state!: StateStore;
	mailSender!: MailSender;
	sendScheduler!: SendScheduler;
	invalidIndex!: InvalidEmailIndex;
	basesAvailable = false;

	private selected = new Set<string>();
	private saveChain: Promise<void> = Promise.resolve();
	private refreshTimer: number | null = null;
	private selectionSaveTimer: number | null = null;
	private devStatus: DevStatusMap = {};
	private lastRunStatusFile: RunStatusFile | null = null;
	private running = false;
	private reminderCheckTimers = new Map<string, number>();
	private reminderCheckInFlight = new Set<string>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.initializeServices();
		await this.loadDevStatus();
		try {
			await this.refreshInvalidIndex();
		} catch (error) {
			console.error("[email-outreach] 建立失效邮箱索引失败", error);
		}

		this.registerView(WORKBENCH_VIEW_TYPE, (leaf: WorkspaceLeaf) =>
			new WorkbenchView(leaf, this),
		);
		this.registerView(EMAIL_LIST_VIEW_TYPE, (leaf: WorkspaceLeaf) =>
			new EmailListView(leaf, this),
		);
		// 双链预览复用 Obsidian 自带的 Page preview（默认 Ctrl/Cmd 悬停才触发）。
		registerHoverPreviewSource(this);

		// 渲染时给 WhatsApp 电话旁加跳转链接，不改写 Markdown 正文。
		// 阅读视图用 Markdown 后处理器，Live Preview 用 CodeMirror 扩展。
		registerWhatsAppLinkDecorator(this);
		this.registerEditorExtension(whatsAppEditorExtension);

		this.addRibbonIcon("mail", "Email Outreach：客户开发工作台", () => {
			void this.openWorkbench();
		});

		this.addRibbonIcon("users", "Email Outreach：管理当前客户联系人", () => {
			void this.manageCurrentContacts();
		});

		this.addCommand({
			id: "open-workbench",
			name: "打开客户开发工作台",
			callback: () => void this.openWorkbench(),
		});
		this.addCommand({
			id: "manage-current-contacts",
			name: "管理当前客户文件的联系人",
			callback: () => void this.manageCurrentContacts(),
		});
		this.addCommand({
			id: "find-contacts-online",
			name: "联网查找当前客户联系人",
			callback: () => void this.findContactsOnline(),
		});
		this.addCommand({
			id: "open-email-list",
			name: "打开开发邮件列表",
			callback: () => void this.openEmailList(),
		});
		this.addCommand({
			id: "run-self-check",
			name: "运行自检",
			callback: () => void this.runSelfCheck().then((report) => {
				new SelfCheckModal(this.app, report).open();
			}),
		});
		this.addCommand({
			id: "reload-views",
			name: "刷新视图",
			callback: () => {
				void this.refreshEmailList();
				this.refreshWorkbenchViews();
			},
		});
		this.addCommand({
			id: "send-due-emails",
			name: "发送到期的开发邮件",
			callback: () => void this.sendDueEmails(),
		});
		this.addCommand({
			id: "sync-sent-progress",
			name: "同步已发送客户的进度为初步开发",
			callback: () => void this.syncSentCustomersProgress(),
		});
		this.addCommand({
			id: "fix-effective-history",
			name: "修正已有效沟通客户的历史待办",
			callback: () => void this.fixEffectiveContactHistory(),
		});
		this.addCommand({
			id: "check-bounces",
			name: "立即检查退信（IMAP 收件箱）",
			callback: () => void this.checkBounces({ manual: true }),
		});
		this.addCommand({
			id: "insert-inbox-email",
			name: "插入收件箱邮件到当前笔记",
			callback: () => void this.insertInboxEmail(),
		});
		this.addCommand({
			id: "test-smtp",
			name: "测试 SMTP 连接",
			callback: () => void this.testSmtp().then((message) => new Notice(message, 9000)),
		});

		this.addSettingTab(new EmailOutreachSettingTab(this.app, this));

		this.registerEvents();
		await this.loadViewsOnce();

		// 定时发送：布局就绪后先补发一次（覆盖关机错过的发送时间），之后每 60 秒一轮。
		this.sendScheduler.start((id) => this.registerInterval(id));
		this.app.workspace.onLayoutReady(() => {
			this.sendScheduler.trigger();
			void this.migrateCustomerAILinks();
			void this.migrateLegacyStatusTags();
			this.startBounceChecks();
		});
		this.registerDomEvent(window, "focus", () => this.sendScheduler.trigger());

		if (this.settings.workbenchMode !== "builtin") {
			this.basesAvailable = registerBasesView(this);
			if (!this.basesAvailable) {
				new Notice(
					"未检测到 Obsidian Bases 自定义视图 API（需要 1.10+）。可以继续使用内置工作台。",
					8000,
				);
			}
		}
	}

	onunload(): void {
		this.sendScheduler?.stop();
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
		}
		for (const timer of this.reminderCheckTimers.values()) {
			window.clearTimeout(timer);
		}
		this.reminderCheckTimers.clear();
		if (this.selectionSaveTimer !== null) {
			window.clearTimeout(this.selectionSaveTimer);
			this.selectionSaveTimer = null;
			void this.saveSettings();
		}
	}

	private async loadViewsOnce(): Promise<void> {
		try {
			await this.emailStore.refresh();
		} catch (error) {
			console.error("[email-outreach] 初始加载邮件失败", error);
		}
		// 旧版提醒只在加载时迁移一次；失败不影响后续启动/使用。
		try {
			await this.migrateLegacyReminders();
		} catch (error) {
			console.error("[email-outreach] 旧发送提醒迁移失败", error);
		}
		// 修复历史空文件留下的「上次已生成」：启动时按当前文件状态清一次。
		await this.clearStaleGeneratedStatuses();
	}

	/**
	 * 启动时把客户属性里带目录的双链（`[[4. AI Output/客户/X - AI开发信息]]`）
	 * 改成 Obsidian 习惯的短双链。幂等；解析不到或同名歧义的值一律不碰。
	 */
	async migrateCustomerAILinks(): Promise<void> {
		const propertyName = this.settings.linkPropertyName || "AI开发信息";
		const migrated = await migrateAILinks(
			this.adapter,
			this.repo.list(true),
			propertyName,
		);
		if (migrated === 0) return;
		new Notice(`已把 ${migrated} 个客户的「${propertyName}」双链改为短链`);
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
	}

	/**
	 * 启动时把客户笔记里的旧状态标签 `#邮箱状态/…` 改成 `#联系状态/…`。
	 * 幂等；只改联系人区段，区段外不动。
	 */
	async migrateLegacyStatusTags(): Promise<void> {
		const migrated = await migrateContactStatusTags(
			this.adapter,
			this.repo.list(true),
		);
		if (migrated === 0) return;
		new Notice(`已把 ${migrated} 个客户笔记的联系状态标签改成 #联系状态`);
		await this.invalidIndex.refresh();
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
	}

	private initializeServices(): void {
		this.adapter = new VaultAdapter(this.app);
		this.repo = new CustomerRepo(
			this.app,
			() => this.settings.customerDir,
			this.adapter,
		);
		this.aiLog = new AILogStore(this.adapter, () => this.settings.outputDir);
		this.client = new AIClient(
			() => this.settings,
			(entry) => {
				void this.aiLog.append(entry);
			},
		);
		this.knowledgeLoader = new KnowledgeLoader(
			this.app,
			() => this.settings,
		);
		this.state = new StateStore(this.adapter, () => this.settings.outputDir);
		this.emailStore = new EmailStore(
			this.app,
			() => this.settings.outputDir,
			this.adapter,
		);
		this.mailSender = new MailSender({
			getSettings: () => this.settings,
			adapter: this.adapter,
			emailStore: this.emailStore,
			resolveCustomerPath: async (aiFilePath, customerLink) => {
				const customer = await this.resolveCustomer(aiFilePath, customerLink);
				return customer?.path ?? null;
			},
			invalidStatusOf: (customerPath, email) =>
				this.invalidIndex.readStatusFromFile(customerPath, email),
			isDepartedRecipient: (customerPath, email, contactRaw) =>
				this.isDepartedRecipient(customerPath, email, contactRaw),
			ccEmailsFor: (customerPath, email, contactRaw) =>
				this.ccEmailsForCustomerPath(customerPath, email, contactRaw),
			markInvalidEmail: (customerPath, email, kind) =>
				this.markEmailInvalid(customerPath, email, kind),
			notify: (message, timeout) => new Notice(message, timeout),
			onFinished: () => {
				this.repo.invalidate();
				this.refreshWorkbenchViews();
				void this.refreshEmailList();
			},
		});
		this.sendScheduler = new SendScheduler({
			autoSendEnabled: () => this.settings.autoSendEnabled,
			// 生成任务运行中 / SMTP 没配好时不发，避免每分钟白试一遍。
			canTick: () =>
				!this.running && getSmtpProblems(this.settings).length === 0,
			listRows: () => this.emailStore.refresh(),
			sendScheduled: (row) => this.mailSender.send(row, "scheduled"),
			blockedKeys: (now) => this.mailSender.blockedKeys(now),
			isEmailInvalid: (row) => this.isEmailInvalid(row),
			isCustomerDormant: (row) => this.isCustomerDormant(row),
			notify: (message, timeout) => new Notice(message, timeout),
		});
		this.invalidIndex = new InvalidEmailIndex({
			getSettings: () => this.settings,
			adapter: this.adapter,
		});
	}

	private invalidIndexDir = "";

	/** 重建失效邮箱索引（客户笔记里的 `#联系状态/…` 标签），扫完刷新邮件列表。 */
	private async refreshInvalidIndex(): Promise<void> {
		this.invalidIndexDir = this.settings.customerDir.trim();
		await this.invalidIndex.refresh();
		await this.refreshEmailList();
	}

	private async loadDevStatus(): Promise<void> {
		try {
			const file = await this.state.loadLastRunStatus();
			if (file) this.lastRunStatusFile = file;
			const stored = await this.state.loadCustomerStatuses();
			// 升级种子：新文件还不存在时用 last-run 的记录，避免第一屏没有状态。
			this.devStatus = stored ?? file?.customers ?? {};
		} catch (error) {
			console.error("[email-outreach] 加载上次执行状态失败", error);
		}
	}

	getCustomerDevStatus(path: string): CustomerDevStatus | null {
		return this.devStatus[path] ?? null;
	}

	isRunning(): boolean {
		return this.running;
	}

	getLastRunStatus(): RunStatusFile | null {
		return this.lastRunStatusFile;
	}

	private async persistDevStatus(results: RunOutcome["results"]): Promise<void> {
		if (results.length === 0) return;
		const updates: DevStatusMap = {};
		for (const result of results) {
			updates[result.customer.path] = result.status;
		}
		// 每客户状态按客户合并，跨批次保留；last-run 仍然只记本次，给顶部横幅用。
		this.devStatus = mergeDevStatuses(this.devStatus, updates);
		this.lastRunStatusFile = { at: isoNow(), customers: updates };
		await Promise.all([
			this.state.saveLastRunStatus(updates),
			this.state.saveCustomerStatuses(this.devStatus),
		]);
	}

	private registerEvents(): void {
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (this.isInside(file.path, this.settings.customerDir)) {
					this.repo.invalidate();
					this.scheduleWorkbenchRefresh();
					void this.invalidIndex
						.refreshFile(file.path)
						.then(() => this.refreshEmailList());
				}
				if (this.isInside(file.path, this.settings.outputDir)) {
					this.scheduleEmailRefresh();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (this.isInside(file.path, this.settings.outputDir)) {
					this.scheduleEmailRefresh();
				}
				if (this.isInside(file.path, this.settings.customerDir)) {
					this.repo.invalidate();
					this.scheduleWorkbenchRefresh();
					void this.invalidIndex
						.refreshFile(file.path)
						.then(() => this.refreshEmailList());
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile)) return;
				if (file.extension !== "md") return;
				if (!this.isInside(file.path, this.settings.outputDir)) return;
				if (!file.basename.includes(AI_FILE_SUFFIX)) return;
				this.scheduleReminderCheck(file.path);
			}),
		);
	}

	private isInside(path: string, dir: string): boolean {
		const normalized = normalizeDir(dir);
		if (!normalized) return false;
		return path === normalized || path.startsWith(`${normalized}/`);
	}

	private scheduleEmailRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			void this.refreshEmailList();
		}, 600);
	}

	private scheduleWorkbenchRefresh(): void {
		window.setTimeout(() => this.refreshWorkbenchViews(), 600);
	}

	private scheduleReminderCheck(path: string): void {
		const existing = this.reminderCheckTimers.get(path);
		if (existing !== undefined) window.clearTimeout(existing);
		const timer = window.setTimeout(() => {
			this.reminderCheckTimers.delete(path);
			void this.checkCheckedReminders(path).catch((error) => {
				console.error("[email-outreach] 检查发送提醒失败", path, error);
			});
		}, 400);
		this.reminderCheckTimers.set(path, timer);
	}

	// ---------------------------------------------------------------- settings

	private async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<Settings> | null;
		const merged: Settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
		merged.builtinFilters = {
			conditions: [],
			...(stored?.builtinFilters ?? {}),
		};
		// 公海/共享固定排除，旧版本保存的 showExcluded 直接丢弃。
		delete (merged.builtinFilters as unknown as Record<string, unknown>)
			.showExcluded;
		// 旧版本保存过 lastTasks；任务选择已经删除，这里顺手清掉。
		delete (merged as unknown as Record<string, unknown>).lastTasks;
		if (!Array.isArray(merged.excludeTags)) {
			merged.excludeTags = [...DEFAULT_SETTINGS.excludeTags];
		}
		if (!Array.isArray(merged.excludeProgressPrefixes)) {
			merged.excludeProgressPrefixes = [];
		}
		if (!Array.isArray(merged.selectedCustomers)) merged.selectedCustomers = [];
		merged.contactRoleHistory = Array.isArray(merged.contactRoleHistory)
			? merged.contactRoleHistory
					.map((role) => String(role ?? "").trim())
					.filter((role) => role !== "")
					.slice(0, 50)
			: [];
		if (!Array.isArray(merged.availableModels)) merged.availableModels = [];
		// 手改坏的 data.json 不能让筛选/冷却失效。
		merged.generationFilter = normalizeGenerationFilter(
			(stored as Partial<Settings> | null)?.generationFilter,
		);
		// 列宽同理：非法值丢弃，旧版本没有这个字段时用空表（各列默认宽度）。
		merged.columnWidths = normalizeTableColumnWidths(
			(stored as Partial<Settings> | null)?.columnWidths,
		);
		const cooldown = Number(merged.generateCooldownHours);
		merged.generateCooldownHours =
			Number.isFinite(cooldown) && cooldown >= 0 && cooldown <= 720
				? Math.round(cooldown)
				: DEFAULT_SETTINGS.generateCooldownHours;
		// SMTP 字段容错：手改坏的 data.json 不能把端口/上限搞成 NaN。
		normalizeSmtpSettings(merged);
		// 渠道破冰配置同理：空行、重复渠道、非法优先级丢弃或夹紧。
		normalizeChannelSettings(merged);
		this.settings = merged;

		const secret = this.secretStorage();
		if (secret) {
			try {
				const key = secret.getSecret(SECRET_KEY);
				if (key) this.settings.apiKey = key;
				const smtpPassword = secret.getSecret(SMTP_SECRET_KEY);
				if (smtpPassword) this.settings.smtpPassword = smtpPassword;
				const imapPassword = secret.getSecret(IMAP_SECRET_KEY);
				if (imapPassword) this.settings.imapPassword = imapPassword;
			} catch (error) {
				console.error("[email-outreach] 读取 secretStorage 失败", error);
			}
		}
		this.selected = new Set(this.settings.selectedCustomers);
	}

	private secretStorage(): SecretStorageLike | null {
		const storage = (this.app as unknown as { secretStorage?: SecretStorageLike })
			.secretStorage;
		if (
			storage &&
			typeof storage.getSecret === "function" &&
			typeof storage.setSecret === "function"
		) {
			return storage;
		}
		return null;
	}

	/** 列出 keychain（Obsidian secretStorage）里所有已保存的密钥 id。 */
	listSecrets(): string[] {
		const secret = this.secretStorage();
		if (!secret || typeof secret.listSecrets !== "function") return [];
		try {
			return secret.listSecrets();
		} catch (error) {
			console.error("[email-outreach] 读取 keychain 密钥列表失败", error);
			return [];
		}
	}

	/** 读取 keychain 里某个密钥的值；读不到或为空返回 null。 */
	readSecret(id: string): string | null {
		const secret = this.secretStorage();
		if (!secret) return null;
		try {
			const value = secret.getSecret(id);
			return value ? value : null;
		} catch (error) {
			console.error("[email-outreach] 读取 keychain 密钥失败", error);
			return null;
		}
	}

	async saveSettings(): Promise<void> {
		this.saveChain = this.saveChain.then(async () => {
			const payload: Record<string, unknown> = { ...this.settings };
			const secret = this.secretStorage();
			if (secret) {
				try {
					if (this.settings.apiKey) {
						secret.setSecret(SECRET_KEY, this.settings.apiKey);
					} else if (secret.deleteSecret) {
						secret.deleteSecret(SECRET_KEY);
					} else {
						secret.setSecret(SECRET_KEY, "");
					}
					if (this.settings.smtpPassword) {
						secret.setSecret(SMTP_SECRET_KEY, this.settings.smtpPassword);
					} else if (secret.deleteSecret) {
						secret.deleteSecret(SMTP_SECRET_KEY);
					} else {
						secret.setSecret(SMTP_SECRET_KEY, "");
					}
					if (this.settings.imapPassword) {
						secret.setSecret(IMAP_SECRET_KEY, this.settings.imapPassword);
					} else if (secret.deleteSecret) {
						secret.deleteSecret(IMAP_SECRET_KEY);
					} else {
						secret.setSecret(IMAP_SECRET_KEY, "");
					}
					payload.apiKey = "";
					payload.smtpPassword = "";
					payload.imapPassword = "";
				} catch (error) {
					console.error("[email-outreach] 写入 secretStorage 失败", error);
				}
			}
			await this.saveData(payload);
		});
		await this.saveChain;
		// 设置变了（服务器/退避原因都变了），清掉发送退避，立刻可重试。
		this.mailSender?.resetFailures();
		// 客户目录可能变了：失效邮箱索引跟着重建（目录没变就不重扫）。
		if (
			this.invalidIndex &&
			this.settings.customerDir.trim() !== this.invalidIndexDir
		) {
			void this.refreshInvalidIndex().catch((error: unknown) =>
				console.error("[email-outreach] 重建失效邮箱索引失败", error),
			);
		}
		// 刚打开自动发送 / 刚填好 SMTP 时不必等下一轮轮询。
		this.sendScheduler?.trigger();
	}

	async clearSmtpPassword(): Promise<void> {
		this.settings.smtpPassword = "";
		await this.saveSettings();
	}

	async clearImapPassword(): Promise<void> {
		this.settings.imapPassword = "";
		await this.saveSettings();
	}

	async clearApiKey(): Promise<void> {
		this.settings.apiKey = "";
		await this.saveSettings();
	}

	async listModels(): Promise<string[]> {
		const models = await this.client.listModels();
		this.settings.availableModels = models;
		await this.saveSettings();
		return models;
	}

	/** 设置页「测试连接」：用当前 AI 配置发一个最小请求。 */
	async testAiConnection(): Promise<string> {
		return await this.client.testConnection();
	}

	// --------------------------------------------------------------- ai logs

	/** 设置页用：读取本机 AI 日志，最新在前。 */
	async loadAILogs(): Promise<AILogEntry[]> {
		await this.aiLog.load();
		return this.aiLog.list();
	}

	async clearAILogs(): Promise<void> {
		await this.aiLog.clear();
	}

	// --------------------------------------------------------------- selection

	getSelected(): Set<string> {
		return this.selected;
	}

	setSelected(paths: Set<string>): void {
		this.selected = new Set(paths);
		this.settings.selectedCustomers = Array.from(this.selected);
		// 连续勾选时合并写入 data.json；每次点击都写盘会拖慢复选框。
		if (this.selectionSaveTimer !== null) {
			window.clearTimeout(this.selectionSaveTimer);
		}
		this.selectionSaveTimer = window.setTimeout(() => {
			this.selectionSaveTimer = null;
			void this.saveSettings();
		}, 300);
	}

	pruneSelection(allowed: Iterable<string>): Set<string> {
		const next = pruneSelection(this.selected, allowed);
		if (next.size === this.selected.size) return this.selected;
		this.setSelected(next);
		return next;
	}

	clearSelection(): void {
		this.setSelected(new Set());
		this.refreshWorkbenchViews();
	}

	refreshWorkbenchViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(WORKBENCH_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof WorkbenchView) view.refresh();
		}
		refreshBasesViews();
	}

	// ------------------------------------------------------------------- views

	async openWorkbench(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(WORKBENCH_VIEW_TYPE)[0];
		const leaf = existing ?? this.app.workspace.getLeaf("tab");
		if (!existing) {
			await leaf.setViewState({ type: WORKBENCH_VIEW_TYPE, active: true });
		}
		await this.app.workspace.revealLeaf(leaf);
	}

	async openEmailList(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(EMAIL_LIST_VIEW_TYPE)[0];
		const leaf = existing ?? this.app.workspace.getLeaf("tab");
		if (!existing) {
			await leaf.setViewState({ type: EMAIL_LIST_VIEW_TYPE, active: true });
		} else if (leaf.view instanceof EmailListView) {
			await leaf.view.refresh();
			// 顶部「邮件列表」按钮看到的是全部客户。
			leaf.view.setCustomerFilter(null);
		}
		await this.app.workspace.revealLeaf(leaf);
	}

	async openEmailListForCustomer(
		record: CustomerRecord,
		aiFilePath?: string | null,
	): Promise<void> {
		await this.openEmailList();
		const leaf = this.app.workspace.getLeavesOfType(EMAIL_LIST_VIEW_TYPE)[0];
		const view = leaf?.view;
		if (view instanceof EmailListView) {
			// 客户识别优先用该客户对应的 AI 文件路径，客户改名后仍能命中。
			view.setCustomerFilter({
				path: record.path,
				name: record.name,
				aiFilePath: aiFilePath ?? null,
			});
		}
	}

	async refreshEmailList(): Promise<void> {
		try {
			await this.emailStore.refresh();
		} catch (error) {
			console.error("[email-outreach] 刷新邮件失败", error);
		}
		for (const leaf of this.app.workspace.getLeavesOfType(EMAIL_LIST_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof EmailListView) await view.refresh();
		}
	}

	async openFile(path: string): Promise<void> {
		try {
			await this.adapter.openFile(path);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	openAIFile(path: string): void {
		void this.openFile(path);
	}

	getAIFile(path: string): CustomerAIFile | null {
		return this.emailStore.getFile(path);
	}

	getGenerationReport(records?: CustomerRecord[]): GenerationIndex {
		const customers = records ?? this.repo.list();
		return buildGenerationIndex(
			this.emailStore.listFiles().map(({ path, file }) => ({
				path,
				customerLink: file.customerLink,
				emails: file.emails,
				declaredEmailCount: file.declaredEmailCount,
			})),
			customers.map((record) =>
				customerGenerationInput(record, this.settings.linkPropertyName),
			),
		);
	}

	getGenerationIndex(
		records?: CustomerRecord[],
	): Map<string, CustomerGeneration> {
		return this.getGenerationReport(records).byCustomer;
	}

	getRow(key: string): EmailRow | null {
		return this.emailStore.findRow(key);
	}

	async refreshEmails(): Promise<void> {
		await this.refreshEmailList();
	}

	/** 读取客户笔记最新内容（绕过缓存，避免写入后读到旧内容）。 */
	async readCustomerContent(path: string): Promise<string> {
		const file = this.adapter.getFile(path);
		if (!file) throw new Error(`文件不存在：${path}`);
		return this.app.vault.read(file);
	}

	/** 写回客户笔记正文；联系人管理只改 `## 联系人` 区段。 */
	async writeCustomerContent(path: string, content: string): Promise<void> {
		await this.adapter.write(path, content);
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
	}

	/** 记下联系人表单里填过的岗位，下次作为下拉选项。 */
	rememberContactRole(role: string | null): void {
		const value = (role ?? "").trim();
		if (!value) return;
		const history = this.settings.contactRoleHistory ?? [];
		if (history.some((item) => item.toLowerCase() === value.toLowerCase())) {
			return;
		}
		this.settings.contactRoleHistory = [value, ...history].slice(0, 50);
		void this.saveSettings();
	}

	/** 记录对象：优先用工作台缓存，其次现场构造一个。 */
	private customerRecordFor(path: string): CustomerRecord {
		const cached = this.repo.find(path);
		if (cached) return cached;
		this.repo.invalidate();
		const refreshed = this.repo.find(path);
		if (refreshed) return refreshed;
		const file = this.adapter.getFile(path);
		return {
			path,
			name:
				file?.basename ??
				(path.split("/").pop() ?? path).replace(/\.md$/i, ""),
			fm: this.adapter.getFrontmatter(path) ?? {},
			tags: [],
			mtime: file?.stat?.mtime ?? 0,
		};
	}

	/**
	 * 解析当前打开文件对应的客户笔记：客户笔记本身，或 AI 开发信息文件
	 * 按 `customer` 双链反查。拿不到时给 Notice 并返回 null。
	 */
	private async activeCustomerRecord(): Promise<CustomerRecord | null> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") {
			new Notice("请先打开一个客户笔记");
			return null;
		}
		const fm = this.adapter.getFrontmatter(file.path) ?? {};
		const isAIFile =
			file.basename.includes(AI_FILE_SUFFIX) || fm["type"] === "AI开发信息";
		if (isAIFile) {
			const link = parseSingleWikilink(fm["customer"]);
			const resolved = link
				? this.adapter.resolveLinkPath(link, file.path)
				: null;
			if (!resolved) {
				new Notice("这个 AI 开发信息文件找不到对应的客户笔记");
				return null;
			}
			return this.customerRecordFor(resolved);
		}
		const customerDir = normalizeDir(this.settings.customerDir);
		const inCustomerDir =
			customerDir !== "" && file.path.startsWith(`${customerDir}/`);
		const content = await this.readCustomerContent(file.path);
		if (!inCustomerDir && !parseContacts(content).headingFound) {
			new Notice("请先打开一个客户笔记");
			return null;
		}
		return this.customerRecordFor(file.path);
	}

	/**
	 * ribbon 入口：管理当前打开文件对应客户笔记的联系人。
	 * 支持客户笔记本身，也支持当前打开的是 AI 开发信息文件（按 customer 双链反查）。
	 */
	async manageCurrentContacts(): Promise<void> {
		const record = await this.activeCustomerRecord();
		if (!record) return;
		await this.openContacts(record);
	}

	/** 命令面板入口：对当前客户手动触发联网查找联系人。 */
	async findContactsOnline(): Promise<void> {
		const record = await this.activeCustomerRecord();
		if (!record) return;
		this.openContactSearch(record);
	}

	// ------------------------------------------------------- 插入收件箱邮件

	private inboxPickSave: Promise<void> = Promise.resolve();

	/**
	 * 命令入口：把收件箱里某位联系人的一封邮件（主题 / 发件人 / 时间 / 正文 / 附件 / 内嵌图）
	 * 插到当前笔记的光标处。需编辑模式；客户笔记与 AI 开发信息文件都能触发。
	 */
	async insertInboxEmail(): Promise<void> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || view.getMode() !== "source" || !view.file) {
			new Notice("请以编辑模式打开客户笔记，把光标放到要插入的位置");
			return;
		}
		const editor: Editor = view.editor;
		const record = await this.activeCustomerRecord();
		if (!record) return;
		const config = this.imapConfig();
		if (!config) {
			const problems = getImapProblems(this.settings);
			new Notice(
				`IMAP 收件尚未配置完整：${problems.map((item) => item.label).join("、") || "配置不完整"}`,
				9000,
			);
			return;
		}
		const emails = await this.inboxEmailOptions(record);
		if (emails.length === 0) {
			new Notice("这个客户笔记里没有解析到联系人邮箱");
			return;
		}
		const state = await this.state.loadInboxPickState();
		const timezone = resolveTimezone(record.fm["地区"]).timezone;
		const ownSignatureText = htmlToPlainText(this.settings.emailSignatureHtml);
		const host: InboxPickHost = {
			customerName: record.name,
			customerPath: record.path,
			timezone,
			lookbackDays: INBOX_LOOKBACK_DAYS,
			contactEmails: emails,
			lastEmail: lastPickedEmail(state, record.path),
			rememberEmail: (email) => {
				this.inboxPickSave = this.inboxPickSave.then(() =>
					this.rememberInboxEmail(record.path, email),
				);
			},
			listMessages: async (address, includeRecipients, token) => {
				try {
					const transport = await createImapTransport(config);
					const result = await searchInboxByAddress(transport, config, {
						address,
						includeRecipients,
						limit: INBOX_LIST_LIMIT,
					});
					void this.state.appendInboxLog({
						at: isoNow(),
						action: "list",
						account: `${config.username}@${config.host}`,
						address,
						includeRecipients,
						mailboxCount: result.mailboxCount,
						attempts: result.attempts,
						hits: result.hits.length,
						warnings: result.warnings,
					});
					if (token.canceled) {
						return {
							messages: [],
							warnings: [],
							mailboxCount: result.mailboxCount,
							attempts: result.attempts,
						};
					}
					const warnings = [...result.warnings];
					return {
						messages: result.hits.map((item) => ({
							mailbox: item.mailbox,
							mailboxLabel:
								item.mailbox === "INBOX"
									? ""
									: decodeModifiedUtf7(item.mailbox),
							uid: item.uid,
							summary: parseHeaderSummary(item.headerRaw),
						})),
						warnings,
						mailboxCount: result.mailboxCount,
						attempts: result.attempts,
					};
				} catch (error) {
					const message = describeImapFailure(error).message;
					void this.state.appendInboxLog({
						at: isoNow(),
						action: "list",
						account: `${config.username}@${config.host}`,
						address,
						includeRecipients,
						error: message,
					});
					throw new Error(message);
				}
			},
			loadMessage: async (mailbox, uid, token) => {
				try {
					const transport = await createImapTransport(config);
					const raw = await fetchInboxMessage(transport, config, uid, mailbox);
					if (token.canceled) throw new Error("已取消");
					const parsed = parseInboxMessage(raw, { ownSignatureText });
					void this.state.appendInboxLog({
						at: isoNow(),
						action: "load",
						mailbox,
						uid,
						subject: parsed.subject,
						files: parsed.files.map((file) => file.fileName),
						warnings: parsed.warnings,
					});
					return parsed;
				} catch (error) {
					if (error instanceof Error && error.message === "已取消") {
						throw error;
					}
					const message = describeImapFailure(error).message;
					void this.state.appendInboxLog({
						at: isoNow(),
						action: "load",
						mailbox,
						uid,
						error: message,
					});
					throw new Error(message);
				}
			},
			saveFile: (file) => this.saveInboxAttachment(file),
		};
		new InboxPickModal(this.app, host, (text) => {
			const cursor = editor.getCursor();
			const lineText = editor.getLine(cursor.line) ?? "";
			editor.replaceSelection(padInsertBlock(text, lineText));
		}).open();
	}

	/** 当前客户笔记里的全部邮箱（失效的排后面、带状态说明）。 */
	private async inboxEmailOptions(
		record: CustomerRecord,
	): Promise<InboxPickEmailOption[]> {
		let content = "";
		try {
			content = await this.readCustomerContent(record.path);
		} catch {
			return [];
		}
		const parsed = parseContacts(content);
		const seen = new Set<string>();
		const usable: InboxPickEmailOption[] = [];
		const invalid: InboxPickEmailOption[] = [];
		for (const contact of parsed.contacts) {
			for (const email of contact.emails) {
				const key = email.trim().toLowerCase();
				if (!key || seen.has(key)) continue;
				seen.add(key);
				const status = invalidStatusOf(contact, key);
				const option: InboxPickEmailOption = {
					name: contact.name,
					email: key,
					statusLabel: status ?? "",
				};
				if (status) invalid.push(option);
				else usable.push(option);
			}
		}
		return [...usable, ...invalid];
	}

	/** 记住这次选中的邮箱（下次同一客户直接进它的邮件列表）。 */
	private async rememberInboxEmail(
		customerPath: string,
		email: string,
	): Promise<void> {
		try {
			const state = await this.state.loadInboxPickState();
			await this.state.saveInboxPickState(
				rememberInboxPick(state, customerPath, email),
			);
		} catch (error) {
			console.error("[email-outreach] 保存插入邮件上次选择失败", error);
		}
	}

	/** 把一个附件 / 内嵌图写到 vault（重名自动加序号），返回最终路径。 */
	private async saveInboxAttachment(file: InboxFile): Promise<string> {
		const path = this.uniqueAttachmentPath(file.path);
		await this.adapter.writeBinary(path, file.bytes);
		return path;
	}

	private uniqueAttachmentPath(preferred: string): string {
		if (!this.adapter.exists(preferred)) return preferred;
		const slash = preferred.lastIndexOf("/");
		const dir = slash >= 0 ? preferred.slice(0, slash + 1) : "";
		const base = slash >= 0 ? preferred.slice(slash + 1) : preferred;
		const dot = base.lastIndexOf(".");
		const stem = dot > 0 ? base.slice(0, dot) : base;
		const ext = dot > 0 ? base.slice(dot) : "";
		for (let n = 2; n < 1000; n++) {
			const candidate = `${dir}${stem}-${n}${ext}`;
			if (!this.adapter.exists(candidate)) return candidate;
		}
		return `${dir}${stem}-${Date.now()}${ext}`;
	}

	/** 联网查找联系人弹窗（命令与联系人管理弹窗共用）。 */
	openContactSearch(
		record: CustomerRecord,
		onWritten?: () => void,
	): void {
		new ContactSearchModal(
			this.app,
			record,
			this.contactSearchHost(record),
			onWritten,
		).open();
	}

	private contactSearchHost(record: CustomerRecord): ContactSearchHost {
		return {
			readCustomerContent: (path) => this.readCustomerContent(path),
			writeCustomerContent: (path, content) =>
				this.writeCustomerContent(path, content),
			rememberRole: (role) => this.rememberContactRole(role),
			loadKnowledge: async () => {
				try {
					const loaded = await this.knowledgeLoader.load();
					return loaded.bundle ?? null;
				} catch (error) {
					console.warn("[email-outreach] 联网查找：读取 AI 指令文件失败", error);
					return null;
				}
			},
			loadContactSearchGuide: () => this.loadContactSearchGuide(),
			loadCustomerPayload: async (target) => {
				const payload = await this.repo.load(
					target,
					Math.max(500, this.settings.truncateBodyChars),
				);
				return {
					frontmatterText: payload.frontmatterText,
					contactSection: payload.contactSection,
					bodyExcerpt: payload.bodyExcerpt,
					bodyTruncated: payload.bodyTruncated,
				};
			},
			runWebSearch: (queries, token) =>
				runWebSearch(defaultSearchProvider(() => this.settings), queries, token),
			requestExtraction: ({ user, token, label }) =>
				this.client.complete(
					CONTACT_SEARCH_SYSTEM_PROMPT,
					user,
					token,
					{
						kind: "contact-search",
						label,
						customerName: record.name,
						customerPath: record.path,
					},
				),
		};
	}

	/** 设置页「测试联网搜索」：用 DeepSeek Search API 发一条测试查询。 */
	async testWebSearch(): Promise<string> {
		const provider = defaultSearchProvider(() => this.settings);
		const result = await runWebSearch(
			provider,
			["PPE gloves manufacturer contact email"],
			{ canceled: false },
		);
		if (result.hits.length === 0) {
			const detail = result.warnings.join("；") || "没有返回来源";
			throw new Error(detail);
		}
		return `联网搜索可用：取到 ${result.hits.length} 条来源（${result.hits[0]!.url}）`;
	}

	/**
	 * 联网查找联系人的可编辑指导（找谁 / 保留谁 / 排序 / 数量）。
	 * 只读主文件本身，不展开其中的双链文章；未配置、解析不到或读失败时
	 * 回退内置默认（读失败带 warning，不阻断查找）。
	 */
	private async loadContactSearchGuide(): Promise<{
		text: string;
		warnings: string[];
	}> {
		const rawPath = this.settings.contactSearchInstructionFile.trim();
		if (!rawPath) return resolveContactSearchGuide(null);
		const resolution = this.knowledgeLoader.resolveMainFile(rawPath);
		if (!resolution.file) {
			const detail =
				resolution.duplicates.length > 0
					? `同名文件有多个：${resolution.duplicates.join("、")}`
					: "找不到文件";
			return {
				text: DEFAULT_CONTACT_SEARCH_GUIDE,
				warnings: [
					`联网查找指导文件（${rawPath}）读取失败：${detail}；本次改用内置默认指导`,
				],
			};
		}
		try {
			const content = await this.app.vault.cachedRead(resolution.file);
			return resolveContactSearchGuide(content);
		} catch (error) {
			console.warn("[email-outreach] 联网查找：读取指导文件失败", error);
			return {
				text: DEFAULT_CONTACT_SEARCH_GUIDE,
				warnings: [
					`联网查找指导文件读取失败：${
						error instanceof Error ? error.message : String(error)
					}；本次改用内置默认指导`,
				],
			};
		}
	}

	async openContacts(record: CustomerRecord): Promise<void> {
		new ContactModal(
			this.app,
			record,
			{
				readCustomerContent: (path) => this.readCustomerContent(path),
				writeCustomerContent: (path, content) =>
					this.writeCustomerContent(path, content),
				roleHistory: () => this.settings.contactRoleHistory.slice(),
				rememberRole: (role) => this.rememberContactRole(role),
				onEffectiveContact: () => this.promoteProgressToEffective(record.path),
				startContactSearch: (onWritten) =>
					this.openContactSearch(record, onWritten),
			},
			() => {
				void this.openFile(record.path);
			},
		).open();
	}

	/** 客户进度是否已过开发阶段（`3.有效沟通` 起、或「不开发」这类人工结论）：不再联系。 */
	private isDormantCustomer(customer: CustomerRecord | null): boolean {
		if (!customer) return false;
		return isDormantProgress(customer.fm[CONTACT_LOG_PROGRESS_KEY]);
	}

	/** 按客户笔记名（邮件列表行的 `customerName`）查进度是否已过开发阶段。 */
	private isDormantCustomerName(customerName: string): boolean {
		const name = customerName.trim();
		if (!name) return false;
		const record = this.repo.list().find((item) => item.name === name);
		return this.isDormantCustomer(record ?? null);
	}

	/** 该邮件所在客户的进度是否已过开发阶段（停自动发送用）。 */
	isCustomerDormant(row: EmailRow): boolean {
		return this.isDormantCustomerName(row.customerName);
	}

	/**
	 * 客户已过开发阶段：未发送的邮件改为 Cancelled，并按原有策略删除
	 * `## 发送提醒` 里未完成的任务（含邮件主任务与所有渠道任务）。
	 * 只返回内容不直接写盘，调用方一次写入。
	 */
	private cancelDormantContent(content: string): {
		content: string;
		emails: number;
		tasks: number;
		changed: boolean;
	} {
		const cancelled = cancelUnsentEmailsInContent(content);
		const cleaned = removePendingRemindersInContent(cancelled.content);
		return {
			content: cleaned.content,
			emails: cancelled.cancelledEmails,
			tasks: cleaned.removed,
			changed: cleaned.content !== content,
		};
	}

	/**
	 * 客户已过开发阶段时，一次写盘取消未发送邮件并清理未完成提醒。
	 * 返回取消的邮件数与删除的任务数；不需要改或改不了时返回 0。
	 */
	private async sweepDormantPlan(aiFilePath: string): Promise<{
		emails: number;
		tasks: number;
	}> {
		let content: string;
		try {
			content = await this.adapter.read(aiFilePath);
		} catch (error) {
			console.warn("[email-outreach] 读取 AI 文件失败", aiFilePath, error);
			return { emails: 0, tasks: 0 };
		}
		try {
			const parsed = parseCustomerAIFile(content);
			const customer = await this.resolveCustomer(
				aiFilePath,
				parsed.file.customerLink,
			);
			if (!this.isDormantCustomer(customer)) return { emails: 0, tasks: 0 };
			const result = this.cancelDormantContent(content);
			if (!result.changed) return { emails: 0, tasks: 0 };
			await this.adapter.write(aiFilePath, result.content);
			return { emails: result.emails, tasks: result.tasks };
		} catch (error) {
			console.warn("[email-outreach] 取消失效客户的未完成计划失败", aiFilePath, error);
			return { emails: 0, tasks: 0 };
		}
	}

	/**
	 * 联系人里某个联系方式被标了 `#联系状态/有效沟通`：把客户进度改成 `3.有效沟通`。
	 * 只向前推（已到报价/样品/订单等不动），不改最近联系时间，也不动其它字段。
	 * 推进后客户就不再联系：立即把该客户未发送邮件与未完成提醒标为已取消。
	 */
	private async promoteProgressToEffective(
		customerPath: string,
	): Promise<void> {
		let changed = false;
		let previous = "";
		try {
			await this.adapter.updateFrontmatter(customerPath, (frontmatter) => {
				const result = applyEffectiveContactProgress(frontmatter);
				changed = result.changed;
				previous = result.previous;
			});
		} catch (error) {
			new Notice(
				`写客户进度失败：${
					error instanceof Error ? error.message : String(error)
				}`,
				9000,
			);
			return;
		}
		if (changed) {
			new Notice(
				`已把客户进度${previous ? `从「${previous}」` : ""}改为「${CONTACT_LOG_PROGRESS_EFFECTIVE}」`,
			);
		} else if (previous) {
			new Notice(`客户进度已是「${previous}」，未改动`);
		}
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
		// 进度到「有效沟通」就不再联系：取消未发送邮件与未完成提醒。
		await this.sweepDormantPlanForCustomer(customerPath);
	}

	/** 按客户笔记找到 AI 开发信息文件，再取消未完成计划与提醒。 */
	private async sweepDormantPlanForCustomer(
		customerPath: string,
	): Promise<void> {
		try {
			const customer = this.customerRecordFor(customerPath);
			if (!this.isDormantCustomer(customer)) return;
			const propertyName = this.settings.linkPropertyName || "AI开发信息";
			const target = parseSingleWikilink(customer.fm[propertyName]);
			const aiPath = target
				? this.adapter.resolveLinkPath(target, customerPath)
				: null;
			if (!aiPath) return;
			const result = await this.sweepDormantPlan(aiPath);
			if (result.emails > 0 || result.tasks > 0) {
				await this.emailStore.refresh();
				this.refreshWorkbenchViews();
				await this.refreshEmailList();
				const parts: string[] = [];
				if (result.emails > 0) parts.push(`取消 ${result.emails} 封邮件`);
				if (result.tasks > 0) parts.push(`清理 ${result.tasks} 条未完成提醒`);
				new Notice(`客户已在后续阶段，已${parts.join("、")}`);
			}
		} catch (error) {
			console.warn("[email-outreach] 取消失效客户的未完成计划失败", customerPath, error);
		}
	}

	/**
	 * 手动命令：修正历史数据。只处理联系人区段实际带 `#联系状态/有效沟通`
	 * 标签的客户（不看单独的进度字段），把未发送邮件改为 Cancelled，并把该
	 * 客户所有未完成的邮件/渠道提醒标为已取消；幂等。
	 */
	async fixEffectiveContactHistory(): Promise<void> {
		if (this.isRunning()) {
			new Notice("生成任务正在运行，完成后再修正历史数据。");
			return;
		}
		const propertyName = this.settings.linkPropertyName || "AI开发信息";
		const warnings: string[] = [];
		const seenAiPaths = new Set<string>();
		const changes: Array<{
			path: string;
			customerName: string;
			content: string;
			emails: number;
			tasks: number;
		}> = [];
		let effectiveCustomers = 0;
		let totalEmails = 0;
		let totalTasks = 0;

		for (const customer of this.repo.list(true)) {
			let note: string;
			try {
				note = await this.adapter.read(customer.path);
			} catch (error) {
				warnings.push(`${customer.name}：读取客户笔记失败`);
				continue;
			}
			const contacts = parseContacts(note).contacts;
			if (!hasEffectiveContactStatus(contacts)) continue;
			effectiveCustomers++;
			const target = parseSingleWikilink(customer.fm[propertyName]);
			const aiPath = target
				? this.adapter.resolveLinkPath(target, customer.path)
				: null;
			if (!aiPath) {
				warnings.push(`${customer.name}：找不到 AI 开发信息文件`);
				continue;
			}
			if (seenAiPaths.has(aiPath)) continue;
			seenAiPaths.add(aiPath);
			let aiContent: string;
			try {
				aiContent = await this.adapter.read(aiPath);
			} catch (error) {
				warnings.push(`${customer.name}：读取 AI 开发信息文件失败`);
				continue;
			}
			const result = this.cancelDormantContent(aiContent);
			if (!result.changed) continue;
			changes.push({
				path: aiPath,
				customerName: customer.name,
				content: result.content,
				emails: result.emails,
				tasks: result.tasks,
			});
			totalEmails += result.emails;
			totalTasks += result.tasks;
		}

		if (warnings.length > 0) {
			console.warn("[email-outreach] 历史待办修正提示", warnings);
		}
		if (changes.length === 0) {
			const reason =
				effectiveCustomers === 0
					? "没有找到带 #联系状态/有效沟通 标签的客户"
					: `找到 ${effectiveCustomers} 家带有效沟通标签的客户，但没有需要修正的未完成计划`;
			new Notice(
				warnings.length > 0
					? `${reason}（${warnings.length} 个文件跳过，详见控制台）`
					: reason,
			);
			return;
		}

		const confirmed = await confirm(this.app, {
			title: "修正已有效沟通客户的历史待办",
			confirmText: "确认修正",
			build: (container) => {
				container.createEl("p", {
					text: `将修正 ${changes.length} 个 AI 开发信息文件：取消 ${totalEmails} 封未发送邮件、清理 ${totalTasks} 条未完成提醒（含邮件主任务与渠道任务）。`,
				});
				container.createEl("p", {
					cls: "eo-muted",
					text: "只处理联系人区段实际带 #联系状态/有效沟通 标签的客户；已发送/已拒绝邮件与已完成提醒不动。邮件改为「已取消」状态，未完成的邮件/渠道提醒按原有策略删除，可重复执行。",
				});
				if (warnings.length > 0) {
					container.createEl("p", {
						cls: "eo-warning-box",
						text: `有 ${warnings.length} 个文件/客户被跳过，详见控制台。`,
					});
				}
				const list = container.createEl("ul");
				for (const change of changes.slice(0, 5)) {
					list.createEl("li", {
						text: `${change.customerName}：取消 ${change.emails} 封邮件 / 清理 ${change.tasks} 条提醒`,
					});
				}
				if (changes.length > 5) {
					container.createEl("p", {
						cls: "eo-muted",
						text: `等 ${changes.length} 个文件`,
					});
				}
			},
		});
		if (!confirmed) return;

		let written = 0;
		let writtenEmails = 0;
		let writtenTasks = 0;
		let failed = 0;
		for (const change of changes) {
			try {
				await this.adapter.write(change.path, change.content);
				written++;
				writtenEmails += change.emails;
				writtenTasks += change.tasks;
			} catch (error) {
				failed++;
				warnings.push(`${change.customerName}：写入 AI 文件失败`);
				console.error(
					"[email-outreach] 写入历史待办修正失败",
					change.path,
					error,
				);
			}
		}
		if (written > 0) {
			await this.emailStore.refresh();
			this.repo.invalidate();
			this.refreshWorkbenchViews();
			await this.refreshEmailList();
		}
		if (warnings.length > 0) {
			console.warn("[email-outreach] 历史待办修正提示", warnings);
		}
		const parts = [
			`已修正 ${written} 个 AI 文件：取消 ${writtenEmails} 封邮件、清理 ${writtenTasks} 条提醒`,
		];
		if (failed > 0) parts.push(`${failed} 个写入失败`);
		if (warnings.length > 0) {
			parts.push(`${warnings.length} 个文件/客户被跳过（详见控制台）`);
		}
		new Notice(parts.join("；"), failed > 0 ? 9000 : undefined);
	}

	// ------------------------------------------------------- 收件（IMAP）查退信

	private bounceCheckInFlight: Promise<string> | null = null;

	/** 启动后查一次 + 之后每 30 分钟查一次（都可以在设置里关掉）。 */
	private startBounceChecks(): void {
		const run = (): void => {
			if (!this.settings.imapEnabled) return;
			void this.checkBounces().catch((error: unknown) => {
				console.error("[email-outreach] 检查退信失败", error);
			});
		};
		run();
		this.registerInterval(window.setInterval(run, 30 * 60 * 1000));
	}

	private imapConfig(): ImapConfig | null {
		const settings = this.settings;
		if (getImapProblems(settings).length > 0) return null;
		const auth = resolveImapAuth(settings);
		return {
			host: settings.imapHost.trim(),
			port: settings.imapPort,
			security: settings.imapSecurity,
			username: auth.username,
			password: auth.password,
			timeoutMs: settings.smtpTimeoutMs,
			clientName:
				settings.smtpFromEmail.trim().split("@")[1]?.trim() ||
				"obsidian-email-outreach",
		};
	}

	/** 设置页「测试连接」：登录 → 打开 INBOX，返回一句话结果。 */
	async testImap(): Promise<string> {
		const problems = getImapProblems(this.settings);
		if (problems.length > 0) {
			return `IMAP 尚未配置完整：${problems.map((item) => item.label).join("、")}`;
		}
		const config = this.imapConfig();
		if (!config) return "IMAP 配置不完整";
		try {
			await imapTestConnection(await createImapTransport(config), config);
			return `IMAP 连接成功（${config.host}:${config.port}，已登录 ${config.username}）`;
		} catch (error) {
			return describeImapFailure(error).message;
		}
	}

	/** 设置页按钮 / 命令面板：手动检查一次退信。 */
	async checkBouncesNow(): Promise<string> {
		return await this.checkBounces({ manual: true });
	}

	/**
	 * 读 INBOX 最近（或上次之后）的邮件，只解析退信，把认出的失效地址写进客户笔记的
	 * `#联系状态/…` 标签。返回一句话结果（也会在手动/有新标记时弹 Notice）。
	 */
	async checkBounces(options: { manual?: boolean } = {}): Promise<string> {
		if (this.bounceCheckInFlight) return await this.bounceCheckInFlight;
		const promise = this.runBounceCheck(options);
		this.bounceCheckInFlight = promise;
		try {
			return await promise;
		} finally {
			this.bounceCheckInFlight = null;
		}
	}

	private async runBounceCheck(options: { manual?: boolean }): Promise<string> {
		const problems = getImapProblems(this.settings);
		if (problems.length > 0) {
			const message = `IMAP 收件尚未配置完整：${problems
				.map((item) => item.label)
				.join("、")}`;
			if (options.manual) new Notice(message, 9000);
			return message;
		}
		const config = this.imapConfig();
		if (!config) return "IMAP 配置不完整";
		if (this.running) {
			const message = "生成任务正在运行，稍后再检查退信";
			if (options.manual) new Notice(message);
			return message;
		}

		const now = new Date();
		const lookbackDays = clampBounceLookbackDays(this.settings.bounceLookbackDays);
		const cutoff = firstLookbackDate(now, lookbackDays);
		// 只查「最近 N 天内真的发过邮件、而且还没被标失效」的地址：
		// 没发过的不去查，已经标过的不重复查。
		const candidates = this.bounceCandidates(cutoff);
		const key = bounceAccountKey(config.username, config.host);
		const state = await this.state.loadBounceCheckState();
		// 手动检查按回溯窗口重扫（忽略 lastUid 进度），否则规则修好后之前读过但没认出来的退信永远不会再看。
		const sinceUid = bounceScanCursor(state, key, options.manual === true);
		let result;
		try {
			result = await fetchInboxMessages(
				await createImapTransport(config),
				config,
				{
					sinceUid,
					sinceDate: cutoff,
					limit: BOUNCE_MAX_MESSAGES_PER_RUN,
				},
			);
		} catch (error) {
			const failure = describeImapFailure(error);
			console.error("[email-outreach] 检查退信失败", error);
			const message = `检查退信失败：${failure.message}`;
			if (options.manual) new Notice(message, 10000);
			return message;
		}

		// 认出退信里的地址 → 状态（同一个地址只取第一条判定）。
		const found = new Map<string, ContactStatusValue>();
		for (const message of result.messages) {
			for (const entry of parseBounceReport(message.raw)) {
				if (!found.has(entry.address)) found.set(entry.address, entry.status);
			}
		}
		const marked: Array<{ address: string; status: ContactStatusValue }> = [];
		let skipped = 0;
		for (const [address, status] of found) {
			if (!candidates.has(address)) {
				skipped++;
				continue;
			}
			const customers = await this.markBouncesForAddress(address, status);
			if (customers.length > 0) marked.push({ address, status });
			else skipped++;
		}

		// 只有这一轮真的读完、写完才推进进度。
		const nextState =
			result.lastUid !== null
				? advanceBounceCursor(state, key, result.lastUid)
				: touchBounceCheck(state, key);
		await this.state.saveBounceCheckState(nextState);

		const checked = result.messages.length;
		const skippedNote =
			skipped > 0
				? `（跳过 ${skipped} 个超出最近 ${lookbackDays} 天发信范围或已标记的地址）`
				: "";
		const message =
			checked === 0
				? "收件箱里没有需要检查的新邮件"
				: marked.length > 0
					? `已从 ${checked} 封退信里标记 ${marked.length} 个失效邮箱：${marked
							.map((item) => `${item.address}（${item.status}）`)
							.join("、")}${skippedNote}`
					: `检查了 ${checked} 封邮件，没有新的失效邮箱${skippedNote}`;
		if (options.manual || marked.length > 0) {
			new Notice(message, marked.length > 0 || options.manual ? 9000 : undefined);
		}
		if (marked.length > 0) {
			this.repo.invalidate();
			this.refreshWorkbenchViews();
			await this.refreshEmailList();
		}
		return message;
	}

	/**
	 * 退信检查的候选地址：最近（`cutoff` 之后）真的发过邮件、且当前还没被标失效的。
	 * 已经标记过的不再重复查。
	 */
	private bounceCandidates(cutoff: Date): Set<string> {
		const records: SentRecordLike[] = [];
		for (const { file } of this.emailStore.listFiles()) {
			for (const record of file.emails) {
				records.push({
					email: record.email,
					sent: record.sent,
					sentAt: record.sentAt,
				});
			}
		}
		const recent = recentlySentRecipients(records, cutoff);
		const alreadyInvalid = new Set(
			this.invalidIndex.allMarks().map((mark) => mark.email),
		);
		const out = new Set<string>();
		for (const email of recent) {
			if (alreadyInvalid.has(email)) continue;
			out.add(email);
		}
		return out;
	}

	/** 把某个失效地址写进所有含它的客户笔记（返回被改动的客户名）。 */
	private async markBouncesForAddress(
		address: string,
		status: ContactStatusValue,
	): Promise<string[]> {
		const dir = normalizeDir(this.settings.customerDir);
		if (!dir) return [];
		const target = address.trim().toLowerCase();
		const touched: string[] = [];
		for (const file of this.adapter.listMarkdown(dir)) {
			let content: string;
			try {
				content = await this.adapter.read(file.path);
			} catch {
				continue;
			}
			const parsed = parseContacts(content);
			const hasEmail = parsed.contacts.some((contact) =>
				contact.emails.some((item) => item.toLowerCase() === target),
			);
			if (!hasEmail) continue;
			// 已经有失效状态就不重复写（保留原来的分类）。
			const alreadyInvalid = parsed.contacts.some(
				(contact) => invalidStatusOf(contact, target) !== null,
			);
			if (alreadyInvalid) continue;
			const result = setContactStatusInContent(content, { kind: "email", value: target }, status);
			if (!result.changed) continue;
			await this.adapter.write(file.path, result.content);
			await this.invalidIndex.refreshFile(file.path);
			touched.push(file.basename.replace(/\.md$/i, ""));
		}
		return touched;
	}

	openEmailDetail(key: string): void {
		const row = this.emailStore.findRow(key);
		if (!row) {
			void this.refreshEmailList().then(() => {
				const refreshed = this.emailStore.findRow(key);
				if (!refreshed) {
					new Notice("找不到这封邮件，可能文件已被删除");
					return;
				}
				new EmailDetailModal(this.app, refreshed, this).open();
			});
			return;
		}
		new EmailDetailModal(this.app, row, this).open();
	}

	// -------------------------------------------------------------------- run

	async runTasks(records: CustomerRecord[]): Promise<void> {
		if (this.running) {
			new Notice("上一次生成还在进行中，请等它结束");
			return;
		}
		const problems = getConfigProblems(this.settings);
		if (problems.length > 0) {
			new Notice(
				"配置不完整，无法执行：\n" +
					problems.map((problem) => `· ${problem.label}：${problem.message}`).join("\n"),
				9000,
			);
			return;
		}
		let chosen = records.filter((record) => this.selected.has(record.path));
		if (chosen.length === 0) {
			new Notice("请先在客户列表里勾选客户");
			return;
		}

		this.running = true;
		this.refreshWorkbenchViews();
		let skippedByCooldown = 0;
		try {
			// 冷却判断是「用户意图」问题，放在入口，三个入口都覆盖。
			const cooldown = await this.splitByCooldown(chosen);
			if (cooldown.cooling.length > 0) {
				const choice = await confirmChoice(this.app, {
					title: "生成开发邮件",
					primaryText:
						cooldown.runnable.length > 0
							? `跳过并生成 ${cooldown.runnable.length} 家`
							: "知道了",
					secondaryText: "仍然全部生成",
					build: (container) => {
						container.createEl("p", {
							text: `已选 ${chosen.length} 家，其中 ${cooldown.cooling.length} 家在 ${this.settings.generateCooldownHours} 小时内生成过：`,
						});
						const list = container.createEl("ul");
						for (const record of cooldown.cooling.slice(0, 12)) {
							list.createEl("li", {
								text: this.describeCooling(record, cooldown),
							});
						}
						if (cooldown.cooling.length > 12) {
							list.createEl("li", {
								text: `… 另外 ${cooldown.cooling.length - 12} 家`,
							});
						}
						container.createEl("p", {
							text:
								cooldown.runnable.length > 0
									? `将跳过这 ${cooldown.cooling.length} 家，只处理其余 ${cooldown.runnable.length} 家。`
									: "所选客户都在冷却窗口内。",
						});
						if (cooldown.unknownCount > 0) {
							container.createEl("p", {
								cls: "eo-muted",
								text: `另有 ${cooldown.unknownCount} 家无法判断最近生成时间，且没有上次生成记录，不拦截。`,
							});
						}
						container.createEl("p", {
							cls: "eo-muted",
							text: `冷却窗口可在设置里调整（当前 ${this.settings.generateCooldownHours} 小时，0 表示关闭）。`,
						});
					},
				});
				if (choice === null) return;
				if (choice === "secondary") {
					// 显式覆盖：冷却中的客户也一起跑。
					chosen = cooldown.all;
				} else {
					skippedByCooldown = cooldown.cooling.length;
					chosen = cooldown.runnable;
					if (chosen.length === 0) {
						new Notice("所选客户都在冷却窗口内，已全部跳过");
						return;
					}
				}
			}

			let languageOverrides = new Map<string, string>();
			const unknown = chosen.filter(
				(record) => !guessLanguage(record.fm["地区"]),
			);
			if (unknown.length > 0) {
				const result = await new LanguageModal(this.app, unknown).openAndWait();
				if (result === null) return;
				languageOverrides = result;
			}

			let knowledge: KnowledgeBundle;
			try {
				const loaded = await this.knowledgeLoader.load();
				if (!loaded.bundle) {
					throw new Error(loaded.errors.join("；") || "知识库加载失败");
				}
				knowledge = loaded.bundle;
			} catch (error) {
				new Notice(
					`知识库加载失败：${error instanceof Error ? error.message : String(error)}`,
					9000,
				);
				return;
			}

			const greetingKnowledge = await this.loadGreetingKnowledge();

			// 已经用冷却弹窗确认过的批次不再弹第二个确认框。
			if (cooldown.cooling.length === 0) {
				const reach = await this.repo.loadContactReachTotal(chosen);
				const confirmed = await confirm(this.app, {
					title: "生成开发邮件",
					confirmText: `开始生成（${chosen.length} 家客户）`,
					build: (container) => {
						container.createEl("p", { text: `客户数量：${chosen.length} 家` });
						for (const line of describeContactReachCounts(reach)) {
							container.createEl("p", { text: line });
						}
						container.createEl("p", {
							cls: "eo-muted",
							text: `知识库：${knowledge.mainPath} + ${knowledge.articles.length} 篇关联文章（${knowledge.totalChars} 字）`,
						});
					},
				});
				if (!confirmed) return;
			}

			const token = { canceled: false };
			const progress = new ProgressModal(this.app);
			progress.setOnCancel(() => {
				token.canceled = true;
			});
			progress.setMessage("正在准备…", `${chosen.length} 家客户`);
			progress.open();

			const pipeline = new Pipeline({
				settings: this.settings,
				knowledge,
				adapter: this.adapter,
				repo: this.repo,
				client: this.client,
				state: this.state,
				channelConfigs: this.settings.channelConfigs,
				channelGreetingsEnabled: this.settings.channelGreetingEnabled,
				greetingKnowledge: greetingKnowledge.bundles,
				greetingKnowledgeErrors: greetingKnowledge.errors,
			});

			let outcome: RunOutcome;
			try {
				outcome = await pipeline.run({
					customers: chosen,
					languageOverrides,
					token,
					onProgress: (event) => {
						progress.setMessage(
							`${event.phase} · ${event.customerName}`,
							`${Math.min(event.index + 1, event.total)} / ${event.total}`,
						);
					},
				});
			} catch (error) {
				if (error instanceof CanceledError) {
					new Notice("已取消");
					return;
				}
				new Notice(
					`执行失败：${error instanceof Error ? error.message : String(error)}`,
					9000,
				);
				return;
			} finally {
				progress.close();
			}

			await this.persistDevStatus(outcome.results);
			this.refreshWorkbenchViews();
			await this.refreshEmailList();
			if (outcome.errors.length > 0) {
				console.error("[email-outreach] 本次执行错误", outcome.errors);
			}

			const summary = summarizeRunStatuses(this.lastRunStatusFile?.customers ?? {});
			const parts: string[] = [];
			if (summary.generatedCustomers > 0) {
				if (summary.generatedEmailCount > 0) {
					parts.push(
						`已生成 ${summary.generatedEmailCount} 封（${summary.generatedCustomers} 家）`,
					);
				}
				if (summary.greetingCount > 0) {
					parts.push(`破冰文案 ${summary.greetingCount} 条`);
				}
				if (
					summary.generatedEmailCount === 0 &&
					summary.greetingCount === 0
				) {
					parts.push(`已处理 ${summary.generatedCustomers} 家`);
				}
			}
			if (summary.noContact > 0) {
				parts.push(`${summary.noContact} 家无可用联系人`);
			}
			if (summary.noSuitable > 0) {
				parts.push(`${summary.noSuitable} 家未找到合适联系人`);
			}
			if (summary.failed > 0) {
				parts.push(`${summary.failed} 家失败，详情见开发状态列和控制台`);
			}
			if (skippedByCooldown > 0) {
				parts.push(
					`跳过 ${skippedByCooldown} 家（${this.settings.generateCooldownHours} 小时内已生成）`,
				);
			}
			if (outcome.canceled) {
				parts.push("已取消，已完成的内容已保存");
			}
			new Notice(parts.length > 0 ? parts.join("；") : "本次没有生成邮件", 9000);
		} finally {
			this.running = false;
			this.refreshWorkbenchViews();
		}
	}

	/**
	 * 把勾选客户分成「冷却中」与「可生成」。
	 *
	 * 锚点取 max(AI 文件的最近生成时间, 上次「已生成」尝试的时间)：
	 * AI 文件被删/损坏时仍能拦住 24h 内的重复生成。
	 */
	private async splitByCooldown(
		chosen: CustomerRecord[],
	): Promise<{
		all: CustomerRecord[];
		cooling: CustomerRecord[];
		runnable: CustomerRecord[];
		unknownCount: number;
		index: Map<string, CustomerGeneration>;
		now: Date;
	}> {
		// 用最新 AI 文件建索引，不信任可能过期的内存缓存。
		await this.refreshEmailList();
		const index = this.getGenerationIndex(this.repo.list(true));
		const now = new Date();
		const hours = this.settings.generateCooldownHours;
		const cooling: CustomerRecord[] = [];
		const runnable: CustomerRecord[] = [];
		let unknownCount = 0;
		for (const record of chosen) {
			const info = index.get(record.path);
			const attempt = this.getCustomerDevStatus(record.path);
			// 只有 AI 文件不可用时，才用上次「已生成」记录兜底；
			// 文件里有邮件但全被拒绝时，视为用户显式放弃，不拦截。
			const aiUnavailable =
				!info || info.state !== "known" || info.totalEmailCount === 0;
			const fallbackMs =
				aiUnavailable && attempt?.kind === "generated"
					? parseGenerationTime(attempt.at)
					: null;
			if (withinCooldown(info, now, hours, fallbackMs)) {
				cooling.push(record);
				continue;
			}
			if ((!info || info.state === "unknown") && attempt?.kind !== "generated") {
				unknownCount++;
			}
			runnable.push(record);
		}
		return { all: chosen, cooling, runnable, unknownCount, index, now };
	}

	private describeCooling(
		record: CustomerRecord,
		cooldown: { index: Map<string, CustomerGeneration>; now: Date },
	): string {
		const info = cooldown.index.get(record.path);
		const age = formatGenerationAge(info, cooldown.now);
		if (!info || info.totalEmailCount === 0) {
			const attempt = this.getCustomerDevStatus(record.path);
			const suffix =
				attempt?.kind === "generated"
					? "（AI 文件缺失或无法解析，按上次生成记录判断）"
					: "";
			return `${record.name} · ${age}${suffix}`;
		}
		return `${record.name} · ${age} · 有效 ${info.emailCount} 封 / 共 ${info.totalEmailCount} 封`;
	}

	// -------------------------------------------------------------- email flow

	async saveEmailDraft(row: EmailRow, draft: EmailDraftValues): Promise<void> {
		const content = await this.adapter.read(row.filePath);
		const parsed = parseCustomerAIFile(content);
		const record = parsed.file.emails.find(
			(item) => item.id === row.record.id,
		);
		if (!record) throw new Error("AI 文件中找不到这封邮件");
		if (record.sent) throw new Error("已发送邮件不能再修改");
		if (record.status === "Cancelled") {
			throw new Error("已取消邮件不能再修改");
		}
		const updated = applyEmailDraft(record, draft, { accept: false });
		if (updated === record) {
			new Notice("没有需要保存的修改");
			return;
		}
		const lostAcceptance = record.status === "Accepted";
		await this.emailStore.saveRecord(
			row.filePath,
			updated,
			this.reminderRemoval(record.id),
		);
		new Notice(
			lostAcceptance
				? "已保存修改，内容有变化，需要重新验收"
				: "已保存修改",
		);
		await this.refreshEmailList();
	}

	async regenerateEmail(
		row: EmailRow,
		comment: string,
		onProgress?: (event: RegenerateProgressEvent) => void,
	): Promise<boolean> {
		const report = (
			step: string,
			detail?: string,
			fraction?: number,
		): void => {
			onProgress?.({ step, detail, fraction });
		};
		const problems = getConfigProblems(this.settings);
		if (problems.length > 0) {
			new Notice(problems.map((problem) => problem.message).join("\n"));
			return false;
		}
		report("读取输出目录里已保存的版本", row.filePath, 0.05);
		// 重新生成只认输出目录里的真实内容；界面里未保存的编辑一律不参与。
		const content = await this.adapter.read(row.filePath);
		const parsed = parseCustomerAIFile(content);
		const record = parsed.file.emails.find((item) => item.id === row.record.id);
		if (!record) throw new Error("AI 文件中找不到这封邮件");
		if (record.status === "Cancelled") {
			throw new Error("已取消邮件不能再重新生成");
		}
		const version = currentEmailVersion(record);
		report(
			"准备客户资料",
			`已保存版本 v${version} · ${record.subject || "（无 Subject）"}`,
			0.12,
		);
		const customer = await this.resolveCustomer(row.filePath, parsed.file.customerLink);
		if (!customer) throw new Error("客户文件链接失效，无法重新生成");
		if (this.isDormantCustomer(customer)) {
			throw new Error("客户已过开发阶段（不再联系），不能重新生成邮件");
		}
		const loaded = await this.knowledgeLoader.load();
		if (!loaded.bundle) throw new Error("知识库加载失败");
		const payload = await this.repo.load(
			customer,
			Math.max(500, this.settings.truncateBodyChars),
		);
		const allContacts = payload.contacts.contacts;
		const focusContact = findContactByEmail(
			allContacts,
			record.email,
			record.contact,
		);
		if (focusContact && isDepartedContact(focusContact)) {
			throw new Error("原联系人备注已标记离职，无需联系，无法重新生成");
		}
		if (!focusContact || usableEmails(focusContact).length === 0) {
			throw new Error("找不到原邮件联系人的可用邮箱，无法重新生成（若邮箱被标了失效状态请先改掉标签）");
		}
		// 已离职联系人不出现在提示词和校验上下文里。
		const contacts = allContacts.filter(
			(contact) => !isDepartedContact(contact),
		);
		const companyDomain = companyEmailDomainFromFrontmatter(customer.fm);
		const validationContext = {
			contactIds: new Set(contacts.map((contact) => contact.id)),
			contactEmails: new Map(
				contacts.map((contact) => {
					const plan = selectPrimaryAndCcEmails(contact, companyDomain);
					const ordered = plan.primary
						? [plan.primary, ...plan.cc]
						: usableEmails(contact);
					return [contact.id, ordered];
				}),
			),
			maxBodyChars: 8000,
		};
		const promptCustomer: PromptCustomer = {
			name: customer.name,
			path: customer.path,
			frontmatterText: payload.frontmatterText,
			contactSection: payload.contactSection,
			bodyExcerpt: payload.bodyExcerpt,
			bodyTruncated: payload.bodyTruncated,
		};
		const language: LanguageRequirement | null = record.language
			? {
					code: record.language,
					label: record.languageLabel || languageLabel(record.language),
					confidence: "high",
					source: "原邮件语言",
				}
			: null;
		const regenHistory = sendHistoryFrom(
			customer.fm,
			parsed.file.emails.filter((item) => item.id !== record.id),
		);
		const regenNow = new Date();
		const basePrompt = buildEmailUserPrompt({
			knowledge: loaded.bundle,
			customer: promptCustomer,
			contacts,
			analysis: analysisRecordToResult(parsed.file.analysis),
			language,
			attachmentCatalog: buildAttachmentCatalog(
				attachmentCatalogSources(
					this.adapter,
					loaded.bundle,
					this.settings.outputDir,
				),
			),
			focusContactId: focusContact.id,
			emailHistory: parsed.file.emails.filter(
				(item) => item.id !== record.id,
			),
			sendTime: sendTimeBrief({
				region: customer.fm["地区"],
				now: regenNow,
				history: regenHistory,
				maxEmails: 1,
			}),
		});
		const prompt = buildEmailRevisionPrompt({
			basePrompt,
			original: {
				subject: record.subject,
				body: record.body,
				version,
			},
			comment,
		});
		report(
			"AI 正在重新生成邮件",
			`模型 ${this.settings.model} · 依据已保存的 v${version} · 超时 ${Math.round(this.settings.timeoutMs / 1000)} 秒`,
		);
		const raw = await this.client.complete(
			EMAIL_SYSTEM_PROMPT,
			prompt,
			undefined,
			{
				kind: "regenerate",
				label: `${row.customerName} · 重新生成邮件 ${row.record.id}`,
				customerName: row.customerName,
				customerPath: customer.path,
			},
		);
		report("校验 AI 返回", undefined, 0.85);
		const validation = validateAIResult(
			parseJsonLoose(raw),
			validationContext,
		);
		const draft = validation.emails.find(
			(item) => item.contactId === focusContact.id,
		);
		if (!validation.ok || !draft) {
			throw new Error(
				`AI 返回未通过校验：${validation.errors.map((error) => error.message).join("；") || "没有为原联系人生成邮件"}`,
			);
		}
		const plan = resolveSendTime({
			region: customer.fm["地区"],
			now: regenNow,
			history: regenHistory,
			sequence: 0,
			aiDate: draft.sendDate,
		});
		let updated = addEmailVersion(record, {
			subject: draft.subject,
			body: draft.body,
			action: "Revised",
			comment: comment.trim() || "重新生成",
			status: "Generated",
		});
		updated = {
			...updated,
			summaryZh: draft.emailSummaryZh,
			language: draft.language,
			languageLabel: languageLabel(draft.language),
			contact: focusContact.raw,
			email: selectPrimaryAndCcEmails(focusContact, companyDomain).primary,
			suggestedTime: plan.suggestedTime,
			timezone: plan.timezone,
			timeReason: plan.timeReason,
		};
		report("写入输出目录", row.filePath, 0.95);
		await this.emailStore.saveRecord(
			row.filePath,
			updated,
			this.reminderRemoval(record.id),
		);
		report("完成", `已写入 v${currentEmailVersion(updated)}`, 1);
		new Notice("已生成新版本");
		await this.refreshEmailList();
		return true;
	}

	async acceptEmail(
		row: EmailRow,
		draft?: EmailDraftValues,
		options?: { skipConfirm?: boolean; silent?: boolean },
	): Promise<boolean> {
		const propertyName = this.settings.linkPropertyName || "AI开发信息";
		const aiFile = await this.reloadAIFile(row.filePath);
		const link = aiFile?.customerLink ?? row.customerLink;
		const diskRecord =
			aiFile?.emails.find((item) => item.id === row.record.id) ??
			row.record;
		if (diskRecord.sent) {
			new Notice("已发送邮件不能再修改或重新验收");
			return false;
		}
		if (diskRecord.status === "Cancelled") {
			new Notice("已取消邮件不能再修改或重新验收");
			return false;
		}
		const customer = await this.resolveCustomer(row.filePath, link);
		if (customer) {
			if (this.isDormantCustomer(customer)) {
				new Notice("客户已过开发阶段（不再联系），不能验收邮件");
				return false;
			}
			const invalidStatus = await this.invalidIndex.readStatusFromFile(
				customer.path,
				diskRecord.email,
			);
			if (invalidStatus) {
				new Notice(
					`收件邮箱 ${diskRecord.email} 已标记失效（${invalidStatus}），无法验收；先到客户笔记联系人区段改掉 #联系状态 标签`,
					10000,
				);
				return false;
			}
		}
		const resolveFromCustomer = (target: string): string | null =>
			this.adapter.resolveLinkPath(target, customer?.path ?? row.filePath);
		const linkTarget = shortLinkTarget(row.filePath, resolveFromCustomer);
		let willWriteLink = false;
		let existingLink: string | null = null;
		if (customer && this.settings.writeCustomerLink) {
			const existing = customer.fm[propertyName];
			if (existing === undefined || String(existing).trim() === "") {
				willWriteLink = true;
			} else {
				const existingTarget = parseSingleWikilink(existing);
				const resolved = existingTarget
					? resolveFromCustomer(existingTarget)
					: null;
				const sameFile =
					resolved === row.filePath ||
					String(existing).includes(`[[${linkTarget}]]`);
				if (!sameFile) existingLink = String(existing);
			}
		}

		const contact = await this.loadContactForRow(customer, row);
		if (contact && isDepartedContact(contact)) {
			new Notice(
				`联系人 ${contact.name || contact.raw} 备注已标记离职，无法验收；先到客户笔记改掉备注里的「离职」`,
				10000,
			);
			return false;
		}
		const channels = contact ? usableChannels(contact) : [];
		const channelGreetings = await this.readChannelGreetings(
			row.filePath,
			contact,
		);
		const alternateEmails = (contact ? usableEmails(contact) : []).filter(
			(address) =>
				address.toLowerCase() !==
				(diskRecord.email ?? "").toLowerCase(),
		);
		const now = new Date();
		const timeEdited =
			Boolean(draft?.suggestedTime.trim()) &&
			draft!.suggestedTime.trim() !== (diskRecord.suggestedTime ?? "");
		const baseRecord = draft
			? applyEmailDraft(diskRecord, draft, { accept: true, now })
			: diskRecord;
		let suggestedTime = baseRecord.suggestedTime;
		let timezone = baseRecord.timezone;
		let timeReason = baseRecord.timeReason;
		if (
			!timeEdited &&
			isSuggestedTimeExpired(suggestedTime, timezone, now)
		) {
			const history = sendHistoryFrom(
				customer?.fm ?? {},
				(aiFile?.emails ?? []).filter((item) => item.id !== diskRecord.id),
			);
			const plan = planSendTime({
				region: customer?.fm["地区"],
				now,
				history,
				sequence: 0,
			});
			suggestedTime = plan.suggestedTime;
			timezone = plan.timezone;
			timeReason = plan.timeReason;
		}
		const updated = {
			...setEmailStatus(baseRecord, "Accepted", now),
			suggestedTime,
			timezone,
			timeReason,
		};
		const reminders: EmailReminderSet = buildEmailReminders({
			customerName: row.customerName,
			customerLink: link ?? row.customerName,
			emailId: updated.id,
			emailHeading: emailHeadingText(updated),
			contact: updated.contact,
			email: updated.email,
			summaryZh: updated.summaryZh,
			suggestedTime: updated.suggestedTime,
			timezone: updated.timezone,
			attachments: emailAttachments(updated),
			channels,
			channelGreetings,
			alternateEmails,
		});

		const contentChanged = Boolean(
			draft &&
				(draft.subject.trim() !== diskRecord.subject ||
					draft.body.trim() !== diskRecord.body),
		);
		const attachmentsChanged = Boolean(
			draft &&
				draft.attachments.trim() !==
					(diskRecord.extraMeta["attachments"] ?? ""),
		);

		const confirmed =
			options?.skipConfirm ||
			(await confirm(this.app, {
				title: "验收通过",
				confirmText: "确认验收",
				build: (container) => {
				container.createEl("p", {
					text: "验收通过代表邮件内容审核通过，不代表已经发送。",
				});
				if (draft && contentChanged) {
					container.createEl("p", {
						text: `Subject / Body 有未保存的修改，会先保存为 v${diskRecord.versions.length + 1} 再验收。`,
					});
				}
				if (draft && attachmentsChanged) {
					container.createEl("p", {
						text: "附件修改会一起保存。",
					});
				}
				if (draft && timeEdited) {
					const beijing = formatBeijingTime(
						draft.suggestedTime.trim(),
						draft.timezone ?? diskRecord.timezone,
					);
					container.createEl("p", {
						text: `发送时间会改为客户当地时间 ${draft.suggestedTime.trim()}${beijing ? `（北京时间 ${beijing}）` : ""}。`,
					});
				}
				if (reminders.email) {
					container.createEl("p", {
						text: `会在 AI 开发信息文件生成发送提醒（北京时间 ${reminders.email.time}）。`,
					});
					if (reminders.contacts.length > 0) {
						container.createEl("p", {
							cls: "eo-muted",
							text: `联系人带 ${reminders.contacts.length} 个其它渠道，会按渠道各生成一条提醒。`,
						});
					}
					container.createEl("p", {
						cls: "eo-muted",
						text: "发送后勾选发送提醒主任务，会直接把客户最近联系时间更新为当天，进度从待筛选/待开发提升为「2.初步开发」，不改跟进次数。",
					});
				} else {
					container.createEl("p", {
						cls: "eo-muted",
						text: "这封邮件没有可用的建议发送时间，本次不会生成发送提醒。",
					});
				}
				if (willWriteLink && customer) {
					container.createEl("p", {
						text: `会把客户属性「${propertyName}」写为 ${toWikilink(linkTarget)}。`,
					});
				}
				if (existingLink) {
					container.createEl("p", {
						cls: "eo-warning-box",
						text: `客户属性「${propertyName}」已有其他值，不会覆盖：${existingLink}`,
					});
				}
				if (customer && !this.settings.writeCustomerLink) {
					container.createEl("p", {
						cls: "eo-muted",
						text: "设置里关闭了「验收时写入客户双链」，本次不改客户文件。",
					});
				}
			},
		}));
		if (!confirmed) return false;

		const hasReminder = Boolean(reminders.email || reminders.contacts.length);
		let reminderError: string | null = null;
		const transform = hasReminder
			? (content: string): string => {
					try {
						return upsertEmailRemindersInContent(content, reminders);
					} catch (error) {
						reminderError =
							error instanceof Error ? error.message : String(error);
						console.error(
							"[email-outreach] 写入发送提醒失败",
							error,
						);
						return content;
					}
				}
			: this.reminderRemoval(diskRecord.id);
		await this.emailStore.saveRecord(row.filePath, updated, transform);

		const messages: string[] = ["已验收"];
		if (willWriteLink && customer) {
			try {
				await this.adapter.updateFrontmatter(customer.path, (frontmatter) => {
					frontmatter[propertyName] = toWikilink(linkTarget);
				});
				messages.push(`已写入客户属性「${propertyName}」`);
			} catch (error) {
				messages.push(
					`写客户属性失败：${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		if (!hasReminder) {
			messages.push("没有可用的建议发送时间，未生成提醒");
		} else if (reminderError) {
			messages.push(`发送提醒生成失败：${reminderError}`);
		} else {
			const time = reminders.email?.time;
			messages.push(
				time ? `已生成发送提醒（北京时间 ${time}）` : "已生成渠道提醒",
			);
			if (reminders.contacts.length > 0) {
				messages.push(`及 ${reminders.contacts.length} 条渠道提醒`);
			}
		}
		if (!options?.silent) {
			new Notice(messages.join("；"), reminderError ? 9000 : undefined);
		}

		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
		// 验收后如果时间已到，可以立即进入发送队列。
		this.sendScheduler?.trigger();
		return true;
	}

	// ---------------------------------------------------------------- 发送

	/** 手动发送一封（列表行 / 审核弹窗）。 */
	async sendEmail(row: EmailRow): Promise<SendOutcome> {
		const outcome = await this.mailSender.send(row, "manual");
		if (outcome.ok) {
			new Notice(
				outcome.skipped
					? "这封邮件已经发送过，未重复发送"
					: `已发送给 ${row.record.email}`,
			);
		} else {
			new Notice(`发送失败：${outcome.reason ?? "未知错误"}`, 9000);
		}
		await this.refreshEmailList();
		this.refreshWorkbenchViews();
		return outcome;
	}

	/** 手动把当前到期的邮件发出去（关掉自动发送时也能用）。 */
	async sendDueEmails(): Promise<void> {
		const rows = await this.emailStore.refresh();
		const now = new Date();
		const due = selectDueEmails(rows, {
			now,
			excludeKeys: this.mailSender.blockedKeys(now),
			isEmailInvalid: (row) => this.isEmailInvalid(row),
			isCustomerDormant: (row) => this.isCustomerDormant(row),
		});
		if (due.length === 0) {
			new Notice("没有到期的开发邮件（已验收且建议发送时间已到的邮件才会出现在这里）");
			return;
		}
		let sent = 0;
		const errors: string[] = [];
		for (let index = 0; index < due.length; index++) {
			const outcome = await this.mailSender.send(due[index]!.row, "manual");
			if (outcome.ok) sent++;
			else if (!outcome.skipped) errors.push(outcome.reason ?? "未知错误");
			if (index < due.length - 1) {
				await new Promise((resolve) => window.setTimeout(resolve, 2000));
			}
		}
		new Notice(
			errors.length === 0
				? `已发送 ${sent} 封开发邮件`
				: `已发送 ${sent} 封；${errors.length} 封失败：${errors[0]}`,
			errors.length > 0 ? 10000 : undefined,
		);
		await this.refreshEmailList();
		this.refreshWorkbenchViews();
	}

	/** 保存附件元数据（审核弹窗用）。 */
	async saveEmailMeta(row: EmailRow, patch: EmailMetaPatch): Promise<void> {
		await this.emailStore.saveRecord(
			row.filePath,
			setEmailMeta(row.record, patch),
			removeLegacyMailMetaInContent,
		);
		new Notice("已保存附件设置");
		await this.refreshEmailList();
	}

	/** 测试 SMTP 连接，返回一句话结果。 */
	async testSmtp(): Promise<string> {
		const result = await this.mailSender.testConnection();
		return result.message;
	}

	/** 发送测试邮件（设置页用）。 */
	async sendTestEmail(): Promise<string> {
		const outcome = await this.mailSender.sendTestEmail();
		return outcome.ok
			? `测试邮件已发送到 ${this.settings.smtpFromEmail}`
			: `测试邮件发送失败：${outcome.reason ?? "未知错误"}`;
	}

	getSendStatus(): {
		pending: number;
		unsendable: number;
		legacy: number;
		/** 邮箱被标失效状态的已验收未发送邮件数，及按状态的明细。 */
		suppressed: number;
		suppressedSummary: string;
		/** 客户已过开发阶段、暂停自动发送的邮件数。 */
		dormant: number;
		nextAt: Date | null;
		sending: Set<string>;
	} {
		const rows = this.emailStore.getRows();
		const blocked = this.mailSender?.blockedKeys() ?? new Set<string>();
		const invalidRows = rows.filter(
			(row) =>
				row.record.status === "Accepted" &&
				!row.record.sent &&
				this.isEmailInvalid(row),
		);
		const suppressedSummary = summarizeInvalidStatuses(
			invalidRows.map((row) => ({
				status: this.emailInvalidStatus(row) ?? "失效",
			})),
		);
		return {
			pending: countPendingSends(rows),
			unsendable: countUnsendableAccepted(rows),
			legacy: countLegacyAcceptedSends(rows),
			suppressed: invalidRows.length,
			suppressedSummary,
			dormant: countDormantSends(rows, (row) => this.isCustomerDormant(row)),
			nextAt: nextDueAt(
				rows,
				blocked,
				(row) => this.isEmailInvalid(row),
				(row) => this.isCustomerDormant(row),
			),
			sending: this.mailSender?.sendingKeys() ?? new Set<string>(),
		};
	}

	signatureEnabled(): boolean {
		return this.settings.emailSignatureHtml.trim() !== "";
	}

	isEmailSendable(row: EmailRow): boolean {
		return (
			isSendable(row) &&
			!this.mailSender.sendingKeys().has(row.key) &&
			!this.isEmailInvalid(row)
		);
	}

	/** 该邮件收件邮箱在客户笔记里是否被标了失效状态（查索引）。 */
	isEmailInvalid(row: EmailRow): boolean {
		return this.emailInvalidStatus(row) !== null;
	}

	/** 直接读客户笔记，检查收件人是否备注标记了离职（发送前权威判定）。 */
	private async isDepartedRecipient(
		customerPath: string,
		email: string,
		contactRaw: string,
	): Promise<boolean> {
		try {
			const content = await this.adapter.read(customerPath);
			const contact = findContactByEmail(
				parseContacts(content).contacts,
				email,
				contactRaw,
			);
			return contact ? isDepartedContact(contact) : false;
		} catch (error) {
			console.error("[email-outreach] 读取联系人离职状态失败", customerPath, error);
			return false;
		}
	}

	/** 读客户笔记取该联系人的抄送邮箱（主收件人之外的可用邮箱）。 */
	private async ccEmailsForCustomerPath(
		customerPath: string,
		email: string,
		contactRaw: string,
	): Promise<string[]> {
		const content = await this.adapter.read(customerPath);
		const contact = findContactByEmail(
			parseContacts(content).contacts,
			email,
			contactRaw,
		);
		return contact ? ccEmailsForPrimary(contact, email) : [];
	}

	/** 审核弹窗只读展示：该邮件当前会抄送哪些邮箱。 */
	async ccEmailsForRow(row: EmailRow): Promise<string[]> {
		try {
			const customer = await this.resolveCustomer(row.filePath, row.customerLink);
			if (!customer) return [];
			const contact = await this.loadContactForRow(customer, row);
			return contact ? ccEmailsForPrimary(contact, row.record.email) : [];
		} catch (error) {
			console.error("[email-outreach] 读取抄送邮箱失败", row.filePath, error);
			return [];
		}
	}

	/** 失效状态（未标记或有效沟通返回 null）；列表徒标与统计用索引，不读盘。 */
	emailInvalidStatus(row: EmailRow): ContactStatusValue | null {
		return this.invalidIndex.statusForCustomer(row.customerName, row.record.email);
	}

	/** 写客户笔记里的联系状态标签（status=null 表示去掉标记），并更新索引。 */
	async markEmailInvalid(
		customerPath: string,
		email: string,
		status: ContactStatusValue | null,
	): Promise<{ changed: boolean; reason: string | null }> {
		let content: string;
		try {
			content = await this.adapter.read(customerPath);
		} catch (error) {
			return {
				changed: false,
				reason: `读取客户笔记失败：${
					error instanceof Error ? error.message : String(error)
				}`,
			};
		}
		const result = setContactStatusInContent(content, { kind: "email", value: email ?? "" }, status);
		if (result.changed) {
			await this.adapter.write(customerPath, result.content);
		}
		await this.invalidIndex.refreshFile(customerPath);
		if (result.changed) {
			this.repo.invalidate();
			this.refreshWorkbenchViews();
			await this.refreshEmailList();
		}
		return { changed: result.changed, reason: result.reason };
	}

	isEmailDue(row: EmailRow): boolean {
		return isDue(row, new Date());
	}

	getSendFailure(key: string): string | null {
		return this.mailSender.failureMessage(key);
	}

	/**
	 * 一次性修复命令：旧版本发信成功 / 勾选提醒时没有同步进度，
	 * 把已经有已发送邮件的客户从待筛选/待开发提升到「2.初步开发」。
	 * 只改进度，不动最近联系时间和跟进次数；已到初步开发或更后的跳过。
	 */
	private async syncSentCustomersProgress(): Promise<void> {
		if (!this.settings.outputDir.trim()) {
			new Notice("请先在设置里填写输出目录");
			return;
		}
		const files = this.adapter
			.listMarkdown(this.settings.outputDir)
			.filter((file) => file.basename.includes(AI_FILE_SUFFIX));
		const seen = new Set<string>();
		const candidates: Array<{ path: string; name: string; from: string }> =
			[];
		const missing: string[] = [];

		for (const file of files) {
			let parsed;
			try {
				const content = await this.adapter.read(file.path);
				parsed = parseCustomerAIFile(content).file;
			} catch (error) {
				console.error(
					"[email-outreach] 读取 AI 开发信息文件失败",
					file.path,
					error,
				);
				continue;
			}
			if (!parsed.emails.some((item) => item.sent)) continue;
			const customer = await this.resolveCustomer(
				file.path,
				parsed.customerLink,
			);
			if (!customer) {
				missing.push(file.basename);
				continue;
			}
			if (seen.has(customer.path)) continue;
			seen.add(customer.path);
			const frontmatter = this.adapter.getFrontmatter(customer.path);
			if (!frontmatter) continue;
			const current = frontmatter[CONTACT_LOG_PROGRESS_KEY];
			if (!advanceProgressValue(current).changed) continue;
			candidates.push({
				path: customer.path,
				name: customer.name,
				from: formatProgressValue(current),
			});
		}

		if (candidates.length === 0) {
			const extra =
				missing.length > 0
					? `；另有 ${missing.length} 个 AI 文件找不到对应客户`
					: "";
			new Notice(`没有需要同步进度的已发送客户${extra}`);
			return;
		}

		const confirmed = await confirm(this.app, {
			title: "同步已发送客户的进度",
			confirmText: `更新 ${candidates.length} 家客户`,
			build: (container) => {
				container.createEl("p", {
					text: `以下 ${candidates.length} 家客户已有发送成功的邮件，进度仍是未开发阶段；确认后改为「${CONTACT_LOG_PROGRESS_TARGET}」，不改最近联系时间和跟进次数。`,
				});
				const list = container.createEl("ul");
				for (const item of candidates.slice(0, 15)) {
					list.createEl("li", {
						text: `${item.name}：${item.from} → ${CONTACT_LOG_PROGRESS_TARGET}`,
					});
				}
				if (candidates.length > 15) {
					container.createEl("p", {
						cls: "eo-muted",
						text: `…等共 ${candidates.length} 家客户`,
					});
				}
				if (missing.length > 0) {
					container.createEl("p", {
						cls: "eo-warning-box",
						text: `${missing.length} 个 AI 文件找不到对应客户，会跳过：${missing.slice(0, 5).join("、")}${missing.length > 5 ? "…" : ""}`,
					});
				}
			},
		});
		if (!confirmed) return;

		let updated = 0;
		const failures: string[] = [];
		for (const item of candidates) {
			try {
				await this.adapter.updateFrontmatter(
					item.path,
					(frontmatter) => {
						const advanced = advanceProgressValue(
							frontmatter[CONTACT_LOG_PROGRESS_KEY],
						);
						if (advanced.changed) {
							frontmatter[CONTACT_LOG_PROGRESS_KEY] =
								advanced.value;
						}
					},
				);
				updated++;
			} catch (error) {
				console.error(
					"[email-outreach] 同步客户进度失败",
					item.path,
					error,
				);
				failures.push(
					`${item.name}：${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();

		const parts = [`已把 ${updated} 家客户进度更新为「${CONTACT_LOG_PROGRESS_TARGET}」`];
		if (failures.length > 0) {
			parts.push(`${failures.length} 家失败：${failures.slice(0, 3).join("；")}`);
		}
		if (missing.length > 0) {
			parts.push(`${missing.length} 个 AI 文件找不到对应客户`);
		}
		new Notice(parts.join("；"), failures.length > 0 ? 9000 : undefined);
	}

	/**
	 * 把升级前已生成、仍未勾选的旧格式提醒转换为新格式，并清掉上一版误写
	 * 进正文的 WhatsApp 链接。已勾选或已带 sent 标记的提醒不参与格式转换；
	 * 已发送邮件的提醒若被勾掉（如 Reminder 插件推迟）会恢复勾选；
	 * 失败时只记录警告，不影响插件加载。
	 */
	private async migrateLegacyReminders(): Promise<void> {
		if (!this.settings.outputDir.trim()) return;
		const files = this.adapter
			.listMarkdown(this.settings.outputDir)
			.filter((file) => file.basename.includes(AI_FILE_SUFFIX));
		const warnings: string[] = [];
		let migrated = 0;

		for (const file of files) {
			try {
				const content = await this.adapter.read(file.path);
				// 用户手动删除任务行后可能留下孤立标记；先清掉，再处理旧格式转换。
				const cleaned = removeLegacyMailMetaInContent(
					cleanupOrphanReminderMarkersInContent(content),
				);
				// 上一版把 WhatsApp 链接写进了正文；渲染层接管前幂等清掉。
				const stripped = stripInsertedWhatsAppLinksInContent(cleaned);
				// 已发送邮件的提醒被 Reminder 插件「稍后提醒」勾掉时补回完成状态。
				const reconciled = reconcileSentEmailRemindersInContent(stripped);
				const parsed = parseCustomerAIFile(reconciled);
				const tasks = listEmailReminderTasks(reconciled).filter(
					(task) =>
						task.kind === "email" &&
						!task.checked &&
						!task.done &&
						isLegacyReminderBlock(task.block),
				);
				let updated = reconciled;
				let changed = reconciled !== content;
				let fileMigrated = 0;

				if (tasks.length > 0) {
					const link = parsed.file.customerLink;
					const customer = await this.resolveCustomer(file.path, link);
					const fallbackName = customerNameFromAIFile(file.basename);
					const customerName = customer?.name ?? fallbackName;
					const contacts = customer
						? (await this.repo.load(customer, 500)).contacts.contacts
						: [];
					const greetingRecords = parseChannelGreetings(content);

					for (const task of tasks) {
						const record = parsed.file.emails.find(
							(item) => item.id === task.emailId,
						);
						if (!record || record.status !== "Accepted") {
							warnings.push(
								`${file.path} · 邮件 ${task.emailId}：没有可迁移的已验收邮件`,
							);
							continue;
						}
						const contact = findContactByEmail(
							contacts,
							record.email,
							record.contact,
						);
						const channels = contact ? usableChannels(contact) : [];
						if (
							channels.length === 0 &&
							/^\s+- #Contact\//m.test(task.block)
						) {
							warnings.push(
								`${file.path} · 邮件 ${task.emailId}：无法解析联系人渠道，保留旧提醒`,
							);
							continue;
						}
						const reminders = buildEmailReminders({
							customerName,
							customerLink: link || fallbackName,
							emailId: record.id,
							emailHeading: emailHeadingText(record),
							contact: record.contact,
							email: record.email,
							summaryZh: record.summaryZh,
							suggestedTime: record.suggestedTime,
							timezone: record.timezone,
							attachments: emailAttachments(record),
							channels,
							channelGreetings: greetingRecords
								.filter(
									(item) => contact && item.contactId === contact.id,
								)
								.map((item) => ({
									channel: item.channel,
									text: item.text,
								})),
						});
						if (!reminders.email) {
							warnings.push(
								`${file.path} · 邮件 ${task.emailId}：建议发送时间无效，保留旧提醒`,
							);
							continue;
						}
						updated = upsertEmailRemindersInContent(updated, reminders);
						changed = true;
						fileMigrated++;
					}
				}

				if (changed && updated !== content) {
					await this.adapter.write(file.path, updated);
					migrated += fileMigrated;
				}
			} catch (error) {
				console.error(
					"[email-outreach] 迁移旧发送提醒失败",
					file.path,
					error,
				);
				warnings.push(`${file.path}：迁移失败`);
			}
		}

		if (warnings.length > 0) {
			console.warn("[email-outreach] 旧发送提醒迁移提示", warnings);
		}
		if (migrated > 0) {
			await this.emailStore.refresh();
			this.refreshWorkbenchViews();
			new Notice(`已转换 ${migrated} 条旧格式发送提醒`);
		}
	}

	/** 文件里的主任务被勾选后，把客户最近联系时间更新为当天，并把未开发的进度提升到初步开发。 */
	private async checkCheckedReminders(path: string): Promise<void> {
		if (!this.settings.outputDir.trim()) return;
		let content: string;
		try {
			content = await this.adapter.read(path);
		} catch {
			return;
		}
		// 邮件已发送却因 Reminder 插件推迟而变成未勾选时，先恢复勾选。
		const reconciled = reconcileSentEmailRemindersInContent(content);
		if (reconciled !== content) {
			await this.adapter.write(path, reconciled);
			content = reconciled;
		}
		// 客户进度已到后续阶段：对账时取消未发送邮件与未完成提醒。
		const parsedDormant = parseCustomerAIFile(content);
		const dormantCustomer = await this.resolveCustomer(
			path,
			parsedDormant.file.customerLink,
		);
		if (this.isDormantCustomer(dormantCustomer)) {
			const swept = this.cancelDormantContent(content);
			if (swept.changed) {
				await this.adapter.write(path, swept.content);
				content = swept.content;
			}
		}
		const parsed = parseCustomerAIFile(content);
		const candidates = listEmailReminderTasks(content).filter(
			(task) =>
				task.kind === "email" &&
				task.checked &&
				!task.done &&
				!isLegacyReminderBlock(task.block),
		);
		for (const task of candidates) {
			const key = `${path}\u0000${task.emailId}`;
			if (this.reminderCheckInFlight.has(key)) continue;
			const record = parsed.file.emails.find(
				(item) => item.id === task.emailId,
			);
			if (!record || record.status !== "Accepted") continue;
			this.reminderCheckInFlight.add(key);
			try {
				await this.handleCheckedReminder(
					path,
					record,
					parsed.file.customerLink,
				);
			} finally {
				this.reminderCheckInFlight.delete(key);
			}
		}
	}

	private async handleCheckedReminder(
		path: string,
		record: EmailRecord,
		customerLink: string,
	): Promise<void> {
		let content: string;
		try {
			content = await this.adapter.read(path);
		} catch {
			return;
		}
		const task = listEmailReminderTasks(content).find(
			(item) =>
				item.kind === "email" &&
				item.emailId === record.id &&
				item.checked &&
				!item.done &&
				!isLegacyReminderBlock(item.block),
		);
		if (!task) return;

		const customer = await this.resolveCustomer(path, customerLink);
		if (!customer) {
			new Notice(`找不到客户文件，未更新联系记录：邮件 ${record.id}`);
			await this.restoreReminderUnchecked(path, record.id);
			return;
		}

		const now = new Date();
		const lastContact = formatContactLogDate(now);

		// 先写 sent 标记，避免同一任务在保存期间重复触发。
		try {
			const latest = await this.adapter.read(path);
			const stillPending = listEmailReminderTasks(latest).some(
				(item) =>
					item.kind === "email" &&
					item.emailId === record.id &&
					item.checked &&
					!item.done,
			);
			if (!stillPending) return;
			const withSent = markEmailReminderSentInContent(latest, record.id);
			if (withSent !== latest) {
				await this.adapter.write(path, withSent);
			}
		} catch (error) {
			console.error("[email-outreach] 写入发送标记失败", error);
			await this.restoreReminderUnchecked(path, record.id);
			new Notice("写入发送标记失败，未更新客户联系记录");
			return;
		}

		try {
			await this.adapter.updateFrontmatter(customer.path, (frontmatter) => {
				applyContactLogToFrontmatter(frontmatter, now);
			});
		} catch (error) {
			console.error("[email-outreach] 更新客户联系记录失败", error);
			await this.restoreReminderUnchecked(path, record.id);
			new Notice(
				`更新客户联系记录失败：${error instanceof Error ? error.message : String(error)}`,
				9000,
			);
			return;
		}

		new Notice(`已更新最近联系时间：${lastContact}`);
		this.repo.invalidate();
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
	}

	private async restoreReminderUnchecked(
		path: string,
		emailId: string,
	): Promise<void> {
		try {
			const content = await this.adapter.read(path);
			const next = uncheckEmailReminderInContent(content, emailId);
			if (next !== content) await this.adapter.write(path, next);
		} catch (error) {
			console.error("[email-outreach] 恢复发送提醒失败", error);
			new Notice("恢复发送提醒失败，请手动取消勾选", 9000);
		}
	}

	async rejectEmail(row: EmailRow): Promise<void> {
		if (row.record.status === "Cancelled") {
			new Notice("已取消邮件不能再拒绝");
			return;
		}
		const updated = setEmailStatus(row.record, "Rejected");
		await this.emailStore.saveRecord(
			row.filePath,
			updated,
			this.reminderRemoval(row.record.id),
		);
		new Notice("已拒绝这封邮件");
		await this.refreshEmailList();
	}

	/**
	 * 批量验收通过：逐封走完整验收流程（写状态、生成提醒、写客户双链），
	 * 已验收 / 已发送的自动跳过；最后统一汇总提示并刷新列表与工作台。
	 */
	async acceptEmails(rows: EmailRow[]): Promise<void> {
		if (this.isRunning()) {
			new Notice("生成任务正在运行，完成后再验收邮件。");
			return;
		}
		const candidates = batchAcceptCandidates(rows);
		if (candidates.length === 0) {
			new Notice("选中的邮件里没有可验收的（已验收或已发送的会跳过）");
			return;
		}
		let accepted = 0;
		const failures: string[] = [];
		for (const row of candidates) {
			try {
				const ok = await this.acceptEmail(row, undefined, {
					skipConfirm: true,
					silent: true,
				});
				if (ok) accepted++;
				else {
					failures.push(
						`${row.customerName} · 邮件 ${row.record.id}：未能验收`,
					);
				}
			} catch (error) {
				failures.push(
					`${row.customerName} · 邮件 ${row.record.id}：${
						error instanceof Error ? error.message : String(error)
					}`,
				);
			}
		}
		const skipped = rows.length - candidates.length;
		const parts = [`已验收 ${accepted} 封邮件`];
		if (skipped > 0) parts.push(`跳过 ${skipped} 封已验收/已发送的`);
		if (failures.length > 0) {
			parts.push(`${failures.length} 封失败：${failures[0]}`);
		}
		new Notice(parts.join("；"), failures.length > 0 ? 9000 : undefined);
		this.refreshWorkbenchViews();
		await this.refreshEmailList();
		this.sendScheduler?.trigger();
	}

	/**
	 * 批量永久删除开发邮件：按文件分组，一次写盘删掉邮件块并清理提醒。
	 * 单个文件失败不影响其他文件；生成任务运行中直接拒绝。
	 */
	async deleteEmails(rows: EmailRow[]): Promise<void> {
		if (this.isRunning()) {
			new Notice("生成任务正在运行，完成后再删除邮件。");
			return;
		}
		if (rows.length === 0) return;

		const byFile = new Map<string, string[]>();
		for (const row of rows) {
			const ids = byFile.get(row.filePath) ?? [];
			if (!ids.includes(row.record.id)) ids.push(row.record.id);
			byFile.set(row.filePath, ids);
		}

		let removed = 0;
		let missing = 0;
		const failures: string[] = [];
		for (const [path, ids] of byFile) {
			try {
				const result = await this.emailStore.removeRecords(path, ids);
				removed += result.removed.length;
				missing += result.missing.length;
			} catch (error) {
				failures.push(
					`${path}：${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		await this.refreshEmailList();
		await this.clearStaleGeneratedStatuses(byFile.keys());
		this.refreshWorkbenchViews();

		const parts = [`已删除 ${removed} 封邮件`];
		if (missing > 0) parts.push(`${missing} 封在文件里已不存在`);
		if (failures.length > 0) {
			parts.push(
				`${failures.length} 个文件删除失败：${failures.join("；")}`,
			);
		}
		new Notice(parts.join("；"), failures.length > 0 ? 9000 : undefined);
	}

	/**
	 * 邮件删空后，「上次已生成」不再成立：清掉该客户的 generated 记录，
	 * 让开发状态回到「从未」，也避免生成冷却继续用旧记录兜底。
	 * 只处理 `email_count: 0` 的显式空文件；unknown（可能损坏）保留提醒。
	 */
	private async clearStaleGeneratedStatuses(
		aiFilePaths?: Iterable<string>,
	): Promise<void> {
		try {
			const report = this.getGenerationReport(this.repo.list());
			const touched = aiFilePaths ? new Set(aiFilePaths) : null;
			const cleared: string[] = [];
			for (const [customerPath, info] of report.byCustomer) {
				if (info.totalEmailCount > 0) continue;
				// state === "never" + filePath 表示文件存在且声明了 0 封邮件。
				if (info.state !== "never" || !info.filePath) continue;
				if (touched && !touched.has(info.filePath)) continue;
				if (this.devStatus[customerPath]?.kind !== "generated") continue;
				cleared.push(customerPath);
			}
			if (cleared.length === 0) return;
			for (const customerPath of cleared) {
				delete this.devStatus[customerPath];
			}
			await this.state.saveCustomerStatuses(this.devStatus);
		} catch (error) {
			console.error("[email-outreach] 清理旧的生成状态失败", error);
		}
	}

	/** 读取邮件对应当前联系人（渠道与备用邮箱都从它来）；失败时返回 null。 */
	/** 读取该客户 AI 文件里属于这位联系人的渠道破冰文案（验收时写到提醒上）。 */
	private async readChannelGreetings(
		path: string,
		contact: Contact | null,
	): Promise<Array<{ channel: string; text: string }>> {
		if (!contact) return [];
		try {
			const content = await this.adapter.read(path);
			return parseChannelGreetings(content)
				.filter((record) => record.contactId === contact.id)
				.map((record) => ({
					channel: record.channel,
					text: record.text,
				}));
		} catch {
			return [];
		}
	}

	private async loadContactForRow(
		customer: CustomerRecord | null,
		row: EmailRow,
	): Promise<Contact | null> {
		if (!customer) return null;
		try {
			const payload = await this.repo.load(
				customer,
				Math.max(500, this.settings.truncateBodyChars),
			);
			return findContactByEmail(
				payload.contacts.contacts,
				row.record.email,
				row.record.contact,
			);
		} catch (error) {
			console.error("[email-outreach] 读取联系人渠道失败", error);
			return null;
		}
	}

	/** 删除某封邮件在 AI 文件里的旧提醒；失败不阻塞保存。 */
	private reminderRemoval(
		emailId: string,
	): (content: string) => string {
		return (content) => {
			try {
				return removeEmailReminderFromContent(content, emailId);
			} catch (error) {
				console.error("[email-outreach] 删除发送提醒失败", error);
				return content;
			}
		};
	}

	private async reloadAIFile(path: string): Promise<CustomerAIFile | null> {
		try {
			const content = await this.adapter.read(path);
			return parseCustomerAIFile(content).file;
		} catch {
			return null;
		}
	}

	private async resolveCustomer(
		aiFilePathValue: string,
		link: string | null | undefined,
	): Promise<CustomerRecord | null> {
		const target = link?.trim();
		if (target) {
			const resolved = this.app.metadataCache.getFirstLinkpathDest(
				target,
				aiFilePathValue,
			);
			if (resolved) {
				const found = this.repo.find(resolved.path);
				if (found) return found;
			}
		}
		// Fallback: match by basename inside the customer directory.
		const records = this.repo.list(true);
		const byName = records.filter((record) => record.name === target);
		if (byName.length === 1) return byName[0]!;
		return null;
	}

	/**
	 * 每个开启的渠道各自加载一份指导文件（含它的双链文章）。
	 * 失败只记录在 errors 里，不阻断邮件生成。
	 */
	async loadGreetingKnowledge(): Promise<{
		bundles: Map<string, KnowledgeBundle>;
		errors: Map<string, string>;
	}> {
		const bundles = new Map<string, KnowledgeBundle>();
		const errors = new Map<string, string>();
		if (!this.settings.channelGreetingEnabled) return { bundles, errors };
		for (const config of this.settings.channelConfigs) {
			if (!config.enabled || !config.instructionFile.trim()) continue;
			const key = channelKey(config.channel);
			if (!key || bundles.has(key) || errors.has(key)) continue;
			const loaded = await this.knowledgeLoader.loadFor(
				config.instructionFile,
			);
			if (loaded.bundle) {
				bundles.set(key, loaded.bundle);
			} else {
				errors.set(
					key,
					loaded.errors.join("；") || "知识库加载失败",
				);
			}
		}
		return { bundles, errors };
	}

	// ------------------------------------------------------------- diagnostics

	async getKnowledgeSummary(): Promise<string> {
		const loaded = await this.knowledgeLoader.load();
		if (!loaded.bundle) {
			return `知识库未就绪：${loaded.errors.join("；")}`;
		}
		const bundle = loaded.bundle;
		const lines = [
			`主指令文件：${bundle.mainPath}`,
			`关联文章：${bundle.articles.length} 篇`,
			`总字数：${bundle.totalChars}`,
		];
		if (bundle.truncated) lines.push("注意：知识库超过上限，已截断");
		if (bundle.missingLinks.length > 0) {
			lines.push(`无法解析的双链：${bundle.missingLinks.join("、")}`);
		}
		return lines.join("\n");
	}

	async runSelfCheck(): Promise<string> {
		const lines: string[] = [];
		lines.push("=== Email Outreach 自检 ===");
		lines.push(`时间：${isoNow()}`);
		const problems = getConfigProblems(this.settings);
		lines.push("");
		lines.push(`[设置] ${problems.length === 0 ? "完整" : "缺失 " + problems.length + " 项"}`);
		for (const problem of problems) lines.push(`  - ${problem.label}：${problem.message}`);

		const customerDir = normalizeDir(this.settings.customerDir);
		const outputDir = normalizeDir(this.settings.outputDir);
		lines.push("");
		lines.push(
			`[目录] 客户目录 ${customerDir || "（空）"}：${customerDir && this.adapter.isFolder(customerDir) ? "存在" : "不存在"}`,
		);
		lines.push(
			`[目录] 输出目录 ${outputDir || "（空）"}：${outputDir && this.adapter.isFolder(outputDir) ? "存在" : "尚未创建（首次生成时自动创建）"}`,
		);
		if (this.settings.instructionFile.trim()) {
			const resolution = this.knowledgeLoader.resolveMainFile(
				this.settings.instructionFile,
			);
			const state = resolution.file
				? `存在 → ${resolution.file.path}`
				: resolution.duplicates.length > 0
					? `同名文件有多个：${resolution.duplicates.join("、")}`
					: `不存在（已尝试：${resolution.tried.join("、")}）`;
			lines.push(`[指令文件] ${this.settings.instructionFile}：${state}`);
		}

		const knowledge = await this.getKnowledgeSummary();
		lines.push("");
		lines.push("[知识库]");
		for (const line of knowledge.split("\n")) lines.push(`  ${line}`);

		const records = this.repo.list(true);
		lines.push("");
		lines.push(`[客户] 共 ${records.length} 个 Markdown 文件`);
		const keys = collectPropertyKeys(records);
		lines.push(`[客户] 属性键 ${keys.length} 个：${keys.slice(0, 20).join("、")}${keys.length > 20 ? " …" : ""}`);
		const excluded = records.filter((record) =>
			isExcluded(record, {
				tags: this.settings.excludeTags,
				progressPrefixes: this.settings.excludeProgressPrefixes,
			}),
		).length;
		lines.push(`[客户] 默认排除 ${excluded} 家`);

		let withHeading = 0;
		let withEmail = 0;
		let unreadable = 0;
		let parseWarnings = 0;
		let totalContacts = 0;
		let departedContacts = 0;
		const invalidMarks: Array<{ status: ContactStatusValue }> = [];
		for (const record of records) {
			try {
				const payload = await this.repo.load(record, 2000);
				if (payload.contacts.headingFound) withHeading++;
				for (const contact of payload.contacts.contacts) {
					if (isDepartedContact(contact)) {
						departedContacts++;
						continue;
					}
					totalContacts++;
					if (usableEmails(contact).length > 0) withEmail++;
					for (const mark of contact.statuses ?? []) {
						if (isInvalidStatus(mark.status)) invalidMarks.push(mark);
					}
				}
				parseWarnings += payload.contacts.warnings.length;
			} catch {
				unreadable++;
			}
		}
		lines.push(`[联系人] 有联系人区段 ${withHeading} 家；有可用邮箱 ${withEmail} 家；联系人条目 ${totalContacts} 个（已离职不计入 ${departedContacts} 个）`);
		lines.push(
			`[失效联系方式] 共 ${invalidMarks.length} 个${invalidMarks.length > 0 ? `（${summarizeInvalidStatuses(invalidMarks)}）` : ""}`,
		);
		const dormantCustomers = records.filter((record) =>
			isDormantProgress(record.fm[CONTACT_LOG_PROGRESS_KEY]),
		).length;
		lines.push(
			`[进度] 已过开发阶段（不再联系/不提醒）的客户 ${dormantCustomers} 家`,
		);
		lines.push(`[联系人] 解析提示 ${parseWarnings} 条；读取失败 ${unreadable} 个文件`);

		lines.push("");
		lines.push(`[Bases] 自定义视图 API：${this.basesAvailable ? "可用" : "不可用（使用内置工作台）"}`);
		lines.push(`[邮件] 已识别 AI 开发信息文件：${this.emailStore.getRows().length} 封邮件`);

		lines.push("");
		lines.push("[SMTP 发送]");
		const smtpProblems = getSmtpProblems(this.settings);
		lines.push(
			`[SMTP] 配置：${smtpProblems.length === 0 ? "完整" : `缺失 ${smtpProblems.length} 项`}`,
		);
		for (const problem of smtpProblems) {
			lines.push(`  - ${problem.label}：${problem.message}`);
		}
		const desktopSocket =
			typeof require === "function" && typeof window !== "undefined";
		lines.push(
			`[SMTP] 桌面版 socket：${desktopSocket ? "可用" : "不可用（移动端不能发送）"}`,
		);
		if (smtpProblems.length === 0) {
			const connection = await this.mailSender.testConnection();
			lines.push(
				`[SMTP] 连接测试：${connection.ok ? "成功" : "失败"} — ${connection.message}`,
			);
		}
		lines.push("");
		lines.push("[收件（IMAP）查退信]");
		const imapProblems = getImapProblems(this.settings);
		lines.push(
			`[IMAP] 配置：${imapProblems.length === 0 ? "完整" : `缺失 ${imapProblems.length} 项`}；自动检查：${this.settings.imapEnabled ? "已开启" : "已关闭"}`,
		);
		for (const problem of imapProblems) {
			lines.push(`  - ${problem.label}：${problem.message}`);
		}
		const bounceState = await this.state.loadBounceCheckState();
		lines.push(
			`[IMAP] 已记录的检查进度：${Object.keys(bounceState.accounts).length} 个账号`,
		);
		const sendStatus = this.getSendStatus();
		lines.push(
			`[发送] 待发送 ${sendStatus.pending} 封；无可用发送时间 ${sendStatus.unsendable} 封；自动发送：${this.settings.autoSendEnabled ? "已开启" : "已关闭"}`,
		);
		if (sendStatus.dormant > 0) {
			lines.push(
				`[发送] ${sendStatus.dormant} 封因客户已在后续阶段暂停自动发送（仍可手动发送）`,
			);
		}
		if (sendStatus.nextAt) {
			lines.push(
				`[发送] 下一封到期时间（本机时区）：${sendStatus.nextAt.toLocaleString()}`,
			);
		}

		return lines.join("\n");
	}

	reloadBasesView(): void {
		new Notice("切换工作台模式后，请重载插件（或重启 Obsidian）生效。");
	}
}
