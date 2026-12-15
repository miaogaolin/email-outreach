import {
	appendEmailToContent,
	createEmailRecord,
	emailAttachments,
	parseCustomerAIFile,
	removeLegacyMailMetaInContent,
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

test("createEmailRecord 把 AI 选的附件写成双链元数据", () => {
	const base = setEmailStatus(
		createEmailRecord({
			contactRaw: "Fredy",
			email: "fredy@example.com",
			language: "es",
			languageLabel: "西班牙语",
			summaryZh: "首封",
			subject: "Hola",
			body: "Hola,\n\nSaludos,",
			suggestedTime: "2026-12-10 09:30",
			timezone: "America/Lima",
			timeReason: "工作日 09:30",
			attachments: ["附件/产品目录.pdf", "附件/手套.png"],
		}),
		"Accepted",
	);
	const content = appendEmailToContent(null, "客户 B", base);
	const parsed = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(
		parsed.extraMeta["attachments"],
		"[[附件/产品目录.pdf]], [[附件/手套.png]]",
		"写成双链",
	);
	assert(
		content.includes("- attachments: [[附件/产品目录.pdf]], [[附件/手套.png]]"),
		"文件里有 attachments 行",
	);
	assertEqual(
		emailAttachments(parsed),
		["附件/产品目录.pdf", "附件/手套.png"],
		"再解析回路径",
	);
});

test("setEmailMeta 只改附件并保留其它元数据", () => {
	const record = { ...acceptedRecord(), extraMeta: { note: "keep" } };
	const withMeta = setEmailMeta(record, {
		attachments: "[[附件/产品目录.pdf]]",
	});
	const content = appendEmailToContent(null, "客户 B", withMeta);
	const parsed = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(parsed.extraMeta["attachments"], "[[附件/产品目录.pdf]]", "attachments");
	assertEqual(parsed.extraMeta["note"], "keep", "其它元数据不丢");
});

test("setEmailMeta 传空字符串会删除 attachments 行", () => {
	const record = setEmailMeta(acceptedRecord(), {
		attachments: "[[附件/a.pdf]]",
	});
	const cleared = setEmailMeta(record, { attachments: "" });
	assertEqual("attachments" in cleared.extraMeta, false, "键被删除");
	assert(!renderEmailBlock(cleared).includes("- attachments:"), "不再渲染该行");
});

test("removeLegacyMailMetaInContent 清掉 cc / bcc 行且幂等", () => {
	const record = {
		...acceptedRecord(),
		extraMeta: {
			cc: "boss@ppemax.com",
			bcc: "archive@ppemax.com",
			attachments: "[[附件/a.pdf]]",
		},
	};
	const content = appendEmailToContent(null, "客户 C", record);
	assert(content.includes("- cc: boss@ppemax.com"), "先确认有旧字段");

	const cleaned = removeLegacyMailMetaInContent(content);
	assert(!cleaned.includes("- cc:"), "cc 行被删除");
	assert(!cleaned.includes("- bcc:"), "bcc 行被删除");
	assert(cleaned.includes("- attachments: [[附件/a.pdf]]"), "attachments 保留");
	assertEqual(
		removeLegacyMailMetaInContent(cleaned),
		cleaned,
		"再次调用不改内容",
	);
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


test("验收写入的 auto_send 往返一致，旧文件没有该字段视为 false", () => {
	const record = acceptedRecord();
	assertEqual(record.autoSend, true, "setEmailStatus Accepted 赋予自动发送资格");
	const content = appendEmailToContent(null, "客户 D", record);
	assert(content.includes("- auto_send: true"), "写入 auto_send: true");
	const parsed = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(parsed.autoSend, true, "解析回 true");

	const legacy = content.replace("- auto_send: true\n", "");
	const parsedLegacy = parseCustomerAIFile(legacy).file.emails[0]!;
	assertEqual(parsedLegacy.autoSend, false, "旧文件没有字段按 false");
	assert(!renderEmailBlock(parsedLegacy).includes("- auto_send:"), "旧邮件渲染不强行加行");

	const rejected = setEmailStatus(record, "Rejected");
	assertEqual(rejected.autoSend, false, "拒绝收回自动发送资格");
});
