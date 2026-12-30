import {
	addEmailVersion,
	appendEmailToContent,
	appendEmailsToContent,
	cancelUnsentEmailsInContent,
	createEmailRecord,
	emailUpdatedAt,
	formatEmailTime,
	nextEmailId,
	parseCustomerAIFile,
	parseEmailStatus,
	removeEmailsFromContent,
	renderCustomerAIFile,
	setEmailSent,
	setEmailStatus,
} from "../src/core/ai-file";
import { EMAIL_STATUSES } from "../src/core/types";
import { suite, test, assert, assertEqual } from "./harness";

function record(overrides: Partial<Parameters<typeof createEmailRecord>[0]> = {}) {
	return createEmailRecord({
		contactRaw: "Kim Lucas 采购",
		email: "kim.lucas@gallawaysafety.com",
		language: "en",
		languageLabel: "英语",
		summaryZh: "从现有绝缘手套业务切入，介绍 Class 00–4 合作机会。",
		subject: "Insulating gloves for your safety business",
		body: "Hi Kim,\n\nWe make rubber insulating gloves.\n\nBest regards,\nZoe",
		suggestedTime: "2026-11-11 10:00",
		timezone: "America/New_York",
		timeReason: "客户当地时间上午",
		...overrides,
	});
}

suite("AI file round-trip");
test("append + parse keeps every field", () => {
	const first = record();
	const content = appendEmailToContent(null, "Gallaway Safety & Supply", first);
	const parsed = parseCustomerAIFile(content);
	assertEqual(parsed.file.customerLink, "Gallaway Safety & Supply", "客户双链");
	assertEqual(parsed.file.emails.length, 1, "一封邮件");
	assertEqual(parsed.file.declaredEmailCount, 1, "frontmatter 声明的邮件数");
	const email = parsed.file.emails[0]!;
	assertEqual(email.id, "001", "邮件 ID");
	assertEqual(email.contact, "Kim Lucas 采购", "联系人");
	assertEqual(email.email, "kim.lucas@gallawaysafety.com", "邮箱");
	assertEqual(email.language, "en", "语言");
	assertEqual(email.status, "Generated", "状态");
	assertEqual(email.summaryZh, first.summaryZh, "中文摘要");
	assertEqual(email.subject, first.subject, "Subject");
	assertEqual(email.body, first.body, "Body");
	assertEqual(email.versions.length, 1, "一个版本");
	assertEqual(email.sent, false, "未发送");
	assertEqual(email.updatedAt, first.updatedAt, "更新时间落盘后不变");
});

test("旧 Revision 状态解析为待审核，并在渲染时归一化", () => {
	assert(!(EMAIL_STATUSES as string[]).includes("Revision"), "Revision 已从状态枚举移除");
	assertEqual(parseEmailStatus("Revision"), "Generated", "Revision → Generated");
	assertEqual(parseEmailStatus("Accepted"), "Accepted", "合法状态保留");
	assertEqual(parseEmailStatus("Cancelled"), "Cancelled", "已取消状态可解析");
	assertEqual(parseEmailStatus("Nope"), null, "非法状态返回 null");
	assert(EMAIL_STATUSES.includes("Cancelled"), "状态枚举包含 Cancelled");

	const legacy = appendEmailToContent(null, "G", record())
		.replace("· Generated", "· Revision")
		.replace("- status: Generated", "- status: Revision")
		.replace("last_status: Generated", "last_status: Revision");
	const parsed = parseCustomerAIFile(legacy);
	assertEqual(parsed.file.emails[0]!.status, "Generated", "解析归一化");
	const rendered = renderCustomerAIFile(parsed.file);
	assert(rendered.includes("· Generated"), "标题写回待审核");
	assert(rendered.includes("- status: Generated"), "元数据写回待审核");
	assert(!rendered.includes("· Revision"), "不再输出 Revision");
});

test("更新时间：首次是创建时间，之后取最新一次改动", () => {
	const base = record();
	assertEqual(emailUpdatedAt(base), base.updatedAt, "新建邮件用创建时间");

	const revised = addEmailVersion(base, {
		subject: "Revised",
		body: "Revised body",
		action: "Edited",
		comment: "",
		status: "Generated",
		now: new Date("2026-11-12T09:30:00+08:00"),
	});
	assert(
		emailUpdatedAt(revised) === revised.updatedAt,
		"有新版本时用更新时间",
	);
	assert(emailUpdatedAt(revised) !== base.updatedAt, "更新时间确实刷新了");
});

