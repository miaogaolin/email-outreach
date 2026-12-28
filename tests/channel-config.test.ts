import {
	canonicalChannelLabel,
	groupContactsByChannel,
	moveChannelConfig,
	normalizeChannelConfigs,
	orderedChannelConfigs,
	selectContactChannel,
	type ChannelConfig,
} from "../src/core/channel-config";
import type { Contact } from "../src/core/types";
import { assert, assertEqual, suite, test } from "./harness";

suite("channel config");

function contact(
	id: string,
	channels: Array<{
		tag: string;
		content: string;
		status?: "有效沟通" | "失效" | "不存在" | "已满" | "拒收" | null;
	}>,
): Contact {
	return {
		id,
		raw: `联系人 ${id}`,
		name: `联系人 ${id}`,
		role: null,
		emails: [],
		statuses: [],
		phones: [],
		links: [],
		notes: [],
		channels,
		line: 1,
	};
}

function config(overrides: Partial<ChannelConfig>): ChannelConfig {
	return {
		channel: "WA",
		instructionFile: "2. Permanent/WA.md",
		enabled: true,
		...overrides,
	};
}

test("渠道名归一：缩写、标签写法、可读名都能对上", () => {
	assertEqual(canonicalChannelLabel("WA"), "WhatsApp", "缩写");
	assertEqual(canonicalChannelLabel("#Contact/wa"), "WhatsApp", "标签");
	assertEqual(canonicalChannelLabel("WhatsApp"), "WhatsApp", "可读名");
	assertEqual(canonicalChannelLabel("linkedin"), "LinkedIn", "小写");
	assertEqual(canonicalChannelLabel("Line"), "Line", "未知后缀保留");
	assertEqual(canonicalChannelLabel("Email"), null, "Email 不参与");
	assertEqual(canonicalChannelLabel(""), null, "空值");
});

test("规范化：去重、忽略旧 priority、保留空渠道行", () => {
	const rows = normalizeChannelConfigs([
		{ channel: "WA", instructionFile: " a.md ", priority: 3, enabled: true },
		{ channel: "#Contact/WhatsApp", instructionFile: "b.md", priority: 5 },
		{ channel: "LinkedIn", instructionFile: "", priority: 0 },
		{ channel: "", instructionFile: "c.md", priority: 99999 },
		{ channel: "TG", instructionFile: "", priority: "abc" },
		"坏数据",
	]);
	assertEqual(rows.length, 4, "重复渠道只留一条，其余保留");
	assertEqual(rows[0]?.instructionFile, "a.md", "trim 指导文件");
	assertEqual(rows[1]?.channel, "LinkedIn", "可读名归一");
	assertEqual(rows[1]?.enabled, true, "enabled 缺省 true");
	assertEqual(rows[2]?.channel, "", "空渠道行保留（方便设置页继续编辑）");
	assertEqual(rows[3]?.channel, "Telegram", "列表顺序保留（TG 归一成 Telegram）");
	assertEqual(
		Object.keys(rows[0] ?? {}).includes("priority"),
		false,
		"旧 priority 字段不再保留",
	);
});

test("按列表顺序选渠道：越靠前越优先，上下移动即调整优先级", () => {
	const configs = [
		config({ channel: "LinkedIn" }),
		config({ channel: "WA" }),
	];
	const c = contact("C1", [
		{ tag: "#Contact/LinkedIn", content: "https://linkedin.com/in/x" },
		{ tag: "#Contact/WA", content: "+51 912 896 169" },
	]);
	const chosen = selectContactChannel(c, configs, true);
	assertEqual(chosen?.label, "LinkedIn", "列表靠前的 LinkedIn 优先");
	assertEqual(chosen?.content, "https://linkedin.com/in/x", "带出渠道内容");

	const moved = moveChannelConfig(configs, 1, -1);
	assertEqual(
		selectContactChannel(c, moved, true)?.label,
		"WhatsApp",
		"上移 WA 后它最优先",
	);
	assertEqual(
		selectContactChannel(c, moveChannelConfig(configs, 0, -1), true)?.label,
		"LinkedIn",
		"上移越界时原样不动",
	);
	assertEqual(
		moveChannelConfig(configs, 0, 1).map((item) => item.channel),
		["WA", "LinkedIn"],
		"下移一位交换位置",
	);
});

