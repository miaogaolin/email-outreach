import { App, PluginSettingTab, Setting, Notice, type TextComponent } from "obsidian";
import {
	AI_LOG_FILE_NAME,
	AI_LOG_MAX_ENTRIES,
	AI_LOG_STATE_DIR,
	aiLogStatusLabel,
	formatAILogDuration,
	formatAILogEntries,
	formatAILogEntry,
	formatAILogTime,
	formatAILogUsage,
	type AILogEntry,
} from "../core/ai-log";
import {
	DEFAULT_EMAIL_SIGNATURE,
	getConfigProblems,
	getImapProblems,
	getSmtpProblems,
	type WorkbenchMode,
} from "./settings";
import { signaturePreviewHtml } from "../core/signature";
import { DEFAULT_CONTACT_SEARCH_GUIDE } from "../core/prompt";
import { moveChannelConfig } from "../core/channel-config";
import type { OutreachPluginApi } from "./plugin-api";
import { confirm } from "./modals/confirm";
import { VaultPathSuggest } from "./path-suggest";
import { ChannelInputSuggest } from "./channel-suggest";
import { copyText } from "./clipboard";
import type { PathSuggestMode } from "../core/path-suggest";

export interface SettingsHost extends OutreachPluginApi {
	getKnowledgeSummary(): Promise<string>;
	clearSelection(): void;
	clearApiKey(): Promise<void>;
	clearSmtpPassword(): Promise<void>;
	clearImapPassword(): Promise<void>;
	/** IMAP 登录 → 打开 INBOX → 断开，返回一句话结果。 */
	testImap(): Promise<string>;
	/** 手动检查一次退信（IMAP INBOX），返回一句话结果。 */
	checkBouncesNow(): Promise<string>;
	/** 列出 Obsidian keychain（secretStorage）里所有密钥 id。 */
	listSecrets(): string[];
	/** 读取 keychain 里某个密钥的值；读不到或为空返回 null。 */
	readSecret(id: string): string | null;
	listModels(): Promise<string[]>;
	/** 用当前 AI 配置发一个最小请求，返回一句话结果。 */
	testAiConnection(): Promise<string>;
	/** 用当前 AI 配置发一条测试联网搜索，返回一句话结果。 */
	testWebSearch(): Promise<string>;
	reloadBasesView(): void;
	/** 读取本机 AI 日志（最新在前）。 */
	loadAILogs(): Promise<AILogEntry[]>;
	clearAILogs(): Promise<void>;
}

export class EmailOutreachSettingTab extends PluginSettingTab {
	private signatureSaveTimer: number | null = null;
	private pathSuggests: VaultPathSuggest[] = [];
	private channelSuggests: ChannelInputSuggest[] = [];

	constructor(
		app: App,
		private host: SettingsHost,
	) {
		super(app, host as unknown as import("obsidian").Plugin);
	}

	hide(): void {
		this.flushSignatureSave();
		this.disposePathSuggests();
		super.hide();
	}

	private disposePathSuggests(): void {
		for (const suggest of this.pathSuggests) suggest.dispose();
		this.pathSuggests = [];
		for (const suggest of this.channelSuggests) suggest.dispose();
		this.channelSuggests = [];
	}

	/**
	 * 重建设置页并还原滚动位置。
	 * 直接 `display()` 会让设置弹窗滚回顶部（添加/移动/删除渠道时最明显）。
	 */
	private redisplay(): void {
		const tops: Array<[HTMLElement, number]> = [];
		let el: HTMLElement | null = this.containerEl;
		while (el) {
			if (el.scrollTop > 0) tops.push([el, el.scrollTop]);
			el = el.parentElement;
		}
		this.display();
		const apply = (): void => {
			for (const [node, top] of tops) node.scrollTop = top;
		};
		apply();
		window.requestAnimationFrame(apply);
		window.setTimeout(apply, 0);
	}

	/** 给路径输入框挂上 vault 文件/目录的模糊下拉提示。 */
	private attachPathSuggest(
		inputEl: HTMLInputElement,
		options: {
			mode: PathSuggestMode;
			extensions?: string[];
			onPick: (value: string) => void;
		},
	): void {
		this.pathSuggests.push(
			new VaultPathSuggest(this.app, inputEl, {
				mode: options.mode,
				extensions: options.extensions,
				onPick: options.onPick,
			}),
		);
	}

