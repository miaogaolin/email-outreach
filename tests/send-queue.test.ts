import { createEmailRecord, setEmailSent, setEmailStatus } from "../src/core/ai-file";
import {
	countDormantSends,
	countLegacyAcceptedSends,
	countPendingSends,
	countUnsendableAccepted,
	hasAutoSendEligibility,
	isDue,
	isSendable,
	MAX_SENDS_PER_TICK,
	nextDueAt,
	selectDueEmails,
} from "../src/core/send-queue";
import type { EmailRow } from "../src/core/types";
import { suite, test, assert, assertEqual } from "./harness";

function row(
	id: string,
	options: {
		status?: "Generated" | "Accepted" | "Cancelled" | "Rejected";
		suggestedTime?: string | null;
		timezone?: string | null;
		email?: string;
		sent?: boolean;
		filePath?: string;
	} = {},
): EmailRow {
	const base = createEmailRecord({
		contactRaw: "Contact",
		email: options.email ?? "buyer@example.com",
		language: "en",
		languageLabel: "英语",
		summaryZh: "摘要",
		subject: "Subject",
		body: "Body",
		// `??` 会把显式传的 null 当成缺省，这里必须用 in 判断。
		suggestedTime:
			"suggestedTime" in options ? options.suggestedTime ?? null : "2026-12-10 09:30",
		timezone: "timezone" in options ? options.timezone ?? null : "America/Lima",
		timeReason: "reason",
	});
	const withStatus = setEmailStatus(base, options.status ?? "Accepted");
	const record = options.sent ? setEmailSent(withStatus) : withStatus;
	const filePath = options.filePath ?? "/out/客户.md";
	return {
		key: `${filePath}#${id}`,
		filePath,
		customerName: "客户",
		customerLink: "客户",
		record: { ...record, id },
	};
}

/** 2026-12-10 09:30 America/Lima = 14:30 UTC。 */
const AFTER_DUE = new Date("2026-12-10T15:00:00Z");
const BEFORE_DUE = new Date("2026-12-10T13:00:00Z");

suite("发送队列");

test("到期的已验收邮件被选中", () => {
	const rows = [row("001")];
	const due = selectDueEmails(rows, { now: AFTER_DUE });
	assertEqual(due.length, 1, "one due");
	assertEqual(due[0]?.emailId, "001", "邮件 ID");
	assertEqual(due[0]?.dueAt.toISOString(), "2026-12-10T14:30:00.000Z", "到期瞬时按客户时区换算");
});

test("未到期、已发送、未验收、已拒绝、无时间的都不选", () => {
	const rows = [
		row("001", { suggestedTime: "2026-12-11 09:30" }),
		row("002", { sent: true }),
		row("003", { status: "Generated" }),
		row("004", { status: "Rejected" }),
		row("005", { suggestedTime: null, timezone: null }),
		row("006", { status: "Cancelled" }),
	];
	assertEqual(selectDueEmails(rows, { now: AFTER_DUE }).length, 0, "全部排除");
});

test("收件邮箱无效时不自动发送", () => {
	const rows = [row("001", { email: "not-an-email" })];
	assertEqual(selectDueEmails(rows, { now: AFTER_DUE }).length, 0, "排除");
	assertEqual(isSendable(rows[0]!), false, "不可手动发送");
});

test("excludeKeys 排除正在发送 / 退避中的邮件", () => {
	const rows = [row("001"), row("002")];
	const due = selectDueEmails(rows, {
		now: AFTER_DUE,
		excludeKeys: new Set([rows[0]!.key]),
	});
	assertEqual(due.map((item) => item.emailId), ["002"], "只剩 002");
});

