import {
	fuzzyScore,
	normalizePathQuery,
	pathSuggestionInsertText,
	suggestPaths,
	type PathEntry,
} from "../src/core/path-suggest";
import { assert, assertEqual, suite, test } from "./harness";

const entries: PathEntry[] = [
	{ path: "2. Permanent/AI 邮件开发", kind: "folder" },
	{ path: "2. Permanent/AI 邮件开发/Email Instructions.md", kind: "file" },
	{ path: "3. Project/客户", kind: "folder" },
	{ path: "3. Project/客户/Gallaway.md", kind: "file" },
	{ path: "4. AI Output/邮件开发", kind: "folder" },
	{ path: "4. AI Output/邮件开发/Feedback.md", kind: "file" },
	{ path: "attachments/logo.png", kind: "file" },
];

suite("路径模糊提示");

test("输入 ai 能同时匹配文件与目录，大小写不敏感", () => {
	const hits = suggestPaths("ai", entries, { mode: "file", extensions: ["md"] });
	const paths = hits.map((hit) => hit.path);
	assert(
		paths.includes("2. Permanent/AI 邮件开发"),
		"应匹配目录 AI 邮件开发",
	);
	assert(
		paths.includes("2. Permanent/AI 邮件开发/Email Instructions.md"),
		"应匹配文件名含 ai 的 Markdown 文件",
	);
	assert(
		paths.includes("4. AI Output/邮件开发/Feedback.md"),
		"应匹配路径含 ai 的文件",
	);
	assert(
		!paths.includes("attachments/logo.png"),
		"md 扩展名过滤应排除 png",
	);
	assertEqual(
		hits.find((hit) => hit.path === "2. Permanent/AI 邮件开发")?.kind,
		"folder",
		"目录候选要标明 kind=folder",
	);
});

test("目录字段只提示目录", () => {
	const hits = suggestPaths("ai", entries, { mode: "folder" });
	assert(hits.length > 0, "应命中文档目录");
	assert(
		hits.every((hit) => hit.kind === "folder"),
		"目录字段不应出现文件",
	);
});

test("带目录前缀的查询只在目录下找", () => {
	const hits = suggestPaths("3. Project/客户/ga", entries, {
		mode: "file",
		extensions: ["md"],
	});
	assertEqual(
		hits.map((hit) => hit.path),
		["3. Project/客户/Gallaway.md"],
		"应在指定目录下匹配文件名前缀",
	);
});

test("空查询返回层级最浅的若干条", () => {
	const hits = suggestPaths("", entries, { mode: "both", limit: 3 });
	assertEqual(hits.length, 3, "受 limit 限制");
	assert(
		hits.every((hit) => hit.path.split("/").length <= 2),
		"优先列出浅层路径",
	);
});

test("插入文本：文件字段选中目录补斜杠，目录字段不补", () => {
	const folder = entries[0]!;
	assertEqual(
		pathSuggestionInsertText(folder, "file"),
		"2. Permanent/AI 邮件开发/",
		"文件字段选中目录应补斜杠继续输入",
	);
	assertEqual(
		pathSuggestionInsertText(folder, "folder"),
		"2. Permanent/AI 邮件开发",
		"目录字段选中目录直接写路径",
	);
	assertEqual(
		pathSuggestionInsertText(entries[1]!, "file"),
		"2. Permanent/AI 邮件开发/Email Instructions.md",
		"选中文件写完整路径",
	);
});

test("查询归一化兼容双链、引号与反斜杠", () => {
	assertEqual(
		normalizePathQuery("[[2. Permanent/AI 邮件开发/Email Instructions]]"),
		"2. Permanent/AI 邮件开发/Email Instructions",
		"应去掉双链包装",
	);
	assertEqual(
		normalizePathQuery("./3. Project\\客户"),
		"3. Project/客户",
		"应统一斜杠",
	);
});

test("fuzzyScore 要求字符按顺序出现", () => {
	assert(fuzzyScore("ai", "AI 邮件开发") !== null, "顺序匹配应命中");
	assertEqual(fuzzyScore("zzz", "AI 邮件开发"), null, "缺少字符应不命中");
});
