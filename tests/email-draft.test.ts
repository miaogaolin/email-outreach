import {
	appendEmailToContent,
	applyEmailDraft,
	createEmailRecord,
	emailHeadingText,
	parseCustomerAIFile,
	renderCustomerAIFile,
	setEmailSent,
	setEmailStatus,
	setEmailMeta,
	updateEmailInContent,
	type EmailDraftValues,
} from "../src/core/ai-file";
import {
	buildEmailReminders,
	upsertEmailRemindersInContent,
} from "../src/core/reminder";
import {
	describeManualSendTime,
	isSuggestedTimeExpired,
	normalizeManualSendTime,
} from "../src/core/send-time";
import { assert, assertEqual, suite, test } from "./harness";

function baseRecord(status: "Generated" | "Accepted" = "Generated") {
	const record = createEmailRecord({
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
		attachments: ["附件/产品目录.pdf"],
	});
	return status === "Accepted" ? setEmailStatus(record, "Accepted") : record;
}

function draftFrom(
	record: ReturnType<typeof baseRecord>,
	overrides: Partial<EmailDraftValues> = {},
): EmailDraftValues {
	return {
		subject: record.subject,
		body: record.body,
		attachments: record.extraMeta["attachments"] ?? "",
		suggestedTime: record.suggestedTime ?? "",
		timezone: record.timezone,
		timeReason: record.timeReason,
		...overrides,
	};
}

suite("审核弹窗草稿落盘");

test("只改发送时间：不新增版本，验收后被接受并往返一致", () => {
	const record = baseRecord();
	const nextTime = "2026-12-15 10:00";
	const draft = draftFrom(record, {
		suggestedTime: nextTime,
		timeReason: describeManualSendTime(nextTime, record.timezone),
	});
	const updated = applyEmailDraft(record, draft, {
		accept: true,
		now: new Date("2026-12-10T12:00:00Z"),
	});
	assertEqual(updated.versions.length, record.versions.length, "版本数不变");
	assertEqual(updated.suggestedTime, nextTime, "时间已更新");
	assertEqual(updated.status, "Accepted", "验收状态");
	assertEqual(updated.autoSend, true, "获得自动发送资格");
	assert(
		updated.timeReason?.startsWith("手动指定：客户当地时间 2026-12-15 10:00"),
		"时间理由标明手动指定",
	);

	const content = appendEmailToContent(null, "客户 A", updated);
	const parsed = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(parsed.suggestedTime, nextTime, "解析回新时间");
	assertEqual(parsed.timezone, "America/Lima", "时区保持");
	assertEqual(
		renderCustomerAIFile(parseCustomerAIFile(content).file),
		content,
		"文件往返稳定",
	);
});

test("只改附件：保存草稿会收回旧验收资格但不新增版本", () => {
	const record = baseRecord("Accepted");
	const draft = draftFrom(record, {
		attachments: "[[附件/产品目录.pdf]], [[附件/手套.png]]",
	});
	const updated = applyEmailDraft(record, draft, { accept: false });
	assertEqual(updated.versions.length, record.versions.length, "版本数不变");
	assertEqual(
		updated.extraMeta["attachments"],
		"[[附件/产品目录.pdf]], [[附件/手套.png]]",
		"附件已更新",
	);
	assertEqual(updated.status, "Generated", "收回验收状态");
	assertEqual(updated.autoSend, false, "收回自动发送资格");
});

test("改 Subject/Body 并验收：追加 Edited 版本且 auto_send 为 true", () => {
	const record = baseRecord();
	const draft = draftFrom(record, {
		subject: "Nuevo asunto",
		body: "Hola Fredy,\n\nTexto nuevo.\n\nZoe",
		suggestedTime: "2026-12-15 10:00",
		attachments: "",
	});
	const updated = applyEmailDraft(record, draft, { accept: true });
	assertEqual(updated.versions.length, record.versions.length + 1, "多一版");
	const last = updated.versions[updated.versions.length - 1]!;
	assertEqual(last.action, "Edited", "动作是 Edited");
	assertEqual(last.userComment, "验收前手动修改", "默认备注");
	assertEqual(updated.subject, "Nuevo asunto", "Subject 已更新");
	assertEqual(updated.status, "Accepted", "验收状态");
	assertEqual(updated.autoSend, true, "auto_send");

	const content = appendEmailToContent(null, "客户 B", updated);
	assert(content.includes("- auto_send: true"), "渲染 auto_send");
	assert(!content.includes("- attachments:"), "清空附件后不再渲染该行");
	const parsed = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(parsed.subject, "Nuevo asunto", "解析回新 Subject");
	assertEqual(parsed.versions.length, updated.versions.length, "历史完整");
	assertEqual(
		renderCustomerAIFile(parseCustomerAIFile(content).file),
		content,
		"四项同时改仍往返稳定",
	);
});

