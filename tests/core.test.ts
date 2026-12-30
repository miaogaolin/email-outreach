import {
	applyFilters,
	collectPropertyKeys,
	conditionValues,
	countActiveConditions,
	describeFilterCondition,
	describeFilterConfig,
	distinctValues,
	pickFilterSuggestions,
	inferPropertyType,
	isExcluded,
	supportsMultipleValues,
} from "../src/core/filters";
import { pruneSelection, rangeSelectionAction, selectionSummary } from "../src/core/selection";
import type { CustomerGeneration } from "../src/core/generation";
import { guessLanguage, languageLabel } from "../src/core/language";
import { extractWikiLinks, parseSingleWikilink, pathToLinkTarget, shortLinkTarget } from "../src/core/wikilinks";
import { summaryWarnings, looksChinese } from "../src/core/summary";
import { aiFileName, aiFilePath, fileSettingCandidates, sanitizeFileName } from "../src/core/filenames";
import { parseFollowUpCount } from "../src/core/follow-up";
import type { CustomerRecord } from "../src/core/types";
import { suite, test, assert, assertEqual } from "./harness";

function customer(
	name: string,
	fm: Record<string, unknown>,
): CustomerRecord {
	return {
		path: `3. Project/客户/${name}.md`,
		name,
		fm,
		tags: Array.isArray(fm.tags) ? (fm.tags as string[]) : [],
		mtime: 0,
	};
}

const records: CustomerRecord[] = [
	customer("Gallaway Safety & Supply", {
		地区: "美国",
		客户类型: "Distributor",
		fit: 10,
		indent: 2,
		risk: 3,
		跟进次数: 2,
		最近联系时间: "2026-10-22",
		进度: ["2.初步开发"],
		tags: ["五星"],
	}),
	customer("Airgas Store", {
		地区: "美国",
		客户类型: "Distributor",
		fit: 10,
		risk: 5,
		进度: ["2.初步开发"],
		tags: ["五星"],
	}),
	customer("lablte.ru", {
		地区: "俄罗斯",
		客户类型: "电气实验室",
		fit: 7.5,
		进度: ["2.初步开发"],
		tags: ["公海"],
	}),
	customer("Paused Co", {
		地区: "德国",
		进度: ["2.初步开发"],
		tags: ["共享", "五星"],
	}),
];

suite("filters");
test("筛选摘要：多值、空值、区间", () => {
	assertEqual(
		describeFilterCondition({ key: "tags", op: "contains", values: ["五星", "开发触达"], value: "" }),
		"tags 包含 五星 / 开发触达",
		"多值用斜杠分隔",
	);
	assertEqual(
		describeFilterCondition({ key: "进度", op: "empty", value: "" }),
		"进度 为空",
		"空值条件不带值",
	);
	assertEqual(
		describeFilterCondition({ key: "fit", op: "between", value: "3", value2: "8" }),
		"fit 区间 3 ~ 8",
		"区间用波浪号",
	);
	assertEqual(describeFilterConfig({ conditions: [] }), "无属性条件", "空配置");
	assertEqual(
		describeFilterConfig({
			conditions: [
				{ key: "", op: "eq", value: "x" },
				{ key: "地区", op: "eq", values: ["美国", "德国"], value: "" },
			],
		}),
		"地区 等于 美国 / 德国",
		"忽略未选属性的条件",
	);
	assertEqual(
		countActiveConditions({
			conditions: [
				{ key: "", op: "eq", value: "x" },
				{ key: "地区", op: "eq", values: ["美国"], value: "" },
			],
		}),
		1,
		"生效条件条数不计未选属性的空行",
	);
});
test("default exclusion hides 公海/共享", () => {
	const rules = { tags: ["公海", "共享"], progressPrefixes: [] };
	assert(isExcluded(records[2]!, rules), "公海应被排除");
	assert(isExcluded(records[3]!, rules), "共享应被排除");
	const { included, excluded } = applyFilters(records, { conditions: [] }, rules);
	assertEqual(included.length, 2, "保留两个");
	assertEqual(excluded.length, 2, "排除两个");
});

