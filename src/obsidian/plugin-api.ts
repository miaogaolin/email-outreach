import type { App } from "obsidian";
import type { EmailMetaPatch } from "../core/ai-file";
import type { ContactStatusValue } from "../core/contact-status";
import type {
	CustomerAIFile,
	CustomerDevStatus,
	CustomerRecord,
	EmailRow,
	RunStatusFile,
} from "../core/types";
import type {
	CustomerGeneration,
	GenerationIndex,
} from "../core/generation";
import type { CustomerRepo } from "./customer-repo";
import type { EmailStore } from "./email-store";
import type { Settings } from "./settings";

export interface OutreachPluginApi {
	app: App;
	settings: Settings;
	repo: CustomerRepo;
	emailStore: EmailStore;
	saveSettings(): Promise<void>;

	getSelected(): Set<string>;
	setSelected(paths: Set<string>): void;
	pruneSelection(allowed: Iterable<string>): Set<string>;

	runTasks(records: CustomerRecord[]): Promise<void>;
	/** 是否有生成任务正在执行（运行中禁用生成按钮，防双击）。 */
	isRunning(): boolean;
	getCustomerDevStatus(path: string): CustomerDevStatus | null;
	getLastRunStatus(): RunStatusFile | null;
	openContacts(record: CustomerRecord): Promise<void>;
	openEmailDetail(key: string): void;
	/** 批量验收通过选中的待审邮件（逐封走完整验收流程）；已验收/已发送的自动跳过。 */
	acceptEmails(rows: EmailRow[]): Promise<void>;
	/** 永久删除选中的开发邮件（含修改历史与发送提醒），并刷新列表/工作台。 */
	deleteEmails(rows: EmailRow[]): Promise<void>;
	openEmailList(): void;
	/** 打开邮件列表并筛选到指定客户；aiFilePath 命中时优先用它定位。 */
	openEmailListForCustomer(
		record: CustomerRecord,
		aiFilePath?: string | null,
	): Promise<void>;
	openAIFile(path: string): void;
	openFile(path: string): Promise<void>;
	openWorkbench(): void;

	runSelfCheck(): Promise<string>;
	refreshEmailList(): Promise<void>;
	getAIFile(path: string): CustomerAIFile | null;
	/**
	 * 按「客户路径 → 最近生成信息」建立索引。
	 * 必须传全量客户（默认 `repo.list()`），否则 basename 唯一性判断会失真。
	 */
	getGenerationIndex(records?: CustomerRecord[]): Map<string, CustomerGeneration>;
	/** 同上，但同时返回无法对应客户的 AI 文件路径，供底部提示使用。 */
	getGenerationReport(records?: CustomerRecord[]): GenerationIndex;

	// ---- 发送
	/** 手动发送一封；失败不抛错，返回原因。 */
	sendEmail(row: EmailRow): Promise<SendOutcomeLike>;
	/** 把当前到期的邮件发出去。 */
	sendDueEmails(): Promise<void>;
	/** 保存邮件块的 attachments 元数据。 */
	saveEmailMeta(row: EmailRow, patch: EmailMetaPatch): Promise<void>;
	/** 测试 SMTP 连接，返回一句话结果。 */
	testSmtp(): Promise<string>;
	/** 发送测试邮件，返回一句话结果。 */
	sendTestEmail(): Promise<string>;
	/** 当前能否手动发送（已验收 / 未发送 / 邮箱有效 / 不在发送中）。 */
	isEmailSendable(row: EmailRow): boolean;
	/** 收件邮箱在客户笔记里是否被标了失效状态。 */
	isEmailInvalid(row: EmailRow): boolean;
	/** 失效状态（未标记或「有效沟通」返回 null）。 */
	emailInvalidStatus(row: EmailRow): ContactStatusValue | null;
	/** 建议发送时间是否已到。 */
	isEmailDue(row: EmailRow): boolean;
	/** 最近一次失败原因（退避中/永久失败时用来提示）。 */
	getSendFailure(key: string): string | null;
	getSendStatus(): {
		pending: number;
		unsendable: number;
		/** 旧版本已验收但不会自动发送的邮件数。 */
		legacy: number;
		/** 邮箱被标失效的已验收未发送邮件数，及按状态的明细。 */
		suppressed: number;
		suppressedSummary: string;
		/** 客户已过开发阶段、暂停自动发送的邮件数。 */
		dormant: number;
		nextAt: Date | null;
		sending: Set<string>;
	};
}

/** 与 `MailSender.send` 的返回值一致（避免 obsidian 层互相 import 循环）。 */
export interface SendOutcomeLike {
	ok: boolean;
	reason: string | null;
	permanent: boolean;
	skipped?: boolean;
}
