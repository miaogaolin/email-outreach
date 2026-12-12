import { validateAIResult } from "../src/core/schema";
import { suite, test, assert, assertEqual } from "./harness";

const FILES = new Set(["附件/目录.pdf", "附件/手套.png"]);

const ctx = {
	contactIds: new Set(["C1"]),
	contactEmails: new Map([["C1", ["a@example.com"]]]),
	maxBodyChars: 8000,
	resolveAttachment: (path: string) => (FILES.has(path) ? path : null),
};

function email(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		contact_id: "C1",
		language: "es",
		email_summary_zh: "从绝缘手套切入，介绍 Class 0-4 合作机会并询问是否发送目录。",
		subject: "Hola",
		body: "Hola,\n\nSomos fabricantes.\n\nSaludos,",
		...overrides,
	};
}

function payload(overrides: Record<string, unknown> = {}) {
	return { customer_name: "ANDES", emails: [email(overrides)], no_suitable_contact_reason: null };
}

suite("schema：AI 选择附件");

test("attachments 为字符串数组时全部通过并归一化", () => {
	const result = validateAIResult(
		payload({ attachments: ["[[附件/目录.pdf]]", "附件/手套.png"] }),
		ctx,
	);
	assert(result.ok, `应通过：${JSON.stringify(result.errors)}`);
	assertEqual(
		result.emails[0]?.attachments,
		["附件/目录.pdf", "附件/手套.png"],
		"归一化后的路径",
	);
});

test("单个字符串 / {path} 对象也接受", () => {
	const single = validateAIResult(payload({ attachments: "[[附件/目录.pdf]]" }), ctx);
	assertEqual(single.emails[0]?.attachments, ["附件/目录.pdf"], "单个字符串");

	const objectForm = validateAIResult(
		payload({ attachments: [{ path: "附件/手套.png" }] }),
		ctx,
	);
	assertEqual(objectForm.emails[0]?.attachments, ["附件/手套.png"], "对象形态");
});

test("不存在的附件被丢弃且只产生 warning", () => {
	const result = validateAIResult(
		payload({ attachments: ["附件/目录.pdf", "附件/不存在.pdf"] }),
		ctx,
	);
	assert(result.ok, "邮件本身仍有效");
	assertEqual(result.emails[0]?.attachments, ["附件/目录.pdf"], "只保留存在的");
	assert(
		result.warnings.some((warning) => warning.includes("附件找不到")),
		`要有告警（实际：${result.warnings.join(" | ")}）`,
	);
});

test("没有 attachments 字段时为空数组", () => {
	const result = validateAIResult(payload(), ctx);
	assertEqual(result.emails[0]?.attachments, [], "默认空");
});

test("正文里不存在的图片引用被移除", () => {
	const result = validateAIResult(
		payload({ body: "Hola,\n\n![[附件/不存在.png]]\n\nSaludos," }),
		ctx,
	);
	assert(result.ok, "邮件仍有效");
	const body = result.emails[0]?.body ?? "";
	assert(!body.includes("不存在"), "图片引用被移除");
	assert(body.includes("Saludos,"), "正文保留");
	assert(
		result.warnings.some((warning) => warning.includes("正文图片找不到")),
		"要有告警",
	);
});

test("正文里存在的图片保持原样", () => {
	const result = validateAIResult(
		payload({ body: "Hola,\n\n![[附件/手套.png]]\n\nSaludos," }),
		ctx,
	);
	assert(
		(result.emails[0]?.body ?? "").includes("![[附件/手套.png]]"),
		"存在的图片不被改写",
	);
	assert(
		!result.warnings.some((warning) => warning.includes("图片")),
		`没有图片相关告警（实际：${result.warnings.join(" | ")}）`,
	);
});