test("公海/共享固定排除，没有开关", () => {
	// 属性条件命中公海客户也不显示：排除规则先于结果生效。
	const { included, excluded } = applyFilters(
		records,
		{ conditions: [{ key: "tags", op: "contains", value: "公海" }] },
		{ tags: ["公海", "共享"], progressPrefixes: [] },
	);
	assertEqual(included.length, 0, "公海客户不会进入结果");
	assertEqual(excluded.length, 1, "命中条件的公海客户仍计入已排除");
});

test("numeric and text conditions combine with AND", () => {
	const result = applyFilters(
		records,
		{
			conditions: [
				{ key: "地区", op: "eq", value: "美国" },
				{ key: "fit", op: "gt", value: "9" },
				{ key: "risk", op: "between", value: "1", value2: "4" },
			],
		},
		{ tags: [], progressPrefixes: [] },
	);
	assertEqual(result.included.map((item) => item.name), ["Gallaway Safety & Supply"], "组合筛选");
});

test("multiple values on one property match with OR", () => {
	const rules = { tags: [], progressPrefixes: [] };
	const byRegion = applyFilters(
		records,
		{
			conditions: [
				{ key: "地区", op: "eq", value: "", values: ["美国", "俄罗斯"] },
			],
		},
		rules,
	);
	assertEqual(
		byRegion.included.map((item) => item.name),
		["Gallaway Safety & Supply", "Airgas Store", "lablte.ru"],
		"地区多选任意命中",
	);

	const byTag = applyFilters(
		records,
		{
			conditions: [
				{ key: "tags", op: "contains", value: "", values: ["公海", "五星"] },
			],
		},
		rules,
	);
	assertEqual(byTag.included.length, 4, "标签多选任意命中");

	const notRegion = applyFilters(
		records,
		{
			conditions: [
				{ key: "地区", op: "neq", value: "", values: ["美国", "德国"] },
			],
		},
		rules,
	);
	assertEqual(
		notRegion.included.map((item) => item.name),
		["lablte.ru"],
		"不等于多个值表示全部不命中",
	);
});

test("multiple-value conditions still accept legacy single values", () => {
	const legacy = applyFilters(
		records,
		{
			conditions: [{ key: "地区", op: "eq", value: "美国" }],
		},
		{ tags: [], progressPrefixes: [] },
	);
	assertEqual(legacy.included.length, 2, "旧数据单值行为不变");
	assertEqual(legacy.hiddenByGeneration, 0, "没有生成时间上下文时不隐藏");
	assertEqual(
		conditionValues({ key: "tags", op: "contains", value: " 五星 " }),
		["五星"],
		"value 兼容并去空白",
	);
	assertEqual(
		conditionValues({
			key: "tags",
			op: "contains",
			value: "",
			values: ["五星", " 公海 ", "五星"],
		}),
		["五星", "公海"],
		"values 去空白并按大小写去重",
	);
	assert(supportsMultipleValues("contains"), "包含支持多值");
	assert(!supportsMultipleValues("gt"), "数值比较不支持多值");
});

test("值选择候选：过滤、排除已选、可新建值", () => {
	const suggestions = ["美国", "俄罗斯", "德国"];
	const all = pickFilterSuggestions(suggestions, "", []);
	assertEqual(all.matches, suggestions, "空输入列出全部候选");
	assertEqual(all.createValue, null, "空输入不给新建值");

	const filtered = pickFilterSuggestions(suggestions, "美", []);
	assertEqual(filtered.matches, ["美国"], "按输入模糊过滤");
	assertEqual(filtered.createValue, "美", "输入不等于任何候选时可新建");

	const picked = pickFilterSuggestions(suggestions, "", ["美国"]);
	assertEqual(picked.matches, ["俄罗斯", "德国"], "已选值不再当候选");
	assertEqual(picked.createValue, null, "空输入仍不给新建值");

	const existing = pickFilterSuggestions(suggestions, "德国", []);
	assertEqual(existing.matches, ["德国"], "输入命中已有值");
	assertEqual(existing.createValue, null, "已命中的值不重复新建");

	const already = pickFilterSuggestions(suggestions, "美国", ["美国"]);
	assertEqual(already.matches, [], "已选值不在候选里");
	assertEqual(already.createValue, null, "已选值也不能重复新建");
});

