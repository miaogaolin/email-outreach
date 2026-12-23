/**
 * 定时发送调度器。
 *
 * 触发时机：
 * - 插件布局就绪后立刻跑一次（补发关掉 Obsidian 期间错过的邮件）；
 * - 之后每 60 秒一次；
 * - 窗口重新获得焦点、验收/删除邮件后、SMTP 设置变更后额外触发一次。
 *
 * 发送本身由 `MailSender` 负责；这里只管「什么时候发、一次发几封、发完怎么报」。
 */

import {
	MAX_SENDS_PER_TICK,
	selectDueEmails,
	type SendCandidate,
} from "../core/send-queue";
import type { EmailRow } from "../core/types";
import type { SendOutcome } from "./mail-sender";

export const SEND_POLL_INTERVAL_MS = 60_000;
/** 两封之间停一下，避免同一台 SMTP 服务器被连续轰炸。 */
export const SEND_GAP_MS = 3_000;

export interface SendSchedulerHost {
	autoSendEnabled(): boolean;
	/** 生成任务运行中时为 false：此时不动文件，避免整篇写入互相覆盖。 */
	canTick(): boolean;
	listRows(): Promise<EmailRow[]>;
	sendScheduled(row: EmailRow): Promise<SendOutcome>;
	blockedKeys(now: Date): Set<string>;
	/** 收件邮箱被标了失效状态的邮件不进队列。 */
	isEmailInvalid(row: EmailRow): boolean;
	/** 客户进度已过开发阶段（`3.有效沟通` 起、或人工结论）：不再到点自动发送。 */
	isCustomerDormant(row: EmailRow): boolean;
	notify(message: string, timeout?: number): void;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class SendScheduler {
	private running = false;
	private queued = false;
	private timer: number | null = null;

	constructor(private host: SendSchedulerHost) {}

	/** `register` 传 `plugin.registerInterval`，卸载时自动清理。 */
	start(register?: (id: number) => number): void {
		if (this.timer !== null) return;
		const id = window.setInterval(() => {
			void this.tick();
		}, SEND_POLL_INTERVAL_MS);
		this.timer = register ? register(id) : id;
	}

	stop(): void {
		if (this.timer === null) return;
		window.clearInterval(this.timer);
		this.timer = null;
	}

	/** 事件驱动触发：正在跑就排到下一轮，不叠加。 */
	trigger(): void {
		void this.tick();
	}

	/** 跑一轮；返回本轮成功发出的邮件数。 */
	async tick(): Promise<number> {
		if (this.running) {
			this.queued = true;
			return 0;
		}
		if (!this.host.autoSendEnabled()) return 0;
		if (!this.host.canTick()) return 0;

		this.running = true;
		try {
			const rows = await this.host.listRows();
			const now = new Date();
			const due: SendCandidate[] = selectDueEmails(rows, {
				now,
				excludeKeys: this.host.blockedKeys(now),
				isEmailInvalid: (row) => this.host.isEmailInvalid(row),
				isCustomerDormant: (row) => this.host.isCustomerDormant(row),
			});
			if (due.length === 0) return 0;

			let sent = 0;
			let failed = 0;
			let lastError: string | null = null;
			for (let index = 0; index < due.length; index++) {
				const candidate = due[index]!;
				const outcome = await this.host.sendScheduled(candidate.row);
				if (outcome.ok) sent++;
				else if (!outcome.skipped) {
					failed++;
					lastError = outcome.reason;
				}
				if (index < due.length - 1) await delay(SEND_GAP_MS);
			}

			if (sent > 0) {
				this.host.notify(`已自动发送 ${sent} 封开发邮件`, 6000);
			}
			if (failed > 0) {
				this.host.notify(
					`${failed} 封邮件发送失败${lastError ? `：${lastError}` : ""}（详见 .state/send-log.jsonl）`,
					10000,
				);
			}
			return sent;
		} catch (error) {
			console.error("[email-outreach] 定时发送失败", error);
			return 0;
		} finally {
			this.running = false;
			if (this.queued) {
				this.queued = false;
				window.setTimeout(() => this.trigger(), 0);
			}
		}
	}

	get isRunning(): boolean {
		return this.running;
	}
}

/** 单次 tick 的上限，界面上用来解释「为什么一次只发了几封」。 */
export const SCHEDULER_BATCH_SIZE = MAX_SENDS_PER_TICK;
