import {
	filterCustomersBySearch,
	matchesWorkbenchSearch,
	websiteSearchTexts,
} from "../src/core/workbench-search";
import { assert, assertEqual, suite, test } from "./harness";

suite("工作台搜索");

const customers = [
	{ name: "Acme Gloves", fm: { 官网: "https://acme-gloves.com" } },
	{ name: "宁波手套厂", fm: { website: "nbshoucha.cn" } },
	{ name: "NoSite", fm: { 地区: "德国" } },
];

test("空查询返回全部", () => {
	assertEqual(filterCustomersBySearch(customers, "").length, 3, "空查询");
	assertEqual(filterCustomersBySearch(customers, "   ").length, 3, "空白查询");
});

test("匹配客户名（文件名）", () => {
	assert(
		matchesWorkbenchSearch(customers[0]!, "acme"),
		"大小写不敏感的子串 + 字符顺序匹配",
	);
	assert(matchesWorkbenchSearch(customers[1]!, "手套"), "中文名");
	assert(!matchesWorkbenchSearch(customers[2]!, "手套"), "不匹配人名");
});

test("匹配官网（含裸域名与协议补全）", () => {
	assert(matchesWorkbenchSearch(customers[0]!, "gloves.com"), "官网子串");
	assert(matchesWorkbenchSearch(customers[0]!, "https://acme"), "完整地址");
	assert(matchesWorkbenchSearch(customers[1]!, "nbshoucha"), "裸域名");
	assert(
		matchesWorkbenchSearch(customers[1]!, "https://nbshoucha.cn"),
		"补全协议后的链接也能匹配",
	);
	assert(!matchesWorkbenchSearch(customers[2]!, "nbshoucha"), "非官网属性不参与");
});

test("只取官网属性值", () => {
	assertEqual(
		websiteSearchTexts({ 官网: "a.com", 地区: "美国", 网址: ["b.com", ""] }).length,
		4,
		"官网/网址 + 补全协议",
	);
	assertEqual(websiteSearchTexts({ 官网备注: "a.com" }).length, 0, "不做模糊键名");
});

test("过滤结果保持顺序", () => {
	const result = filterCustomersBySearch(customers, "c");
	assertEqual(
		result.map((item) => item.name),
		["Acme Gloves", "宁波手套厂"],
		"顺序",
	);
});
