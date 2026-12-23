import {
	findWhatsAppPhoneInLine,
	whatsAppLinkInLines,
} from "../src/core/whatsapp-line";
import { assertEqual, suite, test } from "./harness";

suite("whatsapp line");

function lines(input: string | string[]): string[] {
	return Array.isArray(input) ? input : input.split("\n");
}

test("联系人区段带 #Contact/WA 标签的行", () => {
	const doc = lines("- +51991851749 #Contact/WA");
	assertEqual(whatsAppLinkInLines(doc, 0)?.href, "https://wa.me/51991851749", "号码在标签前");

	const leading = lines("- +1 (901) 428-4417 #Contact/WhatsApp");
	assertEqual(
		whatsAppLinkInLines(leading, 0)?.href,
		"https://wa.me/19014284417",
		"带括号与加号",
	);

	const nested = lines(["## Contact", "- John", "    - +56 9 6844 5751 #Contact/WA"]);
	assertEqual(whatsAppLinkInLines(nested, 2)?.href, "https://wa.me/56968445751", "嵌套联系人行");
});

test("新提醒格式：任务标题写 WhatsApp，号码在二级项", () => {
	const doc = lines([
		"## 发送提醒",
		"",
		"- [ ] WhatsApp 联系 Juan José Godoy Pacheco（销售） · [[prosinfer.pe]] (@2026-12-03 22:30)",
		"    - 邮件：[[#邮件 001 · Juan José Godoy Pacheco（销售） · Accepted]]",
		"    - 51 957 011 912",
		"<!-- eo-reminder-contact: 001 -->",
	]);
	const link = whatsAppLinkInLines(doc, 4);
	assertEqual(link?.href, "https://wa.me/51957011912", "号码行加链接");
	assertEqual(link?.end, "    - 51 957 011 912".length, "位置在号码末尾");
});

test("旧提醒格式：WhatsApp：号码 行", () => {
	const doc = lines([
		"- [ ] [[客户]] · 其它渠道联系 张三 (@2026-12-03 22:30)",
		"    - 邮件：[[#邮件 001 · 张三 · Accepted]]",
		"    - WhatsApp：51 957 011 912",
	]);
	assertEqual(whatsAppLinkInLines(doc, 2)?.href, "https://wa.me/51957011912", "旧标签行");
});

test("手动写的 WhatsApp 任务行也识别", () => {
	const doc = lines(["- [ ] 50487921620 WhatsApp (@2026-12-03 22:30)"]);
	assertEqual(whatsAppLinkInLines(doc, 0)?.href, "https://wa.me/50487921620", "手动行");
});

test("提醒时间里的数字不当作号码", () => {
	assertEqual(findWhatsAppPhoneInLine("(@2026-12-03 22:30)"), null, "纯时间");
	const doc = lines(["- [ ] WhatsApp 联系 张三 (@2026-12-03 22:30)"]);
	assertEqual(whatsAppLinkInLines(doc, 0), null, "时间不算号码");
});

test("非 WhatsApp 渠道、摘要、正文不误加", () => {
	const nonWhatsApp = lines([
		"## 发送提醒",
		"- [ ] Phone 联系 张三 · [[客户]] (@2026-12-03 22:30)",
		"    - 51 957 011 912",
	]);
	assertEqual(whatsAppLinkInLines(nonWhatsApp, 2), null, "Phone 任务不处理");

	const summary = lines([
		"- [ ] WhatsApp 联系 张三 · [[客户]] (@2026-12-03 22:30)",
		"    - 邮件：[[#邮件 001 · 张三 · Accepted]]",
		"    - 摘要：WhatsApp 号码 51 957 011 912 已核对",
	]);
	assertEqual(whatsAppLinkInLines(summary, 2), null, "摘要行不处理");

	const body = lines([
		"## 邮件",
		"Hi, my WhatsApp is 51 957 011 912. Call me.",
	]);
	assertEqual(whatsAppLinkInLines(body, 1), null, "正文段落不处理");

	const noNumber = lines(["- [ ] WhatsApp 联系 张三 · [[客户]] (@2026-12-03 22:30)"]);
	assertEqual(whatsAppLinkInLines(noNumber, 0), null, "没有号码");
});

