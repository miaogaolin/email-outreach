import {
	parseContacts,
	contactsWithEmail,
	contactsWithUsableEmail,
	countContactReach,
	countContacts,
	describeContactReachCounts,
	emptyContactReachCounts,
	isDepartedContact,
	isUsableContact,
	emailStatusOf,
	invalidStatusOf,
	usableChannels,
	usableEmails,
	usableLinks,
	usablePhones,
	ccEmailsForPrimary,
	emailMatchesCompanyDomain,
	selectPrimaryAndCcEmails,
	extractContactSection,
	findContactByEmail,
	hasEffectiveContactStatus,
	statusOf,
} from "../src/core/contact-parser";
import { contactNameKind } from "../src/core/contact-name";
import { suite, test, assert, assertEqual } from "./harness";

const GALLOWAY = `---
地区: 美国
---
## Contact
- Mary Ann Gallaway 副总裁
	- +17242639379 #Contact/WA 
	- maryann@gallawaysafety.com
	- linkedin.com/in/mary-ann-gallaway-b09a60a7
- Kim Lucas 采购 
	- kim.lucas@gallawaysafety.com
	- 17242636507 #Contact/WA 
- info@gallawaysafety.com（公司公共邮箱）
`;

const CESSA = `## 联系人
- guillermo@cessacomercializadora.com（最高，个人负责人邮箱）
- ventas@cessacomercializadora.com（官方销售入口，可抄送）
`;

const GAMISOL = `## Contact
- Juan Pablo（Gerente De Operaciones）
	- **职位**：Gerente De Operaciones（运营总经理）
	- jp@gamisol.com
	- +506 8888 7777
`;

const LATIN = `## 联系人
- Cristian Perez 采购
	- cristian@example.cl
	- https://www.linkedin.com/in/cristian-perez/
- María López 老板
	- [maria@example.cl](mailto:maria@example.cl)
	- maria.alt@example.cl
`;

const NO_HEADING = `## 备注
- someone@example.com
`;

const CROSS = `## Contact
- Alice 采购
	- alice@a.com
- Bob 老板
	- bob@b.com
	- alice@a.com
`;

const PLAIN_NAMES = `## 联系人

Andrew Bender 老板
- https://www.linkedin.com/in/andrew-bender-4644a05/
- ab@anchortex.com
- +16174176417 #Contact/WA

Baba Claxton 采购
- +18567685240
- bclaxton@anchortex.com

无法确定这个客户的其他信息了。
- Charlene Jacobs
	- charlene@example.com
`;

suite("contact parser");
test("plain name lines followed by top-level bullets", () => {
	const result = parseContacts(PLAIN_NAMES);
	assertEqual(result.contacts.length, 3, "三段联系人");
	assertEqual(result.contacts[0]!.name, "Andrew Bender 老板", "姓名保留");
	assertEqual(result.contacts[0]!.emails, ["ab@anchortex.com"], "邮箱归属");
	assertEqual(result.contacts[0]!.phones, ["+16174176417"], "电话");
	assertEqual(result.contacts[1]!.emails, ["bclaxton@anchortex.com"], "第二人邮箱");
	// The sentence ending with 。 must not become a contact.
	assert(!result.contacts.some((contact) => contact.name.includes("无法确定")), "散文不算联系人");
	assertEqual(result.contacts[2]!.emails, ["charlene@example.com"], "第三条仍归属正确");
});

test("role-only child bullets stay inside the contact", () => {
	const result = parseContacts(
		"## 联系人\n\nChartur Castillo\n- Gerente General\t\n- chartur@example.com\n",
	);
	assertEqual(result.contacts.length, 1, "一个联系人");
	assert(
		result.contacts[0]!.notes.some((note) => note.includes("Gerente General")),
		"职位行作为备注保留",
	);
	assertEqual(result.contacts[0]!.emails, ["chartur@example.com"], "邮箱");
});

test("parses tab-indented contacts and keeps raw text", () => {
	const result = parseContacts(GALLOWAY);
	assert(result.headingFound, "应该找到 Contact 标题");
	assertEqual(result.contacts.length, 3, "应有 3 个联系人");
	const mary = result.contacts[0]!;
	assertEqual(mary.raw, "Mary Ann Gallaway 副总裁", "raw 保留");
	assertEqual(mary.name, "Mary Ann Gallaway 副总裁", "name 保留整段");
	assertEqual(mary.emails, ["maryann@gallawaysafety.com"], "邮箱");
	assertEqual(mary.phones, ["+17242639379"], "电话");
	assert(mary.links.some((link) => link.includes("linkedin.com/in/mary-ann-gallaway")), "链接");
});

