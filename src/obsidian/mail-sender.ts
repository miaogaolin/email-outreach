/**
 * 发送编排：把一封邮件从「文件里的记录」变成「SMTP 服务器真的收下了」。
 *
 * 几条硬性规则：
 * - 发送前重新读文件，不复用列表快照，避免发出已被改状态/已发过的邮件；
 * - 同一封邮件不会并发发送（`sending` 集合）；
 * - 收件邮箱被标了 `#联系状态/<失效>` 就不发（fail-closed），只记发送日志；
 * - SMTP 在 RCPT 阶段硬退信（550/551/552/553/554 且文本指向收件人）时会回写
 *   客户笔记里的 `#联系状态/<失效>` 标签，其余失败不改任何文件；
 * - 只有服务器返回 250 才写回 `sent: true` + 勾选提醒 + 最近联系时间；
 * - 任何失败都不改文件，只写 `.state/send-log.jsonl` 并按退避重试；
 * - 5xx / 配置错误判为永久失败，不再自动重试（手动发送仍可试）。
 */

import {
	createEmailRecord,
	parseCustomerAIFile,
	setEmailSent,
} from "../core/ai-file";
import { applyContactLogToFrontmatter } from "../core/contact-log";
import { hardBounceOf } from "../core/bounce-rules";
import { tagOfStatus, type ContactStatusValue } from "../core/contact-status";
import { isoNow, joinPath } from "../core/filenames";
import { composeMail } from "../core/mail-compose";
import { markdownToEmailHtml } from "../core/markdown-html";
import { buildMimeMessage, type MimePartAttachment } from "../core/mime";
import { mimeTypeForPath } from "../core/mime-types";
import { markEmailReminderSentInContent } from "../core/reminder";
import { prepareSignature } from "../core/signature";
import {
	latestFailureFor,
	parseSendLog,
	SEND_LOG_FILE_NAME,
	SEND_LOG_STATE_DIR,
	serializeSendLogEntry,
	trimSendLog,
	truncateReply,
	type SendLogEntry,
	type SendTrigger,
} from "../core/send-log";
import {
	describeSmtpFailure,
	sendMail,
	SmtpError,
	testSmtpConnection,
	type SmtpConfig,
} from "../core/smtp";
import type { EmailRecord, EmailRow } from "../core/types";
import type { EmailStore } from "./email-store";
import { getSmtpProblems, type Settings } from "./settings";
import { createSmtpTransport } from "./smtp-transport";
import type { VaultAdapter } from "./vault-adapter";

/** 失败后的重试节奏：1 分钟 → 5 分钟 → 15 分钟 → 60 分钟，之后停手。 */
const RETRY_DELAYS_MS = [60_000, 300_000, 900_000, 3_600_000];

export interface SendOutcome {
	ok: boolean;
	/** 失败原因（已中文化）；成功时为 null。 */
	reason: string | null;
	/** true = 自动重试没有意义（5xx / 配置问题）。 */
	permanent: boolean;
	/** true = 本来就发过/状态不对，跳过而不是失败。 */
	skipped?: boolean;
}

export interface MailSenderHost {
	getSettings(): Settings;
	adapter: VaultAdapter;
	emailStore: EmailStore;
	/** AI 文件路径 + 客户双链 → 客户笔记路径。 */
	resolveCustomerPath(
		aiFilePath: string,
		customerLink: string,
	): Promise<string | null>;
	/** 客户笔记里该邮箱的失效状态（null = 没被标失效）。 */
	invalidStatusOf(
		customerPath: string,
		email: string,
	): Promise<ContactStatusValue | null>;
	/** 收件人是否在备注里标记了离职（含「离职」字样）。 */
	isDepartedRecipient(
		customerPath: string,
		email: string,
		contactRaw: string,
	): Promise<boolean>;
	/** 该联系人名下除主收件人外的其余可用邮箱（抄送名单）；读取客户笔记失败时抛错。 */
	ccEmailsFor(
		customerPath: string,
		email: string,
		contactRaw: string,
	): Promise<string[]>;
	/** 硬退信后给客户笔记的该邮箱行加 `#联系状态/<失效>` 标签。 */
	markInvalidEmail(
		customerPath: string,
		email: string,
		status: ContactStatusValue,
	): Promise<{ changed: boolean; reason: string | null }>;
	notify(message: string, timeout?: number): void;
	/** 发送结束后刷新视图。 */
	onFinished(filePath: string): void;
}

interface FailureState {
	count: number;
	nextAt: number;
	permanent: boolean;
	message: string;
}

function baseNameOf(path: string): string {
	return path.split("/").pop() ?? path;
}

