import {
	CONTACT_STATUS_TAG,
	CONTACT_STATUS_VALUES,
	findContactStatusTag,
	hasInvalidStatusTag,
	isContactStatusTag,
	isInvalidStatus,
	migrateEmailStatusTagsInContent,
	setContactStatusInContent,
	setEmailStatusInContent,
	statusOfTag,
	stripContactStatusMarks,
	summarizeInvalidStatuses,
	tagOfStatus,
	type ContactStatusValue,
} from "../src/core/contact-status";
import { suite, test, assert, assertEqual } from "./harness";

const NOTE = [
	"---",
	"地区: 美国",
	"follow_up: 2",
	"---",
	"## Contact",
	"- Mary Ann 副总裁",
	"\t- maryann@gallawaysafety.com",
	"\t- +17242639379 #Contact/WA",
	"- Kim Lucas 采购",
	"\t- kim.lucas@gallawaysafety.com",
	"\t- https://www.linkedin.com/in/kim-lucas/ #Contact/LinkedIn",
	"\t- wechat: kim_wx #Contact/WeChat",
	"",
	"## 备注",
	"- maryann@gallawaysafety.com 是老板",
	"",
].join("\n");

suite("联系状态标签");

test("五个取值与标签互转", () => {
	assertEqual(
		[...CONTACT_STATUS_VALUES],
		["有效沟通", "失效", "不存在", "已满", "拒收"],
		"固定 5 个值",
	);
	for (const status of CONTACT_STATUS_VALUES) {
		const tag = tagOfStatus(status);
		assertEqual(tag, `${CONTACT_STATUS_TAG}/${status}`, "标签格式");
		assertEqual(statusOfTag(tag), status, "反过来解析回同一个状态");
	}
	assertEqual(statusOfTag("#联系状态"), "失效", "裸标签按失效处理");
	assertEqual(statusOfTag("#联系状态/看不懂"), "失效", "未知二级值归失效");
	assertEqual(statusOfTag("#邮箱失效/不存在"), null, "旧写法不再识别");
	assertEqual(statusOfTag("#有效沟通"), null, "旧的有效沟通不再识别");
	assertEqual(isInvalidStatus("有效沟通"), false, "有效沟通不算失效");
	assertEqual(isInvalidStatus("不存在"), true, "其余都算失效");
});

test("旧标签 #邮箱状态/… 仍按状态读取", () => {
	assertEqual(statusOfTag("#邮箱状态/有效沟通"), "有效沟通", "旧标签仍可读");
	assertEqual(statusOfTag("#邮箱状态/不存在"), "不存在", "旧失效类仍可读");
	assertEqual(
		findContactStatusTag("a@b.com #邮箱状态/已满"),
		"#邮箱状态/已满",
		"旧标签也能被找到",
	);
	assertEqual(
		hasInvalidStatusTag("+17242639379 #邮箱状态/失效"),
		true,
		"旧标签仍算失效",
	);
});

test("标签插到目标邮箱后面，其它行不动", () => {
	const result = setEmailStatusInContent(
		NOTE,
		"maryann@gallawaysafety.com",
		"不存在",
	);
	assert(result.changed, "应标记为已改动");
	const lines = result.content.split("\n");
	const original = NOTE.split("\n");
	assertEqual(lines.length, original.length, "行数不应变化");
	const changed = lines.filter((line, index) => line !== original[index]);
	assertEqual(changed.length, 1, "只能改一行");
	assert(
		lines.includes("\t- maryann@gallawaysafety.com #联系状态/不存在"),
		`实际：${lines[6]}`,
	);
	assert(
		lines.includes("- maryann@gallawaysafety.com 是老板"),
		"区段外的同名地址不应被标记",
	);
	assertEqual(result.content.split("\n")[2], "follow_up: 2", "frontmatter 不应改动");
});

test("大小写不敏感地匹配地址", () => {
	const result = setEmailStatusInContent(
		NOTE,
		"MARYANN@GallawaySafety.com",
		"拒收",
	);
	assert(result.changed, "应命中行");
	assert(
		result.content.includes("- maryann@gallawaysafety.com #联系状态/拒收"),
		"应保留原文大小写",
	);
});

test("重复设置幂等，换状态则原地替换", () => {
	const once = setEmailStatusInContent(
		NOTE,
		"kim.lucas@gallawaysafety.com",
		"有效沟通",
	);
	const twice = setEmailStatusInContent(
		once.content,
		"kim.lucas@gallawaysafety.com",
		"有效沟通",
	);
	assertEqual(twice.changed, false, "第二次不应改动");
	assertEqual(twice.content, once.content, "内容应完全一致");

	const replaced = setEmailStatusInContent(
		once.content,
		"kim.lucas@gallawaysafety.com",
		"已满",
	);
	assert(replaced.changed, "换状态应改动");
	const line = replaced.content
		.split("\n")
		.find((item) => item.includes("kim.lucas@gallawaysafety.com"));
	assertEqual(line, "\t- kim.lucas@gallawaysafety.com #联系状态/已满", "只换值，不叠加");
});