test("parenthesized role on the name line", () => {
	const result = parseContacts(GAMISOL);
	const contact = result.contacts[0]!;
	assertEqual(contact.name, "Juan Pablo", "去括号后的姓名");
	assertEqual(contact.role, "Gerente De Operaciones", "括号里的职位");
	assertEqual(contact.emails, ["jp@gamisol.com"], "邮箱");
	assert(contact.phones.length === 1, "电话");
});

const ROLE_REMARKS = `## Contact
- Collin See(工程师) 合伙人
	- collin@example.com
- Don Swope（首席运营官） 合伙人
	- don@example.com
- Dave Kuehneman（销售市场总监）— 负责美国西部
	- dave@example.com
- John Smith (Buyer) intro call next week
	- john@example.com
- Daniel Mueller(采购)，老客户，德国
	- daniel@example.com
- Maria Lopez(老板) 老客户 maria@example.com
	- maria.alt@example.com
- Peter Pan(采购)。
	- peter@example.com
`;

test("parenthesized role with a trailing remark", () => {
	const result = parseContacts(ROLE_REMARKS);
	assertEqual(result.contacts.length, 7, "七段联系人");
	const collin = result.contacts[0]!;
	assertEqual(collin.name, "Collin See", "括号前的姓名");
	assertEqual(collin.role, "工程师", "括号里的身份");
	assert(collin.notes.includes("合伙人"), "括号后的备注");
	assertEqual(result.contacts[1]!.name, "Don Swope", "全角括号姓名");
	assertEqual(result.contacts[1]!.role, "首席运营官", "全角括号身份");
	assert(result.contacts[1]!.notes.includes("合伙人"), "全角括号后备注");
	assertEqual(result.contacts[2]!.role, "销售市场总监", "破折号后备注");
	assert(result.contacts[2]!.notes.includes("负责美国西部"), "破折号备注保留");
	assertEqual(result.contacts[3]!.role, "Buyer", "英文身份");
	assert(
		result.contacts[3]!.notes.some((note) => note.includes("intro call next week")),
		"英文备注",
	);
	assertEqual(result.contacts[4]!.role, "采购", "逗号分隔备注");
	assert(result.contacts[4]!.notes.includes("老客户，德国"), "逗号后备注");
	assertEqual(result.contacts[5]!.role, "老板", "姓名行带邮箱");
	assertEqual(
		result.contacts[5]!.emails,
		["maria@example.com", "maria.alt@example.com"],
		"姓名行和子项邮箱都在",
	);
	assert(result.contacts[5]!.notes.includes("老客户"), "邮箱前面的备注");
	assertEqual(result.contacts[6]!.role, "采购", "句号结尾仍识别身份");
	assertEqual(result.contacts[6]!.notes.length, 0, "只有句号不算备注");
});

test("姓名行后面的备注里带链接时，链接留在备注原文里", () => {
	const result = parseContacts(`## Contact
- Amit Agarwal(Vice President) https://www.example.com/a.html 这个页面说他还兼 country head
	- amit@example.com
	- https://www.linkedin.com/in/amit
`);
	const contact = result.contacts[0]!;
	assertEqual(contact.name, "Amit Agarwal", "姓名");
	assertEqual(contact.role, "Vice President", "岗位");
	assertEqual(
		contact.notes,
		["https://www.example.com/a.html 这个页面说他还兼 country head"],
		"备注完整保留链接",
	);
	assertEqual(contact.links, ["https://www.linkedin.com/in/amit"], "链接行只有子项");
});

test("parenthesized role tolerates spaces before the parenthesis", () => {
	const result = parseContacts(`## 联系人
- Daniel Mueller (采购) 备注
	- daniel@example.com
- Anna Schmidt\u3000（采购/供应链）负责德国
	- anna@example.com
`);
	assertEqual(result.contacts.length, 2, "两段联系人");
	assertEqual(result.contacts[0]!.name, "Daniel Mueller", "半角括号前有空格");
	assertEqual(result.contacts[0]!.role, "采购", "半角括号身份");
	assert(result.contacts[0]!.notes.includes("备注"), "半角括号后备注");
	assertEqual(result.contacts[1]!.name, "Anna Schmidt", "全角空格不算姓名");
	assertEqual(result.contacts[1]!.role, "采购/供应链", "全角空格 + 全角括号");
	assert(result.contacts[1]!.notes.includes("负责德国"), "全角括号后备注");
});

