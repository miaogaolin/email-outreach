import {
	findContact,
	isDepartedContact,
	selectPrimaryAndCcEmails,
	usableEmails,
} from "../core/contact-parser";
import {
	buildAttachmentCatalog,
	extractKnowledgeFileRefs,
} from "../core/attachments";
import {
	analysisRecordToResult,
	appendEmailsToContent,
	createEmailRecord,
	parseCustomerAIFile,
} from "../core/ai-file";
import {
	groupContactsByChannel,
	selectContactChannel,
	type ChannelConfig,
} from "../core/channel-config";
import { channelKey } from "../core/channel-labels";
import {
	parseChannelGreetings,
	setChannelGreetingsInContent,
	type ChannelGreetingRecord,
} from "../core/channel-greeting";
import { aiFilePath, isoNow, joinPath, normalizeDir, sanitizeFileName } from "../core/filenames";
import { guessLanguage, languageLabel } from "../core/language";
import { summarizeInvalidStatuses } from "../core/contact-status";
import {
	EMAIL_SYSTEM_PROMPT,
	GREETING_SYSTEM_PROMPT,
	buildEmailUserPrompt,
	buildGreetingUserPrompt,
	type KnowledgeBundle,
	type LanguageRequirement,
	type PromptCustomer,
} from "../core/prompt";
import {
	parseJsonLoose,
	validateAIResult,
	validateGreetingResult,
	type GreetingDraft,
	type GreetingValidationContext,
} from "../core/schema";
import {
	resolveSendTime,
	sendHistoryFrom,
	sendTimeBrief,
} from "../core/send-time";
import type {
	AnalysisResult,
	Contact,
	CustomerDevStatus,
	CustomerRecord,
	EmailDraft,
	EmailRecord,
	EmailRunResult,
	RunOutcome,
	RunProgress,
} from "../core/types";
import { companyEmailDomainFromFrontmatter } from "../core/website";
import {
	AIClient,
	CanceledError,
	type AIRequestMeta,
	type CancelToken,
} from "./ai-client";
import type { CustomerRepo } from "./customer-repo";
import type { Settings } from "./settings";
import type { StateStore } from "./state-store";
import type { VaultAdapter } from "./vault-adapter";

const EMAIL_MAX_CHARS = 8000;

export interface PipelineDeps {
	settings: Settings;
	knowledge: KnowledgeBundle;
	adapter: VaultAdapter;
	repo: CustomerRepo;
	client: AIClient;
	state: StateStore;
	channelConfigs: ChannelConfig[];
	channelGreetingsEnabled: boolean;
	/** channelKey → 该渠道指导文件的 KnowledgeBundle。 */
	greetingKnowledge: Map<string, KnowledgeBundle>;
	/** channelKey → 指导文件加载失败的原因。 */
	greetingKnowledgeErrors: Map<string, string>;
}

export interface PipelineOptions {
	customers: CustomerRecord[];
	languageOverrides: Map<string, string>;
	token: CancelToken;
	onProgress?: (event: RunProgress) => void;
	onResult?: (result: EmailRunResult) => void;
}

interface RequestOutcome {
	raw: string;
	ok: boolean;
	emails: EmailDraft[];
	noSuitableContactReason: string | null;
	errors: string[];
	warnings: string[];
}

interface GreetingRequestOutcome {
	raw: string;
	ok: boolean;
	greetings: GreetingDraft[];
	errors: string[];
	warnings: string[];
}

/**
 * 附件候选来源（无需任何设置）：
 * ① 输出目录下 `附件/` 的文件；② 知识库正文里点名的文件。
 * 两者合并去重后交给 AI。批量生成与重新生成共用，保证提示词前缀一致。
 */
