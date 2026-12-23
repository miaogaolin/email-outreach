import {
	advanceProgressValue,
	applyContactLogToFrontmatter,
	applyEffectiveContactProgress,
	CONTACT_LOG_PROGRESS_EFFECTIVE,
	formatContactLogDate,
	formatProgressValue,
	isDormantProgress,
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

test("邮箱标了有效沟通：进度改成 3.有效沟通，且只向前推", () => {
	const empty: Record<string, unknown> = {};
	const r1 = applyEffectiveContactProgress(empty);
	assertEqual(r1.changed, true, "空进度要写");
	assertEqual(
		JSON.stringify(empty["进度"]),
		JSON.stringify([CONTACT_LOG_PROGRESS_EFFECTIVE]),
		"空值按数组写",
	);

	const asString: Record<string, unknown> = { 进度: "1.未开发" };
	applyEffectiveContactProgress(asString);
	assertEqual(asString["进度"], CONTACT_LOG_PROGRESS_EFFECTIVE, "字符串保持字符串");

	const fromFirst: Record<string, unknown> = { 进度: ["2.初步开发"] };
	const r2 = applyEffectiveContactProgress(fromFirst);
	assertEqual(r2.changed, true, "初步开发可提升到有效沟通");
	assertEqual(JSON.stringify(fromFirst["进度"]), JSON.stringify(["3.有效沟通"]), "数组保持数组");

	const already: Record<string, unknown> = { 进度: ["3.有效沟通"] };
	assertEqual(applyEffectiveContactProgress(already).changed, false, "已是有效沟通不动");

	const quoted: Record<string, unknown> = { 进度: ["4.已报价"] };
	assertEqual(applyEffectiveContactProgress(quoted).changed, false, "报价不回退");
	assertEqual(JSON.stringify(quoted["进度"]), JSON.stringify(["4.已报价"]), "原值不变");

	const stopped: Record<string, unknown> = { 进度: ["不开发"] };
	assertEqual(applyEffectiveContactProgress(stopped).changed, false, "人工结论不动");
});

test("isDormantProgress：有效沟通及之后的阶段（或人工结论）不再联系", () => {
	for (const value of [
		undefined,
		null,
		"",
		[],
		["0.待筛选"],
		["1.待开发"],
		["已筛选"],
		["2.初步开发"],
		["2.初步开发", "已筛选"],
	]) {
		assertEqual(isDormantProgress(value), false, `仍在开发阶段：${JSON.stringify(value)}`);
	}
	for (const value of [
		"3.有效沟通",
		["3.有效沟通"],
		["4.已报价"],
		["5.已寄样"],
		"不开发",
		["2.初步开发", "4.已报价"],
	]) {
		assertEqual(isDormantProgress(value), true, `已过开发阶段：${JSON.stringify(value)}`);
	}
});