test("a middle-name parenthesis is not mistaken for a role", () => {
	const result = parseContacts(
		"## 联系人\n- Alena (Ingram) Godfrey 采购\n\t- godfreya@example.com\n",
	);
	assertEqual(result.contacts.length, 1, "一个联系人");
	assertEqual(
		result.contacts[0]!.name,
		"Alena (Ingram) Godfrey 采购",
		"中间名保留在姓名里",
	);
	assertEqual(result.contacts[0]!.role, null, "中间名不当身份");
});

test("parenthesized role on a plain name line keeps the remark", () => {
	const result = parseContacts(
		"## 联系人\n\nAndrew Bender(老板) 老客户\n- ab@anchortex.com\n",
	);
	assertEqual(result.contacts.length, 1, "一个联系人");
	assertEqual(result.contacts[0]!.name, "Andrew Bender", "姓名");
	assertEqual(result.contacts[0]!.role, "老板", "括号身份");
	assert(result.contacts[0]!.notes.includes("老客户"), "备注");
});

test("top-level items that are only emails", () => {
	const result = parseContacts(CESSA);
	assertEqual(result.contacts.length, 2, "两个邮箱联系人");
	assertEqual(result.contacts[0]!.emails, ["guillermo@cessacomercializadora.com"], "邮箱");
	assert(result.contacts[0]!.name.includes("guillermo"), "名称回退到邮箱");
});

test("mailto links and multiple emails", () => {
	const result = parseContacts(LATIN);
	assertEqual(result.contacts.length, 2, "两个联系人");
	assertEqual(result.contacts[1]!.emails, ["maria@example.cl", "maria.alt@example.cl"], "多邮箱保序");
	assert(
		result.contacts[0]!.links.some((link) => link.includes("linkedin")),
		"链接",
	);
});

test("emails never leak between contacts", () => {
	const result = parseContacts(CROSS);
	assertEqual(result.contacts[0]!.emails, ["alice@a.com"], "Alice 只有自己的邮箱");
	assertEqual(result.contacts[1]!.emails, ["bob@b.com", "alice@a.com"], "Bob 保留自己块内的两个邮箱");
});

test("contacts without email are kept but not sendable", () => {
	const result = parseContacts(GALLOWAY);
	const withEmail = contactsWithEmail(result.contacts);
	assertEqual(withEmail.length, 3, "Galloway 三个都有邮箱");
	const noEmail = parseContacts(`## Contact\n- Nobody\n\t- +12345678\n`);
	assertEqual(noEmail.contacts.length, 1, "保留无邮箱联系人");
	assertEqual(contactsWithEmail(noEmail.contacts).length, 0, "无邮箱不进发送列表");
});

test("missing heading is reported", () => {
	const result = parseContacts(NO_HEADING);
	assert(!result.headingFound, "没有标题");
	assertEqual(result.contacts.length, 0, "没有联系人");
});

test("extractContactSection returns the raw section", () => {
	const section = extractContactSection(GALLOWAY);
	assert(section.startsWith("## Contact"), "从标题开始");
	assert(section.includes("kim.lucas@gallawaysafety.com"), "包含邮箱");
	assert(!section.includes("地区"), "不包含 frontmatter");
});

test("findContactByEmail matches case-insensitively and falls back to raw", () => {
	const result = parseContacts(GALLOWAY);
	const byEmail = findContactByEmail(
		result.contacts,
		"KIM.LUCAS@GALLAWAYSAFETY.COM",
	);
	assert(byEmail?.raw.includes("Kim Lucas"), "按邮箱大小写匹配");
	const byRaw = findContactByEmail(result.contacts, "", "Kim Lucas 采购 ");
	assert(byRaw?.raw.includes("Kim Lucas"), "按联系人原文兜底");
	assertEqual(findContactByEmail(result.contacts, "nobody@x.com"), null, "找不到");
});