export class MailSender {
	private sending = new Set<string>();
	private failures = new Map<string, FailureState>();

	constructor(private host: MailSenderHost) {}

	sendingKeys(): Set<string> {
		return new Set(this.sending);
	}

	/** 正在发送 / 退避中 / 永久失败的邮件键；调度与手动发送都靠它去重。 */
	blockedKeys(now: Date = new Date()): Set<string> {
		const blocked = new Set(this.sending);
		for (const [key, state] of this.failures) {
			if (state.permanent || state.nextAt > now.getTime()) blocked.add(key);
		}
		return blocked;
	}

	failureMessage(key: string): string | null {
		return this.failures.get(key)?.message ?? null;
	}

	/** 改设置后清掉退避状态，让用户改完能立刻重试。 */
	resetFailures(): void {
		this.failures.clear();
	}

	private registerFailure(key: string, permanent: boolean, message: string): void {
		const previous = this.failures.get(key);
		const count = (previous?.count ?? 0) + 1;
		const delay = RETRY_DELAYS_MS[count - 1];
		const stop = permanent || delay === undefined;
		this.failures.set(key, {
			count,
			nextAt: stop ? Number.POSITIVE_INFINITY : Date.now() + delay,
			permanent: stop,
			message,
		});
	}

	private clearFailure(key: string): void {
		this.failures.delete(key);
	}

	smtpConfig(settings: Settings = this.host.getSettings()): SmtpConfig {
		const fromEmail = settings.smtpFromEmail.trim();
		const domain = fromEmail.split("@")[1]?.trim() ?? "";
		return {
			host: settings.smtpHost.trim(),
			port: settings.smtpPort,
			security: settings.smtpSecurity,
			username: settings.smtpUsername.trim(),
			password: settings.smtpPassword,
			timeoutMs: settings.smtpTimeoutMs,
			clientName: domain,
		};
	}

	private signature() {
		return prepareSignature(this.host.getSettings().emailSignatureHtml);
	}

	private async readBytes(path: string): Promise<Uint8Array> {
		const buffer = await this.host.adapter.readBinary(path);
		return new Uint8Array(buffer);
	}

	/** 检查配置，缺项时返回一句可以直接展示的原因。 */
	private configProblem(settings: Settings): string | null {
		const problems = getSmtpProblems(settings);
		if (problems.length === 0) return null;
		return `SMTP 尚未配置完整：${problems.map((item) => item.label).join("、")}`;
	}

