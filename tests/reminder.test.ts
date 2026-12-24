import {
	appendEmailToContent,
	createEmailRecord,
	emailHeadingText,
	parseCustomerAIFile,
	removeEmailsFromContent,
	setEmailSent,
	setEmailStatus,
	updateEmailInContent,
} from "../src/core/ai-file";
import {
	buildEmailReminders,
	cleanupOrphanReminderMarkersInContent,
	isLegacyReminderBlock,
	listEmailReminderTasks,
	markEmailReminderSentInContent,
	reconcileSentEmailRemindersInContent,
	removeEmailReminderFromContent,
	removePendingRemindersInContent,
	reminderMarker,
	reminderSentMarker,
	stripInsertedWhatsAppLinksInContent,
	uncheckEmailReminderInContent,
	upsertEmailRemindersInContent,
	type EmailReminderInput,
} from "../src/core/reminder";
import { suite, test, assert, assertEqual } from "./harness";

function emailRecord() {
	return setEmailStatus(
		createEmailRecord({
			contactRaw: "Ron Downing(采购)",
			email: "ron.downing@airgas.com",
			language: "en",
			languageLabel: "英语",
			summaryZh: "向 Ron 推荐绝缘手套第二供应源。",
			subject: "A qualified second source",
			body: "Hi Ron,\n\nWe make insulating gloves.\n\nBest,\nZoe",
			suggestedTime: "2026-11-17 09:30",
			timezone: "America/New_York",
			timeReason: "客户当地时间工作日 09:30",
		}),
		"Accepted",
	);
}

function input(overrides: Partial<EmailReminderInput> = {}): EmailReminderInput {
	const record = emailRecord();
	return {
		customerName: "Airgas Store",
		customerLink: "Airgas Store",
		emailId: "001",
		emailHeading: emailHeadingText(record),
		contact: "Ron Downing(采购)",
		email: "ron.downing@airgas.com",
		summaryZh: "向 Ron 推荐绝缘手套第二供应源。",
		suggestedTime: "2026-11-17 09:30",
		timezone: "America/New_York",
		channels: [
			{ tag: "#Contact/WA", content: "+19185514828" },
			{ tag: "#Contact/LinkedIn", content: "https://linkedin.com/in/ron" },
		],
		...overrides,
	};
}

function emailContent(): string {
	return appendEmailToContent(null, "Airgas Store", emailRecord());
}

function withReminders(content = emailContent()): string {
	return upsertEmailRemindersInContent(content, buildEmailReminders(input()));
}

suite("email reminder");

test("主任务：双链在时间前、邮箱不带标签、同文件标题链接", () => {
	const set = buildEmailReminders(input());
	assert(set.email !== null, "应生成主任务");
	const email = set.email!;
	assertEqual(email.time, "2026-11-17 22:30", "纽约 09:30 → 北京 22:30");
	assertEqual(
		email.block,
		[
			"- [ ] 发送邮件给 Ron Downing(采购) · [[Airgas Store]] (@2026-11-17 22:30)",
			"    - 邮件：[[#邮件 001 · Ron Downing(采购) · Accepted]]",
			"    - ron.downing@airgas.com",
			"    - 摘要：向 Ron 推荐绝缘手套第二供应源。",
			"    - 客户当地时间：2026-11-17 09:30 · America/New_York",
			"<!-- eo-reminder: 001 -->",
		].join("\n"),
		"主任务格式",
	);
	assert(!email.block.includes("发送开发邮件"), "标题已精简");
	assert(!email.block.includes("A qualified second source"), "不再带主题");
	assert(!email.block.includes("#Contact"), "主任务不带渠道标签");
	assert(!email.block.includes("邮箱："), "邮箱行去掉标签");
	assert(email.block.includes(reminderMarker("001")), "隐藏标记");
});

