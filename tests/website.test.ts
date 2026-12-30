import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	companyEmailDomainFromFrontmatter,
	isWebsiteProperty,
	parseWebsiteValue,
} from "../src/core/website";
import { assert, assertEqual, suite, test } from "./harness";

suite("官网列");

test("识别官网属性名", () => {
	assert(isWebsiteProperty("官网"), "官网");
	assert(isWebsiteProperty("website"), "website");
	assert(isWebsiteProperty("Website Url"), "带空格/大小写");
	assert(isWebsiteProperty("note.官网"), "Bases 的 note. 前缀");
	assert(!isWebsiteProperty("官网备注"), "不做模糊匹配");
	assert(!isWebsiteProperty("地区"), "其它属性不受影响");
});

test("补全协议并保留展示文字", () => {
	assertEqual(
		parseWebsiteValue("https://r5outcomes.com"),
		{ text: "https://r5outcomes.com", href: "https://r5outcomes.com" },
		"完整地址原样使用",
	);
	assertEqual(
		parseWebsiteValue("survivalperu.com"),
		{ text: "survivalperu.com", href: "https://survivalperu.com" },
		"裸域名补 https://",
	);
	assertEqual(
		parseWebsiteValue("  //example.com/a  "),
		{ text: "//example.com/a", href: "https://example.com/a" },
		"协议相对地址补 https:",
	);
	assertEqual(
		parseWebsiteValue(["", "www.wrist.com"]),
		{ text: "www.wrist.com", href: "https://www.wrist.com" },
		"数组取第一个非空值",
	);
});

test("非网址值按普通文本处理", () => {
	assertEqual(parseWebsiteValue(""), null, "空串");
	assertEqual(parseWebsiteValue(null), null, "null");
	assertEqual(parseWebsiteValue(["", "  "]), null, "全空数组");
	assertEqual(parseWebsiteValue("无"), null, "没有点号的文字");
	assertEqual(parseWebsiteValue("mailto:a@b.com"), null, "其它协议");
	assertEqual(parseWebsiteValue("javascript:alert(1)"), null, "危险协议");
});

test("邮箱里的点号不会被误判成官网", () => {
	assertEqual(parseWebsiteValue("a@b.com"), null, "带 @ 且无协议");
});

test("从官网 frontmatter 取公司邮箱域名", () => {
	assertEqual(
		companyEmailDomainFromFrontmatter({ 官网: "https://www.1000bulbs.com/" }),
		"1000bulbs.com",
		"去协议、www 与路径",
	);
	assertEqual(
		companyEmailDomainFromFrontmatter({ Website: "acme-gloves.com" }),
		"acme-gloves.com",
		"裸域名",
	);
	assertEqual(
		companyEmailDomainFromFrontmatter({ 网址: "https://cbk.pe:8443/x" }),
		"cbk.pe",
		"去端口",
	);
	assertEqual(companyEmailDomainFromFrontmatter({}), "", "没有官网");
	assertEqual(companyEmailDomainFromFrontmatter(null), "", "空 frontmatter");
});

test("工作台和 Bases 两个列表都渲染官网单元格", () => {
	const workbench = readFileSync(
		join("src", "obsidian", "workbench-view.ts"),
		"utf8",
	);
	const bases = readFileSync(join("src", "obsidian", "bases-view.ts"), "utf8");
	assert(
		workbench.includes("renderWebsiteCell"),
		"内置工作台应使用官网单元格",
	);
	assert(bases.includes("renderWebsiteCell"), "Bases 列表也应使用官网单元格");
	const cell = readFileSync(
		join("src", "obsidian", "website-cell.ts"),
		"utf8",
	);
	assert(cell.includes("_blank"), "链接应在新窗口打开");
	assert(cell.includes("copyText"), "复制按钮应复用剪贴板封装");
});