export function attachmentCatalogSources(
	adapter: VaultAdapter,
	knowledge: KnowledgeBundle,
	outputDir: string,
): { dirFiles: string[]; knowledgeFiles: string[] } {
	const dir = normalizeDir(outputDir);
	const attachmentDir = dir ? joinPath(dir, "附件") : "";
	const dirFiles = attachmentDir
		? adapter
				.listFiles(attachmentDir)
				.map((file) => file.path)
				.filter((path) => !/\.md$/i.test(path))
		: [];
	const knowledgeFiles: string[] = [];
	for (const content of [
		knowledge.mainContent,
		...knowledge.articles.map((article) => article.content),
	]) {
		for (const ref of extractKnowledgeFileRefs(content)) {
			// 只把能解析成真实文件的引用列给 AI，避免候选里混进已改名的路径。
			const resolved = adapter.resolveLinkPath(ref, knowledge.mainPath);
			if (resolved) knowledgeFiles.push(resolved);
		}
	}
	return { dirFiles, knowledgeFiles };
}

export class Pipeline {
	constructor(private deps: PipelineDeps) {}

	async run(options: PipelineOptions): Promise<RunOutcome> {
		const { customers } = options;
		const batchId = `${Date.now()}`;
		const results: EmailRunResult[] = new Array(customers.length);
		const writtenFiles: string[] = [];
		let completed = 0;
		const concurrency = Math.max(
			1,
			Math.min(5, this.deps.settings.concurrency || 1),
		);
		let nextIndex = 0;

		const processAt = async (index: number): Promise<boolean> => {
			if (options.token.canceled) return false;
			const customer = customers[index]!;
			options.onProgress?.({
				index,
				total: customers.length,
				phase: "准备客户资料",
				customerName: customer.name,
			});
			let result: EmailRunResult;
			try {
				result = await this.processCustomer(customer, options, batchId);
			} catch (error) {
				if (error instanceof CanceledError) return false;
				result = this.failedResult(customer, error);
			}
			results[index] = result;
			if (result.emailPath) writtenFiles.push(result.emailPath);
			completed++;
			options.onProgress?.({
				index,
				total: customers.length,
				phase: `完成 ${completed}/${customers.length}`,
				customerName: customer.name,
			});
			options.onResult?.(result);
			return true;
		};

		const worker = async (): Promise<void> => {
			while (true) {
				if (options.token.canceled) return;
				const index = nextIndex++;
				if (index >= customers.length) return;
				if (!(await processAt(index))) return;
			}
		};

		// 先单独跑第一个客户把 DeepSeek 前缀缓存热起来，再按并发处理其余客户，
		// 避免首批并发请求在缓存建立前全部按全价 miss。
		if (customers.length >= 2 && concurrency > 1) {
			await processAt(0);
			nextIndex = 1;
		}

		await Promise.all(
			Array.from(
				{
					length: Math.min(
						concurrency,
						Math.max(0, customers.length - nextIndex),
					),
				},
				() => worker(),
			),
		);

		const ordered = results.filter((item): item is EmailRunResult => Boolean(item));
		await this.deps.state.saveRun(batchId, {
			at: isoNow(),
			results: ordered.map((result) => ({
				customer: result.customer.path,
				status: result.status,
				emails: result.emails.map((email) => email.id),
				errors: result.errors,
				warnings: result.warnings,
				rawEmail: result.rawEmail,
				emailPath: result.emailPath,
			})),
		});

		return {
			results: ordered,
			writtenFiles,
			errors: ordered.flatMap((result) =>
				result.errors.map((message) => `${result.customer.name}: ${message}`),
			),
			canceled: options.token.canceled,
		};
	}

	private failedStatus(
		customer: CustomerRecord,
		message: string,
	): CustomerDevStatus {
		return {
			kind: "failed",
			customerName: customer.name,
			emailCount: 0,
			message,
			at: isoNow(),
		};
	}

	private failedResult(
		customer: CustomerRecord,
		error: unknown,
	): EmailRunResult {
		const message = error instanceof Error ? error.message : String(error);
		return {
			customer,
			contacts: [],
			contactWarnings: [],
			emails: [],
			errors: [message],
			warnings: [],
			rawEmail: null,
			emailPath: null,
			status: this.failedStatus(customer, message),
		};
	}

