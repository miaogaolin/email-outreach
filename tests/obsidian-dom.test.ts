import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, suite, test } from "./harness";

const OBSIDIAN_SRC = join("src", "obsidian");

// Obsidian 的 Element.addClass 直接调用 classList.add，而 DOMTokenList
// 不允许一个类名里带空格，所以 `addClass("a b")` 会抛 InvalidCharacterError，
// 导致 onOpen 中断、弹窗空白。这里静态扫一遍源码，防止再写回去。
const ADD_CLASS_LITERAL = /\.addClass\(\s*(["'])([^"']*)\1/g;
const ADD_CLASSES_LITERAL = /\.addClasses\(\s*\[\s*(["'])([^"']*)\1/g;

function sourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...sourceFiles(path));
		else if (entry.name.endsWith(".ts")) files.push(path);
	}
	return files;
}

test("联系人岗位用合并的下拉+输入控件，不用原生 datalist", () => {
	const form = readFileSync(
		join(OBSIDIAN_SRC, "modals", "contact-form.ts"),
		"utf8",
	);
	assert(form.includes("buildCombo("), "岗位应复用筛选弹窗的 combo 控件");
	assert(!form.includes("datalist"), "不再使用原生 datalist 下拉");
	const combo = readFileSync(join(OBSIDIAN_SRC, "combo-input.ts"), "utf8");
	assert(
		combo.includes('pickFilterSuggestions('),
		"候选过滤与新建逻辑复用于筛选弹窗",
	);
});

suite("obsidian DOM helpers");

test("开发状态不再同时设置原生 title 与 Obsidian tooltip", () => {
	const source = readFileSync(
		join(OBSIDIAN_SRC, "dev-status-cell.ts"),
		"utf8",
	);
	assert(
		!/\.title\s*=/.test(source),
		"不要设置原生 title，否则会和 Obsidian tooltip 同时弹出",
	);
	assert(source.includes("setTooltip("), "应使用 Obsidian 的 setTooltip");
	assert(
		!/setAttribute\(\s*["']aria-label["']/.test(source),
		"让 setTooltip 统一管理 aria-label",
	);
});

test("邮箱行把有效沟通与失效状态分开（复选框 + 失效状态下拉）", () => {
	const form = readFileSync(
		join(OBSIDIAN_SRC, "modals", "contact-form.ts"),
		"utf8",
	);
	assert(
		form.includes('statusOfTag(option.tag) !== EFFECTIVE_CONTACT_STATUS'),
		"邮箱失效下拉不应包含有效沟通选项",
	);
	assert(
		form.includes("this.statusToggle(meta, row.mark"),
		"邮箱行有效沟通改用复选框",
	);
	assert(
		form.includes("effectiveCheckbox.checked = false"),
		"选择失效状态时要取消有效沟通勾选",
	);
	assert(
		form.includes("invalidSelect.value = \"\""),
		"勾选有效沟通时清空失效状态下拉",
	);
	assert(
		!form.includes("不打状态标签") && !form.includes("打上 $"),
		"复选框 tooltip 只说明功能，不写加标签",
	);
	assert(
		form.includes("eo-contact-row-meta"),
		"联系方式行分主行 + 控制行，避免横向拥挤",
	);
});

test("联系人编辑里的 WhatsApp 验证链接与链接平台复选框", () => {
	const form = readFileSync(
		join(OBSIDIAN_SRC, "modals", "contact-form.ts"),
		"utf8",
	);
	assert(form.includes("phoneWhatsAppLink("), "电话行使用 wa.me 验证链接");
	assert(form.includes("验证 WhatsApp"), "显示人工验证入口");
	assert(form.includes("phoneChannelTagOptions("), "电话行过滤不适用渠道");
	assert(
		form.includes("eo-channel-multi"),
		"电话行渠道支持多选（复选框）",
	);
	assert(
		form.includes("phoneWhatsAppLink(row.value, row.tags)"),
		"WhatsApp 验证链接按整行多个渠道判断",
	);
	assert(form.includes("detectLinkPlatformTag("), "链接行识别平台");
	assert(form.includes("eo-link-platform-toggle"), "识别出平台后使用复选框");
	assert(
		form.includes("label.createSpan({ text: name })"),
		"复选框可见文字只用英文平台名",
	);
	assert(form.includes("setTooltip("), "中文说明放在 Obsidian tooltip");
	assert(!form.includes("requestUrl"), "联系人编辑不发起网络请求");
	assert(!/\bfetch\s*\(/.test(form), "不自动查询 WhatsApp");
});

test("WhatsApp 链接在渲染层生成，不写进正文", () => {
	const main = readFileSync(join(OBSIDIAN_SRC, "main.ts"), "utf8");
	assert(
		main.includes("registerWhatsAppLinkDecorator(this)"),
		"onload 里应注册渲染后处理器",
	);
	assert(
		main.includes("registerEditorExtension(whatsAppEditorExtension)"),
		"Live Preview 需要注册编辑器扩展",
	);

	const decorator = readFileSync(
		join(OBSIDIAN_SRC, "whatsapp-links.ts"),
		"utf8",
	);
	assert(
		decorator.includes("registerMarkdownPostProcessor"),
		"应使用 Markdown 后处理器",
	);
	assert(
		!decorator.includes("getSectionInfo("),
		"不依赖章节信息，Live Preview 里也能生效",
	);
	assert(
		!decorator.includes("vault."),
		"渲染层不应读写文件",
	);

	const reminder = readFileSync(
		join("src", "core", "reminder.ts"),
		"utf8",
	);
	assert(
		!reminder.includes("[打开聊天]("),
		"提醒正文不应拼 Markdown 链接",
	);

	const editor = readFileSync(
		join(OBSIDIAN_SRC, "whatsapp-editor.ts"),
		"utf8",
	);
	assert(
		editor.includes('from "@codemirror/view"'),
		"编辑器扩展复用 Obsidian 提供的 CodeMirror",
	);
});

test("双链入口复用 Obsidian 自带页面预览（默认 Ctrl/Cmd 悬停）", () => {
	const main = readFileSync(join(OBSIDIAN_SRC, "main.ts"), "utf8");
	assert(
		main.includes("registerHoverPreviewSource(this)"),
		"onload 应把插件注册为 Page preview 来源",
	);

	const helper = readFileSync(
		join(OBSIDIAN_SRC, "hover-preview.ts"),
		"utf8",
	);
	assert(
		helper.includes("registerHoverLinkSource"),
		"使用 Obsidian 原生 hover-link 来源注册",
	);
	assert(helper.includes("defaultMod: true"), "默认需要 Ctrl/Cmd 才预览");
	assert(helper.includes('trigger("hover-link"'), "触发原生 hover-link 事件");
	assert(
		helper.includes('source: HOVER_LINK_SOURCE'),
		"来源 ID 与注册时一致",
	);

	const workbench = readFileSync(
		join(OBSIDIAN_SRC, "workbench-view.ts"),
		"utf8",
	);
	const bases = readFileSync(join(OBSIDIAN_SRC, "bases-view.ts"), "utf8");
	const emails = readFileSync(
		join(OBSIDIAN_SRC, "email-list-view.ts"),
		"utf8",
	);
	const bodyEditor = readFileSync(
		join(OBSIDIAN_SRC, "body-live-editor.ts"),
		"utf8",
	);
	for (const [name, source] of [
		["工作台", workbench],
		["Bases 工作台", bases],
		["邮件列表", emails],
		["审核弹窗正文", bodyEditor],
	] as const) {
		assert(
			source.includes("attachInternalLinkHoverPreview"),
			`${name}应绑定双链悬停预览`,
		);
	}
	assert(
		workbench.includes('link.setAttribute("data-href", row.record.path)'),
		"工作台客户列提供 data-href",
	);
	assert(
		bases.includes('link.setAttribute("data-href", row.record.path)'),
		"Bases 客户列提供 data-href",
	);
	assert(
		emails.includes('"data-href": row.customerLink'),
		"邮件列表客户列提供 data-href",
	);
	assert(
		bodyEditor.includes('anchor.setAttribute("data-href", this.openPath)'),
		"审核弹窗里的双链 widget 提供 data-href",
	);
});

test("addClass / addClasses 的类名参数不含空格", () => {
	const offenders: string[] = [];
	for (const file of sourceFiles(OBSIDIAN_SRC)) {
		const source = readFileSync(file, "utf8");
		for (const pattern of [ADD_CLASS_LITERAL, ADD_CLASSES_LITERAL]) {
			pattern.lastIndex = 0;
			let match: RegExpExecArray | null;
			while ((match = pattern.exec(source)) !== null) {
				const className = match[2] ?? "";
				if (/\s/.test(className)) {
					offenders.push(`${file}: ${match[0]}`);
				}
			}
		}
	}
	assert(
		offenders.length === 0,
		`classList.add 不接受含空格的类名，请拆成多个参数：\n${offenders.join("\n")}`,
	);
});