test("按到期时间升序，单 tick 有上限", () => {
	const rows: EmailRow[] = [];
	for (let index = 1; index <= 8; index++) {
		rows.push(
			row(String(index).padStart(3, "0"), {
				suggestedTime: `2026-12-0${index % 9 === 0 ? 1 : index} 09:30`,
			}),
		);
	}
	const due = selectDueEmails(rows, { now: new Date("2026-12-31T00:00:00Z") });
	assertEqual(due.length, MAX_SENDS_PER_TICK, "上限");
	for (let index = 1; index < due.length; index++) {
		assert(
			due[index - 1]!.dueAt.getTime() <= due[index]!.dueAt.getTime(),
			"升序",
		);
	}
});

test("过期邮件照样补发（只看到期时间 <= now）", () => {
	const rows = [row("001", { suggestedTime: "2020-01-01 09:30" })];
	assertEqual(selectDueEmails(rows, { now: AFTER_DUE }).length, 1, "补发");
});

test("nextDueAt / countPendingSends / countUnsendableAccepted", () => {
	const rows = [
		row("001", { suggestedTime: "2026-12-11 09:30" }),
		row("002", { suggestedTime: null, timezone: null }),
		row("003", { status: "Generated" }),
	];
	assertEqual(nextDueAt(rows)?.toISOString(), "2026-12-11T14:30:00.000Z", "下一封时间");
	assertEqual(countPendingSends(rows), 1, "待发送数只算能换算时间的");
	assertEqual(countUnsendableAccepted(rows), 1, "有一封永远发不出去");
	assertEqual(isDue(rows[0]!, BEFORE_DUE), false, "还没到点");
	assertEqual(isDue(rows[0]!, new Date("2026-12-11T15:00:00Z")), true, "已到点");
});


test("旧版本已验收但没有 auto_send 的邮件不自动发送，只能手动发", () => {
	const old = row("001");
	old.record = { ...old.record, autoSend: false };
	assertEqual(hasAutoSendEligibility(old), false, "旧验收邮件无自动发送资格");
	assertEqual(selectDueEmails([old], { now: AFTER_DUE }).length, 0, "不自动发");
	assertEqual(isSendable(old), true, "仍允许手动发送");
	assertEqual(countLegacyAcceptedSends([old]), 1, "统计旧已验收邮件");

	const fresh = row("002");
	assertEqual(hasAutoSendEligibility(fresh), true, "新验收邮件有资格");
	assertEqual(selectDueEmails([old, fresh], { now: AFTER_DUE }).length, 1, "只发新验收的");
});

test("收件邮箱失效的邮件不进入到期队列，也不算下一封到期", () => {
	const invalid = row("001");
	const ok = row("002");
	const isEmailInvalid = (candidate: EmailRow): boolean =>
		candidate.key === invalid.key;
	assertEqual(
		selectDueEmails([invalid, ok], { now: AFTER_DUE, isEmailInvalid }).length,
		1,
		"只选可用的那封",
	);
	assertEqual(
		nextDueAt([invalid], undefined, isEmailInvalid),
		null,
		"下一封到期不算失效邮件",
	);
	assertEqual(
		selectDueEmails([invalid], { now: AFTER_DUE }).length,
		1,
		"不传回调时行为不变",
	);
});

test("客户已过开发阶段时不再自动发送，但单封手动发送仍可用", () => {
	const dormant = row("001");
	const active = row("002");
	const isCustomerDormant = (candidate: EmailRow): boolean =>
		candidate.key === dormant.key;
	assertEqual(
		selectDueEmails([dormant, active], { now: AFTER_DUE, isCustomerDormant }).length,
		1,
		"只发仍在开发阶段的客户",
	);
	assertEqual(
		nextDueAt([dormant], undefined, undefined, isCustomerDormant),
		null,
		"下一封到期不算休眠客户",
	);
	assertEqual(countDormantSends([dormant, active], isCustomerDormant), 1, "休眠计数");
	assertEqual(isSendable(dormant), true, "单封手动发送仍可用");
	assertEqual(isDue(dormant, AFTER_DUE), true, "到期判断不变");
	assertEqual(
		selectDueEmails([dormant], { now: AFTER_DUE }).length,
		1,
		"不传回调时行为不变",
	);
});