test("按渠道各生成一条任务并显示渠道名称", () => {
	const set = buildEmailReminders(input());
	assertEqual(set.contacts.length, 2, "WhatsApp + LinkedIn 各一条");
	assertEqual(
		set.contacts[0]!.block,
		[
			"- [ ] WhatsApp 联系 Ron Downing(采购) · [[Airgas Store]] (@2026-11-17 22:30)",
			"    - 邮件：[[#邮件 001 · Ron Downing(采购) · Accepted]]",
			"    - +19185514828",
			"<!-- eo-reminder-contact: 001 -->",
		].join("\n"),
		"WhatsApp 任务：二级项只有号码",
	);
	assertEqual(
		set.contacts[1]!.block,
		[
			"- [ ] LinkedIn 联系 Ron Downing(采购) · [[Airgas Store]] (@2026-11-17 22:30)",
			"    - 邮件：[[#邮件 001 · Ron Downing(采购) · Accepted]]",
			"    - https://linkedin.com/in/ron",
			"<!-- eo-reminder-contact: 001 -->",
		].join("\n"),
		"LinkedIn 任务",
	);
	for (const reminder of set.contacts) {
		assert(!reminder.block.includes("#Contact/"), "不显示原始标签");
		assert(!reminder.block.includes("其它渠道"), "不再写“其它渠道”");
	}
});

test("没有渠道时不生成渠道任务", () => {
	const set = buildEmailReminders(input({ channels: [] }));
	assert(set.email !== null, "主任务仍在");
	assertEqual(set.contacts.length, 0, "没有渠道任务");
});

test("联系人有多个邮箱时，备用邮箱写进主任务备注", () => {
	const set = buildEmailReminders(
		input({ alternateEmails: ["ron@airgas.com", "ron.backup@airgas.com"] }),
	);
	assert(set.email !== null, "主任务仍在");
	assert(
		set.email!.block.includes(
			"    - 备用邮箱：ron@airgas.com、ron.backup@airgas.com",
		),
		"备用邮箱子项只写地址列表",
	);
	assert(
		set.email!.block.includes("    - ron.downing@airgas.com"),
		"主邮箱仍在",
	);
});

test("没有备用邮箱时不写备用邮箱子项", () => {
	const set = buildEmailReminders(input({ alternateEmails: [] }));
	assert(set.email !== null, "主任务仍在");
	assert(!set.email!.block.includes("备用邮箱"), "不写备用邮箱子项");
});

test("渠道内容为空时只保留邮件子项", () => {
	const set = buildEmailReminders(
		input({ channels: [{ tag: "#Contact/WA", content: "   " }] }),
	);
	assertEqual(
		set.contacts[0]!.block,
		[
			"- [ ] WhatsApp 联系 Ron Downing(采购) · [[Airgas Store]] (@2026-11-17 22:30)",
			"    - 邮件：[[#邮件 001 · Ron Downing(采购) · Accepted]]",
			"<!-- eo-reminder-contact: 001 -->",
		].join("\n"),
		"空内容不写空子项",
	);
});

test("清理上一版写进正文的 WhatsApp 链接后缀", () => {
	const content = [
		emailContent().trimEnd(),
		"",
		"## 发送提醒",
		"",
		"- [ ] [[Airgas Store]] · 其它渠道联系 Ron Downing(采购) (@2026-11-17 22:30)",
		"    - 邮件：邮件 001",
		"    - WhatsApp：+19185514828 · [打开聊天](https://wa.me/19185514828)",
		"    - LinkedIn：https://linkedin.com/in/ron",
		"<!-- eo-reminder-contact: 001 -->",
		"",
	].join("\n");

	const stripped = stripInsertedWhatsAppLinksInContent(content);
	assert(
		stripped.includes("    - WhatsApp：+19185514828\n"),
		"去掉链接后缀，保留号码",
	);
	assert(!stripped.includes("[打开聊天]"), "正文不再包含链接");
	assert(
		stripped.includes("    - LinkedIn：https://linkedin.com/in/ron"),
		"其它渠道行不变",
	);
	assertEqual(
		stripInsertedWhatsAppLinksInContent(stripped),
		stripped,
		"重复执行幂等",
	);
	assertEqual(
		stripInsertedWhatsAppLinksInContent(emailContent()),
		emailContent(),
		"没有提醒区段时原样返回",
	);
});