test("解析联系人行上的 #Contact 渠道标签与内容", () => {
	const result = parseContacts(`## Contact
- Ron Downing 采购
	- ron@example.com
	- +19185514828 #Contact/WA
	- https://www.linkedin.com/in/ron-downing/ #Contact/LinkedIn
- Ana Lopez
	- #Contact/WA ：+52 55 1234 5678
	- +12345678 #Contact/WA #VIP
`);
	assertEqual(result.contacts.length, 2, "两个联系人");
	const ron = result.contacts[0]!;
	assertEqual(ron.channels.length, 2, "Ron 两个渠道");
	assertEqual(ron.channels[0]!.tag, "#Contact/WA", "WA 标签");
	assertEqual(ron.channels[0]!.content, "+19185514828", "WA 号码");
	assertEqual(ron.channels[1]!.tag, "#Contact/LinkedIn", "LinkedIn 标签");
	assert(
		ron.channels[1]!.content.includes("linkedin.com/in/ron-downing"),
		"LinkedIn 链接",
	);
	const ana = result.contacts[1]!;
	assertEqual(ana.channels.length, 2, "标签在前也识别，且忽略非 Contact 标签");
	assertEqual(ana.channels[0]!.tag, "#Contact/WA", "Ana WA 标签");
	assertEqual(ana.channels[0]!.content, "+52 55 1234 5678", "Ana WA 号码");
	assertEqual(ana.channels[1]!.content, "+12345678 #VIP", "保留同行其他说明");
});

test("同一行多个 #Contact 渠道标签：每个标签都成为一条渠道且内容不含其它标签", () => {
	const result = parseContacts(`## Contact
- Ana Lopez
	- +52 55 1234 5678 #Contact/WA #Contact/WeChat
`);
	const contact = result.contacts[0]!;
	assertEqual(contact.phones, ["+52 55 1234 5678"], "号码只记一次");
	assertEqual(contact.channels.length, 2, "两个渠道");
	assertEqual(contact.channels[0]!.tag, "#Contact/WA", "第一个标签");
	assertEqual(contact.channels[1]!.tag, "#Contact/WeChat", "第二个标签");
	assertEqual(contact.channels[0]!.content, "+52 55 1234 5678", "渠道内容干净");
	assertEqual(contact.channels[1]!.content, "+52 55 1234 5678", "两个渠道共用同一行内容");
});

test("联系人块行号与区段范围", () => {
	const result = parseContacts(`---
地区: 美国
---
## Contact
- A
	- a@example.com
- B
	- b@example.com

## 后续
正文`);
	assertEqual(result.headingLine, 4, "标题行号");
	assertEqual(result.sectionStartLine, 5, "区段正文起始行");
	assertEqual(result.sectionEndLine, 9, "区段末行（含块后空行，不含后续区段）");
	assertEqual(result.contacts[0]!.line, 5, "第一个联系人起始行");
	assertEqual(result.contacts[0]!.endLine, 6, "第一个联系人末行");
	assertEqual(result.contacts[1]!.line, 7, "第二个联系人起始行");
	assertEqual(result.contacts[1]!.endLine, 8, "第二个联系人末行");
});

test("空小括号表示岗位未知：姓名与备注分开，raw 不带空括号", () => {
	const result = parseContacts(`## Contact
- Mary Ann Gallaway() 负责德州
	- mary@gallawaysafety.com
- Ana Lopez()
	- ana@example.com
`);
	assertEqual(result.contacts.length, 2, "两个联系人");
	const mary = result.contacts[0]!;
	assertEqual(mary.name, "Mary Ann Gallaway", "含空格姓名");
	assertEqual(mary.role, null, "没有岗位");
	assertEqual(mary.notes, ["负责德州"], "备注");
	assertEqual(mary.raw, "Mary Ann Gallaway 负责德州", "raw 去掉空括号");
	assertEqual(mary.emails, ["mary@gallawaysafety.com"], "邮箱");
	const ana = result.contacts[1]!;
	assertEqual(ana.name, "Ana Lopez", "姓名");
	assertEqual(ana.role, null, "没有岗位");
	assertEqual(ana.notes, [], "没有备注");
	assertEqual(ana.raw, "Ana Lopez", "raw 去掉空括号");
});

