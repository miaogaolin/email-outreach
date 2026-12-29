/** 把一段文本里的 http(s) 链接渲染成可点击的外链，其余按纯文本展示。 */
export function appendClickableText(container: HTMLElement, text: string): void {
	const pattern = /https?:\/\/[^\s<>"'）)】\]]+/g;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (index > last) container.appendText(text.slice(last, index));
		const raw = match[0];
		const trimmed = raw.replace(/[.,;:!?]+$/g, "");
		const anchor = container.createEl("a", {
			text: trimmed,
			href: trimmed,
		});
		anchor.setAttr("target", "_blank");
		anchor.setAttr("rel", "noopener");
		const rest = raw.slice(trimmed.length);
		if (rest) container.appendText(rest);
		last = index + raw.length;
	}
	if (last < text.length) container.appendText(text.slice(last));
}