test("没有有效发送时间时不生成提醒", () => {
	assertEqual(
		buildEmailReminders(input({ suggestedTime: null })).email,
		null,
		"没有时间",
	);
	assertEqual(
		buildEmailReminders(input({ suggestedTime: "不是时间" })).email,
		null,
		"非法时间",
	);
	assertEqual(
		buildEmailReminders(input({ suggestedTime: null })).contacts.length,
		0,
		"没有渠道任务",
	);
});

test("同文件标题锚点与真实邮件标题一致", () => {
	const record = emailRecord();
	const content = appendEmailToContent(null, "Airgas Store", record);
	assert(
		content.includes(`### ${emailHeadingText(record)}`),
		"标题与 emailHeadingText 一致",
	);
});

test("upsert 到 AI 文件末尾并保持邮件内容可解析", () => {
	const content = withReminders();
	assert(content.includes("## 发送提醒"), "创建提醒区段");
	assert(content.includes("发送邮件给 Ron Downing(采购)"), "任务标题");
	assert(content.includes("[[#邮件 001 · Ron Downing(采购) · Accepted]]"), "同文件标题链接");

	const parsed = parseCustomerAIFile(content);
	assertEqual(parsed.file.emails.length, 1, "邮件块仍在");
	assertEqual(
		parsed.file.emails[0]!.subject,
		"A qualified second source",
		"邮件内容不变",
	);
	assert(parsed.file.trailing.includes("## 发送提醒"), "提醒属于 trailing");

	const tasks = listEmailReminderTasks(content);
	assertEqual(tasks.length, 3, "主任务 + 两条渠道任务");
	assertEqual(
		tasks.map((task) => task.kind),
		["email", "contact", "contact"],
		"任务类型",
	);
	assert(tasks.every((task) => !task.checked && !task.done), "默认未勾选未处理");
});

test("同一封邮件重复验收时整组替换而不是追加", () => {
	const first = withReminders();
	const second = upsertEmailRemindersInContent(
		first,
		buildEmailReminders(
			input({
				suggestedTime: "2026-11-18 09:30",
			}),
		),
	);
	assertEqual(
		second.match(/^- \[ \] /gm)?.length ?? 0,
		3,
		"仍然三条任务",
	);
	assert(second.includes("(@2026-11-18 22:30)"), "使用新的北京时间");
	assert(!second.includes("(@2026-11-17 22:30)"), "旧时间已替换");
	assertEqual(listEmailReminderTasks(second).length, 3, "任务数不变");
});

test("不同邮件生成两组独立任务", () => {
	const first = buildEmailReminders(input());
	const second = buildEmailReminders(input({ emailId: "002" }));
	let content = emailContent();
	content = upsertEmailRemindersInContent(content, first);
	content = upsertEmailRemindersInContent(content, second);
	assertEqual(listEmailReminderTasks(content).length, 6, "两主任务 + 四条渠道任务");
	assert(content.includes("<!-- eo-reminder: 001 -->"), "保留 001");
	assert(content.includes("<!-- eo-reminder-contact: 001 -->"), "保留 001 渠道");
	assert(content.includes("<!-- eo-reminder: 002 -->"), "追加 002");
	assert(content.includes("<!-- eo-reminder-contact: 002 -->"), "追加 002 渠道");
});

test("删除提醒时同时删主任务、渠道任务和 sent 标记", () => {
	let content = emailContent() + "\n## 我的备注\n\n- 下周再跟进\n";
	content = upsertEmailRemindersInContent(content, buildEmailReminders(input()));
	content = upsertEmailRemindersInContent(
		content,
		buildEmailReminders(input({ emailId: "002" })),
	);
	content = markEmailReminderSentInContent(content, "001");
	assert(content.includes(reminderSentMarker("001")), "001 sent 标记");

	const afterRemove = removeEmailReminderFromContent(content, "001");
	assert(!afterRemove.includes("<!-- eo-reminder: 001 -->"), "001 主任务已删除");
	assert(
		!afterRemove.includes("<!-- eo-reminder-contact: 001 -->"),
		"001 渠道任务已删除",
	);
	assert(!afterRemove.includes(reminderSentMarker("001")), "001 sent 标记已删除");
	assert(afterRemove.includes("<!-- eo-reminder: 002 -->"), "002 保留");
	assert(afterRemove.includes("下周再跟进"), "用户内容保留");

	const empty = removeEmailReminderFromContent(
		removeEmailReminderFromContent(afterRemove, "002"),
		"001",
	);
	assert(!empty.includes("## 发送提醒"), "删空后移除区段标题");
	assert(empty.includes("A qualified second source"), "邮件内容仍在");
});

