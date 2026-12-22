import {
	dsnStatusToStatus,
	isBounceMessage,
	parseBounceReport,
} from "../src/core/bounce-report";
import {
	advanceBounceCursor,
	bounceAccountKey,
	bounceScanCursor,
	clampBounceLookbackDays,
	emptyBounceCheckState,
	firstLookbackDate,
	nextUidCursor,
	parseBounceCheckState,
	recentlySentRecipients,
	serializeBounceCheckState,
	touchBounceCheck,
} from "../src/core/bounce-state";
import { assert, assertEqual, suite, test } from "./harness";

const NETEASE_NDR = [
	"From: MAILER-DAEMON@163.com",
	"To: zoe@163.com",
	"Subject: Undelivered Mail Returned to Sender",
	"MIME-Version: 1.0",
	"Content-Type: multipart/report; report-type=delivery-status; boundary=\"B1\"",
	"",
	"--B1",
	"Content-Type: message/delivery-status",
	"",
	"Reporting-MTA: dns; mx163.163.com",
	"",
	"Final-Recipient: rfc822; nobody@example.com",
	"Action: failed",
	"Status: 5.1.1",
	"Diagnostic-Code: smtp; 550 User not found",
	"",
	"--B1--",
	"",
].join("\r\n");

const QQ_NDR = [
	"From: postmaster@qq.com",
	"Subject: 系统退信",
	"Content-Type: multipart/report; report-type=delivery-status",
	"",
	"Final-Recipient: rfc822; full@example.com",
	"Action: failed",
	"Status: 5.2.2",
	"",
	"Final-Recipient: rfc822; policy@example.com",
	"Action: failed",
	"Status: 5.7.1",
	"Diagnostic-Code: smtp; 550 5.7.1 Recipient address rejected",
	"",
].join("\r\n");

const NEWSLETTER = [
	"From: news@example.com",
	"Subject: Weekly digest",
	"Content-Type: text/plain",
	"",
	"Hello, this is a newsletter.",
	"",
].join("\r\n");

suite("退信（NDR）识别");

test("DSN Status 映射到邮箱状态", () => {
	assertEqual(dsnStatusToStatus("5.1.1"), "不存在", "5.1.1");
	assertEqual(dsnStatusToStatus("5.1.10"), "不存在", "5.1.10");
	assertEqual(dsnStatusToStatus("5.2.1"), "失效", "5.2.1 停用归失效");
	assertEqual(dsnStatusToStatus("5.2.2"), "已满", "5.2.2");
	assertEqual(dsnStatusToStatus("5.7.1"), "拒收", "5.7.1");
	assertEqual(dsnStatusToStatus("4.4.1"), null, "4xx 临时不标记");
	assertEqual(dsnStatusToStatus(""), null, "空值不标记");
});

test("认出退信，普通邮件不算", () => {
	assertEqual(isBounceMessage(NETEASE_NDR), true, "163 退信");
	assertEqual(isBounceMessage(QQ_NDR), true, "QQ 退信");
	assertEqual(isBounceMessage(NEWSLETTER), false, "订阅邮件不算");
	assertEqual(parseBounceReport(NEWSLETTER).length, 0, "普通邮件解析不出地址");
});

test("163 退信：Final-Recipient + Status 5.1.1 → 不存在", () => {
	const entries = parseBounceReport(NETEASE_NDR);
	assertEqual(entries.length, 1, "一条判定");
	assertEqual(entries[0]!.address, "nobody@example.com", "收件地址");
	assertEqual(entries[0]!.status, "不存在", "状态");
});

test("一封退信里多个收件人各自判定；4xx 不标记", () => {
	const entries = parseBounceReport(QQ_NDR);
	assertEqual(
		entries.map((item) => `${item.address}:${item.status}`),
		["full@example.com:已满", "policy@example.com:拒收"],
		"逐条判定",
	);
	const delayed = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Delayed delivery",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; slow@example.com",
		"Action: delayed",
		"Status: 4.4.1",
		"",
	].join("\r\n");
	assertEqual(parseBounceReport(delayed).length, 0, "delayed / 4xx 不标记");
});

test("发件侧/内容级拒收永不标记（554 DT:SPM）", () => {
	const spam = [
		"From: MAILER-DAEMON@163.com",
		"Subject: Undelivered Mail Returned to Sender",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; buyer@example.com",
		"Action: failed",
		"Status: 5.7.1",
		"Diagnostic-Code: smtp; 554 DT:SPM 163 smtp10, please see http://mail.163.com/help",
		"",
	].join("\r\n");
	assertEqual(parseBounceReport(spam).length, 0, "内容反垃圾不算地址失效");
});