	private resultWith(
		customer: CustomerRecord,
		contacts: Contact[],
		contactWarnings: EmailRunResult["contactWarnings"],
		emails: EmailRecord[],
		errors: string[],
		warnings: string[],
		rawEmail: string | null,
		emailPath: string | null,
		status: CustomerDevStatus,
	): EmailRunResult {
		return {
			customer,
			contacts,
			contactWarnings,
			emails,
			errors,
			warnings,
			rawEmail,
			emailPath,
			status,
		};
	}

	private catalogCache: {
		dirFiles: string[];
		knowledgeFiles: string[];
	} | null = null;

	/**
	 * 附件候选来源（无需任何设置）：
	 * ① 输出目录下 `附件/` 的文件；② 知识库正文里点名的文件。
	 * 两者合并去重后交给 AI。
	 */
	private catalogSources(): { dirFiles: string[]; knowledgeFiles: string[] } {
		if (this.catalogCache) return this.catalogCache;
		this.catalogCache = attachmentCatalogSources(
			this.deps.adapter,
			this.deps.knowledge,
			this.deps.settings.outputDir,
		);
		return this.catalogCache;
	}

	private async processCustomer(
		customer: CustomerRecord,
		options: PipelineOptions,
		batchId: string,
	): Promise<EmailRunResult> {
		const settings = this.deps.settings;
		const adapter = this.deps.adapter;
		// 附件候选清单每次都算一遍代价很小，但缓存到本次运行能省一次文件扫描。
		const attachmentCatalog = buildAttachmentCatalog(this.catalogSources());
		const resolveAttachment = (path: string): string | null =>
			adapter.resolveLinkPath(path, customer.path);
		const payload = await this.deps.repo.load(
			customer,
			Math.max(500, settings.truncateBodyChars),
		);
		const allContacts = payload.contacts.contacts;
		const departedContacts = allContacts.filter(isDepartedContact);
		// 备注含「离职」的联系人不计数、不生成邮件，也不参与渠道破冰。
		const contacts = allContacts.filter((contact) => !isDepartedContact(contact));
		const warnings = payload.contacts.warnings.map(
			(warning) => `第 ${warning.line} 行：${warning.message}`,
		);
		if (departedContacts.length > 0) {
			const names = departedContacts
				.map((contact) => contact.name || contact.raw)
				.join("、");
			warnings.push(`已跳过备注标记离职的联系人：${names}`);
		}
		const errors: string[] = [];

		const emailContacts = contacts.filter(
			(contact) => usableEmails(contact).length > 0,
		);
		const greetingEnabled =
			this.deps.channelGreetingsEnabled &&
			this.deps.channelConfigs.length > 0;
		const channelGroups = greetingEnabled
			? groupContactsByChannel(
					contacts,
					this.deps.channelConfigs,
					true,
				)
			: [];
		if (emailContacts.length === 0 && channelGroups.length === 0) {
			const summary = summarizeInvalidStatuses(
				contacts.flatMap((contact) => contact.statuses ?? []),
			);
			const allMarked = contacts.length > 0 && summary !== "";
			const allDeparted = allContacts.length > 0 && contacts.length === 0;
			const message = allDeparted
				? "联系人备注都标记了离职，无需联系，未调用 AI"
				: allMarked
					? `联系人的联系方式都已标记失效（${summary}），未调用 AI`
					: allContacts.length === 0
						? "没有解析到联系人区段，未调用 AI"
						: "联系人没有可用的邮箱或渠道，未调用 AI";
			const status: CustomerDevStatus = {
				kind: "no_contact",
				customerName: customer.name,
				emailCount: 0,
				message,
				at: isoNow(),
			};
			return this.resultWith(
				customer,
				contacts,
				payload.contacts.warnings,
				[],
				errors,
				[...warnings, message],
				null,
				null,
				status,
			);
		}

		const promptCustomer: PromptCustomer = {
			name: customer.name,
			path: customer.path,
			frontmatterText: payload.frontmatterText,
			contactSection: payload.contactSection,
			bodyExcerpt: payload.bodyExcerpt,
			bodyTruncated: payload.bodyTruncated,
		};

		const companyDomain = companyEmailDomainFromFrontmatter(customer.fm);
		const emailPlans = new Map(
			contacts.map((contact) => [
				contact.id,
				selectPrimaryAndCcEmails(contact, companyDomain),
			]),
		);
		const validationContext = {
			contactIds: new Set(contacts.map((contact) => contact.id)),
			contactEmails: new Map(
				contacts.map((contact) => {
					const plan = emailPlans.get(contact.id);
					const ordered = plan?.primary
						? [plan.primary, ...plan.cc]
						: usableEmails(contact);
					return [contact.id, ordered];
				}),
			),
			maxBodyChars: EMAIL_MAX_CHARS,
			resolveAttachment,
		};

		const aiPath = aiFilePath(settings.outputDir, customer.name);
		let existingFileContent: string | null = null;
		let existingAnalysis: AnalysisResult | null = null;
		let existingEmails: EmailRecord[] = [];
		if (adapter.exists(aiPath)) {
			try {
				const content = await adapter.read(aiPath);
				const parsed = parseCustomerAIFile(content);
				existingAnalysis = analysisRecordToResult(parsed.file.analysis);
				existingEmails = parsed.file.emails;
				existingFileContent = content;
				warnings.push(...parsed.file.warnings);
			} catch (error) {
				const message = `读取已有 AI 文件失败，未写入：${
					error instanceof Error ? error.message : String(error)
				}`;
				errors.push(message);
				return this.resultWith(
					customer,
					contacts,
					payload.contacts.warnings,
					[],
					errors,
					warnings,
					null,
					null,
					this.failedStatus(customer, message),
				);
			}
		}

		const region = customer.fm["地区"];
		const override = options.languageOverrides.get(customer.path);
		const guess = guessLanguage(region);
		const language: LanguageRequirement | null = override
			? {
					code: override,
					label: languageLabel(override),
					confidence: "high",
					source: "用户指定",
				}
			: guess
				? {
						code: guess.code,
						label: guess.label,
						confidence: guess.confidence,
						source: typeof region === "string" ? `地区：${region}` : "地区推断",
					}
				: null;

		// ---- 邮件阶段（流程与之前一致，只是不再中途返回，好让破冰阶段继续）----
		const records: EmailRecord[] = [];
		let emailPhaseError: string | null = null;
		let noSuitableReason: string | null = null;
		let rawEmail: string | null = null;
		if (emailContacts.length > 0) {
			const now = new Date();
			const history = sendHistoryFrom(customer.fm, existingEmails);
			const sendTime = sendTimeBrief({
				region,
				now,
				history,
				maxEmails: emailContacts.length,
			});
			const emailPrompt = buildEmailUserPrompt({
				knowledge: this.deps.knowledge,
				customer: promptCustomer,
				contacts,
				analysis: existingAnalysis,
				language,
				attachmentCatalog,
				focusContactId: null,
				emailHistory: existingEmails,
				sendTime,
			});
			const outcome = await this.requestValidated(
				EMAIL_SYSTEM_PROMPT,
				emailPrompt,
				validationContext,
				options.token,
				{
					kind: "email",
					label: `${customer.name} · 生成开发邮件`,
					customerName: customer.name,
					customerPath: customer.path,
				},
			);
			errors.push(...outcome.errors);
			warnings.push(...outcome.warnings);
			rawEmail = outcome.raw;
			if (!outcome.ok) {
				await this.deps.state.saveRaw(
					batchId,
					customer.name,
					"email",
					outcome.raw,
				);
				emailPhaseError = `AI 返回未通过校验：${outcome.errors
					.map((error) => error)
					.join("；")}`;
				errors.push(emailPhaseError);
			} else if (outcome.emails.length === 0) {
				noSuitableReason =
					outcome.noSuitableContactReason ??
					"AI 未找到适合发送开发邮件的联系人";
			} else {
				outcome.emails.forEach((draft, index) => {
					const contact = findContact(contacts, draft.contactId);
					const recipients = contact
						? selectPrimaryAndCcEmails(contact, companyDomain)
						: { primary: "", cc: [] };
					if (!contact || !recipients.primary) {
						errors.push(
							`找不到联系人 ${draft.contactId} 的可用邮箱，已跳过这封邮件`,
						);
						return;
					}
					const plan = resolveSendTime({
						region,
						now,
						history,
						sequence: index,
						aiDate: draft.sendDate,
					});
					warnings.push(...plan.warnings);
					records.push(
						createEmailRecord({
							contactRaw: contact.raw,
							email: recipients.primary,
							language: draft.language,
							languageLabel: languageLabel(draft.language),
							summaryZh: draft.emailSummaryZh,
							subject: draft.subject,
							body: draft.body,
							suggestedTime: plan.suggestedTime,
							timezone: plan.timezone,
							timeReason: plan.timeReason,
							attachments: draft.attachments,
						}),
					);
				});
				if (records.length === 0) {
					emailPhaseError = "校验通过但没有可落盘的邮件";
					errors.push(emailPhaseError);
					await this.deps.state.saveRaw(
						batchId,
						customer.name,
						"email",
						outcome.raw,
					);
				}
			}
		}

		// ---- 渠道破冰阶段（独立于邮件，按优先级选渠道 + 各自指导文件）----
		const existingGreetings = parseChannelGreetings(
			existingFileContent ?? "",
		);
		const freshGreetings = new Map<string, ChannelGreetingRecord>();
		const greetingPhaseRan = channelGroups.length > 0;
		if (greetingPhaseRan) {
			for (const group of channelGroups) {
				const first = group[0]!;
				const label = first.chosen.label;
				const key = channelKey(first.chosen.config.channel);
				const bundle = key
					? this.deps.greetingKnowledge.get(key)
					: undefined;
				const setupError = key
					? this.deps.greetingKnowledgeErrors.get(key)
					: undefined;
				if (!bundle) {
					errors.push(
						`渠道 ${label} 的指导文件不可用：${
							setupError ?? "未加载"
						}`,
					);
					continue;
				}
				const prompt = buildGreetingUserPrompt({
					knowledge: bundle,
					customer: promptCustomer,
					channelLabel: label,
					contacts: group.map((item) => ({
						contact: item.contact,
						channel: {
							tag: item.chosen.tag,
							label: item.chosen.label,
							content: item.chosen.content,
						},
					})),
					language,
					existingTexts: existingGreetings
						.filter((record) =>
							group.some(
								(item) => item.contact.id === record.contactId,
							),
						)
						.map((record) => record.text),
				});
				const greetingOutcome = await this.requestGreetings(
					prompt,
					{
						contactIds: new Set(
							group.map((item) => item.contact.id),
						),
						channelLabel: label,
						language: language?.code ?? null,
					},
					options.token,
					{
						kind: "greeting",
						label: `${customer.name} · ${label} 破冰文案`,
						customerName: customer.name,
						customerPath: customer.path,
					},
				);
				errors.push(...greetingOutcome.errors);
				warnings.push(...greetingOutcome.warnings);
				if (!greetingOutcome.ok) {
					await this.deps.state.saveRaw(
						batchId,
						customer.name,
						`greeting-${key ?? "channel"}`,
						greetingOutcome.raw,
					);
					errors.push(`渠道 ${label} 破冰文案未通过校验`);
					continue;
				}
				for (const draft of greetingOutcome.greetings) {
					const item = group.find(
						(entry) => entry.contact.id === draft.contactId,
					);
					if (!item) continue;
					const previous = existingGreetings.find(
						(record) => record.contactId === item.contact.id,
					);
					const unchanged =
						previous !== undefined &&
						previous.text === draft.text &&
						previous.channel === label &&
						previous.content === item.chosen.content &&
						previous.language === draft.language;
					freshGreetings.set(item.contact.id, {
						contactId: item.contact.id,
						contact: item.contact.name || item.contact.raw,
						channel: label,
						content: item.chosen.content,
						language: draft.language,
						text: draft.text,
						updatedAt: unchanged
							? previous!.updatedAt
							: isoNow(),
					});
				}
			}
		}

		// 最终破冰列表：本次选中的联系人 -> 新文案；生成失败/没返回 -> 保留旧记录；
		// 联系人没了或不再有可用（已开启）渠道 -> 旧记录被清掉。
		const greetingRecords: ChannelGreetingRecord[] = [];
		if (greetingPhaseRan) {
			for (const contact of contacts) {
				const chosen = selectContactChannel(
					contact,
					this.deps.channelConfigs,
					true,
				);
				if (!chosen) continue;
				const fresh = freshGreetings.get(contact.id);
				if (fresh) {
					greetingRecords.push(fresh);
					continue;
				}
				const old = existingGreetings.find(
					(record) => record.contactId === contact.id,
				);
				if (old) greetingRecords.push(old);
			}
		}

		// ---- 一次写盘：邮件追加 + 破冰区段替换 ----
		let nextContent: string | null = existingFileContent;
		if (records.length > 0) {
			nextContent = appendEmailsToContent(
				nextContent,
				customer.name,
				records,
			);
		}
		if (greetingPhaseRan) {
			const unchanged =
				JSON.stringify(existingGreetings) ===
				JSON.stringify(greetingRecords);
			if (!unchanged) {
				if (nextContent) {
					nextContent = setChannelGreetingsInContent(
						nextContent,
						greetingRecords,
					);
				} else if (greetingRecords.length > 0) {
					nextContent = setChannelGreetingsInContent(
						appendEmailsToContent(null, customer.name, []),
						greetingRecords,
					);
				}
			}
		}
		let writeError: string | null = null;
		if (nextContent !== null && nextContent !== existingFileContent) {
			try {
				await adapter.write(aiPath, nextContent);
			} catch (error) {
				writeError = `写入 AI 文件失败：${
					error instanceof Error ? error.message : String(error)
				}`;
				errors.push(writeError);
			}
		}

		const greetingCount = freshGreetings.size;
		const greetingWarningsPartial =
			greetingCount > 0 &&
			warnings.some(
				(warning) =>
					warning.includes("已跳过") ||
					warning.includes("只保留第一"),
			);

		if (emailPhaseError || writeError) {
			const message = emailPhaseError ?? writeError!;
			return this.resultWith(
				customer,
				contacts,
				payload.contacts.warnings,
				[],
				errors,
				warnings,
				rawEmail,
				null,
				this.failedStatus(customer, message),
			);
		}

		let status: CustomerDevStatus;
		if (
			records.length === 0 &&
			greetingCount === 0 &&
			noSuitableReason !== null
		) {
			status = {
				kind: "no_suitable",
				customerName: customer.name,
				emailCount: 0,
				message: noSuitableReason,
				at: isoNow(),
			};
			warnings.push(noSuitableReason);
		} else if (records.length === 0 && greetingCount === 0) {
			const message =
				emailContacts.length === 0
					? "AI 未返回破冰文案"
					: "没有生成任何内容";
			warnings.push(message);
			status = {
				kind: "generated",
				customerName: customer.name,
				emailCount: 0,
				greetingCount: 0,
				message,
				at: isoNow(),
			};
		} else {
			const parts: string[] = [];
			if (records.length > 0) {
				const emailPartial = warnings.some(
					(warning) =>
						warning.includes("已跳过") ||
						warning.includes("只采用前"),
				);
				parts.push(
					emailPartial
						? `已生成 ${records.length} 封（部分邮件未通过校验）`
						: `已生成 ${records.length} 封`,
				);
			}
			if (greetingCount > 0) {
				parts.push(
					greetingWarningsPartial
						? `生成 ${greetingCount} 条破冰文案（部分未通过校验）`
						: `生成 ${greetingCount} 条破冰文案`,
				);
			}
			status = {
				kind: "generated",
				customerName: customer.name,
				emailCount: records.length,
				greetingCount,
				message: parts.join("，"),
				at: isoNow(),
			};
		}

		const result = this.resultWith(
			customer,
			contacts,
			payload.contacts.warnings,
			records,
			errors,
			warnings,
			rawEmail,
			nextContent !== null && nextContent !== existingFileContent
				? aiPath
				: null,
			status,
		);
		if (greetingPhaseRan) result.greetings = greetingRecords;
		return result;
	}