test("sent 标记让任务保持勾选并可被取消恢复", () => {
	let content = withReminders();
	content = markEmailReminderSentInContent(content, "001");
	assert(content.includes("- [x] 发送邮件给"), "主任务勾选");
	assert(content.includes(reminderSentMarker("001")), "sent 标记");
	const emailTask = listEmailReminderTasks(content).find(
		(task) => task.kind === "email" && task.emailId === "001",
	);
	assertEqual(emailTask?.done, true, "任务标记为已处理");

	const again = markEmailReminderSentInContent(content, "001");
	assertEqual(again, content, "重复标记幂等");

	const unchecked = uncheckEmailReminderInContent(content, "001");
	assert(unchecked.includes("- [ ] 发送邮件给"), "恢复未勾选");
	assert(!unchecked.includes(reminderSentMarker("001")), "sent 标记移除");
	assert(
		listEmailReminderTasks(unchecked).every((task) => !task.done),
		"不再标记为已处理",
	);
});

test("已有 sent 标记但复选框被勾掉时，重新标记会补勾且保留推迟时间", () => {
	let content = withReminders();
	content = markEmailReminderSentInContent(content, "001");
	// 模拟 Reminder 插件「稍后提醒」：去掉勾、改时间，隐藏标记不动。
	const snoozed = content
		.replace("- [x] 发送邮件给", "- [ ] 发送邮件给")
		.replace("(@2026-11-17 22:30)", "(@2026-11-18 10:21)");
	assert(snoozed.includes(reminderSentMarker("001")), "模拟仍保留 sent 标记");

	const fixed = markEmailReminderSentInContent(snoozed, "001");
	assert(fixed.includes("- [x] 发送邮件给"), "已发送邮件补勾");
	assert(fixed.includes("(@2026-11-18 10:21)"), "用户推迟的时间保留");
	assertEqual(
		fixed.match(/<!-- eo-reminder-sent: 001 -->/g)?.length ?? 0,
		1,
		"sent 标记不重复",
	);
	assertEqual(markEmailReminderSentInContent(fixed, "001"), fixed, "幂等");
});

test("reconcile 只修正已发送邮件的提醒", () => {
	let content = withReminders();
	assertEqual(
		reconcileSentEmailRemindersInContent(content),
		content,
		"未发送的邮件不动",
	);

	const record = parseCustomerAIFile(content).file.emails[0]!;
	const sent = updateEmailInContent(
		content,
		setEmailSent(record, new Date("2026-11-17T14:30:00Z")),
	);
	const snoozed = sent.replace("(@2026-11-17 22:30)", "(@2026-11-18 10:21)");
	const fixed = reconcileSentEmailRemindersInContent(snoozed);
	assert(fixed.includes("- [x] 发送邮件给"), "已发送邮件补勾");
	assert(fixed.includes(reminderSentMarker("001")), "补 sent 标记");
	assert(fixed.includes("(@2026-11-18 10:21)"), "推迟时间保留");
	assert(fixed.includes("- [ ] WhatsApp 联系"), "渠道任务不受影响");
	assertEqual(reconcileSentEmailRemindersInContent(fixed), fixed, "幂等");
});

