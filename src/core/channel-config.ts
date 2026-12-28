import { channelDisplayLabel, channelKey, toContactTag } from "./channel-labels";
import { isInvalidStatus } from "./contact-status";
import { isDepartedContact } from "./contact-parser";
import type { Contact, ContactChannel } from "./types";

/**
 * 渠道破冰配置：每个 `#Contact/...` 渠道可以指定一份 AI 指导文件、顺序和开关。
 *
 * - `channel` 存归一后的可读渠道名（`WhatsApp` / `LinkedIn` / …），匹配时用
 *   `channelKey` 比较，所以 `WA`、`#Contact/wa`、`WhatsApp` 都能对上；
 * - 列表上下位置就是优先级（越靠前越优先），没有数字优先级字段；
 * - `Email` 不参与破冰选择（邮件走原来的生成与发送流程）。
 */
export interface ChannelConfig {
	channel: string;
	instructionFile: string;
	enabled: boolean;
}

export interface ChosenChannel {
	config: ChannelConfig;
	/** 命中的原始标签，例如 `#Contact/WA`。 */
	tag: string;
	/** 可读渠道名，例如 `WhatsApp`。 */
	label: string;
	/** 同一行去掉标签后的内容，例如号码或链接。 */
	content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 把用户输入的渠道写法归一成可读渠道名；空值 / Email / 无后缀返回 null。 */
export function canonicalChannelLabel(input: string): string | null {
	const raw = (input ?? "").trim();
	if (!raw) return null;
	const tag = toContactTag(raw);
	if (!tag) return null;
	const key = channelKey(tag);
	if (!key || key === "email") return null;
	const label = channelDisplayLabel(tag);
	if (!label || label === "其它渠道") return null;
	return label;
}

/**
 * 规范化 data.json 里读出来的渠道配置：
 * 丢空行、按归一渠道名去重（保留第一条）、enabled 缺省为 true。
 * 旧数据里的 `priority` 字段直接忽略，顺序以列表为准。
 */
export function normalizeChannelConfigs(rows: unknown): ChannelConfig[] {
	if (!Array.isArray(rows)) return [];
	const out: ChannelConfig[] = [];
	const seen = new Set<string>();
	for (const item of rows) {
		if (!isRecord(item)) continue;
		const raw =
			typeof item.channel === "string" ? item.channel.trim() : "";
		const label = canonicalChannelLabel(raw) ?? raw;
		const key = channelKey(label);
		if (key && seen.has(key)) continue;
		if (key) seen.add(key);
		out.push({
			channel: label,
			instructionFile:
				typeof item.instructionFile === "string"
					? item.instructionFile.trim()
					: "",
			enabled: item.enabled === undefined ? true : Boolean(item.enabled),
		});
	}
	return out;
}

/** 可用的渠道（总开关、行开关、指导文件都要满足），顺序就是列表顺序（越前越优先）。 */
export function orderedChannelConfigs(
	configs: ChannelConfig[],
	masterEnabled: boolean,
): ChannelConfig[] {
	if (!masterEnabled) return [];
	return configs.filter(
		(config) =>
			config.enabled &&
			config.instructionFile.trim() !== "" &&
			channelKey(config.channel) !== null &&
			channelKey(config.channel) !== "email",
	);
}

/** 把某一行上移/下移一位，返回新数组（越界时原样返回）。 */
export function moveChannelConfig(
	configs: ChannelConfig[],
	index: number,
	delta: -1 | 1,
): ChannelConfig[] {
	const target = index + delta;
	if (index < 0 || index >= configs.length) return configs;
	if (target < 0 || target >= configs.length) return configs;
	const next = [...configs];
	const moved = next[index]!;
	next[index] = next[target]!;
	next[target] = moved;
	return next;
}

/**
 * 为一位联系人选出唯一渠道：开启的行里列表位置最靠前、且该联系人真的有这个标签。
 * 同类型标签多个时取第一个；选中渠道被关闭就顺延到下一条；都不满足返回 null。
 */
export function selectContactChannel(
	contact: Contact,
	configs: ChannelConfig[],
	masterEnabled: boolean,
): ChosenChannel | null {
	// 备注标记离职的联系人不联系，也不选渠道破冰。
	if (isDepartedContact(contact)) return null;
	const channels: ContactChannel[] = (contact.channels ?? []).filter(
		(channel) => {
			// 标了失效状态的渠道直接不参与选择（fail-closed），向下顺延。
			const status = channel.status ?? null;
			return status === null ? true : !isInvalidStatus(status);
		},
	);
	if (channels.length === 0) return null;
	const ordered = orderedChannelConfigs(configs, masterEnabled);
	if (ordered.length === 0) return null;
	const keyed = channels
		.map((channel) => ({
			channel,
			key: channelKey(channel.tag),
			label: channelDisplayLabel(channel.tag),
		}))
		.filter((item) => item.key !== null);
	for (const config of ordered) {
		const key = channelKey(config.channel);
		if (!key) continue;
		const hit = keyed.find((item) => item.key === key);
		if (!hit) continue;
		return {
			config,
			tag: hit.channel.tag,
			label: hit.label,
			content: hit.channel.content,
		};
	}
	return null;
}

export interface ContactChannelChoice {
	contact: Contact;
	chosen: ChosenChannel;
}

/** 把一组联系人按选中的渠道分组（渠道顺序按 priority 排序）。 */
export function groupContactsByChannel(
	contacts: Contact[],
	configs: ChannelConfig[],
	masterEnabled: boolean,
): ContactChannelChoice[][] {
	const ordered = orderedChannelConfigs(configs, masterEnabled);
	const groups = new Map<string, ContactChannelChoice[]>();
	for (const config of ordered) {
		const key = channelKey(config.channel);
		if (key && !groups.has(key)) groups.set(key, []);
	}
	const seenContacts = new Set<string>();
	for (const contact of contacts) {
		const chosen = selectContactChannel(contact, configs, masterEnabled);
		if (!chosen || seenContacts.has(contact.id)) continue;
		const key = channelKey(chosen.config.channel);
		if (!key) continue;
		seenContacts.add(contact.id);
		const bucket = groups.get(key) ?? [];
		bucket.push({ contact, chosen });
		groups.set(key, bucket);
	}
	return [...groups.values()].filter((group) => group.length > 0);
}