test("「官网公共」「无姓名」保留字按原文解析，不会触发邮箱 fallback", () => {
	const result = parseContacts(`## Contact
- 官网公共()
	- info@acme.com
- 无姓名(采购)
	- +56 9 1234 5678 #Contact/WA
`);
	const generic = result.contacts[0]!;
	assertEqual(generic.name, "官网公共", "官网公共保留原文");
	assertEqual(generic.role, null, "没有岗位");
	assertEqual(generic.emails, ["info@acme.com"], "邮箱仍在");
	assertEqual(contactNameKind(generic.name), "generic", "算官网公共");
	const missing = result.contacts[1]!;
	assertEqual(missing.name, "无姓名", "无姓名保留原文");
	assertEqual(missing.role, "采购", "岗位");
	assertEqual(contactNameKind(missing.name), "missing", "算无姓名");
	assert(
		!result.warnings.some((item) => item.message.includes("姓名为空")),
		"不产生姓名为空的提示",
	);
});

test("岗位是数字/符号时括号也不会漏进姓名", () => {
	const result = parseContacts(`## Contact
- 官网销售(222) 3333
- Don Swope (222) 3333
	- don@example.com
`);
	const first = result.contacts[0]!;
	assertEqual(first.name, "官网销售", "姓名不带括号");
	assertEqual(first.role, "222", "岗位");
	assertEqual(first.notes, ["3333"], "备注");
	const second = result.contacts[1]!;
	assertEqual(second.name, "Don Swope", "带空格的括号也能切开");
	assertEqual(second.role, "222", "岗位");
	assertEqual(second.notes, ["3333"], "备注");
	assertEqual(second.emails, ["don@example.com"], "子项邮箱仍解析");
});

test("备注里的号码和括号保持原样，不会被拆成电话", () => {
	const result = parseContacts(`## Contact
- Mary Ann Gallaway() 电话 (222) 3333
	- mary@gallawaysafety.com
`);
	const contact = result.contacts[0]!;
	assertEqual(contact.name, "Mary Ann Gallaway", "姓名完整");
	assertEqual(contact.role, null, "岗位空");
	assertEqual(contact.phones, [], "备注里的号码不当电话");
	assertEqual(contact.notes, ["电话 (222) 3333"], "备注原样保留");
});

test("落单的括号不会进姓名", () => {
	const result = parseContacts(`## Contact
- 官网销售((
`);
	assertEqual(result.contacts[0]!.name, "官网销售", "去掉落单括号");
	const second = parseContacts(`## Contact
- 官网销售( 备注
`);
	assertEqual(second.contacts[0]!.name, "官网销售 备注", "落单括号被丢掉");
});

test("联系状态标签：同行标记进 statuses，状态解析稳定", () => {
	const result = parseContacts(`## Contact
- Kim Lucas 采购
	- kim.lucas@example.com #联系状态/不存在
	- kim.backup@example.com
- Mike Wang
	- mike@example.com #联系状态/有效沟通
- Ann Lee
	- ann@example.com #联系状态
`);
	const kim = result.contacts[0]!;
	assertEqual(kim.emails, ["kim.lucas@example.com", "kim.backup@example.com"], "emails 保留全部地址");
	assertEqual(
		kim.statuses.map((mark) => `${mark.value}:${mark.status}`),
		["kim.lucas@example.com:不存在"],
		"只标同行的那个邮箱",
	);
	assertEqual(usableEmails(kim), ["kim.backup@example.com"], "可用邮箱跳过失效的");
	assertEqual(emailStatusOf(kim, "kim.lucas@example.com"), "不存在", "状态查询");
	assertEqual(emailStatusOf(kim, "kim.backup@example.com"), null, "未标记返回 null");
	assertEqual(invalidStatusOf(kim, "kim.lucas@example.com"), "不存在", "失效状态查询");
	const mike = result.contacts[1]!;
	assertEqual(mike.statuses[0]?.status, "有效沟通", "有效沟通");
	assertEqual(usableEmails(mike), ["mike@example.com"], "有效沟通仍可用");
	assertEqual(invalidStatusOf(mike, "mike@example.com"), null, "有效沟通不算失效");
	const ann = result.contacts[2]!;
	assertEqual(ann.statuses[0]?.status, "失效", "裸标签归失效");
	assertEqual(usableEmails(ann), [], "全部失效");
	assertEqual(contactsWithUsableEmail(result.contacts).length, 2, "两个联系人还有可用邮箱");
});