test("去掉标记后恢复到原样", () => {
	const marked = setEmailStatusInContent(
		NOTE,
		"kim.lucas@gallawaysafety.com",
		"失效",
	);
	const cleared = setEmailStatusInContent(
		marked.content,
		"kim.lucas@gallawaysafety.com",
		null,
	);
	assert(cleared.changed, "应改动");
	assertEqual(cleared.content, NOTE, "去掉后应回到原文");
});

test("去掉本来没有的标记不改文件", () => {
	const result = setEmailStatusInContent(
		NOTE,
		"kim.lucas@gallawaysafety.com",
		null,
	);
	assertEqual(result.changed, false, "不应改动");
	assertEqual(result.content, NOTE, "内容不变");
});

test("找不到地址或没有联系人区段时给出原因且不改内容", () => {
	const missing = setEmailStatusInContent(NOTE, "nobody@example.com", "失效");
	assertEqual(missing.changed, false, "不应改动");
	assert((missing.reason ?? "").includes("找不到"), `原因不对：${missing.reason}`);
	const outsideOnly = setEmailStatusInContent(
		"## Contact\n- a@b.com\n\n## 备注\n- other@b.com\n",
		"other@b.com",
		"失效",
	);
	assertEqual(outsideOnly.changed, false, "区段外的不算");
	const noSection = setEmailStatusInContent(
		"## 备注\n- other@b.com\n",
		"other@b.com",
		"失效",
	);
	assertEqual(noSection.changed, false, "没有联系人区段");
	assert((noSection.reason ?? "").includes("Contact"), `原因不对：${noSection.reason}`);
});

test("标题行上的邮箱也能标记", () => {
	const content = "## 联系人\n- guillermo@example.com（最高，个人负责人邮箱）\n";
	const result = setEmailStatusInContent(
		content,
		"guillermo@example.com",
		"不存在",
	);
	assertEqual(
		result.content,
		"## 联系人\n- guillermo@example.com #联系状态/不存在（最高，个人负责人邮箱）\n",
		"标签插在地址后面，备注保留",
	);
});

test("电话行（WhatsApp）只能标有效沟通，标签插在号码后面", () => {
	const result = setContactStatusInContent(
		NOTE,
		{ kind: "phone", value: "+17242639379" },
		"有效沟通",
	);
	assertEqual(
		result.content.split("\n").find((line) => line.includes("17242639379")),
		"\t- +17242639379 #联系状态/有效沟通 #Contact/WA",
		"标签插在号码后面、渠道标签前面",
	);
	// 写成别的格式（空格、短横线、没有 +）也要命中同一行。
	const spaced = setContactStatusInContent(
		NOTE,
		{ kind: "phone", value: "1 (724) 263-9379" },
		"有效沟通",
	);
	assertEqual(spaced.changed, true, "只按数字比对");
	assert(
		spaced.content.includes("\t- +17242639379 #联系状态/有效沟通 #Contact/WA"),
		`实际：${spaced.content}`,
	);
	// 失效类状态只跟邮箱走：电话行写失效直接拒绝。
	for (const status of ["失效", "不存在", "已满", "拒收"] as const) {
		const rejected = setContactStatusInContent(
			NOTE,
			{ kind: "phone", value: "+17242639379" },
			status,
		);
		assertEqual(rejected.changed, false, `电话行不接受 ${status}`);
		assertEqual(rejected.content, NOTE, "内容不变");
		assert(
			(rejected.reason ?? "").includes("邮箱"),
			`原因应说明失效只跟邮箱走：${rejected.reason}`,
		);
	}
});

test("链接行只能标有效沟通", () => {
	const result = setContactStatusInContent(
		NOTE,
		{ kind: "link", value: "https://www.linkedin.com/in/kim-lucas/" },
		"有效沟通",
	);
	assertEqual(
		result.content
			.split("\n")
			.find((line) => line.includes("linkedin.com/in/kim-lucas")),
		"\t- https://www.linkedin.com/in/kim-lucas/ #联系状态/有效沟通 #Contact/LinkedIn",
		"标签插在链接后面",
	);
	// 尾部标点不影响匹配
	const trailing = setContactStatusInContent(
		NOTE,
		{ kind: "link", value: "https://www.linkedin.com/in/kim-lucas/。" },
		"有效沟通",
	);
	assertEqual(trailing.changed, true, "忽略尾部标点");
	const rejected = setContactStatusInContent(
		NOTE,
		{ kind: "link", value: "https://www.linkedin.com/in/kim-lucas/" },
		"不存在",
	);
	assertEqual(rejected.changed, false, "链接行不接受失效类状态");
});