test("Status 看不懂时用 Diagnostic-Code 兜底", () => {
	const ndr = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Mail delivery failed",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; gone@example.com",
		"Action: failed",
		"Status: 5.0.0",
		"Diagnostic-Code: smtp; 550 5.1.1 User unknown",
		"",
	].join("\r\n");
	const entries = parseBounceReport(ndr);
	assertEqual(entries.length, 1, "兜底判出一条");
	assertEqual(entries[0]!.status, "不存在", "按 Diagnostic-Code 分类");
});

test("没有 delivery-status 时的纯文本兜底", () => {
	const ndr = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Undeliverable: hello",
		"Content-Type: text/plain",
		"",
		"Your message to dead@example.com could not be delivered: 550 5.1.1 user unknown",
		"",
	].join("\r\n");
	const entries = parseBounceReport(ndr);
	assertEqual(entries.length, 1, "认出一条");
	assertEqual(entries[0]!.address, "dead@example.com", "地址");
	assertEqual(entries[0]!.status, "不存在", "状态");
});

test("Status 5.4.4 没写 Diagnostic-Code 也算失效", () => {
	const ndr = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Undelivered Mail",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; holivieri@avecsecurite.com.ar",
		"Action: failed",
		"Status: 5.4.4",
		"",
	].join("\r\n");
	const entries = parseBounceReport(ndr);
	assertEqual(entries.length, 1, "认出一条");
	assertEqual(entries[0]!.status, "失效", "5.4.4 归失效");

	const temporary = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Delayed Mail",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; slow@example.com",
		"Action: failed",
		"Status: 4.4.3",
		"",
	].join("\r\n");
	assertEqual(parseBounceReport(temporary).length, 0, "4.4.3 临时错误不标记");
});

test("MX / 域名查询失败（Postfix 与中文退信）", () => {
	const postfixText = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Mail delivery failed",
		"Content-Type: text/plain",
		"",
		"<holivieri@avecsecurite.com.ar>: Host or domain name not found. Name service",
		"    error for name=avecsecurite.com.ar type=MX: Host not found, try again",
		"",
	].join("\r\n");
	const postfix = parseBounceReport(postfixText);
	assertEqual(postfix.length, 1, "Postfix 纯文本认出一条");
	assertEqual(postfix[0]!.address, "holivieri@avecsecurite.com.ar", "地址");
	assertEqual(postfix[0]!.status, "失效", "MX 查询失败归失效");

	// 中文「系统退信」：地址与原因分在不同行、且没写 5xx 数字。
	const chineseText = [
		"From: postmaster@qq.com",
		"Subject: 系统退信",
		"Content-Type: text/plain",
		"",
		"您好，您发送的邮件被退回：",
		"发件人：me@myco.com",
		"收件人：holivieri@avecsecurite.com.ar",
		"退信原因：查询不到收件域的MX记录",
		"",
	].join("\r\n");
	const chinese = parseBounceReport(chineseText);
	assertEqual(chinese.length, 1, "中文纯文本认出一条");
	assertEqual(chinese[0]!.address, "holivieri@avecsecurite.com.ar", "只认收件人，不认发件人");
	assertEqual(chinese[0]!.status, "失效", "中文 MX 记录失败归失效");

	// 同一封带 550 5.4.4 的 DSN 也能归失效。
	const dsn = [
		"From: MAILER-DAEMON@qq.com",
		"Subject: 系统退信",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; holivieri@avecsecurite.com.ar",
		"Action: failed",
		"Status: 5.4.4",
		"Diagnostic-Code: smtp; 550 5.4.4 查询不到收件域的MX记录",
		"",
	].join("\r\n");
	const entries = parseBounceReport(dsn);
	assertEqual(entries.length, 1, "DSN 认出一条");
	assertEqual(entries[0]!.status, "失效", "DSN MX 失败归失效");
});