test("联系状态标签不进备注和 raw，也不影响姓名/岗位", () => {
	const result = parseContacts(`## Contact
- Daniel Mueller(采购) daniel@example.com #联系状态/拒收
`);
	const contact = result.contacts[0]!;
	assertEqual(contact.name, "Daniel Mueller", "姓名");
	assertEqual(contact.role, "采购", "岗位");
	assert(
		!contact.raw.includes("#联系状态"),
		`raw 不应带标签：${contact.raw}`,
	);
	assert(
		!contact.notes.join(" ").includes("#联系状态"),
		`notes 不应带标签：${contact.notes.join(" | ")}`,
	);
	assertEqual(contact.statuses[0]?.value, "daniel@example.com", "状态挂到邮箱");
});

test("联系状态：邮箱认 5 个取值，电话/链接/渠道只认有效沟通", () => {
	const result = parseContacts(`## Contact
- Ron Downing(采购)
	- ron@airgas.com #联系状态/有效沟通 #Contact/Email
	- +19185514828 #联系状态/有效沟通 #Contact/WA
	- https://linkedin.com/in/ron #联系状态/有效沟通 #Contact/LinkedIn
	- wechat: ron_wx #联系状态/有效沟通 #Contact/WeChat
- Ann Lee
	- ann@airgas.com #联系状态/不存在
	- +17242639379 #联系状态/失效 #Contact/WA
	- linkedin.com/in/ann #联系状态/已满 #Contact/LinkedIn
`);
	const ron = result.contacts[0]!;
	assertEqual(
		ron.statuses.map((mark) => `${mark.kind}:${mark.value}:${mark.status}`),
		[
			"email:ron@airgas.com:有效沟通",
			"phone:19185514828:有效沟通",
			"link:https://linkedin.com/in/ron:有效沟通",
			"channel:wechat: ron_wx:有效沟通",
		],
		"每种取值各一条标记（渠道内容保留原文）",
	);
	assertEqual(usableEmails(ron), ["ron@airgas.com"], "有效沟通的邮箱可用");
	assertEqual(usablePhones(ron), ["+19185514828"], "有效沟通的电话可用");
	assertEqual(usableLinks(ron), ["https://linkedin.com/in/ron"], "有效沟通的链接可用");
	assertEqual(usableChannels(ron).length, 4, "有效沟通的渠道可用");
	assertEqual(
		statusOf(ron, { kind: "phone", value: "1 (918) 551-4828" }),
		"有效沟通",
		"电话按数字查状态",
	);
	// 失效类状态只跟邮箱走：电话/链接/渠道行上的失效标签当没写。
	const ann = result.contacts[1]!;
	assertEqual(
		ann.statuses.map((mark) => `${mark.kind}:${mark.value}:${mark.status}`),
		["email:ann@airgas.com:不存在"],
		"只有邮箱记下失效",
	);
	assertEqual(usableEmails(ann), [], "失效邮箱被过滤");
	assertEqual(usablePhones(ann), ["+17242639379"], "电话上的失效标签被忽略");
	assertEqual(usableLinks(ann), ["https://linkedin.com/in/ann"], "链接上的失效标签被忽略");
	assertEqual(usableChannels(ann).length, 2, "渠道不受电话行的失效标签影响");
	assertEqual(statusOf(ann, { kind: "phone", value: "+17242639379" }), null, "电话没有状态");
});

test("渠道内容里不带状态标签", () => {
	const result = parseContacts(`## Contact
- Ann Lee
	- +17242639379 #联系状态/有效沟通 #Contact/WA
`);
	const channel = result.contacts[0]!.channels[0]!;
	assertEqual(channel.content, "+17242639379", "content 只剩值");
	assertEqual(channel.status, "有效沟通", "status 记在渠道上");
	assertEqual(channel.statusTag, "#联系状态/有效沟通", "原文标签保留");
});

