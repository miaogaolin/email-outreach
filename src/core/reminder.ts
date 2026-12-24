import { parseCustomerAIFile, renderCustomerAIFile } from "./ai-file";
import { channelDisplayLabel } from "./channel-labels";
import { isInvalidStatus } from "./contact-status";
import { formatBeijingTime } from "./send-time";
import type { ContactChannel } from "./types";
import { toWikilink } from "./wikilinks";

/**
 * 已验收邮件的 Reminder 任务。
 *
 * 任务写在 AI 开发信息文件末尾的 `## 发送提醒` 区段（属于文件的 trailing），
 * 用隐藏的 `<!-- eo-reminder: ID -->` 标记与邮件 ID 关联，方便重复验收时
 * 替换而不是追加。时间用北京时间，格式与 Reminder 插件兼容：
 * `(@YYYY-MM-DD HH:mm)`。
 *
 * 邮件内容与提醒在同一个文件里，所以邮件链接直接用同文件标题链接
 * `[[#邮件 NNN · 联系人 · 状态]]`，不带文件路径。
 */

export const REMINDER_SECTION_HEADING = "## 发送提醒";

const SECTION_HEADING_RE = /^##\s+发送提醒\s*$/;
// CommonMark 允许顶级列表项前有最多 3 个空格；Reminder 插件或手工编辑
// 偶尔会留下这种缩进（2026-12-24 Balmoral 就出现了一行一个空格）。
// 4 个空格以上仍视为子项，不当作顶级任务。
const TASK_LINE_RE = /^ {0,3}- \[[ xX]\] /;
const CHECKED_TASK_RE = /^ {0,3}- \[[xX]\] /;
const EMAIL_MARKER_PREFIX = "<!-- eo-reminder:";
const CONTACT_MARKER_PREFIX = "<!-- eo-reminder-contact:";
const DONE_MARKER_PREFIX = "<!-- eo-reminder-sent:";
const H1_H2_RE = /^#{1,2}\s+/;

export type ReminderKind = "email" | "contact";

export interface EmailReminderInput {
	customerName: string;
	/** 客户双链目标，例如 `BDG Safety`。 */
	customerLink: string;
	emailId: string;
	/** 邮件块标题（不含 `### `），由 `emailHeadingText` 生成。 */
	emailHeading: string;
	contact: string;
	email: string;
	summaryZh: string;
	/** 客户当地时间的建议发送时间。 */
	suggestedTime: string | null;
	timezone: string | null;
	/** 这封邮件的附件文件名（只用于提醒里核对）。 */
	attachments?: string[];
	/** 联系人的 `#Contact/...` 渠道。 */
	channels?: ContactChannel[];
	/** 渠道破冰文案（按渠道名匹配），命中时写到对应的渠道任务上。 */
	channelGreetings?: Array<{ channel: string; text: string }>;
	/** 联系人除主邮箱外的其它邮箱（备用邮箱），只写进提醒备注，不单独发。 */
	alternateEmails?: string[];
}

export interface EmailReminder {
	emailId: string;
	kind: ReminderKind;
	/** 北京时间 `YYYY-MM-DD HH:mm`。 */
	time: string;
	/** 隐藏标记，用于幂等更新/删除。 */
	marker: string;
	/** 完整 Markdown 任务块（含子项与标记）。 */
	block: string;
}

export interface EmailReminderSet {
	email: EmailReminder | null;
	/** 每个 `#Contact/...` 渠道一条任务，顺序与联系人的渠道顺序一致。 */
	contacts: EmailReminder[];
}

export interface ReminderTaskInfo {
	emailId: string;
	kind: ReminderKind;
	checked: boolean;
	done: boolean;
	/** 任务块原文（含子项与标记）。 */
	block: string;
}

interface MarkerRef {
	index: number;
	kind: ReminderKind;
	emailId: string;
}

interface TaskRange {
	start: number;
	end: number;
	ref: MarkerRef;
}