suite("filters with generation");

const GEN_NOW = new Date("2026-11-17T10:00:00+08:00");

function generationOf(
	path: string,
	deltaMs: number | null,
): CustomerGeneration | undefined {
	if (deltaMs === null) return undefined;
	const ms = GEN_NOW.getTime() - deltaMs;
	return {
		state: "known",
		lastGeneratedAt: new Date(ms).toISOString(),
		lastGeneratedMs: ms,
		emailCount: 1,
		totalEmailCount: 1,
		allRejected: false,
		allCancelled: false,
		cancelledCount: 0,
		pendingCount: 0,
		filePath: null,
		lastStatus: "Generated",
	};
}

test("生成时间筛选与属性条件叠加，并统计隐藏数", () => {
	const byPath = new Map<string, CustomerGeneration | undefined>();
	const day = 86400000;
	// Gallaway 刚生成；Airgas 3 天前；其余没有索引（从未生成）。
	byPath.set(records[0]!.path, generationOf(records[0]!.path, 3600000));
	byPath.set(records[1]!.path, generationOf(records[1]!.path, 3 * day));

	const result = applyFilters(
		records,
		{ conditions: [] },
		{ tags: ["公海", "共享"], progressPrefixes: [] },
		{
			generation: {
				filter: { mode: "stale", days: 1, includeNever: true },
				of: (record) => byPath.get(record.path),
				now: GEN_NOW,
			},
		},
	);
	assertEqual(
		result.included.map((item) => item.name),
		["Airgas Store"],
		"只留下超过 1 天未生成、且没被排除的客户",
	);
	assertEqual(result.hiddenByGeneration, 1, "隐藏的是刚生成的 Gallaway");
	assertEqual(result.excluded.length, 2, "公海/共享仍单独计数");
});

test("生成时间只作用于没被排除的客户", () => {
	const byPath = new Map<string, CustomerGeneration | undefined>();
	// 刚生成的客户带公海标签：即使生成时间命中也不会显示。
	byPath.set(records[2]!.path, generationOf(records[2]!.path, 3600000));
	const result = applyFilters(
		records,
		{ conditions: [] },
		{ tags: ["公海", "共享"], progressPrefixes: [] },
		{
			generation: {
				filter: { mode: "fresh", days: 1, includeNever: true },
				of: (record) => byPath.get(record.path),
				now: GEN_NOW,
			},
		},
	);
	assertEqual(result.included.length, 0, "公海客户被排除后不参与生成时间筛选");
	assertEqual(result.excluded.length, 2, "公海/共享计入已排除");
	assertEqual(result.hiddenByGeneration, 2, "剩下两个没生成过的被生成时间隐藏");
});

suite("filters");


test("progress prefix exclusion", () => {
	const rules = { tags: [], progressPrefixes: ["2.初步开发"] };
	assert(isExcluded(records[0]!, rules), "前缀命中");
});

test("property keys are ordered and typed", () => {
	const keys = collectPropertyKeys(records);
	assertEqual(keys[0], "客户类型", "优先键在前");
	assertEqual(inferPropertyType(records, "fit"), "number", "数字类型");
	assertEqual(inferPropertyType(records, "最近联系时间"), "date", "日期类型");
	assertEqual(inferPropertyType(records, "tags"), "tags", "标签类型");
	assert(distinctValues(records, "地区").includes("美国"), "去重值");
});