test("更新时间：老文件按 generated_at / 版本时间回退", () => {
	const base = record();
	assertEqual(
		emailUpdatedAt({
			...base,
			updatedAt: "",
			generatedAt: "2026-11-10T18:00:00+08:00",
		}),
		"2026-11-10T18:00:00+08:00",
		"缺少 updated_at 时回退到创建时间",
	);
	const versions = [
		{
			version: 1,
			at: "2026-11-10 18:00",
			action: "Generated",
			userComment: "",
			subject: "s",
			body: "b",
		},
		{
			version: 2,
			at: "2026-11-11 09:15",
			action: "Edited",
			userComment: "",
			subject: "s2",
			body: "b2",
		},
	];
	assertEqual(
		emailUpdatedAt({
			...base,
			updatedAt: "",
			generatedAt: "",
			versions,
		}),
		"2026-11-11 09:15",
		"连创建时间都没有时取最后一版时间",
	);
	assertEqual(
		emailUpdatedAt({ ...base, updatedAt: "", generatedAt: "", versions: [] }),
		"",
		"没有任何时间时为空",
	);
});

test("更新时间显示到分钟", () => {
	assertEqual(
		formatEmailTime("2026-11-10T20:19:28+08:00"),
		"2026-11-10 20:19",
		"ISO 去掉秒和时区",
	);
	assertEqual(
		formatEmailTime("2026-11-10 18:42"),
		"2026-11-10 18:42",
		"版本时间保持原样",
	);
	assertEqual(formatEmailTime(""), "", "空值保持为空");
	assertEqual(formatEmailTime("昨天"), "昨天", "无法解析时原样返回");
});

test("render(parse(content)) is stable", () => {
	const content = appendEmailToContent(null, "Gallaway Safety & Supply", record());
	const parsed = parseCustomerAIFile(content);
	const rendered = renderCustomerAIFile(parsed.file);
	const parsedAgain = parseCustomerAIFile(rendered);
	assertEqual(parsedAgain.file.emails[0]!.subject, parsed.file.emails[0]!.subject, "subject 稳定");
	assertEqual(parsedAgain.file.emails[0]!.body, parsed.file.emails[0]!.body, "body 稳定");
	assertEqual(parsedAgain.file.emails[0]!.versions.length, 1, "版本数稳定");
});

test("second email gets id 002 and lives in one file", () => {
	let content = appendEmailToContent(null, "Gallaway Safety & Supply", record());
	content = appendEmailToContent(content, "Gallaway Safety & Supply", record({
		contactRaw: "Colin Gallaway 老板",
		email: "colin@gallawaysafety.com",
		subject: "Second subject",
		body: "Second body",
	}));
	const parsed = parseCustomerAIFile(content);
	assertEqual(parsed.file.emails.length, 2, "同一文件两封邮件");
	assertEqual(parsed.file.emails[1]!.id, "002", "第二个 ID");
	assertEqual(nextEmailId(parsed.file.emails), "003", "下一个 ID");
});

test("batch append writes several emails with sequential ids", () => {
	const content = appendEmailsToContent(
		null,
		"Gallaway Safety & Supply",
		[
			record(),
			record({
				contactRaw: "Colin Gallaway 老板",
				email: "colin@gallawaysafety.com",
				subject: "Second subject",
				body: "Second body",
			}),
			record({
				contactRaw: "Kim Lucas 采购",
				email: "kim@example.com",
				subject: "Third subject",
				body: "Third body",
			}),
		],
	);
	const parsed = parseCustomerAIFile(content);
	assertEqual(parsed.file.emails.length, 3, "三封邮件");
	assertEqual(
		parsed.file.emails.map((email) => email.id),
		["001", "002", "003"],
		"ID 连续",
	);
	assertEqual(parsed.file.emails[2]!.subject, "Third subject", "第三封内容");
	assertEqual(parsed.file.emailCount, 3, "email_count");
});