test("有效联系人计数：有可用邮箱或带 #Contact 标签的渠道才算", () => {
	const result = parseContacts(`## Contact
- Mary Gallaway 副总裁
	- maryann@gallawaysafety.com
	- +17242639379 #Contact/WA
- Kim Lucas 采购
	- kim.lucas@gallawaysafety.com #联系状态/失效
	- +17242636507 #Contact/WA
- Ann Lee
	- ann@airgas.com #联系状态/不存在
	- backup@airgas.com
- Ben Wu
	- ben@airgas.com #联系状态/已满
	- wechat: ben_wx #Contact/WeChat
- Carl Zhou
	- carl@airgas.com #联系状态/拒收
- Dana Fox
	- dana@airgas.com #邮箱状态/失效
- Evan Liu
	- +17242630001
	- linkedin.com/in/evan-liu
- Fiona Ma
	- +17242630002 #Contact/WA
`);
	const counts = countContacts(result.contacts);
	// 有效：Mary（邮箱+渠道）、Kim（失效邮箱但带 #Contact/WA）、Ann（还有一个可用邮箱）、
	// Ben（失效邮箱但带 #Contact/WeChat）、Fiona（只有 #Contact/WA）。
	// 不算：Carl / Dana（唯一邮箱标了失效，含旧写法）、Evan（只有电话/链接，没 #Contact 标签）。
	assertEqual(counts, { usable: 5, total: 8 }, "只数有效联系人，总数仍是条目数");
	assertEqual(
		result.contacts.map(isUsableContact),
		[true, true, true, true, false, false, false, true],
		"逐个联系人的有效判定",
	);
});

test("联系人备注含「离职」：不计入联系人数，没有可用联系方式", () => {
	const result = parseContacts(`## Contact
- Alice 采购
	- alice@example.com
	- +17242630001 #Contact/WA
- Bob 采购 已离职
	- bob@example.com
	- +17242630002 #Contact/WA
- Carol
	- carol@example.com
	- 入职日期：2020，现状：离职
`);
	assertEqual(result.contacts.length, 3, "仍解析出三个联系人条目");
	const [alice, bob, carol] = result.contacts;
	assertEqual(isDepartedContact(alice!), false, "正常联系人不是已离职");
	assertEqual(isDepartedContact(bob!), true, "首行备注含离职");
	assertEqual(bob!.departed, true, "解析时写入 departed 标记");
	assertEqual(isDepartedContact(carol!), true, "子行备注含离职");
	assertEqual(usableEmails(bob!), [], "已离职没有可用邮箱");
	assertEqual(usablePhones(bob!), [], "已离职没有可用电话");
	assertEqual(usableChannels(bob!), [], "已离职没有可用渠道");
	assertEqual(isUsableContact(bob!), false, "已离职不算有效联系人");
	assertEqual(countContacts(result.contacts), { usable: 1, total: 1 }, "有效数和总数都排除已离职");
	assertEqual(
		countContactReach(result.contacts),
		{ email: 1, whatsapp: 1, linkedin: 0 },
		"触达人数排除已离职",
	);
	assertEqual(contactsWithEmail(result.contacts).length, 1, "不进入发邮件列表");
	assertEqual(contactsWithUsableEmail(result.contacts).length, 1, "不算有可用邮箱");
});

test("有效联系人计数：没有联系人区段时都是 0", () => {
	assertEqual(
		countContacts(parseContacts("# 客户\n正文").contacts),
		{ usable: 0, total: 0 },
		"没有 Contact 区段",
	);
	assertEqual(
		countContacts(parseContacts("## Contact\n").contacts),
		{ usable: 0, total: 0 },
		"空的 Contact 区段",
	);
	assertEqual(countContacts([]), { usable: 0, total: 0 }, "空数组");
});


test("按邮箱 / WhatsApp / 领英统计触达人数，并为 0 的渠道省略文案", () => {
	const result = parseContacts(`## Contact
- Alice
	- alice@example.com
	- +1234567890 #Contact/WA
	- linkedin.com/in/alice
- Bob
	- bob-old@example.com #联系状态/失效
	- bob@example.com
	- https://www.linkedin.com/in/bob #Contact/LinkedIn
- Carol
	- +1234567891 #联系状态/有效沟通 #Contact/WhatsApp
- Dave
	- linkedin.com/in/dave
- Erin
	- +1234567892
	- https://linkedin.com/in/erin
`);
	const counts = countContactReach(result.contacts);
	// Alice 的 LinkedIn、Erin 的电话和 LinkedIn 都没加 #Contact 标签，不算可联系渠道。
	assertEqual(counts, { email: 2, whatsapp: 2, linkedin: 1 }, "三类触达人数");
	assertEqual(
		describeContactReachCounts(counts),
		["邮箱联系：2 人", "WhatsApp 联系：2 人", "领英联系：1 人"],
		"有值的渠道都显示",
	);
	assertEqual(
		describeContactReachCounts(emptyContactReachCounts()),
		[],
		"全为 0 时不显示",
	);
	assertEqual(
		describeContactReachCounts({ email: 0, whatsapp: 1, linkedin: 0 }),
		["WhatsApp 联系：1 人"],
		"只显示非 0 渠道",
	);
});