test("纯文本兜底仍然不标记临时错误与发件侧拒收", () => {
	const temporary = [
		"From: MAILER-DAEMON@example.com",
		"Subject: 系统退信",
		"Content-Type: text/plain",
		"",
		"收件人：slow@example.com",
		"退信原因：451 4.4.3 查询不到收件域的MX记录",
		"",
	].join("\r\n");
	assertEqual(parseBounceReport(temporary).length, 0, "4xx 临时 DNS 失败不标记");

	const spacing = [
		"From: MAILER-DAEMON@163.com",
		"Subject: 系统退信",
		"Content-Type: text/plain",
		"",
		"收件人：blocked@example.com",
		"退信原因：550 5.7.1 Client host blocked by SPF",
		"",
	].join("\r\n");
	assertEqual(parseBounceReport(spacing).length, 0, "发件侧拒收不标记");
});

test("纯文本退信：base64 + gb2312 编码的中文退信（网易企业邮常见）", () => {
	const ndr = [
		"From: postmaster@ppemax.com",
		"To: sales8@ppemax.com",
		"Subject: =?gbk?B?z7XNs83L0MU=?=",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=\"gb2312\"",
		"Content-Transfer-Encoding: base64",
		"",
		"xPq6w6OhDQoNCsT6t6LLzbXE08q8/s7et6jLzbTvo6zUrdLyyOfPwqO6DQrK1bz+yMujumhvbGl2",
		"aWVyaUBhdmVjc2VjdXJpdGUuY29tLmFyDQrNy9DF1K3S8qO6sunRr7K7tb3K1bz+0/K1xE1YvMfC",
		"vA0K",
		"",
	].join("\r\n");
	assertEqual(isBounceMessage(ndr), true, "编码过的 Subject 也能认出是退信");
	const entries = parseBounceReport(ndr);
	assertEqual(entries.length, 1, "认出一条");
	assertEqual(entries[0]!.address, "holivieri@avecsecurite.com.ar", "地址");
	assertEqual(entries[0]!.status, "失效", "MX 查询失败归失效");
});

test("纯文本退信：quoted-printable 与 HTML 部分也能认", () => {
	const qp = [
		"From: postmaster@ppemax.com",
		"Subject: 系统退信",
		"Content-Type: text/plain; charset=utf-8",
		"Content-Transfer-Encoding: quoted-printable",
		"",
		"=E6=94=B6=E4=BB=B6=E4=BA=BA=EF=BC=9Aholivieri@avecsecurite.com.ar",
		"=E9=80=80=E4=BF=A1=E5=8E=9F=E5=9B=A0=EF=BC=9A=E6=9F=A5=E8=AF=A2=E4=B8=8D=",
		"=E5=88=B0=E6=94=B6=E4=BB=B6=E5=9F=9F=E7=9A=84MX=E8=AE=B0=E5=BD=95",
		"",
	].join("\r\n");
	const qpEntries = parseBounceReport(qp);
	assertEqual(qpEntries.length, 1, "quoted-printable 认出一条");
	assertEqual(qpEntries[0]!.address, "holivieri@avecsecurite.com.ar", "qp 地址");
	assertEqual(qpEntries[0]!.status, "失效", "qp 状态");

	const html = [
		"From: postmaster@ppemax.com",
		"Subject: 系统退信",
		'Content-Type: multipart/alternative; boundary="B2"',
		"",
		"--B2",
		'Content-Type: text/html; charset="utf-8"',
		"Content-Transfer-Encoding: base64",
		"",
		"PGh0bWw+PGJvZHk+PHA+5oKo5aW977yaPC9wPjxwPuaUtuS7tuS6uu+8mmhvbGl2aWVyaUBhdmVj",
		"c2VjdXJpdGUuY29tLmFyPC9wPjxwPumAgOS/oeWOn+WboO+8muafpeivouS4jeWIsOaUtuS7tuWf",
		"n+eahE1Y6K6w5b2VPC9wPjwvYm9keT48L2h0bWw+",
		"",
		"--B2--",
		"",
	].join("\r\n");
	const htmlEntries = parseBounceReport(html);
	assertEqual(htmlEntries.length, 1, "HTML 部分认出一条");
	assertEqual(htmlEntries[0]!.address, "holivieri@avecsecurite.com.ar", "html 地址");
	assertEqual(htmlEntries[0]!.status, "失效", "html 状态");
});