test("提醒任务里的破冰文案作为 ?text= 参数带上", () => {
	const doc = lines([
		"## 发送提醒",
		"",
		"- [ ] WhatsApp 联系 Ron Downing · [[Airgas Store]] (@2026-12-03 22:30)",
		"    - 邮件：[[#邮件 001 · Ron Downing · Accepted]]",
		"    - +19185514828",
		"    - 文案：Hola Ron, le escribo de PPEMAX.",
		"<!-- eo-reminder-contact: 001 -->",
	]);
	const link = whatsAppLinkInLines(doc, 4);
	assertEqual(
		link?.href,
		`https://wa.me/19185514828?text=${encodeURIComponent("Hola Ron, le escribo de PPEMAX.")}`,
		"号码链接带文案",
	);
	assertEqual(
		link?.end,
		"    - +19185514828".length,
		"只在号码末尾插入链接",
	);
});

test("没有文案时链接不变；客户笔记联系人行与文案行都不带 ?text=", () => {
	const noGreeting = lines([
		"- [ ] WhatsApp 联系 Ron Dowling · [[Airgas Store]] (@2026-12-03 22:30)",
		"    - 51 957 011 912",
		"<!-- eo-reminder-contact: 001 -->",
	]);
	assertEqual(
		whatsAppLinkInLines(noGreeting, 1)?.href,
		"https://wa.me/51957011912",
		"没有文案就是普通链接",
	);

	const contactLine = lines([
		"- +51991851749 #Contact/WA",
		"    - 文案：51 957 011 912 这个号码也可用",
	]);
	assertEqual(
		whatsAppLinkInLines(contactLine, 0)?.href,
		"https://wa.me/51991851749",
		"客户笔记联系人行不带文案",
	);
	assertEqual(
		whatsAppLinkInLines(contactLine, 1),
		null,
		"文案行本身不插入链接",
	);
});

test("文案在另一个任务的块里不会被误用", () => {
	const doc = lines([
		"- [ ] WhatsApp 联系 A · [[客户]] (@2026-12-03 22:30)",
		"    - 文案：给 A 的文案",
		"<!-- eo-reminder-contact: 001 -->",
		"- [ ] WhatsApp 联系 B · [[客户]] (@2026-12-03 22:30)",
		"    - +19185514828",
		"<!-- eo-reminder-contact: 002 -->",
	]);
	assertEqual(
		whatsAppLinkInLines(doc, 4)?.href,
		"https://wa.me/19185514828",
		"B 的任务没有文案，不带 ?text=",
	);
	assertEqual(
		whatsAppLinkInLines(doc, 1),
		null,
		"文案行不识别为号码链接",
	);
});

test("失效邮箱所在行不给 WhatsApp 链接，电话行的状态不影响链接", () => {
	// 失效类状态只跟邮箱走：同一行有邮箱且被标失效时才拦。
	const invalid = lines(
		"- ron@airgas.com +51991851749 #联系状态/失效 #Contact/WA",
	);
	assertEqual(whatsAppLinkInLines(invalid, 0), null, "失效邮箱行不给链接");
	const legacy = lines(
		"- ron@airgas.com +51991851749 #邮箱状态/不存在 #Contact/WA",
	);
	assertEqual(whatsAppLinkInLines(legacy, 0), null, "旧标签同样拦");
	const ok = lines("- +51991851749 #联系状态/有效沟通 #Contact/WA");
	assertEqual(
		whatsAppLinkInLines(ok, 0)?.href,
		"https://wa.me/51991851749",
		"有效沟通仍生成链接",
	);
	const ignored = lines("- +51991851749 #联系状态/失效 #Contact/WA");
	assertEqual(
		whatsAppLinkInLines(ignored, 0)?.href,
		"https://wa.me/51991851749",
		"电话行上的失效标签被忽略（不算失效）",
	);
});