function oneLine(value: string | null | undefined): string {
	return (value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
}

function markerFor(prefix: string, emailId: string): string {
	return `${prefix} ${oneLine(emailId)} -->`;
}

export function reminderMarker(emailId: string): string {
	return markerFor(EMAIL_MARKER_PREFIX, emailId);
}

export function contactReminderMarker(emailId: string): string {
	return markerFor(CONTACT_MARKER_PREFIX, emailId);
}

export function reminderSentMarker(emailId: string): string {
	return markerFor(DONE_MARKER_PREFIX, emailId);
}

function markerId(line: string, prefix: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith(prefix) || !trimmed.endsWith("-->")) return null;
	const id = trimmed.slice(prefix.length, -3).trim();
	return id || null;
}

function isAnyMarkerLine(line: string): boolean {
	const trimmed = line.trim();
	return (
		markerId(trimmed, EMAIL_MARKER_PREFIX) !== null ||
		markerId(trimmed, CONTACT_MARKER_PREFIX) !== null ||
		markerId(trimmed, DONE_MARKER_PREFIX) !== null
	);
}

/** 是否带「邮件/渠道任务」的关联标记（不含 sent 完成标记）。 */
function isAssociationMarkerLine(line: string): boolean {
	const trimmed = line.trim();
	return (
		markerId(trimmed, EMAIL_MARKER_PREFIX) !== null ||
		markerId(trimmed, CONTACT_MARKER_PREFIX) !== null
	);
}

/** 去掉复选框后的任务标题。 */
function taskTitle(line: string): string {
	return line.replace(TASK_LINE_RE, "").trim();
}

/** 是否是邮件主提醒（新格式「发送邮件给 …」或旧格式「[[客户]] · 发送邮件给 …」）。 */
function isEmailMainTaskLine(line: string): boolean {
	const title = taskTitle(line);
	return (
		/^发送(?:开发)?邮件给\s/.test(title) ||
		/·\s*发送(?:开发)?邮件给\s/.test(title)
	);
}

