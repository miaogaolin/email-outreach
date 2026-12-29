import type { FilterConfig } from "../core/filters";
import type { GenerationFilter } from "../core/generation";
import type { TableColumnWidths } from "../core/column-widths";
import type { ChannelConfig } from "../core/channel-config";
import { normalizeChannelConfigs } from "../core/channel-config";
import { MAX_SIGNATURE_CHARS } from "../core/signature";
import type { SmtpSecurity } from "../core/smtp";

/**
 * 默认邮件签名（当前在用的 Zoe Zhang 签名）。
 *
 * 发送时附加在 HTML 正文末尾；纯文本 part 由 `htmlToPlainText` 自动推导。
 * 在设置页里可以整体替换，清空即关闭签名。
 */
export const DEFAULT_EMAIL_SIGNATURE = `<table style="font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif; font-size: 14px; color: #333; max-width: 600px; background: #fafbfc; border-radius: 8px; padding: 20px 24px; border: 1px solid #e5e7eb;">
<tbody>
<tr>
<td>
<div style="margin-bottom: 12px;"><span style="font-size: 20px; font-weight: bold; color: #111827;">Zoe Zhang</span> <span style="color: #6b7280; margin: 0 8px;">|</span> <span style="font-size: 14px; font-weight: 600; color: #3182ce;">Business Development Manager&nbsp;</span></div>
<div style="font-size: 14px; color: #4b5563; margin-bottom: 16px;">Xi'an PPE Max Co., Ltd</div>
<div style="font-size: 13px; color: #6b7280; line-height: 1.6;">
<div style="margin-bottom: 4px;"><span style="display: inline-block; width: 220px;"> 🌐 <a style="color: #3182ce; text-decoration: none;" href="https://www.ppemax.com/">www.ppemax.com</a> </span>📧 sales8@ppemax.com</div>
<div><span style="display: inline-block; width: 220px;"> 📞 Tel/WhatsApp: +86 18113979276 </span>💬 WeChat: PPEMAX</div>
</div>
</td>
</tr>
</tbody>
</table>`;

export interface ColumnPreference {
	key: string;
	width?: number;
	visible: boolean;
}

export type WorkbenchMode = "bases" | "builtin" | "both";

export interface Settings {
	// AI service
	apiBaseUrl: string;
	apiKey: string;
	model: string;
	/** 上次从 `GET /models` 获取到的模型 id；用于设置页下拉框，空表示还没获取过。 */
	availableModels: string[];
	temperature: number;
	timeoutMs: number;
	concurrency: number;

	// Vault locations
	instructionFile: string;
	/**
	 * 联网查找联系人的可编辑指导文件（只控制找谁 / 保留谁 / 排序 / 数量，
	 * 不包含返回数据结构）。留空或读不到时用 `DEFAULT_CONTACT_SEARCH_GUIDE`。
	 */
	contactSearchInstructionFile: string;
	customerDir: string;
	outputDir: string;

	// Filtering
	excludeTags: string[];
	excludeProgressPrefixes: string[];
	/** 生成前冷却窗口（小时）；0 表示关闭。 */
	generateCooldownHours: number;
	/** 工作台「最近生成」筛选；两个视图共用。 */
	generationFilter: GenerationFilter;

	// Writing
	linkPropertyName: string;
	writeCustomerLink: boolean;

	// UI
	workbenchMode: WorkbenchMode;
	builtinColumns: ColumnPreference[] | null;
	builtinFilters: FilterConfig;
	builtinSort: { key: string; dir: 1 | -1 } | null;
	/** 客户列表 / 邮件列表里用户拖过的列宽（px，按列 id）。 */
	columnWidths: TableColumnWidths;

	// Prompt budget
	truncateBodyChars: number;
	maxKnowledgeChars: number;
	maxKnowledgeFiles: number;
	knowledgeDepth: number;

