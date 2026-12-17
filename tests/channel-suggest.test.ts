import { channelOptions, suggestChannels } from "../src/core/channel-suggest";
import { assert, assertEqual, suite, test } from "./harness";

suite("channel suggest");

test("默认候选项按渠道键去重且不含 Email", () => {
	const options = channelOptions();
	const values = options.map((item) => item.value);
	assert(values.includes("WhatsApp"), "包含 WhatsApp");
	assert(values.includes("LinkedIn"), "包含 LinkedIn");
	assertEqual(
		values.filter((value) => value === "WhatsApp").length,
		1,
		"同一渠道不重复",
	);
	assert(
		!options.some((item) => item.value === "Email"),
		"Email 不进候选",
	);
});

test("vault 里出现过的标签补充成候选，重复的渠道不重复加", () => {
	const options = channelOptions([
		"#Contact/wa",
		"#Contact/Signal",
		"#Contact/Signal",
		"#Contact/Email",
	]);
	const whatsapp = options.filter((item) => item.value === "WhatsApp");
	assertEqual(whatsapp.length, 1, "WA 与默认 WhatsApp 去重");
	assert(
		options.some((item) => item.value === "Signal"),
		"未知渠道 Signal 作为候选",
	);
	assertEqual(
		options.filter((item) => item.value === "Signal").length,
		1,
		"同一未知渠道只加一次",
	);
	assert(!options.some((item) => item.value === "Email"), "Email 仍然排除");
});

test("模糊匹配：输入 wa / linkedin / 标签都能对上", () => {
	const options = channelOptions(["#Contact/Line"]);
	assertEqual(
		suggestChannels("wa", options)[0]?.value,
		"WhatsApp",
		"wa → WhatsApp",
	);
	assert(
		suggestChannels("linked", options).some(
			(item) => item.value === "LinkedIn",
		),
		"linked → LinkedIn",
	);
	assert(
		suggestChannels("#Contact/tg", options).some(
			(item) => item.value === "Telegram",
		),
		"标签写法 → Telegram",
	);
	assert(
		suggestChannels("line", options).some((item) => item.value === "Line"),
		"vault 扫到的 Line 也能匹配",
	);
	assertEqual(suggestChannels("zzzz", options).length, 0, "匹配不上返回空");
});

test("空查询返回全部候选并受 limit 限制", () => {
	const options = channelOptions();
	assertEqual(
		suggestChannels("", options).length,
		options.length,
		"空查询返回全部",
	);
	assertEqual(suggestChannels("", options, 3).length, 3, "limit 生效");
});