	/**
	 * 发送一封邮件。`scheduled` 用于到点自动发送，`manual` 用于列表/弹窗手动发送，
	 * 两者走同一条路径，唯一区别是日志里的来源标记。
	 */
	async send(row: EmailRow, trigger: SendTrigger = "manual"): Promise<SendOutcome> {
		const settings = this.host.getSettings();
		const key = row.key;
		const emailId = row.record.id;

		if (this.sending.has(key)) {
			return { ok: false, reason: "这封邮件正在发送中", permanent: false };
		}
		const configProblem = this.configProblem(settings);
		if (configProblem) {
			return { ok: false, reason: configProblem, permanent: true };
		}

		this.sending.add(key);
		const startedAt = Date.now();
		// 硬退信后要回写客户笔记，提前把客户路径记下来供 catch 用。
		let customerPath: string | null = null;
		const preWarnings: string[] = [];
		try {
			// 1. 以文件为准重新解析，别信列表快照。
			const content = await this.host.adapter.read(row.filePath);
			const parsed = parseCustomerAIFile(content);
			const record = parsed.file.emails.find((item) => item.id === emailId);
			if (!record) {
				return await this.fail(row, trigger, "compose", startedAt, {
					reason: `AI 文件里找不到邮件 ${emailId}`,
					permanent: true,
				});
			}
			if (record.sent) {
				this.clearFailure(key);
				return { ok: true, reason: null, permanent: false, skipped: true };
			}
			if (record.status !== "Accepted") {
				return await this.fail(row, trigger, "compose", startedAt, {
					reason: `邮件状态是 ${record.status}，只有已验收的邮件才能发送`,
					permanent: true,
				});
			}
			if (trigger === "scheduled" && record.autoSend !== true) {
				// 旧文件里已经 Accepted 的邮件没有自动发送资格，只能手动发。
				return { ok: true, reason: null, permanent: false, skipped: true };
			}

			// 2. 收件邮箱被标了失效状态就不发（fail-closed，不改任何文件）。
			customerPath = await this.host.resolveCustomerPath(
				row.filePath,
				parsed.file.customerLink,
			);
			if (customerPath) {
				const invalidStatus = await this.host.invalidStatusOf(
					customerPath,
					record.email,
				);
				if (invalidStatus) {
					return await this.fail(row, trigger, "suppress", startedAt, {
						reason: `收件邮箱 ${record.email} 已标记失效（${invalidStatus}），未发送`,
						permanent: true,
					});
				}
				if (
					await this.host.isDepartedRecipient(
						customerPath,
						record.email,
						record.contact,
					)
				) {
					return await this.fail(row, trigger, "suppress", startedAt, {
						reason: `联系人 ${record.contact} 备注已标记离职，未发送`,
						permanent: true,
					});
				}
			}

			// 3. 组装内容（附件、正文图片、签名都在这里处理与校验）。
			let cc: string[] = [];
			if (customerPath) {
				try {
					cc = await this.host.ccEmailsFor(
						customerPath,
						record.email,
						record.contact,
					);
				} catch (error) {
					const message = `读取抄送邮箱失败，按无抄送发送：${
						error instanceof Error ? error.message : String(error)
					}`;
					preWarnings.push(message);
					cc = [];
				}
			} else {
				preWarnings.push("找不到客户笔记，未抄送该联系人其余邮箱");
			}
			const draft = composeMail({
				record,
				cc,
				resolveImagePath: (target) =>
					this.host.adapter.resolveLinkPath(target, row.filePath),
				statFile: (path) => this.host.adapter.fileSize(path),
				signature: this.signature(),
			});
			if (!draft.ok) {
				return await this.fail(row, trigger, "compose", startedAt, {
					reason: draft.reason,
					permanent: true,
					cc,
				});
			}
			for (const warning of [...preWarnings, ...draft.warnings]) {
				console.warn("[email-outreach] 发送提醒", warning);
			}

			const attachments: MimePartAttachment[] = [];
			for (const path of draft.attachments) {
				attachments.push({
					name: baseNameOf(path),
					mimeType: mimeTypeForPath(path),
					bytes: await this.readBytes(path),
				});
			}
			for (const image of draft.inlineImages) {
				attachments.push({
					name: image.name,
					mimeType: mimeTypeForPath(image.path),
					bytes: await this.readBytes(image.path),
					cid: image.cid,
				});
			}

			const config = this.smtpConfig(settings);
			const fromEmail = settings.smtpFromEmail.trim();
			const message = buildMimeMessage({
				from: {
					name: settings.smtpFromName.trim() || settings.smtpUsername.trim(),
					email: fromEmail,
				},
				to: draft.to,
				cc: draft.cc,
				replyTo: settings.smtpReplyTo.trim() || null,
				subject: draft.subject,
				text: draft.textBody,
				html: draft.htmlBody,
				attachments,
				date: new Date(),
			});

			const transport = await createSmtpTransport(config);
			const result = await sendMail(transport, {
				config,
				envelope: {
					from: fromEmail,
					recipients: [...draft.to, ...draft.cc],
				},
				message,
			});

			const at = new Date();
			await this.markSent(row.filePath, record, at, parsed.file.customerLink);
			this.clearFailure(key);
			await this.appendLog({
				at: isoNow(at),
				trigger,
				filePath: row.filePath,
				emailId,
				to: draft.to,
				cc: draft.cc,
				attachmentCount: draft.attachments.length + draft.inlineImages.length,
				warnings: [...preWarnings, ...draft.warnings],
				ok: true,
				stage: null,
				reply: result.reply.text,
				durationMs: Date.now() - startedAt,
				error: null,
			});
			this.host.onFinished(row.filePath);
			return { ok: true, reason: null, permanent: false };
		} catch (error) {
			const failure = describeSmtpFailure(error);
			console.error("[email-outreach] 发送邮件失败", row.filePath, error);
			const bounceEmail =
				error instanceof SmtpError && error.recipient
					? error.recipient
					: row.record.email;
			const bounce = hardBounceOf(error, bounceEmail);
			if (bounce && customerPath) {
				await this.recordHardBounce(
					customerPath,
					bounceEmail,
					bounce.status,
					bounce.reply,
				);
			}
			return await this.fail(row, trigger, failure.stage, startedAt, {
				reason: failure.message,
				permanent: failure.permanent,
			});
		} finally {
			this.sending.delete(key);
		}
	}

