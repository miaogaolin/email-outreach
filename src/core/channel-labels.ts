/**
 * `#Contact/...` 渠道标签的可读名称。
 *
 * 标签后缀通常是社媒/聊天工具的缩写（如 WA = WhatsApp）。提醒里直接写
 * 可读名称 + 原始内容，避免把 `#Contact/WA：...` 这种标签格式带进任务。
 */

const CHANNEL_LABELS: Record<string, string> = {
	wa: "WhatsApp",
	whatsapp: "WhatsApp",
	wechat: "WeChat",
	weixin: "WeChat",
	wx: "WeChat",
	tg: "Telegram",
	telegram: "Telegram",
	linkedin: "LinkedIn",
	li: "LinkedIn",
	fb: "Facebook",
	facebook: "Facebook",
	ig: "Instagram",
	ins: "Instagram",
	instagram: "Instagram",
	x: "X (Twitter)",
	twitter: "X (Twitter)",
	email: "Email",
	mail: "Email",
	phone: "Phone",
	tel: "Phone",
};

const CONTACT_TAG_RE = /^#Contact(?:\/(.+))?$/i;
const WHATSAPP_SUFFIXES = new Set(["wa", "whatsapp"]);
/** 号码里允许出现的分隔符（`+`、空格、`-`、`.`、括号）；至少 7 位数字。 */
const PHONE_RE = /\+?\d[\d\s().-]{5,}\d/g;

function normalizeSuffix(value: string): string {
	return value.toLowerCase().replace(/[\s_-]+/g, "");
}

/** 把 `#Contact/WA` 显示成 `WhatsApp`；未知后缀原样返回。 */
export function channelDisplayLabel(tag: string): string {
	const match = CONTACT_TAG_RE.exec((tag ?? "").trim());
	const suffix = (match?.[1] ?? "").trim();
	if (!suffix) return "其它渠道";
	return CHANNEL_LABELS[normalizeSuffix(suffix)] ?? suffix;
}

/** 是否为 WhatsApp 渠道（`#Contact/WA`、`#Contact/WhatsApp`）。 */
export function isWhatsAppChannel(tag: string): boolean {
	const match = CONTACT_TAG_RE.exec((tag ?? "").trim());
	if (!match) return false;
	return WHATSAPP_SUFFIXES.has(normalizeSuffix(match[1] ?? ""));
}

/** 提醒里渲染后的渠道名（`WhatsApp`）是否来自 WhatsApp 渠道。 */
export function isWhatsAppLabel(label: string): boolean {
	return normalizeSuffix(label ?? "") === "whatsapp";
}

/**
 * 从渠道内容里取出 WhatsApp 链接用的号码：只保留数字，去掉 `+`、空格、
 * 括号等分隔符。取不到 7–15 位号码、或内容本身已经是链接时返回 null。
 */
export function whatsAppNumber(content: string): string | null {
	const text = (content ?? "").trim();
	if (!text || /https?:\/\//i.test(text)) return null;
	for (const match of text.matchAll(PHONE_RE)) {
		const digits = match[0].replace(/\D/g, "");
		if (digits.length >= 7 && digits.length <= 15) return digits;
	}
	return null;
}

/** `https://wa.me/<纯数字号码>`；号码不合法时返回 null。 */
export function whatsAppLink(content: string): string | null {
	const digits = whatsAppNumber(content);
	return digits ? `https://wa.me/${digits}` : null;
}