test("提醒任务行前有 1–3 个空格时仍按顶级任务解析", () => {
	const content = withReminders().replace(
		"- [ ] 发送邮件给 Ron Downing(采购)",
		"  - [ ] 发送邮件给 Ron Downing(采购)",
	);
	const tasks = listEmailReminderTasks(content);
	assertEqual(tasks.length, 3, "主任务与两条渠道任务都能识别");
	const main = tasks.find((task) => task.kind === "email" && task.emailId === "001");
	assert(main !== undefined, "缩进的主任务能解析");
	assertEqual(main?.checked, false, "未勾选");

	const marked = markEmailReminderSentInContent(content, "001");
	assert(
		marked.includes("  - [x] 发送邮件给 Ron Downing(采购)"),
		"补勾时保留原有前导空格",
	);
	assert(marked.includes(reminderSentMarker("001")), "写入 sent 标记");
	assertEqual(markEmailReminderSentInContent(marked, "001"), marked, "幂等");
});

test("已发送主提醒丢了隐藏标记、行首多一个空格时仍补勾并补回标记", () => {
	const record = parseCustomerAIFile(withReminders()).file.emails[0]!;
	const sent = updateEmailInContent(
		withReminders(),
		setEmailSent(record, new Date("2026-11-17T14:30:00Z")),
	);
	// 复现 2026-12-24 Balmoral：标记被删、任务行首多了一个空格。
	const broken = sent
		.replace("<!-- eo-reminder: 001 -->\n", "")
		.replace(
			"- [ ] 发送邮件给 Ron Downing(采购)",
			" - [ ] 发送邮件给 Ron Downing(采购)",
		);
	assert(broken.includes("<!-- eo-reminder: 001 -->") === false, "标记确实丢失");
	assert(
		!listEmailReminderTasks(broken).some(
			(task) => task.kind === "email" && task.emailId === "001",
		),
		"复现：坏掉的主任务不在解析结果里",
	);
	const fixed = reconcileSentEmailRemindersInContent(broken);
	assert(
		fixed.includes(" - [x] 发送邮件给 Ron Downing(采购)"),
		"已发送邮件的主任务补勾",
	);
	assert(fixed.includes(reminderMarker("001")), "补回邮件标记");
	assert(fixed.includes(reminderSentMarker("001")), "补 sent 标记");
	const task = listEmailReminderTasks(fixed).find(
		(item) => item.kind === "email" && item.emailId === "001",
	);
	assert(task?.checked === true, "解析为已勾选");
	assert(task?.done === true, "解析为已处理");
	assert(fixed.includes("- [ ] WhatsApp 联系"), "渠道任务不误勾");
	assert(fixed.includes("<!-- eo-reminder-contact: 001 -->"), "渠道标记保留");
	assertEqual(reconcileSentEmailRemindersInContent(fixed), fixed, "幂等");
});

test("已发送主任务只丢了隐藏标记也能按同文件邮件标题链接认回", () => {
	const record = parseCustomerAIFile(withReminders()).file.emails[0]!;
	const sent = updateEmailInContent(
		withReminders(),
		setEmailSent(record, new Date("2026-11-17T14:30:00Z")),
	);
	const broken = sent.replace("<!-- eo-reminder: 001 -->\n", "");
	const fixed = reconcileSentEmailRemindersInContent(broken);
	const task = listEmailReminderTasks(fixed).find(
		(item) => item.kind === "email" && item.emailId === "001",
	);
	assert(task?.checked === true, "按标题链接认回后补勾");
	assert(task?.done === true, "带 sent 标记");
	assert(fixed.includes("- [ ] WhatsApp 联系"), "渠道任务不误勾");
	assertEqual(reconcileSentEmailRemindersInContent(fixed), fixed, "幂等");
});

test("取消勾选只影响目标任务，其他提醒保留", () => {
	let content = withReminders();
	content = upsertEmailRemindersInContent(
		content,
		buildEmailReminders(input({ emailId: "002" })),
	);
	content = markEmailReminderSentInContent(content, "001");
	const unchecked = uncheckEmailReminderInContent(content, "001");
	assert(
		unchecked.includes("- [ ] 发送邮件给 Ron Downing(采购)"),
		"001 恢复未勾选",
	);
	assert(unchecked.includes("<!-- eo-reminder: 002 -->"), "002 保留");
});

