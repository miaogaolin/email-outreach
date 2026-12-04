import { nearestSectionHeading } from "../src/core/markdown-section";
import { assertEqual, suite, test } from "./harness";

suite("markdown section");

const NOTE = [
	"# 客户",
	"",
	"## Contact",
	"",
	"- John Smith（采购）",
	"",
	"### 备注",
	"",
	"随便写点东西",
	"",
	"## 发送提醒",
	"",
	"- [ ] [[客户]] · WhatsApp 联系 John (@2026-12-03 22:30)",
	"",
].join("\n");

test("找到块之前最近的二级标题", () => {
	assertEqual(nearestSectionHeading(NOTE, 4), "Contact", "列表第一行");
	assertEqual(nearestSectionHeading(NOTE, 12), "发送提醒", "提醒区段");
});

test("跳过三级及更深的子标题", () => {
	assertEqual(nearestSectionHeading(NOTE, 8), "Contact", "### 不算区段边界");
});

test("没有标题、越界与空文本时返回空字符串", () => {
	assertEqual(nearestSectionHeading("- 只有列表", 1), "", "没有标题");
	assertEqual(nearestSectionHeading("", 0), "", "空文本");
	assertEqual(nearestSectionHeading(NOTE, 0), "", "第一行之前");
	assertEqual(nearestSectionHeading(NOTE, 999), "发送提醒", "越界按最后一行算");
});

test("CRLF 与行首空格的标题也能识别", () => {
	const text = "## Contact\r\n\r\n- +1 #Contact/WA\r\n";
	assertEqual(nearestSectionHeading(text, 2), "Contact", "CRLF");
	assertEqual(nearestSectionHeading("##   发送提醒  \n\n- x", 2), "发送提醒", "多余空格");
});
