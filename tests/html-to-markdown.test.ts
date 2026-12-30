import { htmlToMarkdown } from "../src/core/html-to-markdown";
import { assert, assertEqual, suite, test } from "./harness";

suite("HTML → Markdown");

test("段落、换行与列表", () => {
	const html = [
		"<div>第一段<br>换行</div>",
		"<p>第二段</p>",
		"<ul><li>甲</li><li>乙</li></ul>",
	].join("");
	const md = htmlToMarkdown(html);
	assert(md.includes("第一段\n换行"), `换行保留：${JSON.stringify(md)}`);
	assert(md.includes("第二段"), "段落保留");
	assert(md.includes("- 甲") && md.includes("- 乙"), `列表项：${JSON.stringify(md)}`);
});

test("链接与粗斜体", () => {
	const md = htmlToMarkdown(
		'<p>这是 <a href="https://example.com/a">官网</a> 和 <b>粗</b> <i>斜</i></p>',
	);
	assert(md.includes("[官网](https://example.com/a)"), `链接：${md}`);
	assert(md.includes("**粗**"), `粗体：${md}`);
	assert(md.includes("*斜*"), `斜体：${md}`);
});

test("链接细节：javascript 丢掉、文字等于地址时只留地址", () => {
	const md = htmlToMarkdown(
		'<a href="javascript:alert(1)">点我</a> <a href="https://a.com">https://a.com</a>',
	);
	assertEqual(md, "点我 https://a.com", "去掉了 javascript 链接与重复地址");
});

test("内嵌图走 resolveCid，远端图保留 Markdown 图片，解析不到给 warning", () => {
	const warnings: string[] = [];
	const md = htmlToMarkdown(
		'<p>A<img src="cid:logo@x">B<img src="https://cdn.example.com/a.png" alt="图"><img src="cid:missing">C</p>',
		{
			resolveCid: (cid) => (cid === "logo@x" ? "attachments/logo.png" : null),
			onWarning: (message) => warnings.push(message),
		},
	);
	assert(md.includes("![[attachments/logo.png]]"), `内嵌图：${md}`);
	assert(md.includes("![图](https://cdn.example.com/a.png)"), `远端图：${md}`);
	assert(warnings.some((item) => item.includes("cid:missing")), "找不到的 cid 有 warning");
});

test("引用块、实体解码与脚本样式剥离", () => {
	const md = htmlToMarkdown(
		'<style>p{color:red}</style><script>x()</script><blockquote><p>上一封</p><p>原文</p></blockquote><p>a&amp;b &lt;c&gt;</p>',
	);
	assert(md.includes("> 上一封"), `引用前缀：${md}`);
	assert(md.includes("a&b <c>"), `实体解码：${md}`);
	assert(!md.includes("color:red") && !md.includes("x()"), "样式/脚本已去掉");
});

test("空 HTML 与纯文本", () => {
	assertEqual(htmlToMarkdown(""), "", "空串");
	assertEqual(htmlToMarkdown("  <p></p>  "), "", "空段落");
	const md = htmlToMarkdown("<div>  多个   空格\n\n\n\n换行 </div>");
	assert(md.includes("多个 空格"), `空白压缩：${JSON.stringify(md)}`);
	assert(!/\n{3,}/.test(md), "不出现 3 个以上连续换行");
});