	private async requestGreetings(
		prompt: string,
		context: GreetingValidationContext,
		token: CancelToken,
		meta: AIRequestMeta,
	): Promise<GreetingRequestOutcome> {
		const client = this.deps.client;
		let raw = await client.complete(
			GREETING_SYSTEM_PROMPT,
			prompt,
			token,
			meta,
		);
		let validation = validateGreetingResult(parseJsonLoose(raw), context);
		if (!validation.ok) {
			const detail = validation.errors
				.map((error) => `${error.field}: ${error.message}`)
				.join("；");
			const repairPrompt =
				`${prompt}\n\n## 上一次输出未通过程序校验\n` +
				`错误：${detail}\n` +
				`上次输出（已截断）：\n${raw.slice(0, 4000)}\n\n` +
				"请根据错误修正，仍然只输出完整 JSON。";
			raw = await client.complete(
				GREETING_SYSTEM_PROMPT,
				repairPrompt,
				token,
				{
					...meta,
					kind: "greeting-repair",
					label: meta.customerName
						? `${meta.customerName} · 破冰文案校验失败后自动修复`
						: "破冰文案校验失败后自动修复",
				},
			);
			validation = validateGreetingResult(parseJsonLoose(raw), context);
		}
		return {
			raw,
			ok: validation.ok,
			greetings: validation.greetings,
			errors: validation.errors.map(
				(error) => `${error.field}: ${error.message}`,
			),
			warnings: validation.warnings,
		};
	}

