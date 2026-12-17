import type { Plugin } from "obsidian";
import { isWhatsAppTagText, mentionsWhatsApp } from "../core/channel-labels";
import { findWhatsAppPhoneInLine } from "../core/whatsapp-line";

/**
 * WhatsApp 跳转链接只在渲染时生成，不写进 Markdown。
 *
 * 不依赖 `getSectionInfo`（Live Preview 里可能拿不到），直接按文本模式识别，
 * 所以阅读视图和 Live Preview 都能生效，手动写的行也一样：
 * - 同一行带 `#Contact/WA` / `#Contact/WhatsApp` 标签的电话（客户笔记联系人区段）；
 * - 提醒任务里写着 WhatsApp 的行：
 *   - 旧格式 `- WhatsApp：51 957 011 912`；
 *   - 新格式 `- [ ] WhatsApp 联系 张三 · [[客户]] (@…)`，号码在二级项里。
 *
 * 链接只在渲染结果里追加，源文件保持原样。
 */

/** 提醒里这些子项不是渠道内容，即使有数字也不加链接。 */
const SKIP_LINE_RE = /^\s*(?:邮件|摘要|客户当地时间|文案)[：:]/;
const LINK_CLASS = "eo-wa-link";
const LINK_TEXT = "打开聊天";
const TASK_ITEM_SELECTOR = "li[data-task], li.task-list-item";

export function registerWhatsAppLinkDecorator(plugin: Plugin): void {
	plugin.registerMarkdownPostProcessor((el) => decorateWhatsAppLinks(el));
}

function decorateWhatsAppLinks(root: HTMLElement): void {
	// 绝大多数块里没有 WhatsApp / Contact 标签，先做一次廉价的字符串过滤。
	const text = root.textContent ?? "";
	if (!/WhatsApp|#Contact\//i.test(text)) return;

	for (const line of lineCandidates(root)) {
		if (line.querySelector(`a.${LINK_CLASS}`)) continue;
		const own = ownText(line);
		if (SKIP_LINE_RE.test(own)) continue;

		if (isWhatsAppTagText(own)) {
			linkifyFirstPhone(line);
			continue;
		}

		if (!mentionsWhatsApp(own)) continue;
		// WhatsApp 字样出现在普通段落里（比如邮件正文）不处理，只处理提醒任务。
		if (!isTaskLine(line)) continue;

		const nested = Array.from(line.querySelectorAll("li"));
		if (nested.length === 0) {
			linkifyFirstPhone(line);
			continue;
		}
		for (const child of nested) {
			const childLine = child as HTMLElement;
			if (childLine.querySelector(`a.${LINK_CLASS}`)) continue;
			const childText = ownText(childLine);
			if (SKIP_LINE_RE.test(childText) || childText.includes("@")) continue;
			linkifyFirstPhone(childLine);
		}
	}
}

/** 所属提醒任务块里的 `- 文案：…` 子项（非任务行返回 null）。 */
function taskGreetingText(line: HTMLElement): string | null {
	const task = line.closest(TASK_ITEM_SELECTOR);
	if (!task) return null;
	for (const child of Array.from(task.querySelectorAll("li"))) {
		const text = ownText(child as HTMLElement).trim();
		const match = text.match(/^文案[：:]\s*(.+)$/);
		if (match && (match[1] ?? "").trim()) return (match[1] ?? "").trim();
	}
	return null;
}

/** 提醒任务行，或任务下的二级项（往上层找任务项）。 */
function isTaskLine(line: HTMLElement): boolean {
	return line.matches(TASK_ITEM_SELECTOR) || line.closest(TASK_ITEM_SELECTOR) !== null;
}

/** 块内的候选行：`li` / `p` 本身及其后代。 */
function lineCandidates(root: HTMLElement): HTMLElement[] {
	const lines: HTMLElement[] = [];
	if (root.matches("li, p")) lines.push(root);
	for (const node of Array.from(root.querySelectorAll("li, p"))) {
		lines.push(node as HTMLElement);
	}
	return lines;
}

/** 一行的“自己的文本”：去掉嵌套列表，避免父项把子项内容也算进来。 */
function ownText(line: HTMLElement): string {
	const clone = line.cloneNode(true) as HTMLElement;
	for (const nested of Array.from(clone.querySelectorAll("ul, ol"))) {
		nested.remove();
	}
	return clone.textContent ?? "";
}

/** 找到本行自己的第一个含电话号码的文本节点。 */
function findPhoneTextNode(line: HTMLElement): Text | null {
	const walker = line.ownerDocument.createTreeWalker(
		line,
		NodeFilter.SHOW_TEXT,
	);
	let current = walker.nextNode();
	while (current) {
		const text = current as Text;
		const parent = text.parentElement;
		if (
			parent &&
			parent.closest("a, code, pre") === null &&
			belongsToLine(text, line) &&
			findWhatsAppPhoneInLine(text.nodeValue ?? "")
		) {
			return text;
		}
		current = walker.nextNode();
	}
	return null;
}

/** 文本节点是否属于这一行（嵌套 `li` 的文字归子行，不归父行）。 */
function belongsToLine(text: Text, line: HTMLElement): boolean {
	const owner = text.parentElement?.closest("li") ?? null;
	return owner === null || owner === line;
}

function linkifyFirstPhone(line: HTMLElement): void {
	if (line.querySelector(`a.${LINK_CLASS}`)) return;
	const node = findPhoneTextNode(line);
	if (!node) return;
	const match = findWhatsAppPhoneInLine(node.nodeValue ?? "");
	const parent = node.parentNode;
	if (!match || !parent) return;

	const rest = match.start > 0 ? node.splitText(match.start) : node;
	const tail = rest.splitText(match.end - match.start);

	const greeting = taskGreetingText(line);
	const href = greeting
		? `${match.href}?text=${encodeURIComponent(greeting)}`
		: match.href;

	const anchor = line.ownerDocument.createElement("a");
	anchor.className = LINK_CLASS;
	anchor.setAttribute("href", href);
	anchor.setAttribute("target", "_blank");
	anchor.setAttribute("rel", "noopener");
	anchor.setAttribute("aria-label", "在 WhatsApp 中打开");
	anchor.textContent = LINK_TEXT;
	parent.insertBefore(anchor, tail);
}
