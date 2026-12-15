import {
	escapeHtml,
	markdownToEmailHtml,
	stripImageEmbeds,
} from "../src/core/markdown-html";
import { suite, test, assert, assertEqual } from "./harness";

suite("Markdown → 邮件 HTML");

test("粗体、斜体、删除线、行内代码", () => {
	const html = markdownToEmailHtml(
		"**重要** 和 *斜体* 与 ~~划掉~~ 以及 `code`",
	);
	assert(html.includes("<strong>重要</strong>"), "粗体");
	assert(html.includes("<em>斜体</em>"), "斜体");
	assert(html.includes("<del>划掉</del>"), "删除线");
	assert(html.includes("<code"), "行内代码");
});

test("段落按空行切分，段内换行变 <br>", () => {
	const html = markdownToEmailHtml("第一行\n第二行\n\n第二段");
	assertEqual(
		(html.match(/<p /g) ?? []).length,
		2,
		"两个段落",
	);
	assert(html.includes("第一行<br>第二行"), "段内换行");
});

test("无序列表与有序列表", () => {
	const unordered = markdownToEmailHtml("- 甲\n- 乙");
	assert(unordered.includes("<ul"), "无序列表");
	assertEqual((unordered.match(/<li>/g) ?? []).length, 2, "两个条目");
	const ordered = markdownToEmailHtml("1. 甲\n2. 乙");
	assert(ordered.includes("<ol"), "有序列表");
});

test("链接只接受 http/https/mailto，其它降级为文本", () => {
	const safe = markdownToEmailHtml("[官网](https://example.com)");
	assert(safe.includes('<a href="https://example.com">官网</a>'), "安全链接保留");
	const unsafe = markdownToEmailHtml("[点我](javascript:alert(1))");
	assert(!unsafe.includes("<a "), "危险协议不生成链接");
	assert(unsafe.includes("点我"), "文本保留");
});

test("HTML 特殊字符被转义", () => {
	assertEqual(escapeHtml('<b>&"'), "&lt;b&gt;&amp;&quot;", "转义规则");
	const html = markdownToEmailHtml("a < b && c > d");
	assert(!html.includes("<b "), "正文里的尖括号不成为标签");
	assert(html.includes("&lt;"), "被转义");
});

test("图片通过 resolver 换成 cid，找不到时退回 alt 文本", () => {
	const html = markdownToEmailHtml(
		'看图：![[附件/手套.png]] 和 ![alt](附件/无.png)',
		(target) =>
			target === "附件/手套.png"
				? { src: "cid:eo-image-1", alt: "手套" }
				: null,
	);
	assert(html.includes('src="cid:eo-image-1"'), "cid 引用");
	assert(html.includes('alt="手套"'), "alt 用文件名");
	assert(html.includes("alt") || html.includes("无.png"), "找不到的图退化成文本");
	assert(!html.includes("cid:eo-image-2"), "没有多分配 cid");
});

test("标题、引用、分隔线", () => {
	const html = markdownToEmailHtml("## 小标题\n\n> 引用一行\n\n---");
	assert(html.includes("<h2"), "二级标题");
	assert(html.includes("<blockquote"), "引用");
	assert(html.includes("<hr"), "分隔线");
});

test("裸链接自动变成 a 标签", () => {
	const html = markdownToEmailHtml("详见 https://example.com/catalog");
	assert(html.includes('<a href="https://example.com/catalog">'), "自动链接");
});

test("纯文本 part 去掉图片嵌入，保留其它 Markdown", () => {
	const body = "Hola,\n\n![[附件/手套.png]]\n**重要**内容\n";
	const stripped = stripImageEmbeds(body);
	assert(!stripped.includes("![["), "图片嵌入被移除");
	assert(stripped.includes("**重要**"), "强调符号保留");
	assert(stripped.includes("Hola,"), "正文保留");
});

test("不会死循环：单个星号、空内容、只有图片", () => {
	assertEqual(markdownToEmailHtml("").includes("<div"), true, "空内容也有容器");
	assertEqual(markdownToEmailHtml("*").includes("<div"), true, "单星号不挂");
	assertEqual(
		markdownToEmailHtml("**").includes("<div"),
		true,
		"不闭合的粗体不挂",
	);
});


test("普通 [[双链]] 在邮件里退化成文字，预览可渲染成内部链接", () => {
	const plain = markdownToEmailHtml("详见 [[附件/目录.pdf|产品目录]]");
	assert(!plain.includes("[["), "邮件里不保留双链语法");
	assert(plain.includes("产品目录"), "显示 alias");

	const preview = markdownToEmailHtml(
		"详见 [[附件/目录.pdf|产品目录]] 和 [[缺失]]",
		undefined,
		(target) =>
			target === "附件/目录.pdf"
				? { internal: true, dataHref: "附件/目录.pdf", label: "产品目录" }
				: null,
	);
	assert(preview.includes('class="internal-link"'), "内部链接样式");
	assert(preview.includes('data-href="附件/目录.pdf"'), "带 data-href");
	assert(preview.includes("缺失"), "找不到的链接保留文字");
});

test("非图片的 ![[文件]] 解析失败时退回文字，不生成 img", () => {
	const html = markdownToEmailHtml("![[附件/目录.pdf]]", () => null);
	assert(!html.includes("<img"), "没有图片标签");
	assert(html.includes("附件/目录.pdf"), "保留目标文字");
});

test("纯文本 part 把 [[双链]] 转成显示文字", () => {
	const text = stripImageEmbeds("看 ![[图.png]] 和 [[文件.pdf|目录]]");
	assert(!text.includes("![[") && !text.includes("[[文件"), "去掉双链语法");
	assert(text.includes("目录"), "保留显示文字");
});