	private async requestValidated(
		system: string,
		prompt: string,
		context: {
			contactIds: Set<string>;
			contactEmails: Map<string, string[]>;
			maxBodyChars: number;
		},
		token: CancelToken,
		meta: AIRequestMeta,
	): Promise<RequestOutcome> {
		const client = this.deps.client;
		let raw = await client.complete(system, prompt, token, meta);
		let validation = validateAIResult(parseJsonLoose(raw), context);
		if (!validation.ok) {
			const detail = validation.errors
				.map((error) => `${error.field}: ${error.message}`)
				.join("；");
			const repairPrompt =
				`${prompt}\n\n## 上一次输出未通过程序校验\n` +
				`错误：${detail}\n` +
				`上次输出（已截断）：\n${raw.slice(0, 4000)}\n\n` +
				"请根据错误修正，仍然只输出完整 JSON。";
			raw = await client.complete(system, repairPrompt, token, {
				...meta,
				kind: "email-repair",
				label: meta.customerName
					? `${meta.customerName} · 校验失败后自动修复`
					: "校验失败后自动修复",
			});
			validation = validateAIResult(parseJsonLoose(raw), context);
		}
		return {
			raw,
			ok: validation.ok,
			emails: validation.emails,
			noSuitableContactReason: validation.noSuitableContactReason,
			errors: validation.errors.map(
				(error) => `${error.field}: ${error.message}`,
			),
			warnings: validation.warnings,
		};
	}
}

export function describeCustomerFile(path: string): string {
	const parts = path.split("/");
	const file = parts[parts.length - 1] ?? path;
	return file.replace(/\.md$/i, "");
}

export function batchFileName(index: number, name: string): string {
	return `${String(index + 1).padStart(2, "0")}-${sanitizeFileName(name)}`;
}
