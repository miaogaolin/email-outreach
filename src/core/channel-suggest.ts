import { channelDisplayLabel, channelKey } from "./channel-labels";
import { fuzzyScore } from "./path-suggest";

/**
 * 设置页「渠道」输入框的模糊候选：常见渠道 + vault 里出现过的 `#Contact/...` 标签。
 *
 * 纯函数：vault 里扫到的标签由调用方传进来，`src/core` 不碰 Obsidian API。
 */

export interface ChannelOption {
	/** 写进配置的可读渠道名，例如 `WhatsApp`。 */
	value: string;
	/** 示例标签，例如 `#Contact/WA`（仅用于展示与匹配）。 */
	tag: string;
}

/** 常见渠道的默认候选（首次输入时就能选，不必先扫 vault）。 */
const BASE_CHANNELS: Array<{ value: string; tag: string }> = [
	{ value: "WhatsApp", tag: "#Contact/WA" },
	{ value: "WeChat", tag: "#Contact/WeChat" },
	{ value: "Telegram", tag: "#Contact/TG" },
	{ value: "LinkedIn", tag: "#Contact/LinkedIn" },
	{ value: "Facebook", tag: "#Contact/FB" },
	{ value: "Instagram", tag: "#Contact/IG" },
	{ value: "X (Twitter)", tag: "#Contact/X" },
	{ value: "Phone", tag: "#Contact/Phone" },
	{ value: "Line", tag: "#Contact/Line" },
];

/**
 * 合并默认渠道与 vault 里扫到的标签，按渠道键去重（默认渠道优先）。
 * `Email` 不参与破冰，直接跳过。
 */
export function channelOptions(extraTags: string[] = []): ChannelOption[] {
	const out: ChannelOption[] = [];
	const seen = new Set<string>();
	const add = (tag: string): void => {
		const trimmed = tag.trim();
		if (!trimmed) return;
		const key = channelKey(trimmed);
		if (!key || key === "email" || seen.has(key)) return;
		const label = channelDisplayLabel(trimmed);
		if (!label || label === "其它渠道") return;
		seen.add(key);
		out.push({ value: label, tag: trimmed });
	};
	for (const item of BASE_CHANNELS) add(item.tag);
	for (const tag of extraTags) add(tag);
	return out;
}

export function suggestChannels(
	query: string,
	options: ChannelOption[],
	limit = 20,
): ChannelOption[] {
	const q = (query ?? "").trim();
	if (!q) return options.slice(0, limit);
	const needKey = channelKey(q);
	const scored: Array<{ option: ChannelOption; score: number }> = [];
	for (const option of options) {
		if (needKey && channelKey(option.tag) === needKey) {
			scored.push({ option, score: 2000 });
			continue;
		}
		const byValue = fuzzyScore(q, option.value);
		const byTag = fuzzyScore(q, option.tag);
		const score = Math.max(byValue ?? -1, byTag ?? -1);
		if (score < 0) continue;
		scored.push({ option, score });
	}
	scored.sort((a, b) => b.score - a.score);
	return scored.slice(0, limit).map((item) => item.option);
}