	display(): void {
		const { containerEl } = this;
		this.disposePathSuggests();
		containerEl.empty();
		containerEl.createEl("h2", { text: "Email Outreach 设置" });

		const problems = getConfigProblems(this.host.settings);
		if (problems.length > 0) {
			const box = containerEl.createDiv({ cls: "eo-warning-box" });
			box.createEl("strong", { text: "还需要配置：" });
			const list = box.createEl("ul");
			for (const problem of problems) {
				list.createEl("li", { text: `${problem.label} — ${problem.message}` });
			}
		} else {
			const ok = containerEl.createDiv({ cls: "eo-success-box" });
			ok.setText("基础配置已完成。");
		}

		new Setting(containerEl).setName("AI 服务").setHeading();

		new Setting(containerEl)
			.setName("API 地址")
			.setDesc("OpenAI 兼容接口的 base URL，例如 https://api.deepseek.com")
			.addText((text) =>
				text
					.setPlaceholder("https://api.deepseek.com")
					.setValue(this.host.settings.apiBaseUrl)
					.onChange(async (value) => {
						const next = value.trim();
						if (next !== this.host.settings.apiBaseUrl) {
							// 模型列表随服务商变化，换地址后旧列表不再可信。
							this.host.settings.availableModels = [];
						}
						this.host.settings.apiBaseUrl = next;
						await this.host.saveSettings();
					}),
			);

		let apiKeyInput: TextComponent | null = null;
		new Setting(containerEl)
			.setName("API Key")
			.setDesc(
				"从 Obsidian keychain 选择已有密钥；选「手动输入」可直接填写并保存到 keychain。",
			)
			.addDropdown((dropdown) => {
				const options: Record<string, string> = { "": "— 手动输入 —" };
				for (const id of this.host.listSecrets()) options[id] = id;
				dropdown.addOptions(options);
				dropdown.setValue("");
				dropdown.onChange((value) => {
					if (!value) return;
					const secretValue = this.host.readSecret(value);
					if (!secretValue) {
						new Notice("该 keychain 条目为空或读取失败", 5000);
						return;
					}
					this.host.settings.apiKey = secretValue;
					apiKeyInput?.setValue(secretValue);
					void this.host.saveSettings();
				});
			})
			.addText((text) => {
				apiKeyInput = text;
				text.inputEl.type = "password";
				text
					.setPlaceholder("sk-...")
					.setValue(this.host.settings.apiKey)
					.onChange(async (value) => {
						this.host.settings.apiKey = value.trim();
						await this.host.saveSettings();
					});
			})
			.addButton((button) =>
				button.setButtonText("清除").onClick(async () => {
					await this.host.clearApiKey();
					new Notice("API Key 已清除");
					this.display();
				}),
			);

		let modelInput: TextComponent | null = null;
		new Setting(containerEl)
			.setName("模型名称")
			.setDesc(
				"可手动填写；也可点「获取模型列表」从该 API 服务读取并选择。",
			)
			.addText((text) => {
				modelInput = text;
				text
					.setPlaceholder("例如 deepseek-chat")
					.setValue(this.host.settings.model)
					.onChange(async (value) => {
						this.host.settings.model = value.trim();
						await this.host.saveSettings();
					});
			})
			.addButton((button) =>
				button.setButtonText("获取模型列表").onClick(async () => {
					button.setDisabled(true).setButtonText("获取中…");
					try {
						const models = await this.host.listModels();
						if (!this.host.settings.model.trim() && models.length === 1) {
							this.host.settings.model = models[0]!;
							await this.host.saveSettings();
						}
						new Notice(`已获取 ${models.length} 个模型`, 5000);
						this.display();
					} catch (error) {
						new Notice(
							error instanceof Error ? error.message : String(error),
							12000,
						);
						button.setDisabled(false);
						button.setButtonText("获取模型列表");
					}
				}),
			);

		const availableModels = this.host.settings.availableModels ?? [];
		if (availableModels.length > 0) {
			const current = this.host.settings.model.trim();
			const missing = current !== "" && !availableModels.includes(current);
			new Setting(containerEl)
				.setName("从列表选择")
				.setDesc(
					missing
						? `接口返回 ${availableModels.length} 个模型；当前「${current}」不在列表里，可能已下线，请从下面重新选择。`
						: `接口返回 ${availableModels.length} 个模型。选择后自动填入上方模型名称。`,
				)
				.addDropdown((dropdown) => {
					const options: Record<string, string> = { "": "— 手动填写 —" };
					for (const id of availableModels) options[id] = id;
					dropdown.addOptions(options);
					dropdown.setValue(availableModels.includes(current) ? current : "");
					dropdown.onChange((value) => {
						if (!value) return;
						this.host.settings.model = value;
						modelInput?.setValue(value);
						void this.host.saveSettings();
					});
				});
		}

		new Setting(containerEl)
			.setName("测试连接")
			.setDesc("用当前 API 地址、Key 与模型发一个最小请求，验证是否可用。")
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
					button.setDisabled(true).setButtonText("测试中…");
					try {
						const message = await this.host.testAiConnection();
						new Notice(message, 8000);
					} catch (error) {
						new Notice(
							`连接失败：${error instanceof Error ? error.message : String(error)}`,
							12000,
						);
					} finally {
						button.setDisabled(false);
						button.setButtonText("测试");
					}
				}),
			);

		new Setting(containerEl)
			.setName("测试联网搜索")
			.setDesc(
				"用当前 API 地址与 Key 调一次 DeepSeek 官方 Search API（/v1/tools/search，会按次计费），确认联网搜索可用；失败时原样显示服务端报错。",
			)
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
					button.setDisabled(true).setButtonText("搜索中…");
					try {
						const message = await this.host.testWebSearch();
						new Notice(message, 10000);
					} catch (error) {
						new Notice(
							`联网搜索失败：${error instanceof Error ? error.message : String(error)}`,
							14000,
						);
					} finally {
						button.setDisabled(false);
						button.setButtonText("测试");
					}
				}),
			);

		new Setting(containerEl).setName("文件路径").setHeading();

		const saveInstructionFile = async (value: string): Promise<void> => {
			this.host.settings.instructionFile = value.trim();
			await this.host.saveSettings();
		};
		new Setting(containerEl)
			.setName("AI 主指令文件")
			.setDesc(
				"指向一个 Markdown 文件。可省略 .md 扩展名，也接受 [[双链]] 写法；插件会读取它和其中 [[双链]] 指向的知识文章。输入时支持模糊提示当前 vault 的文件/目录。",
			)
			.addText((text) => {
				text
					.setPlaceholder("2. Permanent/AI 邮件开发/Email Instructions.md")
					.setValue(this.host.settings.instructionFile)
					.onChange((value) => saveInstructionFile(value));
				this.attachPathSuggest(text.inputEl, {
					mode: "file",
					extensions: ["md"],
					onPick: (value) => void saveInstructionFile(value),
				});
			});

		const saveSearchGuideFile = async (value: string): Promise<void> => {
			this.host.settings.contactSearchInstructionFile = value.trim();
			await this.host.saveSettings();
		};
		new Setting(containerEl)
			.setName("联网查找联系人指导文件")
			.setDesc(
				"指向一个 Markdown 文件，只写找谁、保留谁、谁排前面、保留多少位（不涉及返回的数据结构，字段格式由程序固定）。可省略 .md 扩展名，也接受 [[双链]] 写法；只读这个文件本身，填了每次联网查找都会自动读。留空、解析不到或读不到时用下面的内置默认。程序硬上限仍是 20 位新联系人 + 20 条补充，写更多也不会超过。",
			)
			.addText((text) => {
				text
					.setPlaceholder("2. Permanent/AI 邮件开发/联网查找联系人.md")
					.setValue(this.host.settings.contactSearchInstructionFile)
					.onChange((value) => saveSearchGuideFile(value));
				this.attachPathSuggest(text.inputEl, {
					mode: "file",
					extensions: ["md"],
					onPick: (value) => void saveSearchGuideFile(value),
				});
			});
		const defaultGuideEl = containerEl.createDiv({ cls: "eo-muted" });
		defaultGuideEl.style.whiteSpace = "pre-line";
		defaultGuideEl.setText(
			`内置默认（可照抄到文件里再改）：\n${DEFAULT_CONTACT_SEARCH_GUIDE}`,
		);

		const saveCustomerDir = async (value: string): Promise<void> => {
			this.host.settings.customerDir = value.trim();
			this.host.repo.invalidate();
			await this.host.saveSettings();
		};
		new Setting(containerEl)
			.setName("客户目录")
			.setDesc("客户 Markdown 文件所在目录。输入时支持模糊提示当前 vault 的目录。")
			.addText((text) => {
				text
					.setPlaceholder("3. Project/客户")
					.setValue(this.host.settings.customerDir)
					.onChange((value) => saveCustomerDir(value));
				this.attachPathSuggest(text.inputEl, {
					mode: "folder",
					onPick: (value) => void saveCustomerDir(value),
				});
			});

		const saveOutputDir = async (value: string): Promise<void> => {
			this.host.settings.outputDir = value.trim();
			await this.host.saveSettings();
		};
		new Setting(containerEl)
			.setName("输出目录")
			.setDesc(
				"每个客户在这里生成一个「客户名 - AI开发信息.md」，保存全部邮件和修改历史。输入时支持模糊提示当前 vault 的目录。",
			)
			.addText((text) => {
				text
					.setPlaceholder("4. AI Output/邮件开发")
					.setValue(this.host.settings.outputDir)
					.onChange((value) => saveOutputDir(value));
				this.attachPathSuggest(text.inputEl, {
					mode: "folder",
					onPick: (value) => void saveOutputDir(value),
				});
			});

		new Setting(containerEl).setName("筛选与写回").setHeading();

		new Setting(containerEl)
			.setName("默认排除标签")
			.setDesc("逗号分隔；命中的客户默认不进入开发列表。")
			.addText((text) =>
				text
					.setValue(this.host.settings.excludeTags.join(", "))
					.onChange(async (value) => {
						this.host.settings.excludeTags = value
							.split(/[,，]/)
							.map((item) => item.trim())
							.filter(Boolean);
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("默认排除进度前缀")
			.setDesc("逗号分隔，例如 6.2.正式订单。")
			.addText((text) =>
				text
					.setValue(this.host.settings.excludeProgressPrefixes.join(", "))
					.onChange(async (value) => {
						this.host.settings.excludeProgressPrefixes = value
							.split(/[,，]/)
							.map((item) => item.trim())
							.filter(Boolean);
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("客户双链属性名")
			.setDesc("邮件验收通过后，把 AI 开发信息文件的双链写入客户这个属性。")
			.addText((text) =>
				text
					.setValue(this.host.settings.linkPropertyName)
					.onChange(async (value) => {
						this.host.settings.linkPropertyName =
							value.trim() || "AI开发信息";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("重复生成保护（小时）")
			.setDesc(
				"勾选客户中，N 小时内已生成过有效邮件的默认跳过；0 表示关闭。",
			)
			.addText((text) =>
				text
					.setValue(String(this.host.settings.generateCooldownHours))
					.onChange(async (value) => {
						const raw = value.trim();
						const parsed = raw === "" ? Number.NaN : Number(raw);
						this.host.settings.generateCooldownHours =
							Number.isFinite(parsed) && parsed >= 0 && parsed <= 720
								? Math.round(parsed)
								: 24;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("验收时写入客户双链")
			.addToggle((toggle) =>
				toggle
					.setValue(this.host.settings.writeCustomerLink)
					.onChange(async (value) => {
						this.host.settings.writeCustomerLink = value;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("工作台模式")
			.setDesc(
				"Bases 视图复用 .base 的筛选、列与排序；内置工作台不依赖 Bases。切换后需要重载插件。",
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({
						bases: "Bases 视图（推荐）",
						builtin: "内置工作台",
						both: "两者都启用",
					})
					.setValue(this.host.settings.workbenchMode)
					.onChange(async (value) => {
						this.host.settings.workbenchMode = value as WorkbenchMode;
						await this.host.saveSettings();
						new Notice("工作台模式已保存，重载插件后完全生效");
					}),
			);

		new Setting(containerEl).setName("知识库与提示词预算").setHeading();

		new Setting(containerEl)
			.setName("客户正文截断字数")
			.setDesc("客户笔记可能很长，只把前 N 字送进 AI。")
			.addText((text) =>
				text
					.setValue(String(this.host.settings.truncateBodyChars))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (Number.isFinite(parsed) && parsed >= 500) {
							this.host.settings.truncateBodyChars = parsed;
							await this.host.saveSettings();
						}
					}),
			);

		new Setting(containerEl)
			.setName("知识库最大字数")
			.addText((text) =>
				text
					.setValue(String(this.host.settings.maxKnowledgeChars))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (Number.isFinite(parsed) && parsed >= 1000) {
							this.host.settings.maxKnowledgeChars = parsed;
							await this.host.saveSettings();
						}
					}),
			);

		new Setting(containerEl)
			.setName("知识库最大文件数")
			.addText((text) =>
				text
					.setValue(String(this.host.settings.maxKnowledgeFiles))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (Number.isFinite(parsed) && parsed >= 1) {
							this.host.settings.maxKnowledgeFiles = parsed;
							await this.host.saveSettings();
						}
					}),
			);

		new Setting(containerEl)
			.setName("双链递归深度")
			.setDesc("0 = 只读主指令文件；2 = 主文件 + 一层 + 二层链接。")
			.addSlider((slider) =>
				slider
					.setLimits(0, 4, 1)
					.setValue(this.host.settings.knowledgeDepth)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.host.settings.knowledgeDepth = value;
						await this.host.saveSettings();
					}),
			);

		this.renderChannelGreetingSection(containerEl);
		this.renderSmtpSection(containerEl);
		this.renderImapSection(containerEl);

		new Setting(containerEl).setName("工具").setHeading();

		new Setting(containerEl)
			.setName("知识库状态")
			.setDesc("加载主指令文件及其双链文章，并显示统计。")
			.addButton((button) =>
				button.setButtonText("重新加载并检查").onClick(async () => {
					const summary = await this.host.getKnowledgeSummary();
					new Notice(summary, 12000);
				}),
			);

		new Setting(containerEl)
			.setName("自检")
			.setDesc("检查设置、目录、客户数量、联系人解析与 Bases 可用性。")
			.addButton((button) =>
				button.setButtonText("运行自检").onClick(async () => {
					const report = await this.host.runSelfCheck();
					new Notice(report.slice(0, 800), 15000);
					console.log("[email-outreach] 自检报告\n" + report);
				}),
			);

		new Setting(containerEl)
			.setName("已选客户")
			.setDesc(`当前已选 ${this.host.getSelected().size} 家。`)
			.addButton((button) =>
				button.setButtonText("清空已选").onClick(() => {
					this.host.clearSelection();
					this.display();
				}),
			);

		this.renderAdvancedSection(containerEl);
	}

	/** 渠道破冰：按 `#Contact/...` 渠道配指导文件、优先级与开关。 */
	private renderChannelGreetingSection(containerEl: HTMLElement): void {
		const settings = this.host.settings;
		new Setting(containerEl).setName("渠道破冰").setHeading();

		new Setting(containerEl)
			.setName("启用渠道破冰文案")
			.setDesc(
				"开启后按优先级选一个已开启的渠道生成破冰文案；关闭后不再生成，已有内容不改动。",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(settings.channelGreetingEnabled)
					.onChange(async (value) => {
						settings.channelGreetingEnabled = value;
						await this.host.saveSettings();
					}),
			);

		settings.channelConfigs.forEach((config, index) => {
			const row = new Setting(containerEl).setName(`渠道 ${index + 1}`);
			row.addText((text) => {
				text
					.setPlaceholder("渠道")
					.setValue(config.channel)
					.onChange(async (value) => {
						config.channel = value.trim();
						await this.host.saveSettings();
					});
				text.inputEl.style.width = "110px";
				this.channelSuggests.push(
					new ChannelInputSuggest(this.app, text.inputEl, {
						customerDir: this.host.settings.customerDir,
						onPick: (value) => {
							config.channel = value;
							void this.host.saveSettings();
						},
					}),
				);
			});
			row.addText((text) => {
				text
					.setPlaceholder("指导文件")
					.setValue(config.instructionFile)
					.onChange(async (value) => {
						config.instructionFile = value.trim();
						await this.host.saveSettings();
					});
				this.attachPathSuggest(text.inputEl, {
					mode: "file",
					extensions: ["md"],
					onPick: (value) => {
						config.instructionFile = value;
						void this.host.saveSettings();
					},
				});
				text.inputEl.style.width = "240px";
			});
			row.addExtraButton((button) =>
				button
					.setIcon("chevron-up")
					.setTooltip("上移（越靠前越优先）")
					.setDisabled(index === 0)
					.onClick(async () => {
						settings.channelConfigs = moveChannelConfig(
							settings.channelConfigs,
							index,
							-1,
						);
						await this.host.saveSettings();
						this.redisplay();
					}),
			);
			row.addExtraButton((button) =>
				button
					.setIcon("chevron-down")
					.setTooltip("下移")
					.setDisabled(index === settings.channelConfigs.length - 1)
					.onClick(async () => {
						settings.channelConfigs = moveChannelConfig(
							settings.channelConfigs,
							index,
							1,
						);
						await this.host.saveSettings();
						this.redisplay();
					}),
			);
			row.addToggle((toggle) =>
				toggle
					.setTooltip("启用该渠道")
					.setValue(config.enabled)
					.onChange(async (value) => {
						config.enabled = value;
						await this.host.saveSettings();
					}),
			);
			row.addExtraButton((button) =>
				button
					.setIcon("trash")
					.setTooltip("删除该渠道")
					.onClick(async () => {
						settings.channelConfigs = settings.channelConfigs.filter(
							(_item, i) => i !== index,
						);
						await this.host.saveSettings();
						this.redisplay();
					}),
			);
		});

		if (settings.channelConfigs.length === 0) {
			const empty = containerEl.createEl("p", {
				cls: "eo-muted",
				text: "还没有配置渠道。",
			});
			empty.style.fontSize = "12px";
		}

		new Setting(containerEl).addButton((button) =>
			button.setButtonText("添加渠道").onClick(async () => {
				settings.channelConfigs = [
					...settings.channelConfigs,
					{
						channel: "",
						instructionFile: "",
						enabled: true,
					},
				];
				await this.host.saveSettings();
				this.redisplay();
			}),
		);
	}

	/** 设置页「SMTP 发送」区段。 */
	private renderSmtpSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("SMTP 发送").setHeading();
		const problems = getSmtpProblems(this.host.settings);
		if (problems.length > 0) {
			const box = containerEl.createDiv({ cls: "eo-warning-box" });
			box.createEl("strong", { text: "还不能发送：" });
			const list = box.createEl("ul");
			for (const problem of problems) {
				list.createEl("li", { text: `${problem.label} — ${problem.message}` });
			}
		} else {
			containerEl.createDiv({
				cls: "eo-success-box",
				text: "SMTP 配置完整，可以发送。",
			});
		}

		new Setting(containerEl)
			.setName("SMTP 服务器")
			.setDesc("例如 smtp.qq.com、smtp.exmail.qq.com、smtp.gmail.com")
			.addText((text) =>
				text
					.setPlaceholder("smtp.example.com")
					.setValue(this.host.settings.smtpHost)
					.onChange(async (value) => {
						this.host.settings.smtpHost = value.trim();
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("端口与加密方式")
			.setDesc("587 用 STARTTLS；465 用 SSL/TLS；25 基本已被服务商禁用，只在自建服务器上使用。")
			.addText((text) => {
				text.inputEl.type = "number";
				text
					.setValue(String(this.host.settings.smtpPort))
					.onChange(async (value) => {
						const port = Number.parseInt(value, 10);
						if (Number.isFinite(port) && port > 0 && port <= 65535) {
							this.host.settings.smtpPort = port;
							await this.host.saveSettings();
						}
					});
			})
			.addDropdown((dropdown) =>
				dropdown
					.addOption("starttls", "STARTTLS")
					.addOption("tls", "SSL / TLS")
					.addOption("none", "不加密（不推荐）")
					.setValue(this.host.settings.smtpSecurity)
					.onChange(async (value) => {
						this.host.settings.smtpSecurity =
							value === "tls" || value === "none" ? value : "starttls";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("SMTP 用户名")
			.setDesc("多数邮箱就是完整邮箱地址。")
			.addText((text) =>
				text
					.setValue(this.host.settings.smtpUsername)
					.onChange(async (value) => {
						this.host.settings.smtpUsername = value.trim();
						await this.host.saveSettings();
					}),
			);

		let smtpPasswordInput: TextComponent | null = null;
		new Setting(containerEl)
			.setName("SMTP 密码 / 授权码")
			.setDesc(
				"从 Obsidian keychain 选择已有密钥；选「手动输入」可直接填写并保存。QQ/163 等需用「授权码」而不是登录密码。",
			)
			.addDropdown((dropdown) => {
				const options: Record<string, string> = { "": "— 手动输入 —" };
				for (const id of this.host.listSecrets()) options[id] = id;
				dropdown.addOptions(options);
				dropdown.setValue("");
				dropdown.onChange((value) => {
					if (!value) return;
					const secretValue = this.host.readSecret(value);
					if (!secretValue) {
						new Notice("该 keychain 条目为空或读取失败", 5000);
						return;
					}
					this.host.settings.smtpPassword = secretValue;
					smtpPasswordInput?.setValue(secretValue);
					void this.host.saveSettings();
				});
			})
			.addText((text) => {
				smtpPasswordInput = text;
				text.inputEl.type = "password";
				text
					.setValue(this.host.settings.smtpPassword)
					.onChange(async (value) => {
						this.host.settings.smtpPassword = value;
						await this.host.saveSettings();
					});
			})
			.addButton((button) =>
				button.setButtonText("清除").onClick(async () => {
					await this.host.clearSmtpPassword();
					new Notice("SMTP 密码已清除");
					this.display();
				}),
			);

		new Setting(containerEl)
			.setName("发件邮箱")
			.setDesc("收件人看到的 From 地址（多数服务器要求与登录邮箱一致）。")
			.addText((text) =>
				text
					.setPlaceholder("zoe@example.com")
					.setValue(this.host.settings.smtpFromEmail)
					.onChange(async (value) => {
						this.host.settings.smtpFromEmail = value.trim();
						await this.host.saveSettings();
					}),
			)
			.addText((text) =>
				text
					.setPlaceholder("发件人显示名（可选）")
					.setValue(this.host.settings.smtpFromName)
					.onChange(async (value) => {
						this.host.settings.smtpFromName = value.trim();
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("回信地址（Reply-To）")
			.setDesc("留空则不写 Reply-To，收件人直接回复发件邮箱。")
			.addText((text) =>
				text
					.setPlaceholder("可留空")
					.setValue(this.host.settings.smtpReplyTo)
					.onChange(async (value) => {
						this.host.settings.smtpReplyTo = value.trim();
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("连接与应答超时")
			.setDesc("毫秒。国内邮箱建议不低于 15000。")
			.addText((text) => {
				text.inputEl.type = "number";
				text
					.setValue(String(this.host.settings.smtpTimeoutMs))
					.onChange(async (value) => {
						const ms = Number.parseInt(value, 10);
						if (Number.isFinite(ms) && ms >= 3000 && ms <= 120000) {
							this.host.settings.smtpTimeoutMs = ms;
							await this.host.saveSettings();
						}
					});
			});

		new Setting(containerEl)
			.setName("测试连接")
			.setDesc("连接 → EHLO → STARTTLS → 登录 → 断开，不投递邮件。")
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
					button.setDisabled(true);
					try {
						const message = await this.host.testSmtp();
						new Notice(message, 10000);
					} finally {
						button.setDisabled(false);
					}
				}),
			)
			.addButton((button) =>
				button.setButtonText("发送测试邮件").onClick(async () => {
					button.setDisabled(true);
					try {
						const message = await this.host.sendTestEmail();
						new Notice(message, 12000);
					} finally {
						button.setDisabled(false);
					}
				}),
			);

		new Setting(containerEl)
			.setName("启用自动发送")
			.setDesc(
				"开启后：之后验收通过、未发送且建议发送时间已到的邮件会自动发出（包括关闭 Obsidian 期间错过的，重新打开后立即补发）。升级前已经验收的旧邮件不会自动补发，仍可在列表/审核弹窗里手动发送。关掉后全部只能手动发送。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.autoSendEnabled).onChange(async (value) => {
					this.host.settings.autoSendEnabled = value;
					await this.host.saveSettings();
					new Notice(value ? "已开启自动发送" : "已关闭自动发送");
				}),
			);

		const sendStatus = this.host.getSendStatus();
		containerEl.createDiv({
			cls: "eo-muted",
			text: `当前待发送 ${sendStatus.pending} 封${
				sendStatus.unsendable > 0
					? `；${sendStatus.unsendable} 封已验收但没有可换算的发送时间，不会自动发`
					: ""
			}${
				sendStatus.legacy > 0
					? `；${sendStatus.legacy} 封旧已验收邮件不会自动发送，可手动发送`
					: ""
			}${
				sendStatus.suppressed > 0
					? `；${sendStatus.suppressed} 封收件邮箱已标记失效，不会发送${
							sendStatus.suppressedSummary
								? `（${sendStatus.suppressedSummary}）`
								: ""
						}`
					: ""
			}${
				sendStatus.dormant > 0
					? `；${sendStatus.dormant} 封因客户已在后续阶段暂停自动发送（可手动发送）`
					: ""
			}${
				sendStatus.nextAt
					? `；下一封到期：${sendStatus.nextAt.toLocaleString()}`
					: ""
			}`,
		});

		this.renderSignatureSection(containerEl);
	}

	/** 收件（IMAP）：只读 INBOX 里的退信，判断邮箱是不是失效。 */
	private renderImapSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("收件（IMAP）查退信").setHeading();
		containerEl.createDiv({
			cls: "eo-muted",
			text: "只读收件箱（INBOX）里的退信（NDR）：不展示邮件、不解析回复、不改已读状态、不删信。只处理最近发过邮件的地址（天数见下），认出的失效地址直接写到客户笔记的联系人行上（#联系状态/…）。",
		});
		const problems = getImapProblems(this.host.settings);
		if (problems.length > 0) {
			const box = containerEl.createDiv({ cls: "eo-warning-box" });
			box.createEl("strong", { text: "还不能自动检查：" });
			const list = box.createEl("ul");
			for (const problem of problems) {
				list.createEl("li", { text: `${problem.label} — ${problem.message}` });
			}
		} else {
			containerEl.createDiv({
				cls: "eo-success-box",
				text: "IMAP 配置完整，可以检查退信。",
			});
		}

		new Setting(containerEl)
			.setName("启用自动检查")
			.setDesc("开启后：插件启动时查一次，之后每 30 分钟查一次（有新标记才弹提示）。关掉后只能在下面手动查。")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.imapEnabled).onChange(async (value) => {
					this.host.settings.imapEnabled = value;
					await this.host.saveSettings();
					new Notice(value ? "已开启自动检查退信" : "已关闭自动检查退信");
				}),
			);

		new Setting(containerEl)
			.setName("复用 SMTP 账号密码")
			.setDesc("开启时 IMAP 直接用上面的 SMTP 用户名与密码 / 授权码（163、126、QQ 通常就是同一套）。")
			.addToggle((toggle) =>
				toggle
					.setValue(this.host.settings.imapReuseSmtpAuth)
					.onChange(async (value) => {
						this.host.settings.imapReuseSmtpAuth = value;
						await this.host.saveSettings();
						this.redisplay();
					}),
			);

		new Setting(containerEl)
			.setName("IMAP 服务器")
			.setDesc("例如 imap.163.com、imap.qq.com、imap.gmail.com")
			.addText((text) =>
				text
					.setPlaceholder("imap.example.com")
					.setValue(this.host.settings.imapHost)
					.onChange(async (value) => {
						this.host.settings.imapHost = value.trim();
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("端口与加密方式")
			.setDesc("993 用 SSL/TLS（推荐）；143 用 STARTTLS。")
			.addText((text) => {
				text.inputEl.type = "number";
				text
					.setValue(String(this.host.settings.imapPort))
					.onChange(async (value) => {
						const port = Number.parseInt(value, 10);
						if (Number.isFinite(port) && port > 0 && port <= 65535) {
							this.host.settings.imapPort = port;
							await this.host.saveSettings();
						}
					});
			})
			.addDropdown((dropdown) =>
				dropdown
					.addOption("tls", "SSL / TLS")
					.addOption("starttls", "STARTTLS")
					.addOption("none", "不加密（不推荐）")
					.setValue(this.host.settings.imapSecurity)
					.onChange(async (value) => {
						this.host.settings.imapSecurity =
							value === "starttls" || value === "none" ? value : "tls";
						await this.host.saveSettings();
					}),
			);

		if (!this.host.settings.imapReuseSmtpAuth) {
			new Setting(containerEl)
				.setName("IMAP 用户名")
				.setDesc("多数邮箱就是完整邮箱地址。")
				.addText((text) =>
					text
						.setValue(this.host.settings.imapUsername)
						.onChange(async (value) => {
							this.host.settings.imapUsername = value.trim();
							await this.host.saveSettings();
						}),
				);

			let imapPasswordInput: TextComponent | null = null;
			new Setting(containerEl)
				.setName("IMAP 密码 / 授权码")
				.setDesc("选「手动输入」可直接填写；163 / QQ 等用授权码而不是登录密码。")
				.addDropdown((dropdown) => {
					const options: Record<string, string> = { "": "— 手动输入 —" };
					for (const id of this.host.listSecrets()) options[id] = id;
					dropdown.addOptions(options);
					dropdown.setValue("");
					dropdown.onChange((value) => {
						if (!value) return;
						const secretValue = this.host.readSecret(value);
						if (!secretValue) {
							new Notice("该 keychain 条目为空或读取失败", 5000);
							return;
						}
						this.host.settings.imapPassword = secretValue;
						imapPasswordInput?.setValue(secretValue);
						void this.host.saveSettings();
					});
				})
				.addText((text) => {
					imapPasswordInput = text;
					text.inputEl.type = "password";
					text
						.setValue(this.host.settings.imapPassword)
						.onChange(async (value) => {
							this.host.settings.imapPassword = value;
							await this.host.saveSettings();
						});
				})
				.addButton((button) =>
					button.setButtonText("清除").onClick(async () => {
						await this.host.clearImapPassword();
						new Notice("IMAP 密码已清除");
						this.display();
					}),
				);
		}

		new Setting(containerEl)
			.setName("只看最近多少天内发过的邮件")
			.setDesc(
				"1–90 天。只检查这段时间内真的发过邮件的收件地址：没发过的不查，已经标了失效状态的也不重复查；首次检查的收信回溯窗口同样按这个天数算。",
			)
			.addText((text) => {
				text.inputEl.type = "number";
				text
					.setValue(String(this.host.settings.bounceLookbackDays))
					.onChange(async (value) => {
						const days = Number.parseInt(value, 10);
						if (Number.isFinite(days) && days >= 1 && days <= 90) {
							this.host.settings.bounceLookbackDays = days;
							await this.host.saveSettings();
						}
					});
			});

		new Setting(containerEl)
			.setName("测试连接 / 立即检查")
			.setDesc("测试只做「登录 → 打开 INBOX → 断开」；检查只读上次之后的新邮件（首次按上面的天数回溯），只处理最近发过邮件、尚未标记的地址。")
			.addButton((button) =>
				button.setButtonText("测试连接").onClick(async () => {
					button.setDisabled(true);
					try {
						new Notice(await this.host.testImap(), 10000);
					} finally {
						button.setDisabled(false);
					}
				}),
			)
			.addButton((button) =>
				button.setButtonText("立即检查退信").onClick(async () => {
					button.setDisabled(true);
					try {
						new Notice(await this.host.checkBouncesNow(), 12000);
					} finally {
						button.setDisabled(false);
					}
				}),
			);
	}

	/** 签名很长：输入时先更新内存，停止输入后再落盘。 */
	private updateSignatureSetting(value: string): void {
		this.host.settings.emailSignatureHtml = value;
		if (this.signatureSaveTimer !== null) {
			window.clearTimeout(this.signatureSaveTimer);
		}
		this.signatureSaveTimer = window.setTimeout(() => {
			this.signatureSaveTimer = null;
			void this.host.saveSettings();
		}, 500);
	}

	private flushSignatureSave(): void {
		if (this.signatureSaveTimer === null) return;
		window.clearTimeout(this.signatureSaveTimer);
		this.signatureSaveTimer = null;
		void this.host.saveSettings();
	}

	/**
	 * 邮件签名：一段 HTML，带「预览 / 代码」切换。
	 * 预览直接用 innerHTML 渲染（渲染前已在 core 里剔掉 script/style/on*）。
	 */
	private renderSignatureSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("邮件签名").setHeading();
		containerEl.createDiv({
			cls: "eo-muted",
			text: "发送时自动附加在正文末尾；不支持 HTML 的客户端用自动转换的纯文本版。清空即可关闭签名。正文只写到一句礼貌收尾，姓名/职位/联系方式全部由签名提供。",
		});

		const tabRow = containerEl.createDiv({ cls: "eo-signature-tabs" });
		const previewTab = tabRow.createEl("button", { text: "预览" });
		const codeTab = tabRow.createEl("button", { text: "代码" });

		const textarea = containerEl.createEl("textarea", {
			cls: "eo-signature-code",
		});
		textarea.rows = 14;
		textarea.value = this.host.settings.emailSignatureHtml;

		const previewEl = containerEl.createDiv({ cls: "eo-signature-preview" });

		const renderPreview = (): void => {
			const html = signaturePreviewHtml(textarea.value);
			previewEl.empty();
			if (!html) {
				previewEl.createDiv({
					cls: "eo-muted",
					text: "（签名为空，发送时不会附加签名）",
				});
				return;
			}
			const wrap = previewEl.createDiv({ cls: "eo-signature-preview-inner" });
			wrap.innerHTML = html;
		};

		const show = (mode: "preview" | "code"): void => {
			const preview = mode === "preview";
			previewTab.toggleClass("is-active", preview);
			codeTab.toggleClass("is-active", !preview);
			textarea.hidden = preview;
			previewEl.hidden = !preview;
			if (preview) renderPreview();
		};

		previewTab.addEventListener("click", () => show("preview"));
		codeTab.addEventListener("click", () => show("code"));
		textarea.addEventListener("input", () => {
			this.updateSignatureSetting(textarea.value);
			if (!previewEl.hidden) renderPreview();
		});

		const actions = containerEl.createDiv({ cls: "eo-prompt-actions" });
		actions.createEl("button", { text: "恢复默认签名" }).addEventListener(
			"click",
			() => {
				textarea.value = DEFAULT_EMAIL_SIGNATURE;
				this.updateSignatureSetting(textarea.value);
				this.flushSignatureSave();
				if (!previewEl.hidden) renderPreview();
			},
		);
		actions.createEl("button", { text: "清空（关闭签名）" }).addEventListener(
			"click",
			() => {
				textarea.value = "";
				this.updateSignatureSetting("");
				this.flushSignatureSave();
				if (!previewEl.hidden) renderPreview();
			},
		);

		show("preview");
	}

	/** 高级设置：温度、超时、并发、AI 日志，默认折叠。 */
	private renderAdvancedSection(containerEl: HTMLElement): void {
		const details = containerEl.createEl("details", { cls: "eo-advanced" });
		details.createEl("summary", {
			cls: "eo-advanced-summary",
			text: "高级设置",
		});
		const body = details.createEl("div", { cls: "eo-advanced-body" });

		new Setting(body)
			.setName("温度")
			.setDesc("0–1。邮件与评分建议 0.2–0.4。")
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.1)
					.setValue(this.host.settings.temperature)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.host.settings.temperature = value;
						await this.host.saveSettings();
					}),
			);

		new Setting(body)
			.setName("请求超时（毫秒）")
			.setDesc("默认 120000（2 分钟），最低 10000。")
			.addText((text) =>
				text
					.setValue(String(this.host.settings.timeoutMs))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (Number.isFinite(parsed) && parsed >= 10000) {
							this.host.settings.timeoutMs = parsed;
							await this.host.saveSettings();
						}
					}),
			);

		new Setting(body)
			.setName("并发请求数")
			.setDesc("1–5。过高容易触发限流。")
			.addSlider((slider) =>
				slider
					.setLimits(1, 5, 1)
					.setValue(this.host.settings.concurrency)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.host.settings.concurrency = value;
						await this.host.saveSettings();
					}),
			);

		this.renderAILogSection(body);
	}

	/** AI 请求日志（高级设置内）。 */
	private renderAILogSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("AI 请求日志").setHeading();

		const dir = this.host.settings.outputDir.trim();
		const storage = dir
			? `日志同时写入「${dir}/${AI_LOG_STATE_DIR}/${AI_LOG_FILE_NAME}」，重载插件后仍可查看。`
			: "当前未设置输出目录，日志只保存在本次会话。";
		containerEl.createDiv({
			cls: "eo-log-desc",
			text: `逐条记录真正发给 AI 的内容：完整系统提示词、用户提示词、模型与参数、耗时、原始响应和错误。最多保留最近 ${AI_LOG_MAX_ENTRIES} 条。${storage}`,
		});

		const toolbar = containerEl.createDiv({ cls: "eo-log-toolbar" });
		const refreshButton = toolbar.createEl("button", { text: "刷新" });
		const copyAllButton = toolbar.createEl("button", { text: "复制全部" });
		const clearButton = toolbar.createEl("button", {
			cls: "mod-warning",
			text: "清除日志",
		});
		const listEl = containerEl.createDiv({ cls: "eo-log-list" });

		const fill = async (): Promise<void> => {
			listEl.empty();
			listEl.createDiv({ cls: "eo-muted", text: "正在读取日志…" });
			let entries: AILogEntry[];
			try {
				entries = await this.host.loadAILogs();
			} catch (error) {
				listEl.empty();
				listEl.createDiv({
					cls: "eo-log-empty",
					text: `读取日志失败：${error instanceof Error ? error.message : String(error)}`,
				});
				return;
			}
			// 等待期间用户可能已经切走或重新打开设置页。
			if (!listEl.isConnected) return;
			listEl.empty();
			if (entries.length === 0) {
				listEl.createDiv({
					cls: "eo-log-empty",
					text: "还没有记录。生成邮件或重新生成邮件后，这里会显示发给 AI 的完整内容。",
				});
				return;
			}
			listEl.createDiv({
				cls: "eo-muted",
				text: `共 ${entries.length} 条，最新在前。点击一条展开完整内容。`,
			});
			for (const entry of entries) this.renderAILogEntry(listEl, entry);
		};

		refreshButton.addEventListener("click", () => {
			void fill();
		});

		copyAllButton.addEventListener("click", async () => {
			try {
				const entries = await this.host.loadAILogs();
				if (entries.length === 0) {
					new Notice("还没有 AI 日志");
					return;
				}
				await copyText(formatAILogEntries(entries));
				new Notice(`已复制 ${entries.length} 条 AI 日志`);
			} catch (error) {
				new Notice(
					`复制失败：${error instanceof Error ? error.message : String(error)}`,
				);
			}
		});

		clearButton.addEventListener("click", async () => {
			const ok = await confirm(this.app, {
				title: "清除 AI 请求日志",
				confirmText: "清除",
				danger: true,
				build: (container) => {
					container.createEl("p", {
						text: "会删除当前保存的全部 AI 请求记录（包括 .state/ai-log.jsonl），不影响已生成的邮件。",
					});
				},
			});
			if (!ok) return;
			await this.host.clearAILogs();
			new Notice("AI 日志已清除");
			await fill();
		});

		void fill();
	}

	private renderAILogEntry(parent: HTMLElement, entry: AILogEntry): void {
		const details = parent.createEl("details", {
			cls: `eo-log-entry eo-log-entry-${entry.status}`,
		});
		const summary = details.createEl("summary", { cls: "eo-log-summary" });
		summary.createSpan({
			cls: `eo-log-badge eo-log-badge-${entry.status}`,
			text: aiLogStatusLabel(entry.status),
		});
		summary.createSpan({ cls: "eo-log-time", text: formatAILogTime(entry.at) });
		summary.createSpan({ cls: "eo-log-label", text: entry.label });
		const meta = [
			entry.request.model || "（未配置模型）",
			formatAILogDuration(entry.durationMs),
			`系统 ${entry.request.systemChars} 字 / 用户 ${entry.request.userChars} 字`,
		];
		if (entry.attempt > 1) meta.push(`第 ${entry.attempt} 次尝试`);
		summary.createSpan({ cls: "eo-log-meta", text: meta.join(" · ") });
		if (entry.status === "error" && entry.response.error) {
			summary.createSpan({
				cls: "eo-log-error-hint",
				text: entry.response.error.slice(0, 90),
			});
		}

		let rendered = false;
		details.addEventListener("toggle", () => {
			if (!details.open || rendered) return;
			rendered = true;
			this.renderAILogBody(details, entry);
		});
	}

	private renderAILogBody(parent: HTMLElement, entry: AILogEntry): void {
		const body = parent.createDiv({ cls: "eo-log-body" });
		const facts = body.createDiv({ cls: "eo-log-facts" });
		const fact = (key: string, value: string): void => {
			const row = facts.createDiv({ cls: "eo-log-fact" });
			row.createSpan({ cls: "eo-log-fact-key", text: key });
			row.createSpan({ cls: "eo-log-fact-value", text: value });
		};
		fact("记录", entry.label);
		fact("时间", `${formatAILogTime(entry.at)}（${entry.at}）`);
		if (entry.customerName || entry.customerPath) {
			fact(
				"客户",
				[entry.customerName, entry.customerPath].filter(Boolean).join(" · "),
			);
		}
		fact("尝试", `第 ${entry.attempt} / ${entry.maxAttempts} 次`);
		fact("模型", entry.request.model || "（未设置）");
		fact("接口", `${entry.request.method} ${entry.request.url || "（未设置）"}`);
		fact(
			"参数",
			`temperature=${entry.request.temperature ?? "—"} · response_format=${entry.request.responseFormat ?? "—"} · stream=${entry.request.stream}`,
		);
		fact(
			"提示词",
			`系统 ${entry.request.systemChars} 字 / 用户 ${entry.request.userChars} 字 / 合计 ${entry.request.totalChars} 字`,
		);
		fact("耗时", formatAILogDuration(entry.durationMs));
		fact(
			"HTTP 状态",
			entry.response.status === null ? "未收到响应" : String(entry.response.status),
		);
		if (entry.response.finishReason) {
			fact("finish_reason", entry.response.finishReason);
		}
		if (entry.response.usage) {
			fact("tokens", formatAILogUsage(entry.response.usage));
		}

		if (entry.response.error) {
			body.createDiv({
				cls: "eo-log-error",
				text: `错误：${entry.response.error}`,
			});
		}

		const section = (title: string, content: string | null): void => {
			if (content === null || content === "") return;
			const block = body.createDiv({ cls: "eo-log-section" });
			const head = block.createDiv({ cls: "eo-log-section-head" });
			head.createSpan({ cls: "eo-log-section-title", text: title });
			head.createSpan({
				cls: "eo-log-section-size",
				text: `${content.length} 字`,
			});
			block.createEl("pre", { cls: "eo-log-pre", text: content });
		};
		section("系统提示词（完整）", entry.request.system);
		section("用户提示词（完整）", entry.request.user);
		section("AI 返回内容", entry.response.content);
		section("原始响应体", entry.response.rawBody);

		const actions = body.createDiv({ cls: "eo-log-actions" });
		actions
			.createEl("button", { text: "复制这条日志" })
			.addEventListener("click", async () => {
				try {
					await copyText(formatAILogEntry(entry));
					new Notice("已复制这条日志");
				} catch (error) {
					new Notice(
						`复制失败：${error instanceof Error ? error.message : String(error)}`,
					);
				}
			});
	}
}