	// 渠道破冰（#Contact/... 渠道按优先级生成打招呼文案）
	/** 总开关：关 = 不生成新的破冰文案，也不改动已有区段。 */
	channelGreetingEnabled: boolean;
	/** 每行一个渠道：指导文件、优先级（数值越小越优先）、开关。 */
	channelConfigs: ChannelConfig[];

	// System prompts 已在代码里固定（core/prompt.ts），不再由设置控制

	// SMTP 发送
	smtpHost: string;
	smtpPort: number;
	smtpSecurity: SmtpSecurity;
	smtpUsername: string;
	/** 实际保存在 Obsidian secretStorage；data.json 里始终留空。 */
	smtpPassword: string;
	smtpFromName: string;
	smtpFromEmail: string;
	smtpReplyTo: string;
	smtpTimeoutMs: number;
	/** 开：到点的已验收邮件自动发出；关：只能在列表/弹窗里手动发。 */
	autoSendEnabled: boolean;
	/** 发送时自动附加的 HTML 签名；空字符串 = 不附加。 */
	emailSignatureHtml: string;

	// 收件（IMAP）：只读收件箱里的退信，判断邮箱是否还有效
	/** 开：启动后 + 每 30 分钟自动查一次；关：只能在设置页/命令面板手动查。 */
	imapEnabled: boolean;
	imapHost: string;
	imapPort: number;
	imapSecurity: SmtpSecurity;
	imapUsername: string;
	/** 实际保存在 Obsidian secretStorage；data.json 里始终留空。 */
	imapPassword: string;
	/** 开：IMAP 用户名/密码直接用 SMTP 那套（163/126/QQ 通常同一套）。 */
	imapReuseSmtpAuth: boolean;
	/** 只看最近多少天内真的发过邮件的地址（1–90 天，默认 7）；首次回溯也按它算。 */
	bounceLookbackDays: number;

	/** 联系人表单里用过的岗位（历史下拉选项）。 */
	contactRoleHistory: string[];

	// Session-ish state that must survive restarts
	selectedCustomers: string[];
}

export const DEFAULT_SETTINGS: Settings = {
	apiBaseUrl: "https://api.deepseek.com",
	apiKey: "",
	model: "deepseek-flash",
	availableModels: [],
	temperature: 0.3,
	timeoutMs: 120000,
	concurrency: 2,

	instructionFile: "",
	contactSearchInstructionFile: "",
	customerDir: "",
	outputDir: "",

	excludeTags: ["公海", "共享"],
	excludeProgressPrefixes: [],
	generateCooldownHours: 24,
	generationFilter: { mode: "off", days: 1, includeNever: true },

	linkPropertyName: "AI开发信息",
	writeCustomerLink: true,

	workbenchMode: "bases",
	builtinColumns: null,
	builtinFilters: { conditions: [] },
	builtinSort: null,
	columnWidths: { customers: {}, emails: {} },

	truncateBodyChars: 6000,
	maxKnowledgeChars: 60000,
	maxKnowledgeFiles: 20,
	knowledgeDepth: 2,

	channelGreetingEnabled: false,
	channelConfigs: [],

	smtpHost: "",
	smtpPort: 587,
	smtpSecurity: "starttls",
	smtpUsername: "",
	smtpPassword: "",
	smtpFromName: "",
	smtpFromEmail: "",
	smtpReplyTo: "",
	smtpTimeoutMs: 20000,
	autoSendEnabled: false,
	emailSignatureHtml: DEFAULT_EMAIL_SIGNATURE,

	imapEnabled: false,
	imapHost: "",
	imapPort: 993,
	imapSecurity: "tls",
	imapUsername: "",
	imapPassword: "",
	imapReuseSmtpAuth: true,
	bounceLookbackDays: 7,

	contactRoleHistory: [],

	selectedCustomers: [],
};

export interface ConfigProblem {
	key: keyof Settings | "apiKey";
	label: string;
	message: string;
}