test("行开关、总开关、空指导文件都会顺延到下一条", () => {
	const c = contact("C1", [
		{ tag: "#Contact/WA", content: "+51 912 896 169" },
		{ tag: "#Contact/LinkedIn", content: "https://linkedin.com/in/x" },
	]);
	const configs = [
		config({ channel: "WA", enabled: false }),
		config({ channel: "LinkedIn" }),
	];
	assertEqual(
		selectContactChannel(c, configs, true)?.label,
		"LinkedIn",
		"WA 关闭就顺延",
	);
	assertEqual(selectContactChannel(c, configs, false), null, "总开关关掉");

	const noFile = [
		config({ channel: "WA", instructionFile: "" }),
		config({ channel: "LinkedIn" }),
	];
	assertEqual(
		selectContactChannel(c, noFile, true)?.label,
		"LinkedIn",
		"没填指导文件不算可用",
	);

	assertEqual(
		selectContactChannel(
			contact("C2", [{ tag: "#Contact/TG", content: "@x" }]),
			configs,
			true,
		),
		null,
		"没配置的渠道不选",
	);
});

test("Email 渠道不参与破冰选择；同渠道多个标签取第一个", () => {
	const configs = [
		config({ channel: "Email", instructionFile: "mail.md" }),
		config({ channel: "WA" }),
	];
	const c = contact("C1", [
		{ tag: "#Contact/Email", content: "a@b.com" },
		{ tag: "#Contact/WA", content: "+1 111 111 1111" },
		{ tag: "#Contact/WA", content: "+1 222 222 2222" },
	]);
	const chosen = selectContactChannel(c, configs, true);
	assertEqual(chosen?.label, "WhatsApp", "跳过 Email 行");
	assertEqual(chosen?.content, "+1 111 111 1111", "同渠道取第一个标签");
	assert(
		orderedChannelConfigs(configs, true).every(
			(item) => item.channel !== "Email",
		),
		"Email 行永远不排进可用渠道",
	);
});

test("按渠道分组：每个联系人只进一个组，组按列表顺序排序", () => {
	const contacts = [
		contact("C1", [
			{ tag: "#Contact/LinkedIn", content: "in/x" },
			{ tag: "#Contact/WA", content: "+1 111" },
		]),
		contact("C2", [{ tag: "#Contact/LinkedIn", content: "in/y" }]),
		contact("C3", [{ tag: "#Contact/TG", content: "@z" }]),
	];
	const configs = [
		config({ channel: "WA" }),
		config({ channel: "LinkedIn" }),
	];
	const groups = groupContactsByChannel(contacts, configs, true);
	assertEqual(groups.length, 2, "只有配置过的渠道成组");
	assertEqual(
		groups[0]!.map((item) => item.contact.id),
		["C1"],
		"第一组是优先级最高的 WA",
	);
	assertEqual(
		groups[1]!.map((item) => item.contact.id),
		["C2"],
		"第二组 LinkedIn 只含 C2",
	);
	assertEqual(
		groupContactsByChannel(contacts, configs, false).length,
		0,
		"总开关关闭不分组",
	);
});

test("备注标记离职的联系人不参与渠道选择与破冰分组", () => {
	const departed = {
		...contact("C1", [{ tag: "#Contact/WA", content: "+19185514828" }]),
		notes: ["已离职"],
	};
	const active = contact("C2", [
		{ tag: "#Contact/LinkedIn", content: "in/y" },
	]);
	const configs = [config({ channel: "WA" }), config({ channel: "LinkedIn" })];
	assertEqual(selectContactChannel(departed, configs, true), null, "已离职不选渠道");
	const groups = groupContactsByChannel([departed, active], configs, true);
	assertEqual(groups.length, 1, "只剩正常联系人的分组");
	assertEqual(groups[0]!.map((item) => item.contact.id), ["C2"], "已离职不进分组");
});

test("失效渠道不参与选择，按优先级顺延到下一条", () => {
	const marked = contact("C1", [
		{ tag: "#Contact/WA", content: "+19185514828", status: "失效" },
		{ tag: "#Contact/LinkedIn", content: "in/x", status: "有效沟通" },
	]);
	const configs = [config({ channel: "WA" }), config({ channel: "LinkedIn" })];
	const chosen = selectContactChannel(marked, configs, true);
	assertEqual(chosen?.tag, "#Contact/LinkedIn", "WA 失效后顺延到 LinkedIn");
	assert(
		chosen?.content === "in/x",
		`应选中 LinkedIn 的内容：${chosen?.content}`,
	);
	const groups = groupContactsByChannel([marked], configs, true);
	assertEqual(groups.length, 1, "只有可用渠道成组");
	assertEqual(groups[0]![0]!.chosen.tag, "#Contact/LinkedIn", "分组用的是可用渠道");

	const allInvalid = contact("C2", [
		{ tag: "#Contact/WA", content: "+19185514828", status: "不存在" },
	]);
	assertEqual(
		selectContactChannel(allInvalid, configs, true),
		null,
		"全部失效时不选任何渠道",
	);
});