test("主收件人优先取公司后缀邮箱，其余可用邮箱抄送", () => {
	const parsed = parseContacts(`## Contact
- Alice
	- alice@gmail.com
	- alice@acme.com
	- sales@mail.acme.com
	- ALICE@gmail.com
`);
	const contact = parsed.contacts[0]!;
	assertEqual(
		selectPrimaryAndCcEmails(contact, "www.acme.com"),
		{
			primary: "alice@acme.com",
			cc: ["alice@gmail.com", "sales@mail.acme.com"],
		},
		"公司后缀优先 + 顺序保留 + 去重",
	);
	assertEqual(
		selectPrimaryAndCcEmails(contact, ""),
		{
			primary: "alice@gmail.com",
			cc: ["alice@acme.com", "sales@mail.acme.com"],
		},
		"没有官网时退回第一个可用邮箱",
	);
	assertEqual(
		selectPrimaryAndCcEmails(contact, "other.com").primary,
		"alice@gmail.com",
		"没有匹配时退回第一个",
	);
	assertEqual(
		ccEmailsForPrimary(contact, "alice@acme.com"),
		["alice@gmail.com", "sales@mail.acme.com"],
		"按主收件人取抄送",
	);
});

test("失效邮箱不参与主收件人与抄送；单邮箱无抄送", () => {
	const parsed = parseContacts(`## Contact
- Bob
	- bob@gmail.com
	- bob@acme.com #联系状态/失效
	- bob2@acme.com
- Carol
	- carol@acme.com
- Dave 离职
	- dave@acme.com
`);
	const [bob, carol, dave] = parsed.contacts;
	assertEqual(
		selectPrimaryAndCcEmails(bob!, "acme.com"),
		{ primary: "bob2@acme.com", cc: ["bob@gmail.com"] },
		"失效邮箱被排除",
	);
	assertEqual(
		selectPrimaryAndCcEmails(carol!, "acme.com"),
		{ primary: "carol@acme.com", cc: [] },
		"单邮箱没有抄送",
	);
	assertEqual(
		selectPrimaryAndCcEmails(dave!, "acme.com"),
		{ primary: "", cc: [] },
		"离职联系人没有可用邮箱",
	);
});

test("公司域名匹配支持子域且不区分大小写", () => {
	assert(emailMatchesCompanyDomain("a@acme.com", "ACME.com"), "同域");
	assert(
		emailMatchesCompanyDomain("a@mail.acme.com", "acme.com"),
		"邮箱域名是官网子域",
	);
	assert(
		emailMatchesCompanyDomain("a@acme.com", "sales.acme.com"),
		"官网是子域时邮箱用主域",
	);
	assert(!emailMatchesCompanyDomain("a@gmail.com", "acme.com"), "不匹配");
	assert(!emailMatchesCompanyDomain("a@notacme.com", "acme.com"), "后缀边界");
});

suite("effective contact status");

test("hasEffectiveContactStatus 只认联系人区段里实际带有效沟通标签的行", () => {
	const tagged = `## Contact
- Kim Lucas 采购
	- kim@example.com #联系状态/有效沟通
`;
	assert(hasEffectiveContactStatus(parseContacts(tagged).contacts), "带标签命中");
	const channelTagged = `## Contact
- Kim Lucas 采购
	- +1 555 0100 #Contact/WA #联系状态/有效沟通
`;
	assert(hasEffectiveContactStatus(parseContacts(channelTagged).contacts), "渠道行带标签命中");
	const untagged = `## Contact
- Kim Lucas 采购
	- kim@example.com
`;
	assert(!hasEffectiveContactStatus(parseContacts(untagged).contacts), "没标签不命中");
	assert(!hasEffectiveContactStatus(parseContacts("## 备注\n- a@b.com #联系状态/有效沟通\n").contacts), "区段外标签不命中");
});