suite("selection");
test("pruneSelection drops paths hidden by the current filter", () => {
	assertEqual(
		Array.from(pruneSelection(["a", "b", "c"], ["b", "c", "d"])),
		["b", "c"],
		"只保留可见客户",
	);
	assertEqual(
		Array.from(pruneSelection(["a"], [])),
		[],
		"没有可见客户时清空",
	);
});

test("rangeSelectionAction 按可见顺序取闭区间", () => {
	const keys = ["a", "b", "c", "d", "e"];
	assertEqual(
		rangeSelectionAction(keys, new Set(), "a", "c"),
		{ keys: ["a", "b", "c"], select: true },
		"从锚点向后选中",
	);
	assertEqual(
		rangeSelectionAction(keys, new Set(), "d", "b"),
		{ keys: ["b", "c", "d"], select: true },
		"从锚点向前选中",
	);
	assertEqual(
		rangeSelectionAction(keys, new Set(), "c", "c"),
		{ keys: ["c"], select: true },
		"同一行选中",
	);
});

test("rangeSelectionAction 跳过不可勾选的行", () => {
	// 客户列表传进的是「有有效联系人」的行：不可勾选的行不在 keys 里，
	// 区间仍按可见顺序覆盖两端之间的可勾选行。
	assertEqual(
		rangeSelectionAction(["a", "c", "e"], new Set(), "a", "e"),
		{ keys: ["a", "c", "e"], select: true },
		"跳过没有复选框的行",
	);
});

test("rangeSelectionAction 整段已选中时取消勾选", () => {
	const keys = ["a", "b", "c", "d"];
	assertEqual(
		rangeSelectionAction(keys, new Set(["a", "b", "c"]), "a", "c"),
		{ keys: ["a", "b", "c"], select: false },
		"再 Shift+点一次撤销区间",
	);
	assertEqual(
		rangeSelectionAction(keys, new Set(["a", "c"]), "a", "c"),
		{ keys: ["a", "b", "c"], select: true },
		"部分选中时补全整段",
	);
});

test("rangeSelectionAction 锚点失效时返回 null", () => {
	assertEqual(
		rangeSelectionAction(["a", "b"], new Set(), "x", "b"),
		null,
		"锚点已被筛选/翻页移除",
	);
	assertEqual(
		rangeSelectionAction(["a", "b"], new Set(), "a", "x"),
		null,
		"目标行不在当前列表",
	);
});

test("selectionSummary 只统计当前可见行", () => {
	assertEqual(
		selectionSummary(["a", "b"], new Set(["a", "b"])),
		{ checked: true, indeterminate: false, selectedCount: 2 },
		"全部勾选",
	);
	assertEqual(
		selectionSummary(["a", "b"], new Set(["a", "hidden"])),
		{ checked: false, indeterminate: true, selectedCount: 1 },
		"部分勾选时隐藏项不参与统计",
	);
	assertEqual(
		selectionSummary(["a", "b"], new Set(["hidden"])),
		{ checked: false, indeterminate: false, selectedCount: 0 },
		"不可见项不算全选",
	);
	assertEqual(
		selectionSummary([], new Set()),
		{ checked: false, indeterminate: false, selectedCount: 0 },
		"没有可见行",
	);
});

suite("language");
test("region to language and timezone", () => {
	assertEqual(guessLanguage("俄罗斯")?.code, "ru", "俄罗斯");
	assertEqual(guessLanguage("秘鲁")?.label, "西班牙语", "秘鲁");
	assertEqual(guessLanguage("德国")?.code, "de", "德国");
	assertEqual(guessLanguage("美国")?.code, "en", "美国");
	assertEqual(guessLanguage("秘鲁 Lima")?.code, "es", "带城市后缀");
	assertEqual(guessLanguage("火星"), null, "未知地区");
	assertEqual(languageLabel("en"), "英语", "语言名");
});

