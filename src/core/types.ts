import type { ContactStatusMark, ContactStatusValue } from "./contact-status";

export type EmailStatus = "Generated" | "Accepted" | "Cancelled" | "Rejected";

export const EMAIL_STATUSES: EmailStatus[] = [
	"Generated",
	"Accepted",
	"Cancelled",
	"Rejected",
];

/**
 * 界面上的展示状态：在文件里存的审核状态之外，
 * 发送成功后（`sent: true`）显示为「已发送」。
 * 文件里的 `status` 保持 Generated / Accepted / Cancelled / Rejected，
 * 其中 Cancelled 表示客户已进入后续阶段，未发送的计划被取消。
 */
export type EmailDisplayStatus = EmailStatus | "Sent";

export const EMAIL_DISPLAY_STATUSES: EmailDisplayStatus[] = [
	"Generated",
	"Accepted",
	"Sent",
	"Cancelled",
	"Rejected",
];

/** 联系人行上以 `#Contact` 开头的标签及其后的说明（如 WA 号码 / LinkedIn 链接）。 */
export interface ContactChannel {
	/** 原样保留的标签，例如 `#Contact/WA`。 */
	tag: string;
	/** 同一行去掉该标签后的说明，例如 `+1 724-967-7306`。 */
	content: string;
	/** 这一行 `#联系状态/…` 的原文标签；没有标记为 null。 */
	statusTag?: string | null;
	/** 这一行的状态；没标记为 null。未知二级值归 `失效`。 */
	status?: ContactStatusValue | null;
}

export interface Contact {
	/** Stable id inside one customer: C1, C2, ... */
	id: string;
	/** Original first-level list text, kept verbatim. */
	raw: string;
	/** Display name: text before parentheses, or the whole raw text. */
	name: string;
	/** Role/title if it could be separated from the name. */
	role: string | null;
	emails: string[];
	/** 所有联系方式行的 `#联系状态/…` 标签（逐行判定，行内多个值共用该行的标签）。 */
	statuses: ContactStatusMark[];
	phones: string[];
	links: string[];
	notes: string[];
	/** 备注里出现「离职」字样时为 true：不计数、不联系。 */
	departed?: boolean;
	/** `#Contact/...` 渠道标签与对应内容，用于验收提醒。 */
	channels: ContactChannel[];
	/** 1-based line number of the contact line in the customer file. */
	line: number;
	/** 1-based line number of the last line belonging to this contact. */
	endLine?: number;
}

export interface ParseWarning {
	line: number;
	message: string;
	text: string;
}

export interface ContactParseResult {
	headingFound: boolean;
	headingLine: number | null;
	contacts: Contact[];
	warnings: ParseWarning[];
	/** 1-based line number of the first line after the contact heading. */
	sectionStartLine?: number;
	/** 1-based line number of the last line of the contact section. */
	sectionEndLine?: number;
}

export interface LanguageSuggestion {
	code: string;
	label: string;
	reason: string;
	confidence: "high" | "medium" | "low" | "unknown";
}

export interface ContactPriority {
	contactId: string;
	rank: number;
	reason: string;
}

export interface AnalysisResult {
	customerType: string | null;
	fit: number | null;
	intent: number | null;
	potential: number | null;
	risk: number | null;
	riskNotes: string[];
	unknownFields: string[];
	analysisNotes: string;
	contactPriority: ContactPriority[];
	recommendedContactId: string | null;
	languageSuggestion: LanguageSuggestion | null;
}

/** AI 产出的邮件草稿；AI 只给出建议发送日期，时刻/时区/校验与回退由程序处理。 */
export interface EmailDraft {
	contactId: string;
	language: string;
	emailSummaryZh: string;
	subject: string;
	body: string;
	/** AI 选定的客户当地发送日期 `YYYY-MM-DD`（非法或缺失为 null，由程序回退计算）。 */
	sendDate: string | null;
	/** AI 选择的附件（vault 路径，已校验存在；可能为空）。 */
	attachments: string[];
}

export type CustomerDevStatusKind =
	| "generated"
	| "no_contact"
	| "no_suitable"
	| "failed";

/** 上次执行后某个客户的开发结果，用于列表里的提醒。 */
export interface CustomerDevStatus {
	kind: CustomerDevStatusKind;
	customerName: string;
	emailCount: number;
	/** 本次生成的渠道破冰文案条数；旧数据没有该字段。 */
	greetingCount?: number;
	message: string;
	at: string;
}

export type DevStatusMap = Record<string, CustomerDevStatus>;

export interface RunStatusFile {
	at: string;
	customers: DevStatusMap;
}

export interface CustomerRecord {
	path: string;
	/** File basename without extension. */
	name: string;
	fm: Record<string, unknown>;
	tags: string[];
	mtime: number;
}

export interface EmailRunResult {
	customer: CustomerRecord;
	contacts: Contact[];
	contactWarnings: ParseWarning[];
	/** 本次已落盘的邮件（可能不止一封）。 */
	emails: EmailRecord[];
	/** 本次写入/保留的渠道破冰文案（仅执行了破冰阶段时有）。 */
	greetings?: import("./channel-greeting").ChannelGreetingRecord[];
	errors: string[];
	warnings: string[];
	rawEmail: string | null;
	emailPath: string | null;
	status: CustomerDevStatus;
}

export interface RunProgress {
	index: number;
	total: number;
	phase: string;
	customerName: string;
}

export interface RunOutcome {
	results: EmailRunResult[];
	writtenFiles: string[];
	errors: string[];
	canceled: boolean;
}

export interface EmailRecord {
	id: string;
	contact: string;
	email: string;
	language: string;
	languageLabel: string;
	summaryZh: string;
	suggestedTime: string | null;
	timezone: string | null;
	timeReason: string | null;
	status: EmailStatus;
	generatedAt: string;
	updatedAt: string;
	/** SMTP 发送成功后由插件写入；失败时保持 false。 */
	sent: boolean;
	/** 发送成功的本地时间（ISO）；未发送为 null。 */
	sentAt: string | null;
	/**
	 * 验收通过时写入 true：表示这封邮件是「新逻辑验收」的，可以进入自动发送队列。
	 * 旧文件里已存在的 Accepted 邮件没有这个字段（按 false 处理），
	 * 不会被自动补发，只能手动发送。重新生成后需再次验收才会重新获得资格。
	 */
	autoSend?: boolean;
	subject: string;
	body: string;
	versions: EmailVersion[];
	extraMeta: Record<string, string>;
}

export interface EmailVersion {
	version: number;
	at: string;
	action: string;
	userComment: string;
	subject: string;
	body: string;
}

export interface AnalysisRecord {
	customerType: string | null;
	fit: number | null;
	intent: number | null;
	potential: number | null;
	risk: number | null;
	riskNotes: string[];
	unknownFields: string[];
	notes: string;
}

export interface CustomerAIFile {
	customerLink: string;
	updated: string;
	emailCount: number;
	/** frontmatter 里声明的 email_count；旧文件没有该字段时为 null。 */
	declaredEmailCount: number | null;
	lastStatus: string;
	analysis: AnalysisRecord | null;
	analysisHistory: string[];
	emails: EmailRecord[];
	extraFrontmatter: Record<string, string>;
	trailing: string;
	warnings: string[];
}

export interface EmailRow {
	/** `${filePath}#${emailId}` */
	key: string;
	filePath: string;
	customerName: string;
	customerLink: string;
	record: EmailRecord;
}
