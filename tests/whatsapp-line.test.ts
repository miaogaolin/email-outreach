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