test("upsert 保留已确认的 sent 状态", () => {
	let content = withReminders();
	content = markEmailReminderSentInContent(content, "001");
	const again = upsertEmailRemindersInContent(
		content,
		buildEmailReminders(input()),
	);
	assert(again.includes("- [x] 发送邮件给"), "仍保持勾选");
	assert(again.includes(reminderSentMarker("001")), "sent 标记保留");
});

test("保存邮件更新时保留提醒区段", () => {
	const content = withReminders();
	const parsed = parseCustomerAIFile(content);
	const saved = updateEmailInContent(content, {
		...parsed.file.emails[0]!,
		subject: "Saved subject",
	});
	assert(saved.includes("## 发送提醒"), "提醒仍在");
	const again = parseCustomerAIFile(saved);
	assertEqual(again.file.emails[0]!.subject, "Saved subject", "邮件已更新");
	assert(again.file.trailing.includes("eo-reminder: 001"), "标记仍在 trailing");
});

test("删除邮件后清理同一 ID 的发送提醒", () => {
	let content = withReminders();
	assert(content.includes("eo-reminder: 001"), "提醒已写入");

	const removed = removeEmailsFromContent(content, ["001"]);
	assertEqual(removed.removed, ["001"], "邮件已删除");
	assertEqual(
		parseCustomerAIFile(removed.content).file.emails.length,
		0,
		"没有邮件块",
	);

	const cleaned = removeEmailReminderFromContent(removed.content, "001");
	assert(!cleaned.includes("eo-reminder: 001"), "提醒标记删除");
	assert(!cleaned.includes("## 发送提醒"), "删空后移除提醒区段标题");
	assert(
		cleaned.includes('customer: "[[Airgas Store]]"'),
		"AI 文件与客户双链保留",
	);
	assertEqual(
		parseCustomerAIFile(cleaned).file.emails.length,
		0,
		"清理提醒后仍可解析",
	);
});

test("用户 trailing 位于提醒区段之前时不会被重排丢内容", () => {
	const content = emailContent() + "\n## 我的备注\n\n- 下周再跟进\n";
	const withReminder = upsertEmailRemindersInContent(
		content,
		buildEmailReminders(input()),
	);
	assert(withReminder.includes("下周再跟进"), "用户备注保留");
	assert(
		withReminder.indexOf("## 我的备注") <
			withReminder.indexOf("## 发送提醒"),
		"用户内容在前，提醒在后",
	);
});

test("没有对应标记时删除是空操作", () => {
	const content = emailContent();
	assertEqual(
		removeEmailReminderFromContent(content, "999"),
		content,
		"原样返回",
	);
});

test("旧格式识别", () => {
	const legacyTitle = [
		"- [ ] Airgas Store · 发送开发邮件给 Ron Downing(采购)：Subject (@2026-11-17 22:30)",
		"    - 邮件：[[4. AI Output/客户/Airgas Store - AI开发信息]] · 邮件 001",
		"    - 邮箱：ron.downing@airgas.com",
		"<!-- eo-reminder: 001 -->",
	].join("\n");
	assert(isLegacyReminderBlock(legacyTitle), "旧标题 + 文件链接");

	const legacyLink = [
		"- [ ] Airgas Store · 发送邮件给 Ron Downing(采购) (@2026-11-17 22:30)",
		"    - 邮件：[[4. AI Output/客户/Airgas Store - AI开发信息]] · 邮件 001",
		"<!-- eo-reminder: 001 -->",
	].join("\n");
	assert(isLegacyReminderBlock(legacyLink), "旧文件链接");

	const legacyChannel = [
		"- [ ] Airgas Store · 发送邮件给 Ron Downing(采购) (@2026-11-17 22:30)",
		"    - 邮件：[[#邮件 001 · Ron Downing(采购) · Accepted]]",
		"    - #Contact/WA：+19185514828",
		"<!-- eo-reminder: 001 -->",
	].join("\n");
	assert(isLegacyReminderBlock(legacyChannel), "主任务下挂渠道");

	const current = withReminders();
	const currentBlock = listEmailReminderTasks(current).find(
		(task) => task.kind === "email",
	)!.block;
	assert(!isLegacyReminderBlock(currentBlock), "新格式不误判");
	assert(
		!isLegacyReminderBlock(
			[
				"- [ ] Airgas Store · 发送邮件给 Ron (采购) (@2026-11-17 22:30)",
				"    - 邮件：邮件 001",
				"<!-- eo-reminder: 001 -->",
			].join("\n"),
		),
		"纯文本降级不误判",
	);
});

