import { base64OfUtf8, utf8Encode } from "../src/core/base64";
import {
	formatInboxTime,
	padInsertBlock,
	parseAddress,
	parseHeaderSummary,
	parseInboxMessage,
	renderInboxInsertBlock,
	stripSignatureAndQuotes,
} from "../src/core/inbox-message";
import { assert, assertEqual, suite, test } from "./harness";

const CRLF = "\r\n";

function joinLines(lines: string[]): string {
	return lines.join(CRLF);
}

const SIMPLE_HEADER = [
	"From: =?UTF-8?B?" + base64OfUtf8("张三") + "?= <zhang@example.com>",
	"To: zoe@our.com",
	"Subject: =?UTF-8?B?" + base64OfUtf8("回复：报价单") + "?=",
	"Date: Tue, 10 Feb 2026 02:00:00 +0000",
].join(CRLF);

suite("收件箱邮件解析");

test("信头摘要：RFC2047 主题 + 发件人拆分 + 时间", () => {
	const summary = parseHeaderSummary(`${SIMPLE_HEADER}${CRLF}${CRLF}`);
	assertEqual(summary.subject, "回复：报价单", "主题解码");
	assertEqual(summary.fromName, "张三", "发件人名字");
	assertEqual(summary.fromEmail, "zhang@example.com", "发件人邮箱");
	assertEqual(
		summary.dateMs,
		Date.parse("Tue, 10 Feb 2026 02:00:00 +0000"),
		"Date 头转毫秒",
	);
	const bare = parseAddress("someone@example.com");
	assertEqual(bare.email, "someone@example.com", "裸地址");
	assertEqual(bare.name, "", "裸地址没有名字");
	assertEqual(parseHeaderSummary("Subject: 无日期\r\n\r\n").dateMs, 0, "没有 Date 时给 0");
});

test("纯文本正文 + base64 附件 + 去掉签名尾巴", () => {
	const pdf = "%PDF-1.4 test";
	const raw = joinLines([
		"From: Zhang <zhang@example.com>",
		"Subject: Quote",
		"Date: Tue, 10 Feb 2026 02:00:00 +0000",
		'Content-Type: multipart/mixed; boundary="b1"',
		"",
		"--b1",
		'Content-Type: text/plain; charset="utf-8"',
		"",
		"Hello, please see attached.",
		"Thanks,",
		"--",
		"Zhang San",
		"Sales Manager",
		"",
		"--b1",
		'Content-Type: application/pdf; name="quote.pdf"',
		"Content-Transfer-Encoding: base64",
		'Content-Disposition: attachment; filename="quote.pdf"',
		"",
		base64OfUtf8(pdf),
		"--b1--",
		"",
	]);
	const parsed = parseInboxMessage(raw);
	assertEqual(parsed.bodySource, "plain", "优先纯文本");
	assertEqual(
		parsed.body,
		"Hello, please see attached.\nThanks,",
		`签名被切掉：${JSON.stringify(parsed.body)}`,
	);
	assertEqual(parsed.removedSignature, true, "标记去掉了签名");
	assertEqual(parsed.attachmentPaths.length, 1, "有 1 个附件");
	assertEqual(parsed.attachmentPaths[0], "attachments/quote.pdf", "附件路径");
	const file = parsed.files[0]!;
	assertEqual(file.bytes.length, utf8Encode(pdf).length, "附件字节长度");
	assertEqual(
		file.bytes[0],
		utf8Encode(pdf)[0],
		"附件字节内容解出来了",
	);
});

