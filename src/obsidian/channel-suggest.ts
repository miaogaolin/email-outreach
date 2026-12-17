import { AbstractInputSuggest, App } from "obsidian";
import {
	channelOptions,
	suggestChannels,
	type ChannelOption,
} from "../core/channel-suggest";

/** 扫出客户目录里出现过的 `#Contact/...` 标签（读 metadataCache，同步、便宜）。 */
export function vaultContactChannelTags(app: App, dir: string): string[] {
	const scope = (dir ?? "").trim().replace(/\/+$/, "");
	const tags: string[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		if (scope && !file.path.startsWith(`${scope}/`)) continue;
		const cache = app.metadataCache.getFileCache(file);
		for (const tag of cache?.tags ?? []) {
			if (/^#Contact\//i.test(tag.tag)) tags.push(tag.tag);
		}
	}
	return tags;
}

export interface ChannelInputSuggestOptions {
	/** 客户目录：只扫这里的 `#Contact/...` 标签。 */
	customerDir: string;
	/** 选中候选后回调（写进配置的渠道名）。 */
	onPick?: (value: string) => void;
}

/**
 * 设置页「渠道」输入框的模糊下拉：输入 `wa`、`linkedin`、`#Contact/TG` 都能对上。
 * 候选项 = 常见渠道 + 客户笔记里实际用过的 `#Contact/...` 标签。
 */
export class ChannelInputSuggest extends AbstractInputSuggest<ChannelOption> {
	private readonly inputEl: HTMLInputElement;

	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly options: ChannelInputSuggestOptions,
	) {
		super(app, inputEl);
		this.inputEl = inputEl;
		this.limit = 20;
	}

	protected getSuggestions(query: string): ChannelOption[] {
		const options = channelOptions(
			vaultContactChannelTags(this.app, this.options.customerDir),
		);
		return suggestChannels(query, options, this.limit);
	}

	renderSuggestion(value: ChannelOption, el: HTMLElement): void {
		el.addClass("eo-path-suggest-item");
		el.createSpan({
			cls: "eo-path-suggest-label",
			text: value.value,
		});
		el.createSpan({
			cls: "eo-path-suggest-kind",
			text: value.tag,
		});
	}

	selectSuggestion(value: ChannelOption, _evt: MouseEvent | KeyboardEvent): void {
		this.setValue(value.value);
		this.close();
		this.options.onPick?.(value.value);
	}

	dispose(): void {
		this.close();
	}
}