test("同一地址只保留第一条判定", () => {
	const ndr = [
		"From: MAILER-DAEMON@example.com",
		"Subject: Undelivered Mail",
		"Content-Type: multipart/report; report-type=delivery-status",
		"",
		"Final-Recipient: rfc822; dup@example.com",
		"Action: failed",
		"Status: 5.1.1",
		"",
		"Final-Recipient: rfc822; dup@example.com",
		"Action: failed",
		"Status: 5.2.2",
		"",
	].join("\r\n");
	const entries = parseBounceReport(ndr);
	assertEqual(entries.length, 1, "去重");
	assertEqual(entries[0]!.status, "不存在", "保留第一条");
});

suite("退信检查进度");

test("进度文件解析容错与推进", () => {
	assertEqual(parseBounceCheckState(null).accounts, {}, "没有文件空状态");
	assertEqual(parseBounceCheckState("not json").accounts, {}, "坏 JSON 空状态");
	const state = parseBounceCheckState(
		JSON.stringify({ accounts: { "zoe@163.com@imap.163.com": { lastUid: 42, checkedAt: "x" } } }),
	);
	const key = bounceAccountKey("zoe@163.com", "imap.163.com");
	assertEqual(key, "zoe@163.com@imap.163.com", "账号键");
	assertEqual(nextUidCursor(state, key), 43, "从 lastUid+1 起查");
	assertEqual(nextUidCursor(state, "other@x"), null, "没记录返回 null（首次用 SINCE）");
	// 手动检查按回溯窗口重扫，不看 lastUid 进度；自动检查接着进度往下。
	assertEqual(
		bounceScanCursor(state, key, true),
		null,
		"手动检查忽略进度（能重认之前漏判的退信）",
	);
	assertEqual(
		bounceScanCursor(state, key, false),
		43,
		"自动检查接着进度",
	);

	const advanced = advanceBounceCursor(state, key, 50);
	assertEqual(advanced.accounts[key]?.lastUid, 50, "推进到 50");
	assertEqual(state.accounts[key]?.lastUid, 42, "不改原对象");
	assertEqual(
		advanceBounceCursor(advanced, key, 30).accounts[key]?.lastUid,
		50,
		"回退值不覆盖已有进度",
	);

	const touched = touchBounceCheck(emptyBounceCheckState(), key);
	assertEqual(touched.accounts[key]?.lastUid, 0, "没有新邮件时只 touched");
	assert(touched.accounts[key]?.checkedAt !== "", "记录了检查时间");
	assertEqual(
		parseBounceCheckState(serializeBounceCheckState(advanced)).accounts[key]?.lastUid,
		50,
		"往返一致",
	);
});

suite("退信检查只看最近发过邮件的地址");

test("只挑最近发过、且没被标过的地址", () => {
	const now = new Date("2026-12-20T00:00:00Z");
	const cutoff = firstLookbackDate(now, 7);
	const records = [
		{ email: "new@example.com", sent: true, sentAt: "2026-12-18T10:00:00+08:00" },
		{ email: "New@Example.com", sent: true, sentAt: "2026-12-19T10:00:00+08:00" },
		{ email: "old@example.com", sent: true, sentAt: "2026-11-01T10:00:00+08:00" },
		{ email: "draft@example.com", sent: false, sentAt: null },
		{ email: "no-stamp@example.com", sent: true, sentAt: null },
	];
	const recent = recentlySentRecipients(records, cutoff);
	assertEqual([...recent], ["new@example.com"], "只留最近 7 天发过的，且小写去重");
});

test("回溯天数可自定义并夹到 1–90", () => {
	assertEqual(clampBounceLookbackDays(undefined), 7, "非法值回落默认");
	assertEqual(clampBounceLookbackDays(0), 1, "最小 1 天");
	assertEqual(clampBounceLookbackDays(365), 90, "最大 90 天");
	assertEqual(clampBounceLookbackDays("30"), 30, "可传字符串");
	const now = new Date("2026-12-20T00:00:00Z");
	assertEqual(
		firstLookbackDate(now, 30).toISOString(),
		"2026-11-20T00:00:00.000Z",
		"30 天前",
	);
	const recent = recentlySentRecipients(
		[{ email: "a@b.com", sent: true, sentAt: "2026-12-01T00:00:00Z" }],
		firstLookbackDate(now, 30),
	);
	assertEqual([...recent], ["a@b.com"], "30 天窗口内能被选中");
	assertEqual(
		[...recentlySentRecipients(
			[{ email: "a@b.com", sent: true, sentAt: "2026-12-01T00:00:00Z" }],
			firstLookbackDate(now, 7),
		)],
		[],
		"7 天窗口内就太旧了",
	);
});
