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

/** 把用户输入（`WA`、`#Contact/WA`、`WhatsApp`…）拼成标准标签。 */
export function toContactTag(value: string): string {
	const raw = (value ?? "").trim().replace(/^#/, "");
	if (!raw) return "";
	if (/^contact\//i.test(raw)) return `#${raw}`;
	if (/^contact$/i.test(raw)) return `#${raw}`;
	return `#Contact/${raw}`;
}

/**
 * 渠道的稳定比较键：把 `WA` / `#Contact/wa` / `WhatsApp` 归到同一个键。
 * 空值、`#Contact`（无后缀）返回 null。
 */
export function channelKey(value: string): string | null {
	const tag = toContactTag(value);
	if (!tag) return null;
	const match = CONTACT_TAG_RE.exec(tag);
	const suffix = (match?.[1] ?? "").trim();
	if (!suffix) return null;
	const label = CHANNEL_LABELS[normalizeSuffix(suffix)] ?? suffix;
	const key = label.toLowerCase().replace(/[\s_-]+/g, "");
	return key || null;
}

/** 是否为 WhatsApp 渠道（`#Contact/WA`、`#Contact/WhatsApp`）。 */
export function isWhatsAppChannel(tag: string): boolean {
	const match = CONTACT_TAG_RE.exec((tag ?? "").trim());
	if (!match) return false;
	return WHATSAPP_SUFFIXES.has(normalizeSuffix(match[1] ?? ""));
}

export interface WhatsAppPhoneMatch {
	/** 纯数字号码。 */
	digits: string;
	href: string;
	/** 在传入文本里的起止位置（`end` 不含）。 */
	start: number;
	end: number;
}

/**
 * 从一段文本里找出第一个 WhatsApp 可用的电话号码：7–15 位数字，允许
 * `+`、空格、`-`、`.`、括号分隔。内容本身是 URL 时返回 null（已经是链接）。
 */
export function findWhatsAppPhone(text: string): WhatsAppPhoneMatch | null {
	const value = text ?? "";
	if (!value || /https?:\/\//i.test(value)) return null;
	for (const match of value.matchAll(PHONE_RE)) {
		const raw = match[0] ?? "";
		const digits = raw.replace(/\D/g, "");
		if (digits.length < 7 || digits.length > 15) continue;
		const start = match.index ?? 0;
		return {
			digits,
			href: `https://wa.me/${digits}`,
			start,
			end: start + raw.length,
		};
	}
	return null;
}

/**
 * 从渠道内容里取出 WhatsApp 链接用的号码：只保留数字，去掉 `+`、空格、
 * 括号等分隔符。取不到 7–15 位号码、或内容本身已经是链接时返回 null。
 */
export function whatsAppNumber(content: string): string | null {
	return findWhatsAppPhone(content)?.digits ?? null;
}

/** `https://wa.me/<纯数字号码>`；号码不合法时返回 null。 */
export function whatsAppLink(content: string): string | null {
	return findWhatsAppPhone(content)?.href ?? null;
}

/** 一行文本里是否带 WhatsApp 渠道标签（`#Contact/WA`、`#Contact/WhatsApp`）。 */
export function isWhatsAppTagText(text: string): boolean {
	return /#Contact\/(?:WA|WhatsApp)\b/i.test(text ?? "");
}

/** 文本里是否提到 WhatsApp（用于识别提醒任务标题/渠道行）。 */
export function mentionsWhatsApp(text: string): boolean {
	return /\bWhatsApp\b/i.test(text ?? "");
}