export function getConfigProblems(
	settings: Settings,
): ConfigProblem[] {
	const problems: ConfigProblem[] = [];
	if (!settings.instructionFile.trim()) {
		problems.push({
			key: "instructionFile",
			label: "AI 指令文件",
			message: "未设置 AI 主指令 Markdown 文件",
		});
	}
	if (!settings.customerDir.trim()) {
		problems.push({
			key: "customerDir",
			label: "客户目录",
			message: "未设置客户 Markdown 所在目录",
		});
	}
	if (!settings.outputDir.trim()) {
		problems.push({
			key: "outputDir",
			label: "输出目录",
			message: "未设置 AI 开发信息保存目录",
		});
	}
	if (!settings.apiBaseUrl.trim()) {
		problems.push({
			key: "apiBaseUrl",
			label: "API 地址",
			message: "未设置 AI 服务地址",
		});
	}
	if (!settings.model.trim()) {
		problems.push({
			key: "model",
			label: "模型名称",
			message: "未设置模型名称",
		});
	}
	if (!settings.apiKey.trim()) {
		problems.push({
			key: "apiKey",
			label: "API Key",
			message: "未设置 API Key",
		});
	}
	return problems;
}

export function isConfigured(settings: Settings): boolean {
	return getConfigProblems(settings).length === 0;
}

const SMTP_SECURITY_VALUES: SmtpSecurity[] = ["starttls", "tls", "none"];

function clampNumber(
	value: unknown,
	fallback: number,
	min: number,
	max: number,
): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, Math.round(parsed)));
}

/** 渠道破冰配置容错：手改坏的 data.json 不能把列表变成非法值。 */
export function normalizeChannelSettings(settings: Settings): void {
	settings.channelGreetingEnabled = Boolean(settings.channelGreetingEnabled);
	settings.channelConfigs = normalizeChannelConfigs(settings.channelConfigs);
}

/**
 * 手改坏的 data.json 不能把 SMTP 配置搞成 NaN：端口、超时、上限都夹到合理区间，
 * 加密方式非法时回落 STARTTLS，签名过长时截断。
 */
export function normalizeSmtpSettings(settings: Settings): void {
	settings.smtpPort = clampNumber(settings.smtpPort, 587, 1, 65535);
	settings.smtpTimeoutMs = clampNumber(
		settings.smtpTimeoutMs,
		DEFAULT_SETTINGS.smtpTimeoutMs,
		3000,
		120000,
	);
	if (!SMTP_SECURITY_VALUES.includes(settings.smtpSecurity)) {
		settings.smtpSecurity = DEFAULT_SETTINGS.smtpSecurity;
	}
	if (typeof settings.emailSignatureHtml !== "string") {
		settings.emailSignatureHtml = "";
	} else if (settings.emailSignatureHtml.length > MAX_SIGNATURE_CHARS) {
		settings.emailSignatureHtml = settings.emailSignatureHtml.slice(
			0,
			MAX_SIGNATURE_CHARS,
		);
	}
	for (const key of [
		"smtpHost",
		"smtpUsername",
		"smtpFromName",
		"smtpFromEmail",
		"smtpReplyTo",
	] as const) {
		if (typeof settings[key] !== "string") settings[key] = "";
	}
	normalizeImapSettings(settings);
}

/** IMAP 字段容错：手改坏的 data.json 不能把端口搞成 NaN。 */
export function normalizeImapSettings(settings: Settings): void {
	settings.imapPort = clampNumber(settings.imapPort, 993, 1, 65535);
	if (!SMTP_SECURITY_VALUES.includes(settings.imapSecurity)) {
		settings.imapSecurity = DEFAULT_SETTINGS.imapSecurity;
	}
	for (const key of ["imapHost", "imapUsername"] as const) {
		if (typeof settings[key] !== "string") settings[key] = "";
	}
	if (typeof settings.imapEnabled !== "boolean") settings.imapEnabled = false;
	if (typeof settings.imapReuseSmtpAuth !== "boolean") {
		settings.imapReuseSmtpAuth = true;
	}
	const days = Number(settings.bounceLookbackDays);
	settings.bounceLookbackDays = Number.isFinite(days)
		? Math.min(90, Math.max(1, Math.round(days)))
		: DEFAULT_SETTINGS.bounceLookbackDays;
}

