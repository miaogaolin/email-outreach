/**
 * 客户属性「官网」单元格用到的纯逻辑：把 frontmatter 里的原始值
 * 归一成可点击跳转的地址（`href`）和展示文字（`text`）。
 * 不依赖 Obsidian，方便单测。
 */

export interface WebsiteLink {
	/** 展示在单元格里的原始文字（去掉首尾空白）。 */
	text: string;
	/** 写进 `<a href>` 的完整地址：缺协议的补 `https://`。 */
	href: string;
}

/** 被视为「官网」列的属性名（大小写不敏感）。 */
const WEBSITE_KEYS = new Set(["官网", "网址", "website", "websiteurl", "url", "site"]);

export function isWebsiteProperty(key: string): boolean {
	const bare = normalizeKey(key);
	return WEBSITE_KEYS.has(bare);
}

function normalizeKey(key: string): string {
	return key
		.trim()
		.toLowerCase()
		.replace(/^(note|file|formula)\./, "")
		.replace(/[\s_-]/g, "");
}

/** 从 frontmatter 值里取出第一个非空字符串（支持数组）。 */
function firstString(value: unknown): string {
	if (Array.isArray(value)) {
		for (const item of value) {
			const text = firstString(item);
			if (text) return text;
		}
		return "";
	}
	if (typeof value === "string") return value.trim();
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return "";
}

/**
 * 把官网属性值解析成可跳转链接。不是网址（空值、纯文字等）返回 null，
 * 由调用方按普通文本渲染。
 */
export function parseWebsiteValue(value: unknown): WebsiteLink | null {
	const text = firstString(value);
	if (!text) return null;

	if (/^https?:\/\//i.test(text)) {
		return { text, href: text };
	}
	// 其它协议（mailto: / ftp: / javascript: 等）不当官网链接。
	if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
	if (text.startsWith("//")) return { text, href: `https:${text}` };

	// 没有协议时只接受看起来像域名/主机的写法：至少一个点、不含空白和 @。
	if (/\s/.test(text) || text.includes("@")) return null;
	if (
		!/^[a-z0-9\u00a1-\uffff-]+(\.[a-z0-9\u00a1-\uffff-]+)+(:\d+)?([/?#].*)?$/i.test(
			text,
		)
	) {
		return null;
	}
	return { text, href: `https://${text}` };
}

/**
 * 从 frontmatter 里找出官网地址（第一条能解析成网址的值）；没有返回空串。
 * 联网查找联系人时用来拼搜索查询。
 */
export function findWebsiteInFrontmatter(
	frontmatter: Record<string, unknown> | null | undefined,
): string {
	if (!frontmatter) return "";
	for (const [key, value] of Object.entries(frontmatter)) {
		if (!isWebsiteProperty(key)) continue;
		const link = parseWebsiteValue(value);
		if (link) return link.href;
	}
	return "";
}

/**
 * 客户官网域名（小写、去前导 `www.`、去端口/路径），用于判断公司邮箱后缀。
 * 没有官网或地址解析不了时返回空串，由调用方回退。
 */
export function companyEmailDomainFromFrontmatter(
	frontmatter: Record<string, unknown> | null | undefined,
): string {
	const href = findWebsiteInFrontmatter(frontmatter);
	if (!href) return "";
	try {
		const host = new URL(href).hostname.toLowerCase();
		return host.replace(/^www\./, "").replace(/\.$/, "");
	} catch {
		return "";
	}
}
