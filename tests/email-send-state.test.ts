import {
	appendEmailToContent,
	createEmailRecord,
	parseCustomerAIFile,
	renderEmailBlock,
	setEmailMeta,
	setEmailSent,
	setEmailStatus,
	updateEmailInContent,
} from "../src/core/ai-file";
import {
	markEmailReminderSentInContent,
	upsertEmailRemindersInContent,
	buildEmailReminders,
} from "../src/core/reminder";
import { suite, test, assert, assertEqual } from "./harness";

function acceptedRecord() {
	return setEmailStatus(
		createEmailRecord({
			contactRaw: "Fredy Zapata",
			email: "fredy@example.com",
			language: "es",
			languageLabel: "西班牙语",
			summaryZh: "首封",
			subject: "Hola Fredy",
			body: "Hola Fredy,\n\nSomos fabricantes.\n\nZoe",
			suggestedTime: "2026-12-10 09:30",
			timezone: "America/Lima",
			timeReason: "工作日 09:30",
		}),
		"Accepted",
	);
}

suite("已发送状态与邮件元数据");

test("setEmailSent 写入 sent / sent_at，且文件往返一致", () => {
	const record = acceptedRecord();
	const content = appendEmailToContent(null, "客户 A", record);
	const sent = setEmailSent(record, new Date("2026-12-10T14:30:00Z"));
	const updated = updateEmailInContent(content, sent);
	const parsed = parseCustomerAIFile(updated).file.emails[0]!;

	assertEqual(parsed.sent, true, "sent: true");
	assertEqual(parsed.sentAt?.startsWith("2026-12-10T"), true, "sent_at 已写入");
	assert(updated.includes("- sent: true"), "文件里有 sent: true 行");
	assert(updated.includes("- sent_at: 2026-12-10T"), "文件里有 sent_at 行");

	// 二次渲染 → 再解析，字段不漂移（往返不变式）。
	const again = renderEmailBlock(parseCustomerAIFile(updated).file.emails[0]!);
	const reparsed = parseCustomerAIFile(
		appendEmailToContent(null, "客户 A", parseCustomerAIFile(updated).file.emails[0]!),
	).file.emails[0]!;
	assertEqual(reparsed.sent, true, "再次解析仍是已发送");
	assertEqual(reparsed.sentAt, parsed.sentAt, "sent_at 稳定");
	assert(again.includes("- sent: true"), "渲染结果稳定");
});

test("setEmailMeta 写入 cc / bcc / attachments 并保留其它元数据", () => {
	const record = { ...acceptedRecord(), extraMeta: { note: "keep" } };
	const withMeta = setEmailMeta(record, {
		cc: "boss@ppemax.com, helper@ppemax.com",
		bcc: "archive@ppemax.com",
		attachments: "附件/产品目录.pdf",
	});
	const content = appendEmailToContent(null, "客户 B", withMeta);
	const parsed = parseCustomerAIFile(content).file.emails[0]!;

	assertEqual(parsed.extraMeta["cc"], "boss@ppemax.com, helper@ppemax.com", "cc");
	assertEqual(parsed.extraMeta["bcc"], "archive@ppemax.com", "bcc");
	assertEqual(parsed.extraMeta["attachments"], "附件/产品目录.pdf", "attachments");
	assertEqual(parsed.extraMeta["note"], "keep", "其它元数据不丢");
	assert(content.includes("- cc: boss@ppemax.com, helper@ppemax.com"), "文件里有 cc 行");
});

test("setEmailMeta 传空字符串会删除该键", () => {
	const record = setEmailMeta(acceptedRecord(), {
		cc: "boss@ppemax.com",
		attachments: "附件/a.pdf",
	});
	const cleared = setEmailMeta(record, { cc: "", attachments: "" });
	assertEqual(Object.keys(cleared.extraMeta).length, 0, "键被删除");
	assert(!renderEmailBlock(cleared).includes("- cc:"), "不再渲染 cc 行");
});

test("发送成功同时勾选提醒并写 sent 标记", () => {
	const record = acceptedRecord();
	let content = appendEmailToContent(null, "客户 C", record);
	const reminders = buildEmailReminders({
		customerName: "客户 C",
		customerLink: "客户 C",
		emailId: record.id,
		emailHeading: "邮件 001 · Fredy Zapata · Accepted",
		contact: record.contact,
		email: record.email,
		summaryZh: record.summaryZh,
		suggestedTime: record.suggestedTime,
		timezone: record.timezone,
		channels: [],
	});
	content = upsertEmailRemindersInContent(content, reminders);

	const sent = setEmailSent(record, new Date("2026-12-10T14:30:00Z"));
	const written = markEmailReminderSentInContent(
		updateEmailInContent(content, sent),
		record.id,
	);

	assert(written.includes("- [x] 发送邮件给"), "主任务被勾选");
	assert(written.includes("<!-- eo-reminder-sent: 001 -->"), "写入 sent 标记");
	assert(written.includes("- sent: true"), "邮件记录标记已发送");
	const parsed = parseCustomerAIFile(written).file.emails[0]!;
	assertEqual(parsed.sent, true, "解析仍是已发送");
});