suite("wikilinks");
test("extracts links, strips aliases and headings, skips attachments", () => {
	const links = extractWikiLinks(
		"[[Email Instructions]] [[产品知识#手套|手套]] ![[image.png]] [[note|别名]]",
	);
	assertEqual(
		links.map((link) => link.target),
		["Email Instructions", "产品知识", "note"],
		"链接目标",
	);
	assertEqual(parseSingleWikilink('"[[Gallaway Safety & Supply]]"'), "Gallaway Safety & Supply", "单链接");
	assertEqual(pathToLinkTarget("a/b.md"), "a/b", "去扩展名");
});

suite("shortLinkTarget");
test("basename 唯一时用短链，重名时保留路径", () => {
	const full = "4. AI Output/客户/Plusafe - AI开发信息.md";
	assertEqual(
		shortLinkTarget(full, () => "4. AI Output/客户/Plusafe - AI开发信息.md"),
		"Plusafe - AI开发信息",
		"唯一命中 → 短链",
	);
	assertEqual(
		shortLinkTarget(full, () => null),
		"4. AI Output/客户/Plusafe - AI开发信息",
		"解析不到 → 完整路径",
	);
	assertEqual(
		shortLinkTarget(full, () => "归档/Plusafe - AI开发信息.md"),
		"4. AI Output/客户/Plusafe - AI开发信息",
		"同名却指到另一个文件 → 完整路径",
	);
});

suite("summary");
test("Chinese summary checks", () => {
	assert(looksChinese("介绍绝缘手套合作机会"), "中文");
	assert(!looksChinese("Insulating gloves"), "英文");
	const warnings = summaryWarnings("介绍绝缘手套合作机会", "Insulating gloves");
	assert(warnings.some((item) => item.includes("30–60")), "长度告警");
});

suite("filenames");
test("sanitizes names and builds the AI file path", () => {
	assertEqual(sanitizeFileName('a/b:c*d?e"f<g>h|i'), "a-b-c-d-e-f-g-h-i", "非法字符替换");
	assertEqual(aiFileName("Gallaway Safety & Supply"), "Gallaway Safety & Supply - AI开发信息", "文件名");
	assertEqual(
		aiFilePath("4. AI Output/邮件开发", "Gallaway Safety & Supply"),
		"4. AI Output/邮件开发/Gallaway Safety & Supply - AI开发信息.md",
		"完整路径",
	);
});

suite("file setting paths");
test("accepts missing extension, wikilinks, quotes and Windows separators", () => {
	assertEqual(
		fileSettingCandidates("2. Permanent/AI邮件开发说明"),
		["2. Permanent/AI邮件开发说明", "2. Permanent/AI邮件开发说明.md"],
		"缺省 .md",
	);
	assertEqual(
		fileSettingCandidates('  "2. Permanent\\AI邮件开发说明.md"  '),
		["2. Permanent/AI邮件开发说明.md"],
		"Windows 分隔符与引号",
	);
	assertEqual(
		fileSettingCandidates("[[2. Permanent/AI邮件开发说明|主指令]]"),
		["2. Permanent/AI邮件开发说明", "2. Permanent/AI邮件开发说明.md"],
		"双链与别名",
	);
	assertEqual(
		fileSettingCandidates("/2. Permanent/AI邮件开发说明.md"),
		["2. Permanent/AI邮件开发说明.md"],
		"去掉开头的斜杠",
	);
	assertEqual(
		fileSettingCandidates("AI邮件开发说明.MD"),
		["AI邮件开发说明.MD"],
		"已有扩展名不重复追加",
	);
	assertEqual(
		fileSettingCandidates("AI 2.0"),
		["AI 2.0", "AI 2.0.md"],
		"文件名里的点不当作扩展名",
	);
	assertEqual(fileSettingCandidates("   "), [], "空路径");
});

suite("follow-up");
test("跟进次数解析（只读）", () => {
	assertEqual(parseFollowUpCount(2), 2, "数字");
	assertEqual(parseFollowUpCount("3"), 3, "字符串");
	assertEqual(parseFollowUpCount("  "), 0, "空值");
	assertEqual(parseFollowUpCount("abc"), 0, "非法值");
	assertEqual(parseFollowUpCount(-1), 0, "负数");
});