test("其它渠道行只能标有效沟通", () => {
	const result = setContactStatusInContent(
		NOTE,
		{ kind: "channel", value: "wechat: kim_wx" },
		"有效沟通",
	);
	assertEqual(
		result.content
			.split("\n")
			.find((line) => line.includes("wechat: kim_wx")),
		"\t- wechat: kim_wx #联系状态/有效沟通 #Contact/WeChat",
		"标签插在内容后面、渠道标签前面",
	);
	// 只写渠道标签（内容为空）的行也能标
	const bare = setContactStatusInContent(
		"## Contact\n- Ann\n\t- #Contact/LinkedIn\n",
		{ kind: "channel", value: "" },
		"有效沟通",
	);
	assertEqual(
		bare.content,
		"## Contact\n- Ann\n\t- #联系状态/有效沟通 #Contact/LinkedIn\n",
		"从渠道标签前插入",
	);
	const rejected = setContactStatusInContent(
		NOTE,
		{ kind: "channel", value: "wechat: kim_wx" },
		"已满",
	);
	assertEqual(rejected.changed, false, "其它渠道不接受失效类状态");
});

test("写新标签时顺手清掉同一行上的旧写法标签", () => {
	const content =
		"## Contact\n- kim@example.com #邮箱失效/不存在\n";
	const result = setEmailStatusInContent(content, "kim@example.com", "已满");
	assertEqual(
		result.content,
		"## Contact\n- kim@example.com #联系状态/已满\n",
		"旧标签不再留在行上",
	);
});

test("旧 #邮箱状态 写回时换成 #联系状态", () => {
	const content = "## Contact\n- kim@example.com #邮箱状态/不存在\n";
	const result = setContactStatusInContent(
		content,
		{ kind: "email", value: "kim@example.com" },
		"有效沟通",
	);
	assertEqual(
		result.content,
		"## Contact\n- kim@example.com #联系状态/有效沟通\n",
		"只换前缀",
	);
});

test("标签解析、校验与文本清理", () => {
	assertEqual(findContactStatusTag("a@b.com #联系状态/已满 备注"), "#联系状态/已满", "取第一个标签");
	assertEqual(findContactStatusTag("a@b.com"), null, "没有标签");
	assertEqual(hasInvalidStatusTag("a@b.com #联系状态/已满"), true, "失效类标签");
	assertEqual(hasInvalidStatusTag("a@b.com #联系状态/有效沟通"), false, "有效沟通不算失效");
	assertEqual(isContactStatusTag(""), true, "空串=不标记");
	assertEqual(isContactStatusTag("#联系状态/拒收"), true, "合法状态标签");
	assertEqual(isContactStatusTag("#邮箱状态/拒收"), false, "旧标签不再写");
	assertEqual(isContactStatusTag("#乱写"), false, "乱写不合法");
	assertEqual(
		stripContactStatusMarks("a@b.com #联系状态/停用 备注"),
		"a@b.com 备注",
		"新标签被剥掉",
	);
	assertEqual(
		stripContactStatusMarks("a@b.com #邮箱状态/停用 #邮箱失效/不存在 #有效沟通 备注"),
		"a@b.com 备注",
		"旧标签也一起剥掉",
	);
});

test("按状态汇总失效数量（不含有效沟通）", () => {
	const marks: Array<{ status: ContactStatusValue }> = [
		{ status: "不存在" },
		{ status: "不存在" },
		{ status: "拒收" },
		{ status: "有效沟通" },
	];
	assertEqual(summarizeInvalidStatuses(marks), "不存在 2 / 拒收 1", "汇总顺序与格式");
	assertEqual(summarizeInvalidStatuses([]), "", "空列表返回空串");
});

test("旧标签迁移只改联系人区段、幂等", () => {
	const content = [
		"---",
		"进度: 2.初步开发",
		"---",
		"## Contact",
		"- Kim",
		"\t- kim@example.com #邮箱状态/有效沟通 #Contact/Email",
		"\t- +17242639379 #邮箱状态/失效 #Contact/WA",
		"",
		"## 备注",
		"#邮箱状态/不存在 在区段外，不动",
		"",
	].join("\n");
	const migrated = migrateEmailStatusTagsInContent(content);
	assertEqual(migrated.changed, true, "有改动");
	assert(
		migrated.content.includes("\t- kim@example.com #联系状态/有效沟通 #Contact/Email"),
		`邮箱行被迁移：${migrated.content}`,
	);
	assert(
		migrated.content.includes("\t- +17242639379 #联系状态/失效 #Contact/WA"),
		"电话行也被迁移",
	);
	assert(
		migrated.content.includes("## 备注\n#邮箱状态/不存在 在区段外，不动"),
		"区段外不动",
	);
	const again = migrateEmailStatusTagsInContent(migrated.content);
	assertEqual(again.changed, false, "二次迁移无改动");
	assertEqual(again.content, migrated.content, "内容稳定");
	assertEqual(
		migrateEmailStatusTagsInContent("## Contact\n- a@b.com\n").changed,
		false,
		"没有旧标签时不改",
	);
	assertEqual(
		migrateEmailStatusTagsInContent("#邮箱状态/失效\n## Contact\n- a@b.com\n").changed,
		false,
		"没有联系人区段时不改",
	);
});
