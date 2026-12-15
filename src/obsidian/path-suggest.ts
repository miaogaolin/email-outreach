import { AbstractInputSuggest, App, TFile, TFolder } from "obsidian";
import {
	attachmentInputTokenAt,
	isAttachmentFilePath,
} from "../core/attachments";
import {
	pathSuggestionInsertText,
	suggestPaths,
	type PathEntry,
	type PathSuggestMode,
} from "../core/path-suggest";

/** 列出当前 vault 里可提示的文件与目录（跳过隐藏目录）。 */
export function vaultPathEntries(app: App): PathEntry[] {
	const entries: PathEntry[] = [];
	for (const item of app.vault.getAllLoadedFiles()) {
		if (!item.path || item.path === "/") continue;
		// 跳过隐藏目录（.obsidian / .trash / .state 等）
		if (item.path.split("/").some((segment) => segment.startsWith("."))) {
			continue;
		}
		if (item instanceof TFile) {
			entries.push({ path: item.path, kind: "file" });
		} else if (item instanceof TFolder) {
			entries.push({ path: item.path, kind: "folder" });
		}
	}
	return entries;
}

export interface VaultPathSuggestOptions {
	mode: PathSuggestMode;
	/** 只提示这些扩展名的文件（如 `["md"]`）；不传 = 任意文件。 */
	extensions?: string[];
	/** 用户选中候选后回调（最终写进输入框的文本）。 */
	onPick?: (value: string) => void;
}

/**
 * 设置页路径输入框的 vault 模糊提示。
 * 输入 `ai` 会列出当前 vault 里匹配的文件和目录（目录带 `/` 标识，选中后可继续往里选）。
 */
export class VaultPathSuggest extends AbstractInputSuggest<PathEntry> {
	private readonly inputEl: HTMLInputElement;

	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly options: VaultPathSuggestOptions,
	) {
		super(app, inputEl);
		this.inputEl = inputEl;
		this.limit = 50;
	}

	protected getSuggestions(query: string): PathEntry[] {
		return suggestPaths(query, vaultPathEntries(this.app), {
			mode: this.options.mode,
			extensions: this.options.extensions,
			limit: this.limit,
		}).map(({ path, kind }) => ({ path, kind }));
	}

	renderSuggestion(value: PathEntry, el: HTMLElement): void {
		el.addClass("eo-path-suggest-item");
		el.createSpan({
			cls: "eo-path-suggest-label",
			text: value.kind === "folder" ? `${value.path}/` : value.path,
		});
		el.createSpan({
			cls: "eo-path-suggest-kind",
			text: value.kind === "folder" ? "目录" : "文件",
		});
	}

	selectSuggestion(value: PathEntry, _evt: MouseEvent | KeyboardEvent): void {
		const text = pathSuggestionInsertText(value, this.options.mode);
		this.setValue(text);
		// 文件字段里选中目录：补 `/` 后继续提示该目录下的子项
		if (value.kind === "folder" && this.options.mode !== "folder") {
			this.inputEl.dispatchEvent(new Event("input"));
			return;
		}
		this.close();
		this.options.onPick?.(text);
	}

	dispose(): void {
		this.close();
	}
}


export interface AttachmentPathSuggestOptions {
	/** 用户选中候选后回调：返回归一化后的 vault 路径。 */
	onPick?: (path: string) => void;
}

/**
 * 审核弹窗「附件」选择框的模糊提示：只列 vault 里的附件文件（排除 .md）。
 * 选中后只回调路径并清空搜索框，不把 `[[...]]` 暴露给用户；
 * 落盘格式由弹窗在保存时统一转换。
 */
export class AttachmentPathSuggest extends AbstractInputSuggest<PathEntry> {
	private readonly inputEl: HTMLInputElement;

	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly options: AttachmentPathSuggestOptions = {},
	) {
		super(app, inputEl);
		this.inputEl = inputEl;
		this.limit = 30;
	}

	private queryForCaret(): string {
		const value = this.inputEl.value ?? "";
		const caret = this.inputEl.selectionStart ?? value.length;
		const token = attachmentInputTokenAt(value, caret);
		return token?.query ?? value.trim();
	}

	protected getSuggestions(_query: string): PathEntry[] {
		const entries = vaultPathEntries(this.app).filter(
			(entry) => entry.kind === "file" && isAttachmentFilePath(entry.path),
		);
		return suggestPaths(this.queryForCaret(), entries, {
			mode: "file",
			limit: this.limit,
		}).map(({ path, kind }) => ({ path, kind }));
	}

	renderSuggestion(value: PathEntry, el: HTMLElement): void {
		el.addClass("eo-path-suggest-item");
		el.createSpan({
			cls: "eo-path-suggest-label",
			text: value.path,
		});
		el.createSpan({
			cls: "eo-path-suggest-kind",
			text: "附件",
		});
	}

	selectSuggestion(value: PathEntry, _evt: MouseEvent | KeyboardEvent): void {
		this.options.onPick?.(value.path);
		this.setValue("");
		this.close();
	}

	dispose(): void {
		this.close();
	}
}