test("清理没有对应任务的孤立标记", () => {
	const orphan = `${emailContent()}\n## 发送提醒\n\n \n<!-- eo-reminder: 001 -->\n\n<!-- eo-reminder-sent: 001 -->\n\n<!-- eo-reminder-contact: 002 -->\n`;
	const cleaned = cleanupOrphanReminderMarkersInContent(orphan);
	assert(!cleaned.includes("eo-reminder: 001"), "孤立主标记已清理");
	assert(!cleaned.includes("eo-reminder-sent: 001"), "孤立 sent 标记已清理");
	assert(!cleaned.includes("eo-reminder-contact: 002"), "孤立渠道标记已清理");
	assert(!cleaned.includes("## 发送提醒"), "空区段标题已移除");
	assert(cleaned.includes("A qualified second source"), "邮件内容保留");

	const valid = withReminders();
	assertEqual(cleanupOrphanReminderMarkersInContent(valid), valid, "有效任务不变");
});

test("附件在提醒任务里列出文件名（没有附件时不加该行）", () => {
	const withFiles = buildEmailReminders({
		...input(),
		attachments: ["附件/PPEMAX-绝缘手套目录.pdf", "附件/工厂照片.jpg"],
	});
	assert(withFiles.email !== null, "有主任务");
	const block = withFiles.email?.block ?? "";
	assert(
		block.includes("- 附件：PPEMAX-绝缘手套目录.pdf、工厂照片.jpg"),
		`提醒里要有附件行（实际：${block}）`,
	);

	const withoutFiles = buildEmailReminders(input());
	assert(
		!(withoutFiles.email?.block ?? "").includes("- 附件："),
		"没有附件时不加该行",
	);
});

test("删除/重新写入时不会留下孤立标记", () => {
	const orphan = `${emailContent()}\n## 发送提醒\n\n<!-- eo-reminder: 001 -->\n`;
	const removed = removeEmailReminderFromContent(orphan, "001");
	assert(!removed.includes("eo-reminder: 001"), "删除清理孤立标记");
	assert(!removed.includes("## 发送提醒"), "清理空区段");

	const rewritten = upsertEmailRemindersInContent(
		orphan,
		buildEmailReminders(input()),
	);
	const tasks = listEmailReminderTasks(rewritten);
	assertEqual(tasks.length, 3, "重建主任务与两条渠道任务");
	assertEqual(
		rewritten.match(/<!-- eo-reminder: 001 -->/g)?.length ?? 0,
		1,
		"主标记不重复",
	);
});

test("渠道破冰文案：写到对应渠道任务的「文案」子项，不影响其他渠道", () => {
	const set = buildEmailReminders({
		...input(),
		channelGreetings: [
			{ channel: "WhatsApp", text: "Hola Ron, le escribo de PPEMAX." },
		],
	});
	assertEqual(set.contacts.length, 2, "两条渠道任务");
	const wa = set.contacts[0]!;
	const linkedin = set.contacts[1]!;
	assert(
		wa.block.includes("    - +19185514828"),
		"号码子项仍在",
	);
	assert(
		wa.block.includes("    - 文案：Hola Ron, le escribo de PPEMAX."),
		`渠道任务要有文案子项（实际：${wa.block}）`,
	);
	assert(
		!linkedin.block.includes("- 文案："),
		"没匹配到的渠道不加文案",
	);
	assert(
		wa.block.indexOf("文案：") < wa.block.indexOf("eo-reminder-contact"),
		"文案在 marker 之前",
	);

	const plain = buildEmailReminders(input());
	assertEqual(
		plain.contacts[0]!.block,
		buildEmailReminders({ ...input(), channelGreetings: [] }).contacts[0]!.block,
		"没有文案时与现状一致",
	);
});

