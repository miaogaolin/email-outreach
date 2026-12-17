import { appendEmailToContent, createEmailRecord, setEmailStatus } from "../src/core/ai-file";
import {
	findChannelGreeting,
	parseChannelGreetings,
	setChannelGreetingsInContent,
	type ChannelGreetingRecord,
} from "../src/core/channel-greeting";
import { assert, assertEqual, suite, test } from "./harness";

suite("channel greeting file section");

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

function baseContent(): string {
	return appendEmailToContent(null, "Airgas Store", emailRecord());
}

function greeting(
	overrides: Partial<ChannelGreetingRecord> = {},
): ChannelGreetingRecord {
	return {
		contactId: "C1",
		contact: "Ron Downing(采购)",
		channel: "WhatsApp",
		content: "+19185514828",
		language: "en",
		text: "Hi Ron, just reaching out about insulating gloves.",
		updatedAt: "2026-11-17T12:00:00+08:00",
		...overrides,
	};
}

test("渠道破冰区段：写入 → 解析往返一致", () => {
	const records = [
		greeting(),
		greeting({
			contactId: "C2",
			contact: "Jane Doe",
			channel: "LinkedIn",
			content: "https://linkedin.com/in/jane",
			text: "Hello Jane, quick question about your PPE sourcing.",
		}),
	];
	const content = setChannelGreetingsInContent(baseContent(), records);
	assert(content.includes("## 渠道破冰"), "应写入区段标题");
	assertEqual(parseChannelGreetings(content), records, "往返一致");
});

test("重跑覆盖：同一联系人只保留新文案，不重复", () => {
	const first = setChannelGreetingsInContent(baseContent(), [greeting()]);
	const second = setChannelGreetingsInContent(first, [
		greeting({ text: "新的破冰文案" }),
	]);
	const parsed = parseChannelGreetings(second);
	assertEqual(parsed.length, 1, "不重复");
	assertEqual(parsed[0]?.text, "新的破冰文案", "已替换");
});

test("失效清理：记录为空时删掉整个区段；保留发送提醒与用户内容", () => {
	const withReminder =
		baseContent() +
		"\n## 发送提醒\n\n- [ ] 发送邮件给 Ron · [[Airgas Store]] (@2026-11-17 22:30)\n<!-- eo-reminder: 001 -->\n";
	const withGreeting = setChannelGreetingsInContent(withReminder, [greeting()]);
	const cleaned = setChannelGreetingsInContent(withGreeting, []);
	assert(!cleaned.includes("## 渠道破冰"), "区段被移除");
	assert(cleaned.includes("## 发送提醒"), "发送提醒保留");
	assert(cleaned.includes("eo-reminder: 001"), "提醒标记保留");
	assertEqual(parseChannelGreetings(cleaned).length, 0, "没有破冰记录");

	const untouched = setChannelGreetingsInContent(baseContent(), []);
	assertEqual(
		untouched,
		baseContent(),
		"没有区段也没有记录时原样返回",
	);
});

test("按联系人 id + 渠道名查找（渠道名忽略大小写与分隔符）", () => {
	const records = [
		greeting(),
		greeting({ contactId: "C2", channel: "LinkedIn", text: "LinkedIn text" }),
	];
	assertEqual(
		findChannelGreeting(records, "C1", "whatsapp")?.text,
		greeting().text,
		"WhatsApp 小写也能匹配",
	);
	assertEqual(
		findChannelGreeting(records, "C2", "LinkedIn")?.text,
		"LinkedIn text",
		"LinkedIn 匹配",
	);
	assertEqual(
		findChannelGreeting(records, "C1", "LinkedIn"),
		null,
		"渠道不一致不匹配",
	);
	assertEqual(
		findChannelGreeting(records, "C9", "WhatsApp"),
		null,
		"联系人不存在",
	);
});

test("破冰区段不破坏邮件块与 frontmatter", () => {
	const content = setChannelGreetingsInContent(baseContent(), [greeting()]);
	const removed = setChannelGreetingsInContent(content, []);
	assert(removed.includes("email_count: 1"), "frontmatter 保留");
	assert(removed.includes("### 邮件 001"), "邮件块保留");
	assert(removed.includes("#### Subject"), "邮件正文区段保留");
	assert(removed.includes("A qualified second source"), "邮件内容保留");
});