test("version history survives a save cycle", () => {
	let content = appendEmailToContent(null, "G", record());
	let parsed = parseCustomerAIFile(content);
	const original = parsed.file.emails[0]!;
	const revised = addEmailVersion(original, {
		subject: "Revised subject",
		body: "Revised body",
		action: "Edited",
		comment: "主题太泛，改具体一点",
		status: "Generated",
	});
	content = renderCustomerAIFile({ ...parsed.file, emails: [revised] });
	parsed = parseCustomerAIFile(content);
	const email = parsed.file.emails[0]!;
	assertEqual(email.versions.length, 2, "两个版本");
	assertEqual(email.versions[0]!.body, original.body, "第一版原文保留");
	assertEqual(email.versions[1]!.userComment, "主题太泛，改具体一点", "意见保留");
	assertEqual(email.status, "Generated", "状态归一化为待审核");
});

test("body containing code fences survives the version history", () => {
	const tricky = "Line one\n\n```js\nconst a = 1;\n```\n\nEnd";
	let content = appendEmailToContent(null, "G", record({ body: tricky }));
	const parsed = parseCustomerAIFile(content);
	const email = parsed.file.emails[0]!;
	const revised = addEmailVersion(email, {
		body: tricky + "\nmore",
		action: "Edited",
		comment: "",
		status: "Generated",
	});
	content = renderCustomerAIFile({ ...parsed.file, emails: [revised] });
	const again = parseCustomerAIFile(content).file.emails[0]!;
	assertEqual(again.body, tricky + "\nmore", "正文保留");
	assertEqual(again.versions[0]!.body, tricky, "历史正文保留");
});

test("analysis section round-trips", () => {
	const content = appendEmailToContent(null, "G", record());
	const parsed = parseCustomerAIFile(content);
	const withAnalysis = renderCustomerAIFile({
		...parsed.file,
		analysis: {
			customerType: "Distributor",
			fit: 8,
			intent: 5,
			potential: 9,
			risk: 3,
			riskNotes: ["已有稳定供应商", "价格敏感"],
			unknownFields: ["opportunity_intent"],
			notes: "测试备注",
		},
		analysisHistory: ["2026-11-10 16:30 · fit 无 → 8"],
	});
	const again = parseCustomerAIFile(withAnalysis).file;
	assertEqual(again.analysis?.customerType, "Distributor", "客户类型");
	assertEqual(again.analysis?.fit, 8, "fit");
	assertEqual(again.analysis?.riskNotes, ["已有稳定供应商", "价格敏感"], "风险说明");
	assertEqual(again.analysis?.unknownFields, ["opportunity_intent"], "未确定字段");
	assertEqual(again.analysisHistory.length, 1, "分析历史");
});

test("no customer_path key is written", () => {
	const content = appendEmailToContent(null, "G", record());
	assert(!content.includes("customer_path"), "不应出现 customer_path");
	assert(content.includes("customer: \"[[G]]\""), "只保留单值双链");
});

test("trailing user content is preserved", () => {
	let content = appendEmailToContent(null, "G", record());
	content = content + "\n## 我的备注\n\n- 下周再跟进\n";
	const parsed = parseCustomerAIFile(content);
	assert(parsed.file.trailing.includes("下周再跟进"), "尾部内容保留");
	const rendered = renderCustomerAIFile(parsed.file);
	assert(rendered.includes("下周再跟进"), "重新渲染仍保留");
});

suite("email deletion");

function twoEmails(): string {
	let content = appendEmailToContent(null, "G", record());
	return appendEmailToContent(
		content,
		"G",
		record({
			contactRaw: "Colin Gallaway 老板",
			email: "colin@gallawaysafety.com",
			subject: "Second subject",
			body: "Second body",
		}),
	);
}