test("没有任何变化时原样返回；已发送邮件拒绝修改", () => {
	const record = baseRecord("Accepted");
	const same = applyEmailDraft(record, draftFrom(record), { accept: true });
	assertEqual(same.status, "Accepted", "验收状态");
	assertEqual(same.versions.length, record.versions.length, "不新增版本");
	assertEqual(same.autoSend, true, "保持 auto_send");

	const sent = setEmailSent(record, new Date("2026-12-10T14:00:00Z"));
	const untouched = applyEmailDraft(
		sent,
		draftFrom(sent, { subject: "changed" }),
		{ accept: true },
	);
	assertEqual(untouched, sent, "已发送邮件不被修改");
});

suite("手动发送时间");

test("normalizeManualSendTime 接受 datetime-local 写法并归一化", () => {
	assertEqual(
		normalizeManualSendTime("2026-12-15T10:00"),
		"2026-12-15 10:00",
		"T 分隔归一化为空格",
	);
	assertEqual(
		normalizeManualSendTime("2026-12-15 10:00"),
		"2026-12-15 10:00",
		"已是目标格式",
	);
	assertEqual(normalizeManualSendTime("2026-02-30 10:00"), null, "非法日期");
	assertEqual(normalizeManualSendTime("明天早上"), null, "非法文本");
	assertEqual(normalizeManualSendTime(""), null, "空串");
});

test("describeManualSendTime 按时区换算北京时间（含夏令时）", () => {
	const winter = describeManualSendTime("2026-12-15 10:00", "America/New_York");
	assert(winter.includes("客户当地时间 2026-12-15 10:00"), "写明客户当地时间");
	assert(winter.includes("America/New_York"), "写明时区");
	assert(winter.includes("北京时间 2026-12-15 23:00"), "冬令时 -5");

	const summer = describeManualSendTime("2026-07-15 10:00", "America/New_York");
	assert(summer.includes("北京时间 2026-07-15 22:00"), "夏令时 -4");
});

test("手动发送时间必须晚于当前时间", () => {
	assertEqual(
		isSuggestedTimeExpired(
			"2026-12-15 10:00",
			"America/New_York",
			new Date("2026-12-15T14:59:00Z"),
		),
		false,
		"换算后 15:00Z 之前不算过期",
	);
	assertEqual(
		isSuggestedTimeExpired(
			"2026-12-15 10:00",
			"America/New_York",
			new Date("2026-12-15T15:00:00Z"),
		),
		true,
		"到点即过期",
	);
});

test("重新验收时新时间覆盖旧提醒且不产生重复任务", () => {
	const record = baseRecord("Accepted");
	const first = buildEmailReminders({
		customerName: "客户 A",
		customerLink: "客户 A",
		emailId: record.id,
		emailHeading: emailHeadingText(record),
		contact: record.contact,
		email: record.email,
		summaryZh: record.summaryZh,
		suggestedTime: record.suggestedTime!,
		timezone: record.timezone!,
		attachments: ["附件/产品目录.pdf"],
		channels: [],
		alternateEmails: [],
	});
	let content = upsertEmailRemindersInContent(
		appendEmailToContent(null, "客户 A", record),
		first,
	);
	const updated = applyEmailDraft(
		record,
		draftFrom(record, {
			suggestedTime: "2026-12-15 10:00",
			timeReason: describeManualSendTime(
				"2026-12-15 10:00",
				record.timezone,
			),
		}),
		{ accept: true },
	);
	content = updateEmailInContent(content, updated);
	const second = buildEmailReminders({
		customerName: "客户 A",
		customerLink: "客户 A",
		emailId: updated.id,
		emailHeading: emailHeadingText(updated),
		contact: updated.contact,
		email: updated.email,
		summaryZh: updated.summaryZh,
		suggestedTime: updated.suggestedTime!,
		timezone: updated.timezone!,
		attachments: ["附件/产品目录.pdf"],
		channels: [],
		alternateEmails: [],
	});
	content = upsertEmailRemindersInContent(content, second);
	assertEqual(
		content.split(`<!-- eo-reminder: ${updated.id} -->`).length - 1,
		1,
		"同一封邮件只有一条主任务",
	);
	assert(
		content.includes(second.email!.time),
		"提醒里是新换算的北京时间",
	);
});

test("setEmailMeta 支持发送时间字段且不改其它元数据", () => {
	const record = setEmailMeta(baseRecord(), {
		suggestedTime: "2026-12-15 10:00",
		timezone: "Asia/Shanghai",
		timeReason: "手动指定",
	});
	assertEqual(record.suggestedTime, "2026-12-15 10:00", "suggestedTime");
	assertEqual(record.timezone, "Asia/Shanghai", "timezone");
	assertEqual(record.timeReason, "手动指定", "timeReason");
	assertEqual(
		record.extraMeta["attachments"],
		"[[附件/产品目录.pdf]]",
		"附件保持不变",
	);
	const ignored = setEmailMeta(record, { suggestedTime: "", timeReason: "" });
	assertEqual(ignored.suggestedTime, "2026-12-15 10:00", "空串不覆盖时间");
	assertEqual(ignored.timeReason, "手动指定", "空串不覆盖理由");
});