test("带文案的渠道任务重复验收时整块替换，不重复文案", () => {
	const first = upsertEmailRemindersInContent(
		emailContent(),
		buildEmailReminders({
			...input(),
			channelGreetings: [{ channel: "wa", text: "旧文案" }],
		}),
	);
	const second = upsertEmailRemindersInContent(
		first,
		buildEmailReminders({
			...input(),
			channelGreetings: [{ channel: "WhatsApp", text: "新文案" }],
		}),
	);
	assertEqual(
		second.match(/文案：/g)?.length ?? 0,
		1,
		"只保留一条文案",
	);
	assert(second.includes("新文案"), "换成新文案");
	assert(!second.includes("旧文案"), "旧文案被替换");
	assertEqual(listEmailReminderTasks(second).length, 3, "任务数量不变");
});

test("失效渠道不生成联系提醒任务", () => {
	const set = buildEmailReminders(
		input({
			channels: [
				{ tag: "#Contact/WA", content: "+19185514828", status: "失效" },
				{ tag: "#Contact/LinkedIn", content: "https://linkedin.com/in/ron" },
			],
		}),
	);
	assertEqual(set.contacts.length, 1, "只剩一条渠道任务");
	assert(
		set.contacts[0]!.block.includes("LinkedIn 联系"),
		`应保留 LinkedIn：${set.contacts[0]!.block}`,
	);
	const none = buildEmailReminders(
		input({
			channels: [
				{ tag: "#Contact/WA", content: "+19185514828", status: "不存在" },
			],
		}),
	);
	assertEqual(none.contacts.length, 0, "全部失效就不生成渠道任务");
});

test("removePendingRemindersInContent：删掉未完成的任务，保留已勾选与已发送", () => {
	const content = withReminders();
	const sections = content.split("## 发送提醒");
	assertEqual(sections.length, 2, "有发送提醒区段");
	// 主任务勾上并写 sent 标记（模拟已发送），渠道任务保持未完成。
	const sent = markEmailReminderSentInContent(content, "001");
	const parsed = parseCustomerAIFile(sent);
	const pending = removePendingRemindersInContent(sent);
	assert(pending.removed >= 1, `应删掉未完成的任务：${pending.removed}`);
	assert(
		!pending.content.includes("WhatsApp 联系"),
		`未完成的渠道任务应被删掉：${pending.content}`,
	);
	assert(
		pending.content.includes("发送邮件给 Ron Downing(采购)"),
		"已勾选的主任务保留",
	);
	assert(
		pending.content.includes(reminderSentMarker("001")),
		"sent 标记保留",
	);
	assertEqual(
		parseCustomerAIFile(pending.content).file.emails.length,
		parsed.file.emails.length,
		"邮件块不受影响",
	);
	const again = removePendingRemindersInContent(pending.content);
	assertEqual(again.removed, 0, "二次运行不再删");
	assertEqual(again.content, pending.content, "内容稳定");
});

test("removePendingRemindersInContent：全部删空后连区段标题一起移除", () => {
	const content = withReminders();
	const cleaned = removePendingRemindersInContent(content);
	assertEqual(cleaned.removed, 3, "主任务 + 两条渠道任务都删掉");
	assert(
		!cleaned.content.includes("## 发送提醒"),
		`区段应被移除：${cleaned.content}`,
	);
	assert(
		!cleaned.content.includes("eo-reminder"),
		"隐藏标记不残留",
	);
	assertEqual(
		parseCustomerAIFile(cleaned.content).file.emails.length,
		1,
		"邮件块仍在",
	);
	assertEqual(
		removePendingRemindersInContent("## Contact\n- a@b.com\n").removed,
		0,
		"没有提醒区段时不动",
	);
});
