import {
	findWhatsAppPhone,
	isWhatsAppTagText,
	type WhatsAppPhoneMatch,
} from "./channel-labels";
import { hasInvalidStatusTag } from "./contact-status";

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/**
 * 判断某一行是否需要生成 WhatsApp 跳转链接。
 *
 * 供编辑器扩展（Live Preview）按行判断，不依赖 DOM：
 * - 带 `#Contact/WA` / `#Contact/WhatsApp` 标签的联系人行；
 * - 写着 WhatsApp 的提醒任务（新格式标题 + 二级项裸号码、旧格式 `WhatsApp：号码`）；
 * - 任务下没写 WhatsApp 但所属任务标题是 WhatsApp 的号码行。
 *
 * 邮件 / 邮箱 / 摘要 / 客户当地时间子项一律跳过。
 */

export interface WhatsAppLineLink {
	href: string;
	/** 号码在这一行里的结束位置（用于插入链接）。 */
	end: number;
}

/** 找一行里的 WhatsApp 电话；提醒时间 `(@YYYY-MM-DD HH:mm)` 里的数字不算。 */
export function findWhatsAppPhoneInLine(
	text: string,
): WhatsAppPhoneMatch | null {
	return findWhatsAppPhone(
		text.replace(/\(@[^)]*\)/g, (value) => " ".repeat(value.length)),
	);
}

const SKIP_LINE_RE = /^\s*(?:[-*+]\s+)?(?:邮件|邮箱|摘要|客户当地时间|文案)[：:]/;
const GREETING_LINE_RE = /^\s*(?:[-*+]\s+)?文案[：:]\s*(.+)$/;
const TASK_RE = /^(\s*)[-*+]\s+\[[ xX]\]\s+/;
const LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+/;
const WHATSAPP_LABEL_RE = /^\s*(?:[-*+]\s+)?WhatsApp\s*[：:]/i;
const WHATSAPP_WORD_RE = /WhatsApp/i;

function indentWidth(line: string): number {
	const leading = /^[ \t]*/.exec(line)?.[0] ?? "";
	return leading.replace(/\t/g, "    ").length;
}

/** 往上找最近的任务行（缩进更浅的列表项）；遇到非列表内容/标题就停止。 */
function ancestorTaskLine(lines: string[], index: number): string | null {
	const width = indentWidth(lines[index] ?? "");
	for (let cursor = index - 1; cursor >= 0; cursor--) {
		const line = lines[cursor] ?? "";
		if (line.trim() === "") continue;
		if (/^#{1,6}\s/.test(line)) return null;
		if (indentWidth(line) >= width) continue;
		if (TASK_RE.test(line)) return line;
		if (!LIST_RE.test(line)) return null;
	}
	return null;
}

export function whatsAppLinkInLines(
	lines: string[],
	index: number,
): WhatsAppLineLink | null {
	const text = lines[index] ?? "";
	if (!text.trim() || SKIP_LINE_RE.test(text)) return null;
	// 失效类状态只跟邮箱走：那一行有邮箱且被标了失效就不给跳转链接（fail-closed）。
	if (EMAIL_RE.test(text) && hasInvalidStatusTag(text)) return null;

	const isTask = TASK_RE.test(text);
	const ancestor = isTask ? null : ancestorTaskLine(lines, index);
	const inTask = isTask || ancestor !== null;
	const mentions = WHATSAPP_WORD_RE.test(text);
	const allowed =
		isWhatsAppTagText(text) ||
		WHATSAPP_LABEL_RE.test(text) ||
		(mentions && inTask) ||
		(!mentions && ancestor !== null && WHATSAPP_WORD_RE.test(ancestor));
	if (!allowed) return null;

	const match = findWhatsAppPhoneInLine(text);
	if (!match) return null;
	// 只有提醒任务块里的号田才带 `?text=`：文案就在同一任务块的 `- 文案：…` 子项里。
	const greeting = inTask ? taskGreetingText(lines, index, isTask) : null;
	const href = greeting
		? `${match.href}?text=${encodeURIComponent(greeting)}`
		: match.href;
	return { href, end: match.end };
}

/** 找到包含该行的提醒任务块（从任务行到下一个顶级内容），取其中的 `- 文案：…`。 */
function taskGreetingText(
	lines: string[],
	index: number,
	isTask: boolean,
): string | null {
	let start = index;
	if (!isTask) {
		const width = indentWidth(lines[index] ?? "");
		start = -1;
		for (let cursor = index - 1; cursor >= 0; cursor--) {
			const line = lines[cursor] ?? "";
			if (line.trim() === "") continue;
			if (/^#{1,6}\s/.test(line)) break;
			if (indentWidth(line) >= width) continue;
			if (TASK_RE.test(line)) {
				start = cursor;
			}
			break;
		}
		if (start < 0) return null;
	}
	for (let cursor = start + 1; cursor < lines.length; cursor++) {
		const line = lines[cursor] ?? "";
		if (TASK_RE.test(line) || /^#{1,6}\s/.test(line)) break;
		if (!/^\s/.test(line) && line.trim() !== "") break;
		const match = line.match(GREETING_LINE_RE);
		if (match && (match[1] ?? "").trim()) return (match[1] ?? "").trim();
	}
	return null;
}