/** IMAP 实际用的用户名 / 密码（复用 SMTP 时直接取 SMTP 的）。 */
export function resolveImapAuth(settings: Settings): {
	username: string;
	password: string;
} {
	if (settings.imapReuseSmtpAuth) {
		return {
			username: settings.smtpUsername.trim(),
			password: settings.smtpPassword,
		};
	}
	return {
		username: settings.imapUsername.trim(),
		password: settings.imapPassword,
	};
}

/** IMAP 就绪检查（与 `getSmtpProblems` 同款；不进 `getConfigProblems`）。 */
export function getImapProblems(settings: Settings): ConfigProblem[] {
	const problems: ConfigProblem[] = [];
	if (!settings.imapHost.trim()) {
		problems.push({
			key: "imapHost",
			label: "IMAP 服务器",
			message: "未填写 IMAP 主机地址（例如 imap.163.com）",
		});
	}
	if (settings.imapReuseSmtpAuth) {
		if (!settings.smtpUsername.trim()) {
			problems.push({
				key: "imapUsername",
				label: "IMAP 用户名",
				message: "选了「复用 SMTP 账号」但 SMTP 用户名是空的",
			});
		}
		if (!settings.smtpPassword.trim()) {
			problems.push({
				key: "imapPassword",
				label: "IMAP 密码",
				message: "选了「复用 SMTP 账号」但 SMTP 密码 / 授权码是空的",
			});
		}
	} else {
		if (!settings.imapUsername.trim()) {
			problems.push({
				key: "imapUsername",
				label: "IMAP 用户名",
				message: "未填写 IMAP 用户名",
			});
		}
		if (!settings.imapPassword.trim()) {
			problems.push({
				key: "imapPassword",
				label: "IMAP 密码",
				message: "未填写 IMAP 密码 / 授权码",
			});
		}
	}
	return problems;
}

/**
 * SMTP 就绪检查。**不**并入 `getConfigProblems`：没配邮箱时生成流程照旧可用，
 * 但发送按钮/自检会提示缺什么。
 */
export function getSmtpProblems(settings: Settings): ConfigProblem[] {
	const problems: ConfigProblem[] = [];
	if (!settings.smtpHost.trim()) {
		problems.push({
			key: "smtpHost",
			label: "SMTP 服务器",
			message: "未填写 SMTP 主机地址",
		});
	}
	if (!settings.smtpFromEmail.trim()) {
		problems.push({
			key: "smtpFromEmail",
			label: "发件邮箱",
			message: "未填写发件邮箱（收件人看到的 From）",
		});
	} else if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(settings.smtpFromEmail.trim())) {
		problems.push({
			key: "smtpFromEmail",
			label: "发件邮箱",
			message: "发件邮箱格式不正确",
		});
	}
	if (!settings.smtpUsername.trim() && !settings.smtpPassword) {
		// 空用户名 + 空密码 = 不认证的中继（少数自建服务器）；不在此报错，
		// 真需要认证时服务器会在 MAIL FROM 阶段给 5xx，错误信息更准确。
		return problems;
	}
	if (!settings.smtpUsername.trim()) {
		problems.push({
			key: "smtpUsername",
			label: "SMTP 用户名",
			message: "填了密码但没填用户名",
		});
	}
	if (!settings.smtpPassword.trim()) {
		problems.push({
			key: "smtpPassword",
			label: "SMTP 密码",
			message: "填了用户名但没填密码 / 授权码",
		});
	}
	return problems;
}

export function isSmtpConfigured(settings: Settings): boolean {
	return getSmtpProblems(settings).length === 0;
}
