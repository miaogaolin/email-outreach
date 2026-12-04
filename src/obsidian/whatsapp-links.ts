import type { MarkdownPostProcessorContext, Plugin } from "obsidian";
import {
	findWhatsAppPhone,
	isWhatsAppLabelLine,
	isWhatsAppTagText,
	mentionsWhatsApp,
} from "../core/channel-labels";
import { isContactHeading } from "../core/contact-parser";
import { nearestSectionHeading } from "../core/markdown-section";

/**
 * WhatsApp 跳转链接只在渲染时生成，不写进 Markdown。
 *
 * 生效范围只有两处：
 * - 客户笔记 `## Contact` / `## 联系人` 区段：同一行带 `#Contact/WA` 标签的电话；
 * - AI 开发信息文件 `## 发送提醒` 区段：按渠道命名的 WhatsApp 任务里的电话，
 *   以及旧格式的 `WhatsApp：<电话>` 行。
 *
 * 链接只在阅读视图 / Live Preview 的渲染结果里追加，源文件保持原样；手动写的
 * 行只要满足同样的文本模式也会出现链接。
 */

const REMINDER_HEADING = "发送提醒";
/** 提醒里这些子项不是渠道内容，即使有数字也不加链接。 */
const SKIP_LINE_RE = /^\s*(?:邮件|摘要|客户当地时间)[：:]/;
const LINK_CLASS = "eo-wa-link";
const LINK_TEXT = "打开聊天";

export function registerWhatsAppLinkDecorator(plugin: Plugin): void {
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		decorateWhatsAppLinks(el, ctx);
	});
}

function decorateWhatsAppLinks(
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
): void {
	// 绝大多数块里没有 WhatsApp / Contact 标签，先做一次廉价的字符串过滤。
	const text = el.textContent ?? "";
	if (!/WhatsApp|#Contact\//i.test(text)) return;

	// 拿不到章节信息时不猜，避免把链接加到插件不该管的地方。
	const info = ctx.getSectionInfo(el);
	if (!info) return;
	const heading = nearestSectionHeading(info.text, info.lineStart);

	if (isContactHeading(`## ${heading}`)) {
		decorateContactSection(el);
		return;
	}
	if (heading.replace(/\s+/g, "") === REMINDER_HEADING) {
		decorateReminderSection(el);
	}
}

function decorateContactSection(root: HTMLElement): void {
	for (const line of lineCandidates(root)) {
		if (line.querySelector(`a.${LINK_CLASS}`)) continue;
		if (!isWhatsAppTagText(ownText(line))) continue;
		linkifyFirstPhone(line);
	}
}

function decorateReminderSection(root: HTMLElement): void {
	for (const line of lineCandidates(root)) {
		if (line.querySelector(`a.${LINK_CLASS}`)) continue;
		const text = ownText(line);

		// 旧格式：`- WhatsApp：51 957 011 912`。
		if (isWhatsAppLabelLine(text)) {
			linkifyFirstPhone(line);
			continue;
		}

		// 新格式：任务标题写着 `WhatsApp 联系 …`，号码在二级项里。
		const nested = Array.from(line.querySelectorAll("li"));
		if (nested.length === 0 || !mentionsWhatsApp(text)) continue;
		for (const child of nested) {
			const childLine = child as HTMLElement;
			const childText = ownText(childLine);
			if (SKIP_LINE_RE.test(childText) || childText.includes("@")) continue;
			linkifyFirstPhone(childLine);
		}
	}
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
			findWhatsAppPhone(text.nodeValue ?? "")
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
	const match = findWhatsAppPhone(node.nodeValue ?? "");
	const parent = node.parentNode;
	if (!match || !parent) return;

	const rest = match.start > 0 ? node.splitText(match.start) : node;
	const tail = rest.splitText(match.end - match.start);

	const anchor = line.ownerDocument.createElement("a");
	anchor.className = LINK_CLASS;
	anchor.setAttribute("href", match.href);
	anchor.setAttribute("target", "_blank");
	anchor.setAttribute("rel", "noopener");
	anchor.setAttribute("aria-label", "在 WhatsApp 中打开");
	anchor.textContent = LINK_TEXT;
	parent.insertBefore(anchor, tail);
}