	/** 硬退信：给客户笔记该邮箱行加上 `#联系状态/<状态>` 标签并告知用户。 */
	private async recordHardBounce(
		customerPath: string,
		email: string,
		status: ContactStatusValue,
		reply: string,
	): Promise<void> {
		const tag = tagOfStatus(status);
		try {
			const outcome = await this.host.markInvalidEmail(
				customerPath,
				email,
				status,
			);
			if (outcome.changed) {
				this.host.notify(
					`服务器拒收 ${email}（${truncateReply(reply) ?? status}），已在客户笔记标记 ${tag}`,
					10000,
				);
			} else {
				this.host.notify(
					`服务器拒收 ${email}（${status}），但${outcome.reason ?? "客户笔记未改动"}，请手动标记 ${tag}`,
					10000,
				);
			}
		} catch (error) {
			console.error("[email-outreach] 标记失效邮箱失败", customerPath, error);
			this.host.notify(
				`服务器拒收 ${email}（${status}），但写客户笔记失败，请手动标记 ${tag}`,
				10000,
			);
		}
	}

	private async fail(
		row: EmailRow,
		trigger: SendTrigger,
		stage: string,
		startedAt: number,
		detail: { reason: string; permanent: boolean; cc?: string[] },
	): Promise<SendOutcome> {
		this.registerFailure(row.key, detail.permanent, detail.reason);
		await this.appendLog({
			at: isoNow(),
			trigger,
			filePath: row.filePath,
			emailId: row.record.id,
			to: [row.record.email],
			cc: detail.cc ?? [],
			attachmentCount: 0,
			warnings: [],
			ok: false,
			stage,
			reply: null,
			durationMs: Date.now() - startedAt,
			error: detail.reason,
		});
		return { ok: false, reason: detail.reason, permanent: detail.permanent };
	}

	/**
	 * 写回：邮件记录 `sent/sent_at` + 提醒勾选与 sent 标记一次写盘，
	 * 再更新客户 `最近联系时间` 并把未开发的进度提升到「2.初步开发」。
	 * 后者失败只提示，不回退已发送状态。
	 */
	private async markSent(
		filePath: string,
		record: EmailRecord,
		at: Date,
		customerLink: string,
	): Promise<void> {
		// 重新读一次文件：发送期间用户可能刚保存了新版本，别用旧快照覆盖。
		const latestContent = await this.host.adapter.read(filePath);
		const latest = parseCustomerAIFile(latestContent).file.emails.find(
			(item) => item.id === record.id,
		);
		if (!latest) {
			this.host.notify(
				`邮件已发出，但文件里已找不到邮件 ${record.id}，未写回发送状态`,
				9000,
			);
			return;
		}
		if (!latest.sent) {
			await this.host.emailStore.saveRecord(
				filePath,
				setEmailSent(latest, at),
				(content) => markEmailReminderSentInContent(content, latest.id),
			);
		}

		const customerPath = await this.host.resolveCustomerPath(
			filePath,
			customerLink,
		);
		if (!customerPath) {
			this.host.notify(
				`邮件已发出，但找不到客户文件，未更新最近联系时间（邮件 ${record.id}）`,
				9000,
			);
			return;
		}
		try {
			await this.host.adapter.updateFrontmatter(customerPath, (frontmatter) => {
				applyContactLogToFrontmatter(frontmatter, at);
			});
		} catch (error) {
			console.error("[email-outreach] 发送后更新最近联系时间失败", error);
			this.host.notify(
				`邮件已发出，但写客户「最近联系时间」失败：${
					error instanceof Error ? error.message : String(error)
				}`,
				9000,
			);
		}
	}

	// ------------------------------------------------------------------ 日志

	private sendLogPath(): string | null {
		const dir = this.host.getSettings().outputDir.trim();
		if (!dir) return null;
		return joinPath(dir, SEND_LOG_STATE_DIR, SEND_LOG_FILE_NAME);
	}

	private async appendLog(entry: SendLogEntry): Promise<void> {
		const path = this.sendLogPath();
		if (!path) return;
		try {
			const existing =
				(await this.host.adapter.readStateFile(path)) ?? "";
			const next = trimSendLog(existing + serializeSendLogEntry(entry));
			await this.host.adapter.writeStateFile(path, next);
		} catch (error) {
			console.error("[email-outreach] 写发送日志失败", error);
		}
	}

	async loadLog(): Promise<SendLogEntry[]> {
		const path = this.sendLogPath();
		if (!path) return [];
		try {
			const raw = (await this.host.adapter.readStateFile(path)) ?? "";
			return parseSendLog(raw).reverse();
		} catch (error) {
			console.error("[email-outreach] 读发送日志失败", error);
			return [];
		}
	}

	async lastFailure(
		filePath: string,
		emailId: string,
	): Promise<SendLogEntry | null> {
		const path = this.sendLogPath();
		if (!path) return null;
		try {
			const raw = (await this.host.adapter.readStateFile(path)) ?? "";
			return latestFailureFor(raw, filePath, emailId);
		} catch {
			return null;
		}
	}

