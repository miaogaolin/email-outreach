import { classifyBounceReply, hardBounceOf } from "../src/core/bounce-rules";
import { SmtpError } from "../src/core/smtp";
import { suite, test, assertEqual } from "./harness";

function kindOf(
	code: number,
	reply: string,
	recipient = "buyer@example.com",
	stage = "rcpt",
): string | null {
	const verdict = classifyBounceReply({ stage, code, reply, recipient });
	return verdict ? verdict.status : null;
}

suite("退信分类规则");

test("网易系（163/126/yeah.net/188）专属写法", () => {
	assertEqual(kindOf(550, "550 User not found", "x@163.com"), "不存在", "163 user not found");
	assertEqual(kindOf(550, "550 Invalid User", "x@163.com"), "不存在", "163 invalid user");
	assertEqual(kindOf(550, "550 Mailbox not found", "x@126.com"), "不存在", "126 mailbox not found");
	assertEqual(kindOf(550, "550 User not found", "x@yeah.net"), "不存在", "yeah.net");
	assertEqual(kindOf(552, "552 Mailbox size exceed limit", "x@163.com"), "已满", "163 容量满");
	assertEqual(kindOf(550, "550 5.2.1 Account suspended", "x@163.com"), "失效", "163 停用归失效");
});

test("网易内容反垃圾与限流不算地址失效", () => {
	assertEqual(kindOf(554, "554 DT:SPM 163 smtp10, ... please see http://mail.163.com/help", "x@163.com"), null, "DT:SPM");
	assertEqual(kindOf(550, "550 MI:SPAM 163 ...", "x@163.com"), null, "MI:SPAM");
	assertEqual(kindOf(451, "451 4.3.2 Service not available", "x@163.com"), null, "451 临时");
	assertEqual(kindOf(421, "421 HL:ICC 163 ... too many connections", "x@163.com"), null, "421 限流");
});

test("通用写法", () => {
	assertEqual(kindOf(550, "550 5.1.1 <buyer@example.com>: Recipient address rejected: User unknown"), "不存在", "user unknown");
	assertEqual(kindOf(550, "550 5.1.1 No such user here"), "不存在", "no such user");
	assertEqual(kindOf(550, "550 Mailbox full"), "已满", "mailbox full");
	assertEqual(kindOf(552, "552 5.2.2 Over quota"), "已满", "over quota");
	assertEqual(kindOf(550, "550 收件人不存在"), "不存在", "中文不存在");
	assertEqual(kindOf(550, "550 5.7.1 Recipient address rejected: policy"), "拒收", "收件人级拒收");
	assertEqual(kindOf(550, "550 5.2.1 Mailbox disabled"), "失效", "mailbox disabled 归失效");
});

test("发件侧 / 内容级拒绝与认证失败都不判定", () => {
	assertEqual(kindOf(550, "550 5.7.1 Service unavailable; Client host [1.2.3.4] blocked"), null, "client host blocked");
	assertEqual(kindOf(550, "550 5.7.1 Relay access denied"), null, "relay denied");
	assertEqual(kindOf(535, "535 5.7.8 Authentication credentials invalid"), null, "认证失败");
	assertEqual(kindOf(550, "550 5.7.1 Mail from must equal authorized user"), null, "发件人校验");
	assertEqual(kindOf(550, "550 发件人被拒收"), null, "中文发件人");
	assertEqual(kindOf(554, "554 5.5.1 Transaction failed"), null, "无收件人指向");
});

test("只有 rcpt 阶段的 5xx 才判定", () => {
	assertEqual(kindOf(550, "550 User unknown", "buyer@example.com", "data"), null, "data 阶段不算");
	assertEqual(kindOf(550, "550 User unknown", "buyer@example.com", "mail"), null, "mail 阶段不算");
	assertEqual(kindOf(450, "450 4.2.0 User unknown temporarily"), null, "4xx 不认定");
	assertEqual(kindOf(549, "549 nonsense"), null, "不在支持码表内的码不认定");
});

test("从 SmtpError 里取分类", () => {
	const error = new SmtpError("rcpt", 550, "550 User not found", true);
	assertEqual(hardBounceOf(error, "someone@163.com")?.status, "不存在", "应判为不存在");
	assertEqual(hardBounceOf(error, "someone@gmail.com")?.status, "不存在", "通用规则也能命中");
	assertEqual(hardBounceOf(new Error("network down"), "someone@163.com"), null, "非 SMTP 错误");
	assertEqual(
		hardBounceOf(new SmtpError("rcpt", 554, "554 DT:SPM 163", true), "someone@163.com"),
		null,
		"DT:SPM 不判定",
	);
});
