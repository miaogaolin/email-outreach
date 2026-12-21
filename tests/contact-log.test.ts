import {
	advanceProgressValue,
	applyContactLogToFrontmatter,
	formatContactLogDate,
	formatProgressValue,
} from "../src/core/contact-log";
import { assertEqual, suite, test } from "./harness";

suite("contact log");

test("最近联系时间只到天", () => {
	assertEqual(
		formatContactLogDate(new Date(2026, 10, 18, 12, 14, 33)),
		"2026-11-18",
		"本机日期",
	);
	assertEqual(
		formatContactLogDate(new Date(2026, 0, 2, 0, 0, 0)),
		"2026-01-02",
		"补零",
	);
});

test("发信后写最近联系时间，并把待开发进度提升为初步开发", () => {
	const fm: Record<string, unknown> = { 进度: ["1.待开发"] };
	const result = applyContactLogToFrontmatter(fm, new Date(2026, 10, 18));
	assertEqual(result.lastContact, "2026-11-18", "最近联系时间");
	assertEqual(result.progressAdvanced, true, "进度提升");
	assertEqual(JSON.stringify(fm["进度"]), '["2.初步开发"]', "数组写法保持数组");
});

test("空进度按数组写初步开发，字符串进度保持字符串", () => {
	const empty: Record<string, unknown> = {};
	applyContactLogToFrontmatter(empty, new Date(2026, 10, 18));
	assertEqual(JSON.stringify(empty["进度"]), '["2.初步开发"]', "空值写数组");

	const scalar: Record<string, unknown> = { 进度: "0.待筛选" };
	applyContactLogToFrontmatter(scalar, new Date(2026, 10, 18));
	assertEqual(scalar["进度"], "2.初步开发", "字符串保持字符串");
});

test("已到初步开发或更后面的进度不回退", () => {
	for (const progress of [
		["2.初步开发"],
		["2.初步开发2"],
		["4.已报价"],
		["5.样品流程"],
		"2.初步开发3",
	]) {
		const fm: Record<string, unknown> = { 进度: progress };
		const result = applyContactLogToFrontmatter(fm, new Date(2026, 10, 18));
		assertEqual(result.progressAdvanced, false, `不回退 ${JSON.stringify(progress)}`);
		assertEqual(
			JSON.stringify(fm["进度"]),
			JSON.stringify(progress),
			"进度保持原样",
		);
	}
});

test("进度预览与纯进度提升（同步命令用）", () => {
	assertEqual(formatProgressValue(["1.待开发"]), "1.待开发", "列表展示");
	assertEqual(formatProgressValue([]), "（空）", "空值展示");
	assertEqual(formatProgressValue(undefined), "（空）", "缺省展示");

	const advanced = advanceProgressValue(["已筛选"]);
	assertEqual(advanced.changed, true, "已筛选也属于未开发");
	assertEqual(
		JSON.stringify(advanced.value),
		'["2.初步开发"]',
		"提升到初步开发",
	);

	const kept = advanceProgressValue(["4.已报价"]);
	assertEqual(kept.changed, false, "已报价不动");
	assertEqual(JSON.stringify(kept.value), '["4.已报价"]', "原值返回");
});
