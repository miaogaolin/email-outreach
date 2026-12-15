import {
	attachmentInputTokenAt,
	buildAttachmentCatalog,
	extractKnowledgeFileRefs,
	MAX_ATTACHMENTS,
	normalizeAttachmentPath,
	parseAIAttachments,
	replaceAttachmentInputToken,
	parseAttachmentLinks,
	stripMissingBodyImages,
	toAttachmentLinks,
} from "../src/core/attachments";
import { suite, test, assert, assertEqual } from "./harness";

const FILES = new Set(["附件/a.pdf", "附件/b.pdf", "附件/手套.png"]);

function resolve(path: string): string | null {
	return FILES.has(path) ? path : null;
}

suite("附件：路径与解析");

test("normalizeAttachmentPath 去掉各种包装", () => {
	assertEqual(normalizeAttachmentPath("[[附件/a.pdf]]"), "附件/a.pdf", "双链");
	assertEqual(normalizeAttachmentPath("![[附件/b.pdf|目录]]"), "附件/b.pdf", "带别名的嵌入");
	assertEqual(normalizeAttachmentPath("![](附件/c.pdf)"), "附件/c.pdf", "markdown 图片");
	assertEqual(normalizeAttachmentPath("./附件//d.pdf"), "附件/d.pdf", "相对路径与重复斜杠");
	assertEqual(normalizeAttachmentPath("附件\\e.pdf"), "附件/e.pdf", "反斜杠");
	assertEqual(normalizeAttachmentPath("   "), "", "空白");
});

test("toAttachmentLinks 渲染成双链", () => {
	assertEqual(
		toAttachmentLinks(["附件/a.pdf", "[[附件/b.pdf]]"]),
		["[[附件/a.pdf]]", "[[附件/b.pdf]]"],
		"统一成双链",
	);
	assertEqual(toAttachmentLinks(["", "  "]), [], "空值丢弃");
});

test("parseAttachmentLinks 解析邮件块元数据", () => {
	assertEqual(
		parseAttachmentLinks("[[附件/a.pdf]], [[附件/b.pdf|目录]]; 附件/手套.png"),
		["附件/a.pdf", "附件/b.pdf", "附件/手套.png"],
		"逗号分号与别名",
	);
	assertEqual(
		parseAttachmentLinks("附件/a.pdf，附件/a.pdf"),
		["附件/a.pdf"],
		"去重",
	);
	assertEqual(parseAttachmentLinks(null), [], "null 安全");
});

test("parseAIAttachments 容忍多种形态并校验存在性", () => {
	const list = parseAIAttachments(
		["附件/a.pdf", { path: "附件/b.pdf" }, "附件/不存在.pdf", "附件/a.pdf"],
		resolve,
	);
	assertEqual(list.paths, ["附件/a.pdf", "附件/b.pdf"], "丢弃不存在与重复");
	assert(
		list.warnings.some((warning) => warning.includes("不存在")),
		"缺失文件要有告警",
	);

	assertEqual(
		parseAIAttachments("附件/手套.png", resolve).paths,
		["附件/手套.png"],
		"单个字符串",
	);
	assertEqual(parseAIAttachments(undefined, resolve).paths, [], "缺失字段");
	assertEqual(parseAIAttachments(123, resolve).paths, [], "非法类型");
});

test("parseAIAttachments 超过上限时截断", () => {
	const many = Array.from({ length: MAX_ATTACHMENTS + 3 }, (_v, index) => `附件/${index}.pdf`);
	const parsed = parseAIAttachments(many, (path) => path);
	assertEqual(parsed.paths.length, MAX_ATTACHMENTS, "截断到上限");
	assert(
		parsed.warnings.some((warning) => warning.includes("超过")),
		"要有超量告警",
	);
});

suite("附件：正文图片与候选清单");

test("stripMissingBodyImages 只移除解析不到的图片", () => {
	const body = "Hola,\n\n![[附件/手套.png]]\n\n![[附件/不存在.png]]\n\n![[某篇笔记]]\n\nZoe";
	const result = stripMissingBodyImages(body, resolve);
	assert(!result.body.includes("不存在.png"), "缺失图片被移除");
	assert(result.body.includes("![[附件/手套.png]]"), "存在的图片保留");
	assert(result.body.includes("![[某篇笔记]]"), "非图片嵌入保留（渲染时退化成文本）");
	assertEqual(result.removed, ["附件/不存在.png"], "报告移除项");
});

test("extractKnowledgeFileRefs 只挑带扩展名的引用", () => {
	const text = [
		"发目录时带 [[附件/PPEMAX-目录.pdf]]",
		"图用 ![[附件/工厂.png]]",
		"参考 [[某篇笔记]] 与 [[附件/nope]]",
	].join("\n");
	assertEqual(
		extractKnowledgeFileRefs(text),
		["附件/PPEMAX-目录.pdf", "附件/工厂.png"],
		"只保留像附件的引用",
	);
});

test("buildAttachmentCatalog 合并去重、排除 md、排序并截断", () => {
	const catalog = buildAttachmentCatalog({
		dirFiles: ["附件/b.pdf", "附件/a.pdf", "附件/说明.md"],
		knowledgeFiles: ["附件/a.pdf", "附件/c.pdf"],
	});
	assertEqual(catalog, ["附件/a.pdf", "附件/b.pdf", "附件/c.pdf"], "去重排序");

	const limited = buildAttachmentCatalog({
		dirFiles: ["附件/c.pdf", "附件/a.pdf", "附件/b.pdf"],
		limit: 2,
	});
	assertEqual(limited, ["附件/a.pdf", "附件/b.pdf"], "按 limit 截断");
	assert(catalog.length <= 80, "默认上限");
});


suite("附件输入框：多附件模糊 token");

test("attachmentInputTokenAt 支持逗号分隔并去掉双链包装", () => {
	const value = "[[附件/目录.pdf]], [[附件/手";
	const token = attachmentInputTokenAt(value, value.length);
	assert(token !== null, "有 token");
	assertEqual(token?.query, "附件/手", "查询去掉 [[");
	const first = attachmentInputTokenAt(value, 4);
	assertEqual(first?.query, "附件/目录.pdf", "光标在第一条内");
});

test("replaceAttachmentInputToken 只替换当前条目并保留其它附件", () => {
	const value = "[[附件/目录.pdf]], [[附件/手";
	const next = replaceAttachmentInputToken(value, value.length, "附件/手套.png");
	assertEqual(
		next.value,
		"[[附件/目录.pdf]], [[附件/手套.png]]",
		"保留第一条，当前条目写成双链",
	);
	assertEqual(next.caret, next.value.length, "光标到末尾");

	const empty = replaceAttachmentInputToken("", 0, "附件/目录.pdf");
	assertEqual(empty.value, "[[附件/目录.pdf]]", "空输入直接写双链");
});
