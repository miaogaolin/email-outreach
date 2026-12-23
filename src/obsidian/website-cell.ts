import { Notice, setIcon, setTooltip } from "obsidian";
import { parseWebsiteValue } from "../core/website";
import { copyText } from "./clipboard";

/**
 * 「官网」列单元格：地址本身是可点击的外部链接，旁边带一个复制按钮。
 * 解析不出网址时返回 null，调用方按普通文本渲染。
 */
export function renderWebsiteCell(value: unknown): HTMLElement | null {
	const site = parseWebsiteValue(value);
	if (!site) return null;

	const cell = document.createElement("span");
	cell.className = "eo-website-cell";

	const link = document.createElement("a");
	link.className = "external-link eo-website-link";
	link.href = site.href;
	link.target = "_blank";
	link.rel = "noopener";
	link.textContent = site.text;
	setTooltip(link, `打开官网：${site.href}`);
	link.addEventListener("click", (event) => {
		event.stopPropagation();
	});
	cell.appendChild(link);

	const copy = document.createElement("button");
	copy.type = "button";
	copy.className = "eo-copy-btn";
	setIcon(copy, "copy");
	setTooltip(copy, "复制官网地址");
	copy.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		void copyText(site.href).then(
			() => {
				setIcon(copy, "check");
				window.setTimeout(() => setIcon(copy, "copy"), 1200);
			},
			() => {
				new Notice("复制失败，请手动选择官网地址复制");
			},
		);
	});
	cell.appendChild(copy);

	return cell;
}