test("删除指定邮件：其余邮件保留，计数/状态刷新，ID 不重排", () => {
	const content =
		twoEmails() + "\n## 我的备注\n\n- 下周再跟进\n";
	const result = removeEmailsFromContent(content, ["001"]);
	assertEqual(result.removed, ["001"], "实际删除 001");
	assertEqual(result.missing, [], "没有缺失 ID");

	const parsed = parseCustomerAIFile(result.content);
	assertEqual(
		parsed.file.emails.map((email) => email.id),
		["002"],
		"只剩 002，不重排",
	);
	assertEqual(parsed.file.emails[0]!.subject, "Second subject", "剩余邮件内容不变");
	assertEqual(parsed.file.emailCount, 1, "email_count 刷新");
	assert(result.content.includes("email_count: 1"), "frontmatter 计数写回");
	assert(result.content.includes("last_status: Generated"), "last_status 指向剩余邮件");
	assert(result.content.includes("下周再跟进"), "用户 trailing 保留");
	assertEqual(nextEmailId(parsed.file.emails), "003", "下一封仍按最大 ID + 1");
});

test("删除全部邮件：保留 AI 文件、双链与用户内容", () => {
	const content =
		twoEmails() + "\n## 我的备注\n\n- 下周再跟进\n";
	const result = removeEmailsFromContent(content, ["001", "002"]);
	assertEqual(result.removed, ["001", "002"], "两封都删掉");

	const parsed = parseCustomerAIFile(result.content);
	assertEqual(parsed.file.emails.length, 0, "没有邮件块");
	assertEqual(parsed.file.customerLink, "G", "客户双链保留");
	assertEqual(parsed.file.emailCount, 0, "email_count: 0");
	assertEqual(parsed.file.declaredEmailCount, 0, "frontmatter 声明 0 封");
	assertEqual(parsed.file.lastStatus, "", "last_status 为空");
	assert(result.content.includes('customer: "[[G]]"'), "frontmatter 双链仍在");
	assert(result.content.includes("## 邮件"), "邮件区段标题仍在");
	assert(result.content.includes("下周再跟进"), "用户 trailing 保留");
});

test("找不到的 ID 不改内容，返回 missing", () => {
	const content = twoEmails();
	const result = removeEmailsFromContent(content, ["999"]);
	assertEqual(result.removed, [], "没有删除");
	assertEqual(result.missing, ["999"], "报告 missing");
	assertEqual(result.content, content, "内容原样返回，调用方跳过写盘");
});

test("空白与重复 ID 先去重，再按文件顺序删除", () => {
	const content = twoEmails();
	const result = removeEmailsFromContent(content, [" 002 ", "002", ""]);
	assertEqual(result.removed, ["002"], "只删一次");
	assertEqual(result.missing, [], "没有缺失 ID");
	assertEqual(
		parseCustomerAIFile(result.content).file.emails.map((email) => email.id),
		["001"],
		"001 保留",
	);
});


test("取消未发送邮件：Generated / Accepted → Cancelled，保留已发送与已拒绝", () => {
	const accepted = setEmailStatus(record(), "Accepted");
	const sent = setEmailSent(setEmailStatus(record(), "Accepted"));
	const rejected = setEmailStatus(record(), "Rejected");
	const generated = record();
	let base = appendEmailsToContent(null, "Gallaway Safety & Supply", [
		accepted,
		sent,
		rejected,
		generated,
	]);
	base +=
		"\n## 发送提醒\n\n- [x] 联系人提醒 [[#邮件 001 · Kim Lucas 采购 · Accepted]]\n";
	const result = cancelUnsentEmailsInContent(base);
	assertEqual(result.cancelledEmails, 2, "只取消未发送的 Accepted / Generated");
	const emails = parseCustomerAIFile(result.content).file.emails;
	assertEqual(emails[0]!.status, "Cancelled", "Accepted → Cancelled");
	assertEqual(emails[1]!.status, "Accepted", "已发送保持原状态");
	assertEqual(emails[1]!.sent, true, "sent 不变");
	assertEqual(emails[2]!.status, "Rejected", "已拒绝不变");
	assertEqual(emails[3]!.status, "Cancelled", "Generated → Cancelled");
	assert(
		result.content.includes(
			"[[#邮件 001 · Kim Lucas 采购 · Cancelled]]",
		),
		"残留提醒里的同文件标题链接同步更新",
	);
	const again = cancelUnsentEmailsInContent(result.content);
	assertEqual(again.cancelledEmails, 0, "二次执行不再取消");
	assertEqual(again.content, result.content, "幂等");
});