	// ------------------------------------------------------------------ 测试

	/** 设置页「测试连接」：连上 → EHLO → STARTTLS → AUTH → QUIT。 */
	async testConnection(): Promise<{ ok: boolean; message: string }> {
		const settings = this.host.getSettings();
		if (!settings.smtpHost.trim()) {
			return { ok: false, message: "请先填写 SMTP 服务器地址" };
		}
		const config = this.smtpConfig(settings);
		try {
			const transport = await createSmtpTransport(config);
			const result = await testSmtpConnection(transport, config);
			const security =
				config.security === "tls"
					? "SSL"
					: config.security === "starttls"
						? "STARTTLS"
						: "明文";
			const size = result.capabilities.size
				? `，服务器上限 ${(result.capabilities.size / 1024 / 1024).toFixed(1)} MB`
				: "";
			return {
				ok: true,
				message: `连接成功（${security}${config.username ? "，已认证" : "，未认证"}${size}）`,
			};
		} catch (error) {
			const failure = describeSmtpFailure(error);
			return { ok: false, message: failure.message };
		}
	}

	/** 设置页「发送测试邮件」：走真实发送路径（含默认附件与内嵌图）。 */
	async sendTestEmail(): Promise<SendOutcome> {
		const settings = this.host.getSettings();
		const configProblem = this.configProblem(settings);
		if (configProblem) return { ok: false, reason: configProblem, permanent: true };

		const fromEmail = settings.smtpFromEmail.trim();
		const startedAt = Date.now();
		const body = [
			"This is a test email from the Obsidian plugin **Email Outreach**.",
			"",
			`Sent at ${isoNow()}.`,
			"",
			"- Markdown bold / list rendering check",
			`- Reply-To: ${settings.smtpReplyTo.trim() || "(none)"}`,
		].join("\n");
		const record = createEmailRecord({
			contactRaw: "Test",
			email: fromEmail,
			language: "en",
			languageLabel: "英语",
			summaryZh: "SMTP 测试邮件",
			subject: `Email Outreach 测试邮件 · ${isoNow()}`,
			body,
			suggestedTime: null,
			timezone: null,
			timeReason: null,
		});

		try {
			const draft = composeMail({
				record,
				resolveImagePath: (target) =>
					this.host.adapter.resolveLinkPath(target, ""),
				statFile: (path) => this.host.adapter.fileSize(path),
				signature: this.signature(),
			});
			if (!draft.ok) return { ok: false, reason: draft.reason, permanent: true };

			const attachments: MimePartAttachment[] = [];
			for (const path of draft.attachments) {
				attachments.push({
					name: baseNameOf(path),
					mimeType: mimeTypeForPath(path),
					bytes: await this.readBytes(path),
				});
			}
			for (const image of draft.inlineImages) {
				attachments.push({
					name: image.name,
					mimeType: mimeTypeForPath(image.path),
					bytes: await this.readBytes(image.path),
					cid: image.cid,
				});
			}

			const config = this.smtpConfig(settings);
			const message = buildMimeMessage({
				from: {
					name: settings.smtpFromName.trim() || settings.smtpUsername.trim(),
					email: fromEmail,
				},
				to: [fromEmail],
				replyTo: settings.smtpReplyTo.trim() || null,
				subject: draft.subject,
				text: draft.textBody,
				html: markdownToEmailHtml(body),
				attachments,
				date: new Date(),
			});
			const transport = await createSmtpTransport(config);
			const result = await sendMail(transport, {
				config,
				envelope: { from: fromEmail, recipients: [fromEmail] },
				message,
			});
			await this.appendLog({
				at: isoNow(),
				trigger: "test",
				filePath: "",
				emailId: "",
				to: [fromEmail],
				cc: [],
				attachmentCount: draft.attachments.length + draft.inlineImages.length,
				warnings: draft.warnings,
				ok: true,
				stage: null,
				reply: result.reply.text,
				durationMs: Date.now() - startedAt,
				error: null,
			});
			return { ok: true, reason: null, permanent: false };
		} catch (error) {
			const failure = describeSmtpFailure(error);
			await this.appendLog({
				at: isoNow(),
				trigger: "test",
				filePath: "",
				emailId: "",
				to: [fromEmail],
				cc: [],
				attachmentCount: 0,
				warnings: [],
				ok: false,
				stage: failure.stage,
				reply: null,
				durationMs: Date.now() - startedAt,
				error: failure.message,
			});
			return { ok: false, reason: failure.message, permanent: failure.permanent };
		}
	}
}