test("HTML 正文里的 cid 内嵌图在原位置写成 ![[…]] 双链", () => {
	const png = base64OfUtf8("PNGDATA");
	const raw = joinLines([
		"From: Zhang <zhang@example.com>",
		"Subject: Pic",
		"Date: Tue, 10 Feb 2026 02:00:00 +0000",
		'Content-Type: multipart/related; boundary="br"',
		"",
		"--br",
		'Content-Type: text/html; charset="utf-8"',
		"",
		"<p>看图：</p><p><img src=\"cid:img1@x\"></p><p>就这样</p>",
		"--br",
		"Content-Type: image/png",
		"Content-Transfer-Encoding: base64",
		"Content-ID: <img1@x>",
		'Content-Disposition: inline; filename="shot.png"',
		"",
		png,
		"--br--",
		"",
	]);
	const parsed = parseInboxMessage(raw);
	assertEqual(parsed.bodySource, "html", "没有纯文本时用 HTML");
	assert(parsed.body.includes("![[attachments/shot.png]]"), `正文里嵌出双链：${parsed.body}`);
	assert(
		parsed.body.indexOf("看图：") < parsed.body.indexOf("![[attachments/shot.png]]"),
		"图在原来的位置",
	);
	assertEqual(parsed.embeddedPaths[0], "attachments/shot.png", "记为已嵌出");
	assertEqual(parsed.attachmentPaths.length, 0, "已嵌出的内嵌图不重复进附件行");
	assertEqual(parsed.files.length, 1, "文件仍可落盘");
	assert(parsed.files[0]!.inline, "标记为内嵌图");
});

test("正文没用到的内嵌图 / RFC2231 文件名 / 重名去重", () => {
	const raw = joinLines([
		"From: Zhang <zhang@example.com>",
		"Subject: Files",
		"Date: Tue, 10 Feb 2026 02:00:00 +0000",
		'Content-Type: multipart/mixed; boundary="m"',
		"",
		"--m",
		'Content-Type: text/plain; charset="utf-8"',
		"",
		"正文",
		"--m",
		"Content-Type: application/pdf",
		"Content-Transfer-Encoding: base64",
		"Content-Disposition: attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87.pdf",
		"",
		base64OfUtf8("one"),
		"--m",
		"Content-Type: application/pdf",
		"Content-Transfer-Encoding: base64",
		'Content-Disposition: attachment; filename="中文.pdf"',
		"",
		base64OfUtf8("two"),
		"--m",
		"Content-Type: image/png",
		"Content-Transfer-Encoding: base64",
		"Content-ID: <unused@x>",
		"Content-Disposition: inline",
		"",
		base64OfUtf8("png"),
		"--m--",
		"",
	]);
	const parsed = parseInboxMessage(raw);
	assertEqual(parsed.attachmentPaths.length, 3, "两个附件 + 一个没嵌出的内嵌图");
	assertEqual(parsed.attachmentPaths[0], "attachments/中文.pdf", "RFC2231 文件名解码");
	assertEqual(parsed.attachmentPaths[1], "attachments/中文-2.pdf", "重名自动加序号");
	assert(
		/^attachments\/图片-\d+\.png$/.test(parsed.attachmentPaths[2] ?? ""),
		`没名字的内嵌图给默认名：${parsed.attachmentPaths[2]}`,
	);
});

test("引用历史剪掉（含引文里我方的签名），裁完为空则保留原文", () => {
	const input = [
		"Hi Zoe,",
		"",
		"Please send the price list.",
		"",
		"在 2026年2月10日 10:00，Zoe <zoe@our.com> 写道：",
		"> old message",
		"> -- ",
		"> Zoe Zhang",
	].join("\n");
	const stripped = stripSignatureAndQuotes(input);
	assertEqual(
		stripped.text,
		"Hi Zoe,\n\nPlease send the price list.",
		"只留新写的部分",
	);
	assertEqual(stripped.removedQuote, true, "标记去掉了引用");
	assertEqual(stripped.removedSignature, false, "没有签名分隔符");

	const gtOnly = stripSignatureAndQuotes("正文\n\n> 引用一\n> 引用二");
	assertEqual(gtOnly.text, "正文", "结尾整段 `>` 引用剪掉");

	const onlyQuote = stripSignatureAndQuotes("On Mon, Zoe wrote:\n> hi");
	assertEqual(onlyQuote.text, "On Mon, Zoe wrote:\n> hi", "裁完为空时保留原文");
	assert(onlyQuote.warning !== undefined, "给出 warning");
});

