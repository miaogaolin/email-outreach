import { validateAIResult } from "../src/core/schema";
import { suite, test, assert, assertEqual } from "./harness";

const ctx = {
	contactIds: new Set(["C1"]),
	contactEmails: new Map([["C1", ["a@example.com"]]]),
	maxBodyChars: 8000,
};

function payload(overrides: Record<string, unknown> = {}) {
	return {
		customer_name: "ANDES",
		emails: [
			{
				contact_id: "C1",
				language: "es",
				email_summary_zh: "从绝缘手套切入，介绍 Class 0-4 合作机会并询问是否发送目录。",
				subject: "Hola",
				body: "Hola,\n\nSomos fabricantes.\n\nSaludos,",
				...overrides,
			},
		],
		no_suitable_contact_reason: null,
	};
}

suite("schema：AI 发送日期");

test("send_time 归一化为 YYYY-MM-DD", () => {
	const result = validateAIResult(payload({ send_time: "2026-12-01" }), ctx);
	assert(result.ok, "校验通过");
	assertEqual(result.emails[0]?.sendDate, "2026-12-01", "日期保留");
	const withTime = validateAIResult(
		payload({ send_time: "2026-12-01 09:30" }),
		ctx,
	);
	assertEqual(withTime.emails[0]?.sendDate, "2026-12-01", "带时间时只取日期");
});

test("send_time 缺失为 null，格式错时告警并回退", () => {
	const missing = validateAIResult(payload(), ctx);
	assert(missing.ok, "缺失不拦截");
	assertEqual(missing.emails[0]?.sendDate, null, "缺失为 null");
	const invalid = validateAIResult(payload({ send_time: "下周一" }), ctx);
	assert(invalid.ok, "非法格式不拦截");
	assertEqual(invalid.emails[0]?.sendDate, null, "非法为 null");
	assert(
		invalid.warnings.some((warning) => warning.includes("send_time")),
		"给出告警",
	);
});
