import { validateGreetingResult } from "../src/core/schema";
import { assert, assertEqual, suite, test } from "./harness";

suite("schema：渠道破冰文案");

function ctx(overrides: Partial<Parameters<typeof validateGreetingResult>[1]> = {}) {
	return {
		contactIds: new Set(["C1", "C2"]),
		channelLabel: "WhatsApp",
		language: "es",
		...overrides,
	};
}

test("合法返回通过", () => {
	const result = validateGreetingResult(
		{
			greetings: [
				{
					contact_id: "C1",
					channel: "WhatsApp",
					language: "es",
					text: "Hola Mirian, le escribo de PPEMAX sobre guantes aislantes.",
				},
			],
		},
		ctx(),
	);
	assert(result.ok, "应通过");
	assertEqual(result.errors.length, 0, "无错误");
	assertEqual(result.greetings.length, 1, "一条文案");
	assertEqual(result.greetings[0]?.text.startsWith("Hola Mirian"), true, "文本保留");
});

test("非法 contact_id / 渠道不符被跳过并告警", () => {
	const result = validateGreetingResult(
		{
			greetings: [
				{ contact_id: "C9", channel: "WhatsApp", language: "es", text: "Hola" },
				{ contact_id: "C1", channel: "LinkedIn", language: "es", text: "Hola" },
				{ contact_id: "C2", channel: "whatsapp", language: "es", text: "Buenos dias" },
			],
		},
		ctx(),
	);
	assert(result.ok, "有一条合法就通过");
	assertEqual(result.greetings.length, 1, "只保留合法的那条");
	assertEqual(result.greetings[0]?.contactId, "C2", "渠道名忽略大小写");
	assert(result.warnings.some((w) => w.includes("不在本次联系人列表")), "非法 id 告警");
	assert(result.warnings.some((w) => w.includes("与本次渠道")), "渠道不符告警");
});

test("多行合并成一行、超长截断并告警", () => {
	const longText = "a".repeat(500);
	const result = validateGreetingResult(
		{
			greetings: [
				{
					contact_id: "C1",
					channel: "WhatsApp",
					language: "es",
					text: "Hola Mirian,\nle escribo de PPEMAX.",
				},
				{
					contact_id: "C2",
					channel: "WhatsApp",
					language: "es",
					text: longText,
				},
			],
		},
		ctx(),
	);
	assert(result.ok, "应通过");
	const first = result.greetings.find((item) => item.contactId === "C1");
	assertEqual(first?.text.includes("\n"), false, "没有换行");
	assert(
		result.warnings.some((w) => w.includes("包含换行")),
		"换行告警",
	);
	const second = result.greetings.find((item) => item.contactId === "C2");
	assertEqual(second?.text.length, 400, "超长截断到 400");
	assert(result.warnings.some((w) => w.includes("超过")), "截断告警");
});

test("语言不符、空文案、重复联系人都被跳过", () => {
	const result = validateGreetingResult(
		{
			greetings: [
				{ contact_id: "C1", channel: "WhatsApp", language: "en", text: "Hi" },
				{ contact_id: "C2", channel: "WhatsApp", language: "es", text: "   " },
				{ contact_id: "C1", channel: "WhatsApp", language: "es", text: "Hola" },
				{ contact_id: "C1", channel: "WhatsApp", language: "es", text: "Hola otro" },
			],
		},
		ctx(),
	);
	assert(result.ok, "至少一条合法");
	assertEqual(result.greetings.length, 1, "只剩一条");
	assertEqual(result.greetings[0]?.text, "Hola", "重复只保留第一条");
	assert(result.warnings.some((w) => w.includes("与要求语言")), "语言不符告警");
	assert(result.warnings.some((w) => w.includes("缺少破冰文案")), "空文案告警");
	assert(result.warnings.some((w) => w.includes("重复返回")), "重复告警");
});

test("结构错误与全部无效时 ok=false", () => {
	assertEqual(
		validateGreetingResult(null, ctx()).ok,
		false,
		"非对象",
	);
	assertEqual(
		validateGreetingResult({ nope: [] }, ctx()).ok,
		false,
		"缺 greetings 数组",
	);
	const allBad = validateGreetingResult(
		{
			greetings: [
				{ contact_id: "C9", channel: "WhatsApp", language: "es", text: "Hola" },
			],
		},
		ctx(),
	);
	assertEqual(allBad.ok, false, "全部无效触发修复重试");
	assert(
		allBad.errors.some((error) => error.field === "greetings"),
		"带 greetings 字段错误",
	);
});

test("没指定语言时不校验语言一致", () => {
	const result = validateGreetingResult(
		{
			greetings: [
				{ contact_id: "C1", channel: "WhatsApp", language: "pt", text: "Ola" },
			],
		},
		ctx({ language: null }),
	);
	assert(result.ok, "应通过");
	assertEqual(result.greetings[0]?.language, "pt", "保留返回语言");
});
