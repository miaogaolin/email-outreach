import { parseCustomerAIFile, renderCustomerAIFile } from "./ai-file";

/**
 * AI 开发信息文件里的 `## 渠道破冰` 区段。
 *
 * 每个联系人最多一条破冰打招呼文案（只给配置里优先级最高的那个渠道），
 * 存在 trailing 里，验收邮件时按「联系人 id + 渠道名」匹配，写到原来的
 * 渠道提醒任务上（`- 文案：…` 子项）。区段整体重写：重跑覆盖、失效清理。
 */

export const GREETING_SECTION_HEADING = "## 渠道破冰";

const SECTION_HEADING_RE = /^##\s+渠道破冰\s*$/;
const H1_H2_RE = /^#{1,2}\s+/;
const BLOCK_HEADING_RE = /^###\s+([^\s·]+)\s*·\s*(.+?)\s*$/;
const META_RE = /^-\s+([A-Za-z_][\w]*)\s*:\s?(.*)$/;

export interface ChannelGreetingRecord {
	contactId: string;
	contact: string;
	channel: string;
	content: string;
	language: string;
	text: string;
	updatedAt: string;
}

function oneLine(value: string | null | undefined): string {
	return (value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
}

function sectionRange(lines: string[]): { start: number; end: number } | null {
	const start = lines.findIndex((line) =>
		SECTION_HEADING_RE.test(line.trim()),
	);
	if (start < 0) return null;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (H1_H2_RE.test(lines[i] ?? "")) {
			end = i;
			break;
		}
	}
	return { start, end };
}

/** 从 AI 文件内容里读出所有破冰记录；没有区段返回空数组。 */
export function parseChannelGreetings(content: string): ChannelGreetingRecord[] {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const range = sectionRange(lines);
	if (!range) return [];
	const records: ChannelGreetingRecord[] = [];
	let current: Partial<ChannelGreetingRecord> | null = null;
	const flush = (): void => {
		if (!current) return;
		if (
			current.contactId &&
			current.channel &&
			current.text
		) {
			records.push({
				contactId: current.contactId,
				contact: current.contact ?? "",
				channel: current.channel,
				content: current.content ?? "",
				language: current.language ?? "",
				text: current.text,
				updatedAt: current.updatedAt ?? "",
			});
		}
		current = null;
	};
	for (let i = range.start + 1; i < range.end; i++) {
		const line = (lines[i] ?? "").trim();
		if (!line) continue;
		const heading = line.match(BLOCK_HEADING_RE);
		if (heading) {
			flush();
			current = {
				contactId: heading[1] ?? "",
				channel: heading[2] ?? "",
			};
			continue;
		}
		if (!current) continue;
		const meta = line.match(META_RE);
		if (!meta) continue;
		const key = (meta[1] ?? "").toLowerCase();
		const value = (meta[2] ?? "").trim();
		if (key === "contact") current.contact = value;
		else if (key === "channel") current.channel = value || current.channel;
		else if (key === "content") current.content = value;
		else if (key === "language") current.language = value;
		else if (key === "text") current.text = value;
		else if (key === "updated") current.updatedAt = value;
	}
	flush();
	return records;
}

export function renderChannelGreetingBlock(
	record: ChannelGreetingRecord,
): string[] {
	return [
		`### ${oneLine(record.contactId)} · ${oneLine(record.channel)}`,
		`- contact: ${oneLine(record.contact)}`.trimEnd(),
		`- channel: ${oneLine(record.channel)}`.trimEnd(),
		`- content: ${oneLine(record.content)}`.trimEnd(),
		`- language: ${oneLine(record.language)}`.trimEnd(),
		`- text: ${oneLine(record.text)}`.trimEnd(),
		`- updated: ${oneLine(record.updatedAt)}`.trimEnd(),
	];
}

/**
 * 用给定记录整体替换 `## 渠道破冰` 区段（records 为空时删掉区段）。
 * trailing 里的其他内容（`## 发送提醒`、用户备注）原样保留。
 */
export function setChannelGreetingsInContent(
	content: string,
	records: ChannelGreetingRecord[],
): string {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const range = sectionRange(lines);
	if (records.length === 0 && !range) return content;

	let next = range
		? [...lines.slice(0, range.start), ...lines.slice(range.end)]
		: [...lines];
	while (next.length > 0 && (next[next.length - 1] ?? "").trim() === "") {
		next.pop();
	}
	if (records.length > 0) {
		if (next.length > 0) next.push("");
		next.push(GREETING_SECTION_HEADING, "");
		records.forEach((record, index) => {
			if (index > 0) next.push("");
			next.push(...renderChannelGreetingBlock(record));
		});
	}
	parsed.file.trailing = next.join("\n").trim();
	return renderCustomerAIFile(parsed.file);
}

/** 按联系人 id + 渠道名找一条破冰文案（渠道名比较忽略大小写与分隔符）。 */
export function findChannelGreeting(
	records: ChannelGreetingRecord[],
	contactId: string,
	channelLabel: string,
): ChannelGreetingRecord | null {
	const normalize = (value: string): string =>
		value.toLowerCase().replace(/[\s_-]+/g, "");
	const label = normalize(channelLabel);
	return (
		records.find(
			(record) =>
				record.contactId === contactId &&
				normalize(record.channel) === label,
		) ?? null
	);
}
