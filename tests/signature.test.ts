import {
	htmlToPlainText,
	MAX_SIGNATURE_CHARS,
	normalizeSignatureHtml,
	prepareSignature,
	SIGNATURE_TEXT_SEPARATOR,
} from "../src/core/signature";
import { suite, test, assert, assertEqual } from "./harness";

const SIGNATURE = `<table style="font-size: 14px; color: #333;">
<tbody>
<tr>
<td>
<div style="margin-bottom: 12px;"><span style="font-weight: bold;">Zoe Zhang</span> <span>|</span> <span>Business Development Manager&nbsp;</span></div>
<div>Xi'an PPE Max Co., Ltd</div>
<div style="line-height: 1.6;">
<div>🌐 <a href="https://www.ppemax.com/">www.ppemax.com</a> 📧 sales8@ppemax.com</div>
<div>📞 Tel/WhatsApp: +86 18113979276 💬 WeChat: PPEMAX</div>
</div>
</td>
</tr>
</tbody>
</table>`;

suite("邮件签名");

test("htmlToPlainText 保留信息、去掉标签与空行", () => {
	const text = htmlToPlainText(SIGNATURE);
	assert(text.includes("Zoe Zhang"), "姓名");
	assert(text.includes("Business Development Manager"), "职位");
	assert(text.includes("Xi'an PPE Max Co., Ltd"), "公司");
	assert(text.includes("www.ppemax.com"), "网址");
	assert(text.includes("sales8@ppemax.com"), "邮箱");
	assert(text.includes("Tel/WhatsApp: +86 18113979276"), "电话");
	assert(!text.includes("<"), "没有残留标签");
	assert(!text.includes("&nbsp;"), "实体已解码");
	assert(!/\n{2,}/.test(text), "没有连续空行");
	const lines = text.split("\n");
	assert(lines.length >= 4, `应拆成多行（实际 ${lines.length} 行：${lines.join(" | ")}）`);
});

test("br 与块级标签都能断行", () => {
	assertEqual(htmlToPlainText("a<br>b"), "a\nb", "br");
	assertEqual(htmlToPlainText("<p>a</p><p>b</p>"), "a\nb", "段落");
	assertEqual(htmlToPlainText("<div>a</div><div>b</div>"), "a\nb", "div");
});

test("script / style / on* 被剥掉", () => {
	const html = normalizeSignatureHtml(
		`<div onclick="alert(1)">ok</div><script>alert(2)</script><style>.x{}</style>`,
	);
	assert(html.includes("ok"), "内容保留");
	assert(!/script/i.test(html), "script 被移除");
	assert(!/style=/i.test(html), "内联 style 属性以外的 style 标签被移除");
	assert(!/onclick/i.test(html), "事件属性被移除");
});

test("prepareSignature：空签名关闭，正常签名带纯文本版", () => {
	assertEqual(prepareSignature("   ").enabled, false, "空白即关闭");
	assertEqual(prepareSignature("").html, "", "空 HTML");
	const prepared = prepareSignature(SIGNATURE);
	assertEqual(prepared.enabled, true, "正常签名启用");
	assert(prepared.text.includes("Zoe Zhang"), "纯文本版包含姓名");
	assertEqual(SIGNATURE_TEXT_SEPARATOR, "-- ", "分隔符固定");
});

test("超长签名被截断", () => {
	const huge = `<div>${"x".repeat(MAX_SIGNATURE_CHARS + 100)}</div>`;
	const html = normalizeSignatureHtml(huge);
	assert(html.length <= MAX_SIGNATURE_CHARS, `截断到 ${MAX_SIGNATURE_CHARS}（实际 ${html.length}）`);
});
