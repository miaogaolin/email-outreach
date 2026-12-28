import type { App, HoverParent, HoverPopover, Plugin } from "obsidian";

/** 与 Page preview 设置里显示的来源 ID 一致；插件的所有双链视图共用一个来源。 */
export const HOVER_LINK_SOURCE = "email-outreach";
export const HOVER_LINK_SOURCE_DISPLAY = "Email Outreach 开发邮件";

/**
 * 把插件注册成 Obsidian 自带「页面预览」的一个来源。
 * defaultMod=true 与编辑器里的双链一致：默认按住 Ctrl/Cmd 悬停才预览，
 * 用户可以在 设置 → 核心插件 → 页面预览 里单独开关这个来源。
 */
export function registerHoverPreviewSource(plugin: Plugin): void {
	plugin.registerHoverLinkSource(HOVER_LINK_SOURCE, {
		display: HOVER_LINK_SOURCE_DISPLAY,
		defaultMod: true,
	});
}

function linktextOf(link: Element): string | null {
	const dataHref = link.getAttribute("data-href");
	if (dataHref && dataHref !== "#") return dataHref;
	const href = link.getAttribute("href");
	return href && href !== "#" ? href : null;
}

/** 触发一次 Obsidian 原生 hover-link 事件，交给 Page preview 核心插件处理。 */
export function triggerInternalLinkPreview(
	app: App,
	hoverParent: HoverParent,
	event: MouseEvent,
	targetEl: HTMLElement,
	linktext: string,
	sourcePath = "",
): void {
	if (!linktext) return;
	// 与 Obsidian 自己渲染的链接保持一致：鼠标只是在链接内部移动时不重复触发。
	const related = event.relatedTarget;
	if (related instanceof Node && targetEl.contains(related)) return;
	app.workspace.trigger("hover-link", {
		event,
		source: HOVER_LINK_SOURCE,
		hoverParent,
		targetEl,
		linktext,
		sourcePath,
	});
}

/**
 * 监听容器内所有双链元素（`a.internal-link` / `span.internal-link`）的悬停，
 * 用 data-href 作为预览目标；没有双链元素时什么也不做。
 */
export function attachInternalLinkHoverPreview(
	container: HTMLElement,
	app: App,
	hoverParent: HoverParent,
	options: { sourcePath?: string } = {},
): () => void {
	const onMouseOver = (event: MouseEvent): void => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const link = target.closest(".internal-link");
		if (!(link instanceof HTMLElement) || !container.contains(link)) return;
		const linktext = linktextOf(link);
		if (!linktext) return;
		const sourcePath =
			link.getAttribute("data-source-path") ?? options.sourcePath ?? "";
		triggerInternalLinkPreview(
			app,
			hoverParent,
			event,
			link,
			linktext,
			sourcePath,
		);
	};
	container.addEventListener("mouseover", onMouseOver);
	return () => container.removeEventListener("mouseover", onMouseOver);
}

/** 视图/弹窗关闭时收掉当前持有着的 Page preview 浮层，避免留下悬挂预览。 */
export function closeHoverPreview(hoverParent: HoverParent): void {
	const popover = hoverParent.hoverPopover as HoverPopover | null;
	hoverParent.hoverPopover = null;
	if (!popover) return;
	try {
		popover.unload();
	} catch {
		// Page preview 可能已经自行关闭。
	}
}
