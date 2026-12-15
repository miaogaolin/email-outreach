import {
	buildBodyPreview,
	type BodyPreviewDecoration,
} from "../src/core/body-preview";
import { suite, test, assert, assertEqual } from "./harness";

suite("审核弹窗正文预览规则");

function of(
	text: string,
	kind: BodyPreviewDecoration["kind"],
	options: { selections?: Array<{ from: number; to: number }>; reserved?: Array<{ from: number; to: number }> } = {},
): BodyPreviewDecoration[] {
	return buildBodyPreview({
		text,
		selections: options.selections,
		reserved: options.reserved,
	}).filter((item) => item.kind === kind);
}

test("斜体：*斜体* / _斜体_ 标成 em 并隐藏分隔符", () => {
	for (const text of ["*斜体*", "_斜体_"]) {
		const marks = of(text, "mark");
		assertEqual(
			marks,
			[{ kind: "mark", from: 1, to: 3, className: "eo-lp-em" }],
			`斜体 mark：${text}`,
		);
		assertEqual(
			of(text, "hide"),
			[
				{ kind: "hide", from: 0, to: 1 },
				{ kind: "hide", from: 3, to: 4 },
			],
			`斜体隐藏分隔符：${text}`,
		);
	}
});

test("斜体：分隔符后是空格不当斜体，粗体不被再当斜体", () => {
	assertEqual(of("- 项目", "mark"), [], "列表标记不当斜体");
	assertEqual(
		of("**粗体**", "mark"),
		[{ kind: "mark", from: 2, to: 4, className: "eo-lp-bold" }],
		"只标粗体",
	);
});

test("光标移入强调范围内时保留源码", () => {
	assertEqual(
		of("*斜体*", "mark", { selections: [{ from: 2, to: 2 }] }),
		[],
		"光标在范围内不渲染",
	);
});

test("删除线", () => {
	assertEqual(
		of("~~划掉~~", "mark"),
		[{ kind: "mark", from: 2, to: 4, className: "eo-lp-strike" }],
		"删除线 mark",
	);
});

test("分隔线整行替换成 hr，光标在本行时露出源码", () => {
	const text = "---";
	assertEqual(of(text, "hr"), [{ kind: "hr", from: 0, to: 3 }], "hr 区间");
	assertEqual(
		of(text, "hr", { selections: [{ from: 3, to: 3 }] }),
		[],
		"光标在本行不替换",
	);
	assertEqual(of("- 项", "hr"), [], "列表不是分隔线");
});

test("无序列表：标记替换成圆点，缩进保持在行内", () => {
	for (const marker of ["- ", "* ", "+ "]) {
		const text = `${marker}项`;
		assertEqual(
			of(text, "bullet"),
			[{ kind: "bullet", from: 0, to: 2 }],
			`标记区间：${marker}`,
		);
	}
	assertEqual(
		of("  - 子项", "bullet"),
		[{ kind: "bullet", from: 2, to: 4 }],
		"缩进不参与替换",
	);
	assertEqual(
		of("- 项", "bullet", { selections: [{ from: 1, to: 1 }] }),
		[],
		"光标在标记上露出源码",
	);
});

test("有序列表：序号标成 marker（文字保留）", () => {
	assertEqual(
		of("1. 项", "mark"),
		[{ kind: "mark", from: 0, to: 3, className: "eo-lp-ol-marker" }],
		"1. 序号",
	);
	assertEqual(
		of("  2) 项", "mark"),
		[{ kind: "mark", from: 2, to: 5, className: "eo-lp-ol-marker" }],
		"缩进 + 2) 序号",
	);
});

test("链接：隐藏方括号与 URL，安全地址才给链接样式", () => {
	const safe = "[官网](https://example.com)";
	const marks = of(safe, "mark");
	assertEqual(
		marks,
		[{ kind: "mark", from: 1, to: 3, className: "eo-lp-link" }],
		"安全链接标标签",
	);
	const hides = of(safe, "hide");
	assert(
		hides.some((item) => item.kind === "hide" && item.from === 0 && item.to === 1),
		"隐藏左方括号",
	);
	assert(
		hides.some(
			(item) =>
				item.kind === "hide" &&
				item.from === 3 &&
				item.to === safe.length,
		),
		"隐藏 `](url)`",
	);

	const unsafe = "[点我](javascript:alert(1))";
	assertEqual(of(unsafe, "mark"), [], "危险协议不加链接样式");
	assert(of(unsafe, "hide").length > 0, "危险协议仍隐藏语法");

	assertEqual(
		of(safe, "mark", { selections: [{ from: 2, to: 2 }] }),
		[],
		"光标在链接内保留源码",
	);
});

test("链接标签内部仍可套粗体", () => {
	const text = "[**重**点](https://example.com)";
	const marks = of(text, "mark");
	assert(
		marks.some(
			(item) =>
				item.kind === "mark" &&
				item.className === "eo-lp-bold" &&
				item.from === 3 &&
				item.to === 4,
		),
		"标签内粗体生效",
	);
});

test("双链与图片占用区间不被当作普通 Markdown 规则", () => {
	const wiki = of("[[笔记]]", "mark", {
		reserved: [{ from: 0, to: 6 }],
	});
	assertEqual(wiki, [], "双链区间被保留");
	const image = of("![图](a.png)", "mark", {
		reserved: [{ from: 0, to: 11 }],
	});
	assertEqual(image, [], "图片区间被保留");
});

test("围栏代码块内不做行内预览", () => {
	const text = "```\n**不是粗体**\n```";
	assertEqual(of(text, "mark"), [], "代码块内不标粗体");
	assertEqual(of(text, "hide"), [], "代码块内不隐藏分隔符");
});

test("标题与引用：行级样式 + 不可见标记在光标离开本行时隐藏", () => {
	assertEqual(
		of("## 标题", "line"),
		[{ kind: "line", from: 0, className: "eo-lp-h2" }],
		"二级标题行样式",
	);
	assertEqual(
		of("## 标题", "hide", { selections: [{ from: 5, to: 5 }] }),
		[],
		"光标在本行时保留 ##",
	);
	assertEqual(
		of("## 标题", "hide"),
		[{ kind: "hide", from: 0, to: 3 }],
		"光标不在本行时隐藏 ##",
	);
	assertEqual(
		of("> 引用", "line"),
		[{ kind: "line", from: 0, className: "eo-lp-quote" }],
		"引用行样式",
	);
});