/** 从主任务块里的同文件标题链接 `- 邮件：[[#邮件 001 · …]]` 取邮件的 ID。 */
function reminderEmailId(lines: string[]): string | null {
	for (const line of lines) {
		const match = /^\s*[-*+]\s*邮件：\s*\[\[#邮件\s+([^\s·|\]]+)/.exec(line);
		if (match?.[1]) return match[1];
	}
	return null;
}

/**
 * 给丢失了 `<!-- eo-reminder: ID -->` 的已发送邮件主提醒补回标记。
 *
 * 外部编辑（例如 Reminder 插件/手工）可能只留下任务正文，隐藏注释被误删，
 * 单靠标记对账会认为这封邮件没有提醒。这里按任务标题 + 同文件邮件标题链接
 * 认回主提醒：只认主任务（渠道任务标题是「WhatsApp 联系 …」），只认没有
 * 任何关联标记的块，不会误改用户自己写的任务或还在等待验收的提醒。
 */
function adoptMarkerlessEmailReminder(content: string, emailId: string): string {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	if (lines.length === 0) return content;
	if (
		findMarkerRefs(lines).some(
			(ref) => ref.kind === "email" && ref.emailId === emailId,
		)
	) {
		return content;
	}
	const section = findSection(lines);
	if (!section) return content;

	for (let i = section.start + 1; i < section.end; i++) {
		const line = lines[i] ?? "";
		if (!TASK_LINE_RE.test(line)) continue;
		const end = findTaskEnd(lines, i);
		const block = lines.slice(i, end);
		if (
			!block.some(isAssociationMarkerLine) &&
			isEmailMainTaskLine(line) &&
			reminderEmailId(block) === emailId
		) {
			let insertAt = end;
			while (insertAt > i + 1 && (lines[insertAt - 1] ?? "").trim() === "") {
				insertAt--;
			}
			lines.splice(insertAt, 0, reminderMarker(emailId));
			parsed.file.trailing = joinTrailing(lines);
			return renderCustomerAIFile(parsed.file);
		}
		i = end - 1;
	}
	return content;
}

function customerTarget(input: EmailReminderInput): string {
	return oneLine(input.customerLink) || oneLine(input.customerName) || "客户";
}

function contactLabel(input: EmailReminderInput): string {
	return oneLine(input.contact) || oneLine(input.email) || "联系人";
}

/**
 * 同文件标题链接。标题里有 `|` / `#` / `[]` 或联系人为空时，Obsidian 的
 * wikilink 解析不可靠，降级成纯文本邮件编号。
 */
function emailLink(input: EmailReminderInput): string {
	const heading = oneLine(input.emailHeading);
	if (!heading || !oneLine(input.contact) || /[\[\]|#\r\n]/.test(heading)) {
		return `邮件 ${oneLine(input.emailId) || "001"}`;
	}
	return `[[#${heading}]]`;
}

/** 为一个已验收邮件构建主任务与按渠道拆分的任务。 */
export function buildEmailReminders(input: EmailReminderInput): EmailReminderSet {
	const time = formatBeijingTime(input.suggestedTime, input.timezone);
	if (!time) return { email: null, contacts: [] };

	const emailId = oneLine(input.emailId) || "001";
	const customerLink = toWikilink(customerTarget(input));
	const contact = contactLabel(input);
	const link = emailLink(input);

	const emailLines: string[] = [
		`- [ ] 发送邮件给 ${contact} · ${customerLink} (@${time})`,
		`    - 邮件：${link}`,
	];
	const email = oneLine(input.email);
	if (email) emailLines.push(`    - ${email}`);
	const alternateEmails = (input.alternateEmails ?? [])
		.map((address) => oneLine(address))
		.filter((address) => address !== "");
	if (alternateEmails.length > 0) {
		emailLines.push(`    - 备用邮箱：${alternateEmails.join("、")}`);
	}
	const attachmentNames = (input.attachments ?? [])
		.map((path) => oneLine(path).split("/").pop() ?? "")
		.filter((name) => name !== "");
	if (attachmentNames.length > 0) {
		emailLines.push(`    - 附件：${attachmentNames.join("、")}`);
	}
	const summary = oneLine(input.summaryZh);
	if (summary) emailLines.push(`    - 摘要：${summary}`);
	const suggested = oneLine(input.suggestedTime);
	const timezone = oneLine(input.timezone);
	if (suggested && timezone && timezone !== "Asia/Shanghai") {
		emailLines.push(`    - 客户当地时间：${suggested} · ${timezone}`);
	}
	const emailMarker = reminderMarker(emailId);
	emailLines.push(emailMarker);

	const emailReminder: EmailReminder = {
		emailId,
		kind: "email",
		time,
		marker: emailMarker,
		block: emailLines.join("\n"),
	};

	const channels = (input.channels ?? []).filter((channel) => {
		if (oneLine(channel.tag) === "") return false;
		// 标了失效状态的渠道不再生成联系提醒任务（fail-closed）。
		const status = channel.status ?? null;
		return status === null ? true : !isInvalidStatus(status);
	});
	const greetingFor = (label: string): string => {
		const key = label.toLowerCase().replace(/[\s_-]+/g, "");
		const hit = (input.channelGreetings ?? []).find(
			(item) =>
				item.channel.toLowerCase().replace(/[\s_-]+/g, "") === key,
		);
		return oneLine(hit?.text);
	};
	const contacts: EmailReminder[] = [];
	for (const channel of channels) {
		const label = channelDisplayLabel(oneLine(channel.tag));
		const lines: string[] = [
			`- [ ] ${label} 联系 ${contact} · ${customerLink} (@${time})`,
			`    - 邮件：${link}`,
		];
		const content = oneLine(channel.content);
		if (content) lines.push(`    - ${content}`);
		const greeting = greetingFor(label);
		if (greeting) lines.push(`    - 文案：${greeting}`);
		const marker = contactReminderMarker(emailId);
		lines.push(marker);
		contacts.push({
			emailId,
			kind: "contact",
			time,
			marker,
			block: lines.join("\n"),
		});
	}

	return { email: emailReminder, contacts };
}

function findSection(lines: string[]): { start: number; end: number } | null {
	const start = lines.findIndex((line) => SECTION_HEADING_RE.test(line.trim()));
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

/** 从标记行往上找到所属任务行；遇到别的标记/标题就返回 -1。 */
function findTaskStart(lines: string[], markerIndex: number): number {
	for (let i = markerIndex - 1; i >= 0; i--) {
		const line = lines[i] ?? "";
		if (TASK_LINE_RE.test(line)) return i;
		if (isAnyMarkerLine(line)) return -1;
		if (H1_H2_RE.test(line)) return -1;
	}
	return -1;
}

/**
 * 任务块结束位置：下一条顶级任务/标题，或第一条不属于任务的顶级内容。
 * 缩进子项、标记行和空行都算任务块的一部分。
 */
function findTaskEnd(lines: string[], start: number): number {
	let end = start + 1;
	while (end < lines.length) {
		const line = lines[end] ?? "";
		if (H1_H2_RE.test(line) || TASK_LINE_RE.test(line)) break;
		if (line.trim() === "" || /^\s/.test(line) || isAnyMarkerLine(line)) {
			end++;
			continue;
		}
		break;
	}
	return end;
}

function findMarkerRefs(lines: string[]): MarkerRef[] {
	const refs: MarkerRef[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const emailId = markerId(line, EMAIL_MARKER_PREFIX);
		if (emailId) {
			refs.push({ index: i, kind: "email", emailId });
			continue;
		}
		const contactId = markerId(line, CONTACT_MARKER_PREFIX);
		if (contactId) refs.push({ index: i, kind: "contact", emailId: contactId });
	}
	return refs;
}

function taskRanges(
	lines: string[],
	predicate: (ref: MarkerRef) => boolean,
): TaskRange[] {
	const ranges: TaskRange[] = [];
	for (const ref of findMarkerRefs(lines)) {
		if (!predicate(ref)) continue;
		const start = findTaskStart(lines, ref.index);
		if (start < 0) continue;
		ranges.push({ start, end: findTaskEnd(lines, start), ref });
	}
	return ranges;
}

function removeRanges(lines: string[], ranges: TaskRange[]): string[] {
	if (ranges.length === 0) return lines;
	const next = [...lines];
	for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
		next.splice(range.start, range.end - range.start);
	}
	return next;
}

function hasDoneMarker(lines: string[], emailId: string): boolean {
	const marker = reminderSentMarker(emailId);
	return lines.some((line) => line.trim() === marker);
}

function joinTrailing(lines: string[]): string {
	return lines.join("\n").trim();
}

/**
 * 清理没有对应任务的孤立标记。
 *
 * 用户手动删除任务行时，隐藏标记可能残留；它们不再对应任何任务，
 * 留着只会干扰后续 upsert/删除。只清理插件自己写的标记，不动用户内容。
 */
export function cleanupOrphanReminderMarkersInContent(content: string): string {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const emailIdsWithTask = new Set<string>();
	const orphanMarkerIndexes = new Set<number>();
	for (const ref of findMarkerRefs(lines)) {
		const start = findTaskStart(lines, ref.index);
		if (start < 0) {
			orphanMarkerIndexes.add(ref.index);
			continue;
		}
		if (ref.kind === "email") emailIdsWithTask.add(ref.emailId);
	}

	let changed = false;
	let next: string[] = [];
	for (let index = 0; index < lines.length; index++) {
		if (orphanMarkerIndexes.has(index)) {
			changed = true;
			continue;
		}
		const line = lines[index] ?? "";
		const doneId = markerId(line, DONE_MARKER_PREFIX);
		if (doneId && !emailIdsWithTask.has(doneId)) {
			changed = true;
			continue;
		}
		next.push(line);
	}
	if (!changed) return content;

	const section = findSection(next);
	if (section) {
		const body = next.slice(section.start + 1, section.end);
		if (body.every((line) => line.trim() === "")) {
			next = [...next.slice(0, section.start), ...next.slice(section.end)];
		}
	}

	parsed.file.trailing = joinTrailing(next);
	return renderCustomerAIFile(parsed.file);
}

/** 列出 trailing 里的发送提醒任务；已勾选/已处理状态也一并返回。 */
export function listEmailReminderTasks(content: string): ReminderTaskInfo[] {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const tasks: ReminderTaskInfo[] = [];
	for (const ref of findMarkerRefs(lines)) {
		const start = findTaskStart(lines, ref.index);
		if (start < 0) continue;
		const end = findTaskEnd(lines, start);
		const blockLines = lines.slice(start, end);
		const doneMarker = reminderSentMarker(ref.emailId);
		tasks.push({
			emailId: ref.emailId,
			kind: ref.kind,
			checked: CHECKED_TASK_RE.test(lines[start] ?? ""),
			done: blockLines.some((line) => line.trim() === doneMarker),
			block: blockLines.join("\n").trim(),
		});
	}
	return tasks;
}

const INSERTED_WHATSAPP_LINK_RE =
	/ · \[打开聊天\]\(https:\/\/wa\.me\/\d+\)/g;

/**
 * 清掉上一版错误写进正文的 WhatsApp 链接后缀（只清插件自己生成的那一段）。
 *
 * WhatsApp 链接现在由渲染层按需生成，正文应保持纯文本；这个函数幂等，
 * 只在 trailing 里替换，不碰邮件块和用户内容。
 */
export function stripInsertedWhatsAppLinksInContent(content: string): string {
	const parsed = parseCustomerAIFile(content);
	if (!parsed.file.trailing) return content;
	const next = parsed.file.trailing.replace(INSERTED_WHATSAPP_LINK_RE, "");
	if (next === parsed.file.trailing) return content;
	parsed.file.trailing = next;
	return renderCustomerAIFile(parsed.file);
}

/**
 * 旧版提醒格式：标题带“发送开发邮件给”、邮件子项是文件链接，或
 * 主任务下直接挂了 `#Contact/...` 渠道行。
 */
export function isLegacyReminderBlock(block: string): boolean {
	const lines = block.split("\n");
	if ((lines[0] ?? "").includes("发送开发邮件给")) return true;
	if (/^\s+- #Contact\//m.test(block)) return true;
	const emailLine = lines.find((line) => /^\s+- 邮件：/.test(line));
	if (!emailLine) return false;
	const value = emailLine.replace(/^\s+- 邮件：/, "").trim();
	return value.startsWith("[[") && !value.startsWith("[[#");
}

function insertBlocks(lines: string[], blocks: string[]): string[] {
	if (blocks.length === 0) return lines;
	const blockLines: string[] = [];
	for (let index = 0; index < blocks.length; index++) {
		if (index > 0) blockLines.push("");
		blockLines.push(...blocks[index]!.split("\n"));
	}

	const section = findSection(lines);
	if (section) {
		// 插到区段最后一个非空行之后；保留区段尾部的空行。
		let insertAt = section.end;
		while (
			insertAt > section.start + 1 &&
			(lines[insertAt - 1] ?? "").trim() === ""
		) {
			insertAt--;
		}
		const next = lines.slice(0, insertAt);
		if (next.length > 0 && next[next.length - 1]!.trim() !== "") {
			next.push("");
		}
		next.push(...blockLines);
		if (insertAt < lines.length && (lines[insertAt] ?? "").trim() !== "") {
			next.push("");
		}
		next.push(...lines.slice(insertAt));
		return next;
	}

	const next = [...lines];
	while (next.length > 0 && next[next.length - 1]!.trim() === "") {
		next.pop();
	}
	if (next.length > 0) next.push("");
	next.push(REMINDER_SECTION_HEADING, "", ...blockLines);
	return next;
}

/**
 * 在 AI 文件内容里写入一整套提醒（主任务 + 渠道任务）。
 *
 * - 同一邮件 ID 的旧主任务/渠道任务会被整块替换；
 * - 已存在的 sent 标记会保留，并把主任务保持为勾选，避免重复验收清掉已确认状态；
 * - 没有 `## 发送提醒` 区段时在文件末尾新建；
 * - 不触碰 trailing 里的其他用户内容。
 */
export function upsertEmailRemindersInContent(
	content: string,
	set: EmailReminderSet,
): string {
	const emailId = set.email?.emailId ?? set.contacts[0]?.emailId;
	if (!emailId) return content;

	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const wasDone = hasDoneMarker(lines, emailId);
	const ranges = taskRanges(lines, (ref) => ref.emailId === emailId);
	let next = removeRanges(lines, ranges);
	const emailMarker = reminderMarker(emailId);
	const contactMarker = contactReminderMarker(emailId);
	const doneMarker = reminderSentMarker(emailId);
	// 任务被手动删除时标记可能残留，先按 ID 清掉所有插件标记再重建。
	next = next.filter((line) => {
		const trimmed = line.trim();
		return (
			trimmed !== emailMarker &&
			trimmed !== contactMarker &&
			trimmed !== doneMarker
		);
	});

	const blocks: string[] = [];
	if (set.email) {
		let block = set.email.block;
		if (wasDone) {
			block = block.replace(/^- \[ \] /, "- [x] ");
			block += `\n${doneMarker}`;
		}
		blocks.push(block);
	}
	for (const reminder of set.contacts) blocks.push(reminder.block);

	parsed.file.trailing = joinTrailing(insertBlocks(next, blocks));
	return renderCustomerAIFile(parsed.file);
}

/**
 * 删除某封邮件的全部提醒（主任务 + 渠道任务 + sent 标记）。
 * 没有对应标记时原样返回，避免无意义地重写文件。
 * 区段删空后连同 `## 发送提醒` 标题一起移除。
 */
export function removeEmailReminderFromContent(
	content: string,
	emailId: string,
): string {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const emailMarker = reminderMarker(emailId);
	const contactMarker = contactReminderMarker(emailId);
	const doneMarker = reminderSentMarker(emailId);
	const ranges = taskRanges(lines, (ref) => ref.emailId === emailId);
	const hasMarker = lines.some((line) => {
		const trimmed = line.trim();
		return (
			trimmed === emailMarker ||
			trimmed === contactMarker ||
			trimmed === doneMarker
		);
	});
	if (ranges.length === 0 && !hasMarker) return content;

	let next = removeRanges(lines, ranges);
	next = next.filter((line) => {
		const trimmed = line.trim();
		return (
			trimmed !== emailMarker &&
			trimmed !== contactMarker &&
			trimmed !== doneMarker
		);
	});

	const section = findSection(next);
	if (section) {
		const body = next.slice(section.start + 1, section.end);
		if (body.every((line) => line.trim() === "")) {
			next = [...next.slice(0, section.start), ...next.slice(section.end)];
		}
	}

	parsed.file.trailing = joinTrailing(next);
	return renderCustomerAIFile(parsed.file);
}

/**
 * 删掉 `## 发送提醒` 里所有「未完成」的任务块（邮件主任务与渠道任务）：
 * 未勾选且块内没有 `<!-- eo-reminder-sent: -->` 标记。
 *
 * 已勾选或带 sent 标记的任务（包括 Reminder 插件「稍后提醒」又把勾去掉的）一律保留。
 * 区段删空后连同 `## 发送提醒` 标题一起移除；幂等（没改动时原样返回）。
 */
export function removePendingRemindersInContent(content: string): {
	content: string;
	removed: number;
} {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	if (lines.length === 0) return { content, removed: 0 };
	const ranges = taskRanges(lines, () => true).filter((range) => {
		if (CHECKED_TASK_RE.test(lines[range.start] ?? "")) return false;
		return !lines
			.slice(range.start, range.end)
			.some((line) => line.trim().startsWith(DONE_MARKER_PREFIX));
	});
	if (ranges.length === 0) return { content, removed: 0 };

	let next = removeRanges(lines, ranges);
	const section = findSection(next);
	if (section) {
		const body = next.slice(section.start + 1, section.end);
		if (body.every((line) => line.trim() === "")) {
			next = [...next.slice(0, section.start), ...next.slice(section.end)];
		}
	}

	parsed.file.trailing = joinTrailing(next);
	const rendered = renderCustomerAIFile(parsed.file);
	return {
		content: cleanupOrphanReminderMarkersInContent(rendered),
		removed: ranges.length,
	};
}

/**
 * 在已勾选的主任务标记下一行写入 sent 标记；幂等。
 *
 * 已存在 sent 标记但复选框被改回未勾选（例如 Reminder 插件的「稍后提醒」
 * 会把任务勾掉）时，仍然要补勾，不能让「已发送」与任务状态不一致。
 */
export function markEmailReminderSentInContent(
	content: string,
	emailId: string,
): string {
	// 标记被外部编辑删掉时先按任务标题 + 邮件链接认回，否则已发送邮件会
	// 因为没有 `eo-reminder: ID` 而被当成「没有提醒」静默跳过。
	const adopted = adoptMarkerlessEmailReminder(content, emailId);
	const parsed = parseCustomerAIFile(adopted);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const doneMarker = reminderSentMarker(emailId);

	const ref = findMarkerRefs(lines).find(
		(item) => item.kind === "email" && item.emailId === emailId,
	);
	if (!ref) return adopted;
	const start = findTaskStart(lines, ref.index);
	if (start < 0) return adopted;

	let changed = false;
	if (!CHECKED_TASK_RE.test(lines[start] ?? "")) {
		lines[start] = (lines[start] ?? "").replace(
			/^( {0,3})- \[ \] /,
			"$1- [x] ",
		);
		changed = true;
	}
	if (!lines.some((line) => line.trim() === doneMarker)) {
		lines.splice(ref.index + 1, 0, doneMarker);
		changed = true;
	}
	if (!changed) return adopted;

	parsed.file.trailing = joinTrailing(lines);
	return renderCustomerAIFile(parsed.file);
}

/**
 * 把已发送邮件的主任务重新勾选并补上 sent 标记。
 *
 * 邮件真的发出后，提醒任务就必须是完成状态。Reminder 插件的「稍后提醒」
 * 会把勾去掉但保留隐藏标记，用户在界面上再也不会看到这个提醒本该已完成；
 * 所以在插件加载和 AI 文件被改动时按 `sent: true` 做一次对账。
 * 未发送的邮件提醒不受影响，用户自己推迟的时间也保留。
 */
export function reconcileSentEmailRemindersInContent(content: string): string {
	const parsed = parseCustomerAIFile(content);
	const sentIds = parsed.file.emails
		.filter((record) => record.sent)
		.map((record) => record.id);
	let next = content;
	for (const emailId of sentIds) {
		next = markEmailReminderSentInContent(next, emailId);
	}
	return next;
}

/**
 * 把指定主任务恢复为未勾选，并移除 sent 标记。
 *
 * 用于写客户属性失败后的回滚。已勾选但没有 sent 标记的
 * 用户内容不受影响。
 */
export function uncheckEmailReminderInContent(
	content: string,
	emailId: string,
): string {
	const parsed = parseCustomerAIFile(content);
	const lines = parsed.file.trailing
		? parsed.file.trailing.split("\n")
		: [];
	const doneMarker = reminderSentMarker(emailId);
	const ref = findMarkerRefs(lines).find(
		(item) => item.kind === "email" && item.emailId === emailId,
	);
	let changed = false;
	if (ref) {
		const start = findTaskStart(lines, ref.index);
		if (start >= 0) {
			const line = lines[start] ?? "";
			if (CHECKED_TASK_RE.test(line)) {
				lines[start] = line.replace(
					/^( {0,3})- \[[xX]\] /,
					"$1- [ ] ",
				);
				changed = true;
			}
		}
	}
	const next = lines.filter((line) => line.trim() !== doneMarker);
	if (next.length !== lines.length) changed = true;
	if (!changed) return content;

	parsed.file.trailing = joinTrailing(next);
	return renderCustomerAIFile(parsed.file);
}
