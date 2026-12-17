import {
	mergeDevStatuses,
	parseCustomerStatusFile,
	parseDevStatusMap,
	parseRunStatusFile,
	statusLabel,
	statusNeedsAttention,
	summarizeRunStatuses,
} from "../src/core/run-status";
import type { DevStatusMap } from "../src/core/types";
import { assert, assertEqual, suite, test } from "./harness";

function map(): DevStatusMap {
	return {
		"a.md": {
			kind: "generated",
			customerName: "A",
			emailCount: 2,
			message: "已生成 2 封",
			at: "2026-11-13T10:00:00+08:00",
		},
		"b.md": {
			kind: "no_contact",
			customerName: "B",
			emailCount: 0,
			message: "没有联系人",
			at: "2026-11-13T10:00:00+08:00",
		},
		"c.md": {
			kind: "no_suitable",
			customerName: "C",
			emailCount: 0,
			message: "没有合适联系人",
			at: "2026-11-13T10:00:00+08:00",
		},
		"d.md": {
			kind: "failed",
			customerName: "D",
			emailCount: 0,
			message: "失败",
			at: "2026-11-13T10:00:00+08:00",
		},
	};
}

suite("run status");
test("labels and attention", () => {
	const data = map();
	assertEqual(statusLabel(data["a.md"]!), "已生成 2 封", "生成文案");
	assertEqual(statusLabel(data["b.md"]!), "无可用联系人", "无联系人文案");
	assertEqual(statusLabel(data["c.md"]!), "未找到合适联系人", "无合适文案");
	assertEqual(statusLabel(data["d.md"]!), "执行失败", "失败文案");
	assert(!statusNeedsAttention(data["a.md"]!), "生成成功不需要提醒");
	assert(statusNeedsAttention(data["b.md"]!), "无联系人需要提醒");
});

test("summary counts generated emails and attention", () => {
	const summary = summarizeRunStatuses(map());
	assertEqual(summary.generatedCustomers, 1, "生成客户数");
	assertEqual(summary.generatedEmailCount, 2, "生成邮件数");
	assertEqual(summary.noContact, 1, "无联系人");
	assertEqual(summary.noSuitable, 1, "无合适联系人");
	assertEqual(summary.failed, 1, "失败");
	assertEqual(summary.attention.length, 3, "提醒数量");
	assertEqual(
		summary.attention.map((status) => status.customerName),
		["B", "C", "D"],
		"提醒按客户名排序",
	);
});

test("parses a valid status file", () => {
	const parsed = parseRunStatusFile({
		at: "2026-11-13T10:00:00+08:00",
		customers: map(),
	});
	assert(parsed, "应解析成功");
	assertEqual(Object.keys(parsed!.customers).length, 4, "四个客户");
	assertEqual(parsed!.customers["a.md"]?.emailCount, 2, "邮件数");
});

test("rejects invalid status files", () => {
	assertEqual(parseRunStatusFile("not json"), null, "非 JSON");
	assertEqual(parseRunStatusFile({ customers: [] }), null, "customers 不是对象");
	const invalidEntry = parseRunStatusFile({
		at: "",
		customers: { "a.md": { kind: "unknown" } },
	});
	assert(invalidEntry, "文件结构仍然可读");
	assertEqual(
		Object.keys(invalidEntry!.customers).length,
		0,
		"非法条目被忽略",
	);
});

test("parseDevStatusMap 跳过坏条目", () => {
	const parsed = parseDevStatusMap({
		"a.md": map()["a.md"],
		"": map()["b.md"],
		"b.md": { kind: "nope" },
		"c.md": "也不是对象",
	});
	assertEqual(Object.keys(parsed), ["a.md"], "只保留合法条目");
	assertEqual(parseDevStatusMap(null), {}, "null → 空 map");
	assertEqual(parseDevStatusMap([]), {}, "数组 → 空 map");
});

test("mergeDevStatuses 覆盖出现的客户、保留其他客户", () => {
	const base = map();
	const updates: DevStatusMap = {
		"b.md": {
			kind: "generated",
			customerName: "B",
			emailCount: 1,
			message: "已生成 1 封",
			at: "2026-11-17T09:00:00+08:00",
		},
	};
	const merged = mergeDevStatuses(base, updates);
	assertEqual(merged["b.md"]?.kind, "generated", "覆盖出现的客户");
	assertEqual(merged["a.md"]?.customerName, "A", "保留未出现的客户");
	assertEqual(merged["d.md"]?.kind, "failed", "其余客户也保留");
	assertEqual(base["b.md"]?.kind, "no_contact", "不改原对象");
	assertEqual(Object.keys(merged).length, 4, "客户数量不变");
});

test("parseCustomerStatusFile 读取新文件结构", () => {
	const parsed = parseCustomerStatusFile({
		version: 1,
		customers: map(),
	});
	assert(parsed, "应解析成功");
	assertEqual(Object.keys(parsed!).length, 4, "四个客户");
	assertEqual(parsed!["a.md"]?.emailCount, 2, "邮件数");
	assertEqual(parseCustomerStatusFile("not json"), null, "非 JSON");
	assertEqual(parseCustomerStatusFile({ version: 1 }), null, "缺 customers");
	assertEqual(
		parseCustomerStatusFile({ version: 1, customers: { "a.md": { kind: "x" } } }),
		{},
		"坏条目被跳过但仍返回 map",
	);
});

test("渠道破冰条数：文案、汇总与解析往返", () => {
	const greetingOnly: DevStatusMap = {
		"e.md": {
			kind: "generated",
			customerName: "E",
			emailCount: 0,
			greetingCount: 2,
			message: "生成 2 条破冰文案",
			at: "2026-11-13T10:00:00+08:00",
		},
	};
	assertEqual(
		statusLabel(greetingOnly["e.md"]!),
		"破冰文案 2 条",
		"只有破冰文案时的展示文案",
	);
	const summary = summarizeRunStatuses(greetingOnly);
	assertEqual(summary.greetingCount, 2, "汇总破冰条数");
	assertEqual(summary.generatedEmailCount, 0, "邮件数为 0");

	const mixed: DevStatusMap = {
		"f.md": {
			kind: "generated",
			customerName: "F",
			emailCount: 1,
			greetingCount: 3,
			message: "已生成 1 封，生成 3 条破冰文案",
			at: "2026-11-13T10:00:00+08:00",
		},
	};
	assertEqual(
		statusLabel(mixed["f.md"]!),
		"已生成 1 封，破冰文案 3 条",
		"邮件 + 破冰同时存在",
	);

	const parsed = parseDevStatusMap(greetingOnly);
	assertEqual(parsed["e.md"]?.greetingCount, 2, "greetingCount 解析保留");
	assertEqual(
		parseDevStatusMap(map())["a.md"]?.greetingCount,
		undefined,
		"旧状态没有 greetingCount",
	);
});
