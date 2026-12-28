import {
	columnPreferencesFromState,
	reorderShownColumns,
	resolveColumnPickerState,
	toggleColumnInState,
} from "../src/core/column-preferences";
import { assertEqual, suite, test } from "./harness";

const ALL_KEYS = ["客户类型", "地区", "fit", "跟进次数", "官网", "tags"];
const DEFAULTS = ["客户类型", "地区", "fit"];

suite("工作台属性列选择");

test("未自定义时沿用默认列，其余属性在隐藏区", () => {
	const state = resolveColumnPickerState(ALL_KEYS, null, DEFAULTS);
	assertEqual(
		state.shown.map((item) => item.key),
		["客户类型", "地区", "fit"],
		"默认列按默认顺序显示",
	);
	assertEqual(
		state.hidden.map((item) => item.key),
		["跟进次数", "官网", "tags"],
		"隐藏属性保持全部属性的顺序",
	);
});

test("已保存的显示顺序优先，未知键丢弃、宽度保留", () => {
	const state = resolveColumnPickerState(
		ALL_KEYS,
		[
			{ key: "fit", visible: true, width: 80 },
			{ key: "已删除属性", visible: true },
			{ key: "官网", visible: true },
			{ key: "地区", visible: false },
			{ key: "tags", visible: true },
		],
		DEFAULTS,
	);
	assertEqual(
		state.shown.map((item) => item.key),
		["fit", "官网", "tags"],
		"只保留仍存在的属性并维持用户顺序",
	);
	assertEqual(state.shown[0]?.width, 80, "显示列保留原宽度");
	assertEqual(
		state.hidden.map((item) => item.key),
		["客户类型", "地区", "跟进次数"],
		"未显示的属性按全部属性顺序排列",
	);
});

test("选中隐藏属性时直接排到最前面", () => {
	const initial = resolveColumnPickerState(ALL_KEYS, null, DEFAULTS);
	const next = toggleColumnInState(initial, ALL_KEYS, "官网", true);
	assertEqual(
		next.shown.map((item) => item.key),
		["官网", "客户类型", "地区", "fit"],
		"新勾选的属性成为第一个属性列",
	);
	assertEqual(
		next.hidden.map((item) => item.key),
		["跟进次数", "tags"],
		"从隐藏区移除",
	);
});

test("取消勾选后回到隐藏区且不重复", () => {
	const initial = resolveColumnPickerState(ALL_KEYS, null, DEFAULTS);
	const next = toggleColumnInState(initial, ALL_KEYS, "地区", false);
	assertEqual(
		next.shown.map((item) => item.key),
		["客户类型", "fit"],
		"从显示区移除",
	);
	assertEqual(
		next.hidden.map((item) => item.key),
		["地区", "跟进次数", "官网", "tags"],
		"隐藏区按全部属性顺序插入",
	);
});

test("拖拽排序只调整显示列顺序", () => {
	const initial = resolveColumnPickerState(ALL_KEYS, null, DEFAULTS);
	const next = reorderShownColumns(initial, ["fit", "客户类型", "地区"]);
	assertEqual(
		next.shown.map((item) => item.key),
		["fit", "客户类型", "地区"],
		"按拖拽后的顺序排列",
	);
	assertEqual(
		next.hidden.map((item) => item.key),
		["跟进次数", "官网", "tags"],
		"隐藏属性不受影响",
	);
	const missing = reorderShownColumns(initial, ["fit"]);
	assertEqual(
		missing.shown.map((item) => item.key),
		["fit", "客户类型", "地区"],
		"未出现的显示列保留在末尾，不会丢失",
	);
});

test("保存的偏好显示列在前、隐藏列在后", () => {
	const state = toggleColumnInState(
		resolveColumnPickerState(ALL_KEYS, null, DEFAULTS),
		ALL_KEYS,
		"官网",
		true,
	);
	const prefs = columnPreferencesFromState(state);
	assertEqual(
		prefs.map((item) => [item.key, item.visible]),
		[
			["官网", true],
			["客户类型", true],
			["地区", true],
			["fit", true],
			["跟进次数", false],
			["tags", false],
		],
		"往返保存后仍能还原显示区和隐藏区",
	);
});
