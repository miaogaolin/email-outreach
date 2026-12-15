import {
	analyzeBodyWikiLinks,
	bodyWikiLinkDisplayText,
	extractBodyWikiLinks,
	replaceWikiLinkToken,
	wikiLinkTokenAt,
} from "../src/core/body-links";
import { suite, test, assert, assertEqual } from "./harness";

suite("正文双链：解析与检查");

test("同时识别 ![[...]] 与 [[...]]、alias 和 heading", () => {
	const refs = extractBodyWikiLinks(
		"看图 ![[附件/手套.png|手套]]，以及 [[文件/目录.pdf#第2页|目录]]。",
	);
	assertEqual(refs.length, 2, "两条引用");
	assertEqual(refs[0]?.embed, true, "第一条是嵌入");
	assertEqual(refs[0]?.target, "附件/手套.png", "嵌入目标");
	assertEqual(refs[0]?.alias, "手套", "嵌入 alias");
	assertEqual(refs[1]?.embed, false, "第二条是普通链接");
	assertEqual(refs[1]?.target, "文件/目录.pdf", "链接目标去掉 heading");
	assertEqual(refs[1]?.heading, "第2页", "保留 heading");
	assertEqual(bodyWikiLinkDisplayText(refs[1]!), "目录", "显示 alias");
});

test("检查结果区分内嵌图片、非图片嵌入和找不到的引用", () => {
	const files: Record<string, string> = {
		"附件/手套.png": "附件/手套.png",
		"附件/目录.pdf": "附件/目录.pdf",
	};
	const checks = analyzeBodyWikiLinks(
		"![[附件/手套.png]]\n![[附件/目录.pdf]]\n[[不存在]]\n[[附件/手套.png]]",
		(target) => files[target] ?? null,
	);
	assertEqual(checks.length, 4, "四条检查");
	assert(checks[0]!.level === "ok" && checks[0]!.isImage, "存在图片 ok");
	assert(checks[1]!.level === "warning" && !checks[1]!.isImage, "非图片嵌入要提示");
	assert(checks[2]!.level === "warning", "找不到的链接要提示");
	assert(checks[3]!.level === "ok" && checks[3]!.isImage, "图片链接 ok");
});

suite("正文双链：模糊补全 token");

test("光标在 [[ / ![[ 后面时能算出查询与替换范围", () => {
	const embed = wikiLinkTokenAt("hello ![[附件/手", 13);
	assert(embed !== null, "识别 ![[ 输入");
	assertEqual(embed?.embed, true, "embed 标记");
	assertEqual(embed?.query, "附件/手", "查询内容");

	const link = wikiLinkTokenAt("看 [[目录.pdf]]", 10);
	assert(link !== null, "识别 [[ 输入");
	assertEqual(link?.embed, false, "普通链接");
	assertEqual(link?.query, "目录.pdf", "查询内容");
	assertEqual(link?.end, 12, "紧跟的 ]] 一并替换");

	const notLink = wikiLinkTokenAt("普通文本", 4);
	assertEqual(notLink, null, "不是双链时返回 null");
});

test("选中候选后同时保留 ![[]] / [[]] 两种写法", () => {
	const embed = replaceWikiLinkToken("hi\n![[手套", 8, "附件/手套.png");
	assertEqual(embed.text, "hi\n![[附件/手套.png]]", "embed 写回");
	assertEqual(embed.caret, embed.text.length, "光标在末尾");

	const link = replaceWikiLinkToken("看 [[目", 5, "附件/目录.pdf");
	assertEqual(link.text, "看 [[附件/目录.pdf]]", "普通链接写回");
});