test("我方签名兜底与手机尾巴", () => {
	const own = stripSignatureAndQuotes("正文内容\nZoe Zhang\nSales Manager", {
		ownSignatureText: "Zoe Zhang\nSales Manager",
	});
	assertEqual(own.text, "正文内容", "结尾是我方签名就切掉");
	assertEqual(own.removedSignature, true, "标记去掉签名");

	const mobile = stripSignatureAndQuotes("好的，谢谢\n\n发自我的iPhone");
	assertEqual(mobile.text, "好的，谢谢", "手机尾巴剪掉");
	assertEqual(mobile.removedSignature, true, "标记去掉了签名");
});

test("结尾的联系方式签名块（姓名 / 公司 / Email / Tel / Web）整块剪掉，不动正文里的称呼", () => {
	const input = [
		"Buen dia.",
		"",
		"Revisamos el producto y nos llama demasiado la atención, queremos ser proveedores de ustedes.",
		"",
		"Saludos.",
		"",
		"\uFFFC",
		"",
		"Cotizaciones",
		"CSI Honduras",
		"Consultores y Soluciones Integrales",
		"Email: cotizaciones@csihonduras.com <mailto:cotizaciones@csihonduras.com>",
		"Tel.: +504 8792-1620 <tel:+50487921620>",
		"Web: csihonduras.com <https://csihonduras.com/>",
	].join("\n");
	const stripped = stripSignatureAndQuotes(input);
	assertEqual(stripped.removedSignature, true, "标记去掉了签名");
	assert(stripped.text.endsWith("Saludos."), `正文结尾保留称呼：${JSON.stringify(stripped.text)}`);
	assert(!stripped.text.includes("CSI Honduras"), "公司名一起剪掉");
	assert(!stripped.text.includes("mailto:"), "Email 行剪掉");
	assert(stripped.text.includes("Revisamos el producto"), "正文没被动");
});

test("正文里的邮箱 / 电话行不会被当成签名（后面还有正文）", () => {
	const input = [
		"请发到这个邮箱：",
		"Email: buyer@example.com",
		"",
		"另外报价单里请写 FOB 价格，我们下周就要下单。",
	].join("\n");
	const stripped = stripSignatureAndQuotes(input);
	assert(
		stripped.text.includes("Email: buyer@example.com"),
		`签名块后面还有正文时不动：${JSON.stringify(stripped.text)}`,
	);
	assert(
		stripped.text.includes("FOB"),
		"后面的正文保留",
	);
});

test("插入块：主题 / 发件人 / 时间 / 附件 / 正文", () => {
	const block = renderInboxInsertBlock({
		subject: "回复：报价单",
		fromName: "张三",
		fromEmail: "zhang@example.com",
		timeText: "2026-02-10 10:00",
		body: "正文内容",
		attachmentPaths: ["attachments/quote.pdf", "attachments/中文.pdf"],
	});
	assertEqual(
		block,
		[
			"- 发件人：张三 <zhang@example.com>",
			"- 时间：2026-02-10 10:00",
			"- 主题：回复：报价单",
			"- 附件：[[attachments/quote.pdf]], [[attachments/中文.pdf]]",
			"",
			"正文内容",
		].join("\n"),
		"完整块（不写标题）",
	);

	const noAttachments = renderInboxInsertBlock({
		subject: "",
		fromEmail: "zhang@example.com",
		timeText: "2026-02-10 10:00",
		body: "只有正文",
	});
	assert(!noAttachments.includes("- 附件："), "没有附件就不写附件行");
	assert(noAttachments.includes("- 发件人：zhang@example.com"), "没有名字只写地址");
	assert(noAttachments.includes("（无主题）"), "空主题给默认占位");

	assertEqual(
		padInsertBlock("BLOCK", "已有正文"),
		"\n\nBLOCK\n\n",
		"行中间插入前后各留空行",
	);
	assertEqual(padInsertBlock("BLOCK", ""), "\nBLOCK\n", "空行处插入只补一行");
});

test("时间按客户时区显示", () => {
	const ms = Date.parse("2026-02-10T02:00:00Z");
	assertEqual(formatInboxTime(ms, "Asia/Shanghai"), "2026-02-10 10:00", "北京时间");
	assertEqual(formatInboxTime(ms, "America/New_York"), "2026-02-09 21:00", "纽约时间");
	assertEqual(formatInboxTime(ms, "Not/AZone"), "2026-02-10 10:00", "时区非法回退北京时间");
});
