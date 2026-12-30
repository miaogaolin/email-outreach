import { isoNow, joinPath, sanitizeFileName } from "../core/filenames";
import {
	BOUNCE_CHECK_FILE_NAME,
	emptyBounceCheckState,
	parseBounceCheckState,
	serializeBounceCheckState,
	type BounceCheckState,
} from "../core/bounce-state";
import { parseCustomerStatusFile, parseRunStatusFile } from "../core/run-status";
import {
	INBOX_PICK_FILE_NAME,
	emptyInboxPickState,
	parseInboxPickState,
	serializeInboxPickState,
	type InboxPickState,
} from "../core/inbox-pick-state";
import type { DevStatusMap, RunStatusFile } from "../core/types";
import { VaultAdapter } from "./vault-adapter";

export class StateStore {
	constructor(
		private adapter: VaultAdapter,
		private getOutputDir: () => string,
	) {}

	private dir(): string {
		return this.getOutputDir().trim() || ".";
	}

	async saveRun(batchId: string, payload: unknown): Promise<string | null> {
		try {
			return await this.adapter.writeStateJson(
				this.dir(),
				`run-${batchId}.json`,
				payload,
			);
		} catch (error) {
			console.error("[email-outreach] 保存批次状态失败", error);
			return null;
		}
	}

	async saveRaw(
		batchId: string,
		customerName: string,
		kind: string,
		raw: string,
	): Promise<void> {
		try {
			await this.adapter.writeStateFile(
				`${this.dir()}/.state/raw-${batchId}-${sanitizeFileName(customerName)}-${kind}.txt`,
				raw,
			);
		} catch (error) {
			console.error("[email-outreach] 保存原始响应失败", error);
		}
	}

	/** 保存本次执行的客户开发状态，供工作台/邮件列表显示提醒。 */
	async saveLastRunStatus(customers: DevStatusMap): Promise<void> {
		if (!this.getOutputDir().trim()) return;
		try {
			await this.adapter.writeStateJson(this.dir(), "last-run.json", {
				at: isoNow(),
				customers,
			});
		} catch (error) {
			console.error("[email-outreach] 保存上次执行状态失败", error);
		}
	}

	async loadLastRunStatus(): Promise<RunStatusFile | null> {
		if (!this.getOutputDir().trim()) return null;
		try {
			const raw = await this.adapter.readStateFile(
				joinPath(this.dir(), ".state", "last-run.json"),
			);
			if (!raw) return null;
			return parseRunStatusFile(raw);
		} catch (error) {
			console.error("[email-outreach] 读取上次执行状态失败", error);
			return null;
		}
	}

	/**
	 * 每客户上次尝试结果，跨批次保留。
	 * 与只记录本次执行的 `last-run.json` 分开，避免下一次执行覆盖掉别的客户。
	 */
	async saveCustomerStatuses(customers: DevStatusMap): Promise<void> {
		if (!this.getOutputDir().trim()) return;
		try {
			await this.adapter.writeStateJson(
				this.dir(),
				"customer-status.json",
				{ version: 1, customers },
			);
		} catch (error) {
			console.error("[email-outreach] 保存每客户开发状态失败", error);
		}
	}

	async loadCustomerStatuses(): Promise<DevStatusMap | null> {
		if (!this.getOutputDir().trim()) return null;
		try {
			const raw = await this.adapter.readStateFile(
				joinPath(this.dir(), ".state", "customer-status.json"),
			);
			if (!raw) return null;
			return parseCustomerStatusFile(raw);
		} catch (error) {
			console.error("[email-outreach] 读取每客户开发状态失败", error);
			return null;
		}
	}

	/** 退信检查进度（`.state/bounce-check.json`）；读不到返回空状态。 */
	async loadBounceCheckState(): Promise<BounceCheckState> {
		if (!this.getOutputDir().trim()) return emptyBounceCheckState();
		try {
			const raw = await this.adapter.readStateFile(
				joinPath(this.dir(), ".state", BOUNCE_CHECK_FILE_NAME),
			);
			return parseBounceCheckState(raw);
		} catch (error) {
			console.error("[email-outreach] 读取退信检查进度失败", error);
			return emptyBounceCheckState();
		}
	}

	async saveBounceCheckState(state: BounceCheckState): Promise<void> {
		if (!this.getOutputDir().trim()) return;
		try {
			await this.adapter.writeStateFile(
				joinPath(this.dir(), ".state", BOUNCE_CHECK_FILE_NAME),
				serializeBounceCheckState(state),
			);
		} catch (error) {
			console.error("[email-outreach] 保存退信检查进度失败", error);
		}
	}

	/** 「插入收件箱邮件」上次选的邮箱（`.state/inbox-pick.json`）；读不到返回空状态。 */
	async loadInboxPickState(): Promise<InboxPickState> {
		if (!this.getOutputDir().trim()) return emptyInboxPickState();
		try {
			const raw = await this.adapter.readStateFile(
				joinPath(this.dir(), ".state", INBOX_PICK_FILE_NAME),
			);
			return parseInboxPickState(raw);
		} catch (error) {
			console.error("[email-outreach] 读取插入邮件上次选择失败", error);
			return emptyInboxPickState();
		}
	}

	async saveInboxPickState(state: InboxPickState): Promise<void> {
		if (!this.getOutputDir().trim()) return;
		try {
			await this.adapter.writeStateFile(
				joinPath(this.dir(), ".state", INBOX_PICK_FILE_NAME),
				serializeInboxPickState(state),
			);
		} catch (error) {
			console.error("[email-outreach] 保存插入邮件上次选择失败", error);
		}
	}

	/** 「插入收件箱邮件」的查询排错日志（`.state/inbox-pick-log.jsonl`），只追加。 */
	async appendInboxLog(entry: unknown): Promise<void> {
		if (!this.getOutputDir().trim()) return;
		try {
			await this.adapter.appendStateFile(
				joinPath(this.dir(), ".state", "inbox-pick-log.jsonl"),
				`${JSON.stringify(entry)}\n`,
			);
		} catch (error) {
			console.error("[email-outreach] 写插入邮件日志失败", error);
		}
	}
}
