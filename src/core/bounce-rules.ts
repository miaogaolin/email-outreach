/**
 * 退信分类规则表：把 SMTP 的收件人阶段应答翻译成「失效分类」。
 *
 * 原则（宁可漏判，不可误判）：
 * - 只有 `rcpt` 阶段、5xx、且应答文本明确指向收件人本身时才判定；
 *   4xx 临时错误（含网易限流 `421 HL:`、`451 4.3.2`）永不自动标记。
 * - 发件侧 / 内容级拒绝（网易内容反垃圾 `554 DT:SPM`、`MI:SPAM`、`client host … blocked`、
 *   `relay denied`、认证失败等）一律不判定：那些不是「地址失效」。
 * - 网易系（163.com / 126.com / yeah.net / 188.com）先用专属规则表，命中即用；
 *   否则落到通用规则。加域名 / 加写法只需改下面的表。
 */

import { SmtpError } from "./smtp";

/** 自动判定只会给出这 4 个失效状态（`有效沟通` 永远不自动判定）。 */
export type BounceStatus = "不存在" | "已满" | "拒收" | "失效";

export interface BounceInput {
	stage: string;
	code: number | null;
	reply: string;
	/** 收件人地址（用于取域名选规则表）。 */
	recipient?: string | null;
}

export interface BounceVerdict {
	status: BounceStatus;
	code: number;
	reply: string;
}

/** 网易系收件域名 → 专属写法表。 */
const NETEASE_DOMAINS = new Set([
	"163.com",
	"126.com",
	"yeah.net",
	"188.com",
	"vip.163.com",
	"vip.126.com",
	"vip.188.com",
]);

const SENDER_SIDE_PATTERNS: RegExp[] = [
	/dt:spm/i,
	/mi:spam/i,
	/spm\s*\(/i,
	/client host[^]{0,40}(blocked|blacklisted|denied)/i,
	/relay (access )?denied/i,
	/authentication (failed|required|credentials)/i,
	/mail from must equal/i,
	/too many recipients/i,
	/发件人/,
	/反垃圾|垃圾邮件|内容.*(拒绝|拦截)/,
	/client ip|ip address|ptr|rdns|spf|dkim|dmarc/i,
];

interface StatusRule {
	status: BounceStatus;
	patterns: RegExp[];
}

/** 网易系专属写法（收件人级）。 */
const NETEASE_RULES: StatusRule[] = [
	{
		status: "不存在",
		patterns: [
			/user not found/i,
			/invalid user/i,
			/invalid recipient/i,
			/mailbox not found/i,
			/no such user/i,
			/user unknown/i,
			/recipient not found/i,
			/该邮箱不存在|用户不存在|收件人不存在|邮箱地址不存在/,
		],
	},
	{
		status: "失效",
		patterns: [
			/account (is )?(disabled|suspended|frozen|closed)/i,
			/mailbox (is )?(disabled|suspended|frozen|closed)/i,
			/已停用|被禁用|被冻结|已注销|帐号已关闭|账号已关闭/,
		],
	},
	{
		status: "已满",
		patterns: [
			/mailbox (size )?(exceed|exceeds|full)/i,
			/quota exceeded|over quota|insufficient storage/i,
			/邮箱已满|容量已满|空间不足/,
		],
	},
];

/** 通用写法（收件人级）。 */
const GENERIC_RULES: StatusRule[] = [
	{
		status: "失效",
		patterns: [
			/account (is )?(disabled|suspended|frozen|closed|inactive)/i,
			/mailbox (is )?(disabled|suspended|frozen|closed|inactive|unavailable)/i,
			/address (is )?(disabled|suspended|closed)/i,
			/已停用|被禁用|被冻结|已注销|账号被?(关闭|禁用|停用)/,
		],
	},
	{
		status: "已满",
		patterns: [
			/mailbox full/i,
			/mailbox (is )?full/i,
			/over ?quota|quota exceeded|exceeded storage|insufficient storage/i,
			/storage allocation/i,
			/邮箱已满|容量已满|空间不足/,
		],
	},
	{
		status: "不存在",
		patterns: [
			/user unknown/i,
			/no such user/i,
			/user not found/i,
			/invalid user/i,
			/unknown user/i,
			/no such mailbox/i,
			/mailbox not found/i,
			/mailbox unavailable/i,
			/no such recipient/i,
			/unknown recipient/i,
			/recipient not found/i,
			/invalid recipient/i,
			/address not found/i,
			/does not exist/i,
			/no mailbox here by that name/i,
			/用户不存在|该邮箱不存在|收件人不存在|邮箱地址不存在|查无此人/,
		],
	},
];

/** 收件人级拒收：必须同时出现「收件人/地址」与「拒收」词。 */
const RECIPIENT_WORD_RE = /recipient|recipient address|收件人|邮箱地址/i;
const REJECT_WORD_RE =
	/reject(ed)?|blocked|banned|denied|not accepted|refused|拒收|拒绝|屏蔽/i;

function domainOf(recipient: string | null | undefined): string {
	const address = (recipient ?? "").trim().toLowerCase();
	const at = address.lastIndexOf("@");
	return at < 0 ? "" : address.slice(at + 1);
}

function matchRules(rules: StatusRule[], reply: string): BounceStatus | null {
	for (const rule of rules) {
		for (const pattern of rule.patterns) {
			if (pattern.test(reply)) return rule.status;
		}
	}
	return null;
}

/** 应答文本是不是发件侧 / 内容级拒绝（这类永不判成地址失效）。 */
export function isSenderSideRejection(reply: string): boolean {
	const text = reply ?? "";
	return SENDER_SIDE_PATTERNS.some((pattern) => pattern.test(text));
}

/** 判定某个应答是不是「地址失效」类硬退信；不是则返回 null。 */
export function classifyBounceReply(input: BounceInput): BounceVerdict | null {
	if (input.stage !== "rcpt") return null;
	const code = input.code;
	if (code === null) return null;
	// 只有 550/551/552/553/554 才考虑；4xx 是临时错误（限流、灰名单、本地错误）。
	if (![550, 551, 552, 553, 554].includes(code)) return null;
	const reply = (input.reply ?? "").replace(/\s+/g, " ").trim();
	if (!reply) return null;
	if (isSenderSideRejection(reply)) return null;

	const domain = domainOf(input.recipient);
	const provider = NETEASE_DOMAINS.has(domain)
		? matchRules(NETEASE_RULES, reply)
		: null;
	if (provider) return { status: provider, code, reply };

	const generic = matchRules(GENERIC_RULES, reply);
	if (generic) return { status: generic, code, reply };

	if (
		RECIPIENT_WORD_RE.test(reply) &&
		REJECT_WORD_RE.test(reply)
	) {
		// 554 只有在文本指明收件人时才算（否则多是内容/事务失败）。
		return { status: "拒收", code, reply };
	}
	return null;
}

/** 从发送失败的异常里取出硬退信分类；不是硬退信返回 null。 */
export function hardBounceOf(
	error: unknown,
	recipient?: string | null,
): BounceVerdict | null {
	if (!(error instanceof SmtpError)) return null;
	return classifyBounceReply({
		stage: error.stage,
		code: error.code,
		reply: error.response,
		recipient: recipient ?? null,
	});
}
