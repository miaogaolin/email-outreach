import {
	appendContactToContent,
	contactDraftFromContact,
	draftHasEffectiveContact,
	draftHasEffectiveEmail,
	emailMarkOf,
	statusMarkOf,
	contactRoleOptions,
	contactTagOptions,
	CONTACT_TAG_OPTIONS,
	detectLinkPlatformTag,
	phoneChannelTagOptions,
	phoneWhatsAppLink,
	deleteContactFromContent,
	emptyContactDraft,
	renderContactBlock,
	replaceContactInContent,
	validateContactDraft,
	type ContactDraft,
} from "../src/core/contact-editor";
import { channelDisplayLabel } from "../src/core/channel-labels";
import { parseContacts } from "../src/core/contact-parser";
import { suite, test, assert, assertEqual } from "./harness";

const NOTE = `---
地区: 美国
AI开发信息: "[[BDG Safety - AI开发信息]]"
---
主要是安全帽和 PPE
## Contact
- Collin See(工程师) 合伙人
	- https://www.linkedin.com/in/collin-see-17b06a148/
	- collin@bulldoggroup.net
	- 16199927621
- Don Swope(首席运营官) 合伙人
	- don@sway-collective.com
	- 16192285966 #Contact/WA 

## 沟通
- [x] 第 2 次跟进 (@2026-10-10 15:22)
`;

const DRAFT: ContactDraft = {
	name: "Don Swope",
	role: "首席运营官",
	note: "合伙人",
	emails: [{ value: "don@sway-collective.com", mark: "" }],
	phones: [
		{ value: "16192285966", tags: ["#Contact/WA"], mark: "" },
		{ value: "16190000000", tags: [], mark: "" },
	],
	links: [],
	extraChannels: [],
};

suite("contact-editor");

test("renderContactBlock：备注在职位后面，电话行带渠道标签", () => {
	const lines = renderContactBlock(DRAFT);
	assertEqual(
		lines,
		[
			"- Don Swope(首席运营官) 合伙人",
			"\t- don@sway-collective.com",
			"\t- 16192285966 #Contact/WA",
			"\t- 16190000000",
		],
		"渲染行",
	);
});

test("岗位未知时写成空小括号，备注不会和姓名混淆", () => {
	const lines = renderContactBlock({ ...DRAFT, role: null, phones: [] });
	assertEqual(
		lines,
		["- Don Swope() 合伙人", "\t- don@sway-collective.com"],
		"空小括号写法",
	);
	// 往返：带空格的姓名 + 备注仍能正确拆开。
	const parsed = parseContacts(`## Contact\n${lines.join("\n")}\n`);
	const contact = parsed.contacts[0]!;
	assertEqual(contact.name, "Don Swope", "姓名");
	assertEqual(contact.role, null, "没有岗位");
	assertEqual(contact.notes, ["合伙人"], "备注");

	const spaced = parseContacts(
		"## Contact\n- Mary Ann Gallaway() 负责德州\n\t- mary@gallawaysafety.com\n",
	);
	assertEqual(spaced.contacts[0]!.name, "Mary Ann Gallaway", "含空格姓名完整");
	assertEqual(spaced.contacts[0]!.role, null, "岗位为空");
	assertEqual(spaced.contacts[0]!.notes, ["负责德州"], "备注独立");
	assertEqual(spaced.contacts[0]!.emails, ["mary@gallawaysafety.com"], "邮箱");
});

test("渲染 → 解析往返一致（岗位/备注/电话标签）", () => {
	const parsed = parseContacts(`## Contact\n${renderContactBlock(DRAFT).join("\n")}\n`);
	const contact = parsed.contacts[0]!;
	assertEqual(contact.name, "Don Swope", "姓名");
	assertEqual(contact.role, "首席运营官", "职位");
	assertEqual(contact.notes, ["合伙人"], "备注回到首行");
	assertEqual(contact.emails, ["don@sway-collective.com"], "邮箱");
	assertEqual(contact.phones, ["16192285966", "16190000000"], "电话");
	assertEqual(
		contact.channels,
		[{ tag: "#Contact/WA", content: "16192285966" }],
		"渠道标签",
	);
	const again = contactDraftFromContact(contact);
	assertEqual(renderContactBlock(again), renderContactBlock(DRAFT), "二次渲染一致");
});

test("contactDraftFromContact 把已有渠道标签挂回对应电话/链接行", () => {
	const parsed = parseContacts(NOTE);
	const first = contactDraftFromContact(parsed.contacts[0]!);
	assertEqual(first.note, "合伙人", "备注");
	assertEqual(
		first.links,
		[{ value: "https://www.linkedin.com/in/collin-see-17b06a148/", tags: [], mark: "" }],
		"链接行无标签",
	);
	const second = contactDraftFromContact(parsed.contacts[1]!);
	assertEqual(
		second.phones,
		[{ value: "16192285966", tags: ["#Contact/WA"], mark: "" }],
		"电话带 WA 标签",
	);
	assertEqual(second.extraChannels, [], "没有剩余渠道");
});

test("认不出行的渠道原样保留", () => {
	const parsed = parseContacts(`## Contact
- Ana
	- #Contact/TG @ana_tg
`);
	const draft = contactDraftFromContact(parsed.contacts[0]!);
	assertEqual(draft.extraChannels.length, 1, "剩一个渠道");
	const lines = renderContactBlock({ ...draft, role: "采购" });
	assert(
		lines.includes("\t- @ana_tg #Contact/TG"),
		"认不出行的渠道原样写回",
	);
});

test("邮箱行上的渠道标签合并回邮箱行", () => {
	const parsed = parseContacts(`## Contact
- Ana(采购)
	- ana@example.com #Contact/Email
`);
	const draft = contactDraftFromContact(parsed.contacts[0]!);
	assertEqual(draft.emails, [{ value: "ana@example.com", mark: "" }], "邮箱");
	assertEqual(draft.extraChannels.length, 1, "渠道标签留在 extraChannels");
	assertEqual(
		renderContactBlock(draft),
		["- Ana(采购)", "\t- ana@example.com #Contact/Email"],
		"合并成一行",
	);
});

test("带括号/号码的备注与数字岗位都能原样往返", () => {
	const rows: ContactDraft[] = [
		{ ...DRAFT, role: "222", note: "3333", phones: [] },
		{ ...DRAFT, role: null, note: "电话 (222) 3333", phones: [] },
	];
	for (const draft of rows) {
		const text = `## Contact\n${renderContactBlock(draft).join("\n")}\n`;
		const again = contactDraftFromContact(parseContacts(text).contacts[0]!);
		assertEqual(again.name, draft.name, "姓名不串括号");
		assertEqual(again.role, draft.role, "岗位");
		assertEqual(again.note, draft.note, "备注");
		assertEqual(again.phones, [], "备注里的号码没变成电话");
		assertEqual(renderContactBlock(again), renderContactBlock(draft), "渲染稳定");
	}
});

test("备注里的链接原样保留，编辑回填不丢内容且顺序不变", () => {
	const source = `## Contact
- Amit Agarwal(Vice President) https://www.example.com/interview.html 这个页面说他还兼 country head
	- amit@example.com
	- https://www.linkedin.com/in/amit
`;
	const contact = parseContacts(source).contacts[0]!;
	assertEqual(
		contact.notes,
		["https://www.example.com/interview.html 这个页面说他还兼 country head"],
		"备注含链接原文",
	);
	assertEqual(
		contact.links,
		["https://www.linkedin.com/in/amit"],
		"备注里的链接不重复算成链接行",
	);
	const draft = contactDraftFromContact(contact);
	assertEqual(
		draft.note,
		"https://www.example.com/interview.html 这个页面说他还兼 country head",
		"编辑回填的备注完整",
	);
	const result = replaceContactInContent(
		source,
		{ line: contact.line, raw: contact.raw },
		draft,
	);
	assert(result.ok, `应成功：${result.error}`);
	assertEqual(
		result.content.split("\n").slice(1, 4).join("\n"),
		source.split("\n").slice(1, 4).join("\n"),
		"保存后联系人块保持原样",
	);
});

test("replaceContactInContent 只改目标联系人块", () => {
	const parsed = parseContacts(NOTE);
	const first = parsed.contacts[0]!;
	const second = parsed.contacts[1]!;
	const draft = contactDraftFromContact(first);
	draft.role = "采购总监";
	draft.note = "决策人";
	draft.emails = [{ value: "collin@newmail.com", mark: "" }];
	const result = replaceContactInContent(
		NOTE,
		{ line: first.line, raw: first.raw },
		draft,
	);
	assert(result.ok, `应成功：${result.error}`);
	const after = parseContacts(result.content);
	assertEqual(after.contacts[0]!.role, "采购总监", "职位已改");
	assertEqual(after.contacts[0]!.notes, ["决策人"], "备注已改");
	assertEqual(after.contacts[0]!.emails, ["collin@newmail.com"], "邮箱已改");
	assertEqual(after.contacts[1]!.raw, second.raw, "第二个联系人原文不变");
	assert(result.content.includes("## 沟通\n- [x] 第 2 次跟进"), "后续区段不变");
	assert(result.content.startsWith("---\n地区: 美国\n"), "frontmatter 不变");
});

test("replaceContactInContent 在文件已变时拒绝写入", () => {
	const result = replaceContactInContent(
		NOTE,
		{ line: 6, raw: "已被删掉的联系人" },
		DRAFT,
	);
	assertEqual(result.ok, false, "应失败");
	assert(result.error && result.error.includes("已经被改动"), "有中文错误");
	assertEqual(result.content, NOTE, "内容不变");
});

test("deleteContactFromContent 移掉整块且不留多余空行", () => {
	const parsed = parseContacts(NOTE);
	const second = parsed.contacts[1]!;
	const result = deleteContactFromContent(NOTE, {
		line: second.line,
		raw: second.raw,
	});
	assert(result.ok, "删除成功");
	const after = parseContacts(result.content);
	assertEqual(after.contacts.length, 1, "只剩一个联系人");
	assert(!result.content.includes("Don Swope"), "原文已移除");
	assert(result.content.includes("## 沟通\n- [x] 第 2 次跟进"), "后续区段不留空行");
});

test("appendContactToContent 追加到区段末尾，其它行不变", () => {
	const parsed = parseContacts(NOTE);
	const last = parsed.contacts[1]!;
	const result = appendContactToContent(NOTE, DRAFT);
	assert(result.ok, "追加成功");
	const after = parseContacts(result.content);
	assertEqual(after.contacts.length, 3, "多了一个联系人");
	assertEqual(after.contacts[2]!.name, "Don Swope", "新联系人入列");
	assertEqual(after.contacts[2]!.notes, ["合伙人"], "备注落在首行");
	assert(
		result.content.indexOf(`${last.raw}`) <
			result.content.lastIndexOf("- Don Swope(首席运营官)"),
		"插在原联系人后面",
	);
	assert(
		result.content.lastIndexOf("- Don Swope(首席运营官)") <
			result.content.indexOf("## 沟通"),
		"仍在联系人区段内",
	);
});

test("appendContactToContent 没有区段时新建 ## Contact", () => {
	const bare = "---\n地区: 智利\n---\n只有正文\n";
	const result = appendContactToContent(bare, DRAFT);
	assert(result.ok, "追加成功");
	assert(result.content.includes("## Contact\n- Don Swope"), "新建区段");
	const after = parseContacts(result.content);
	assertEqual(after.contacts.length, 1, "解析到新联系人");
	assert(result.content.startsWith("---\n地区: 智利\n---\n只有正文\n"), "正文不变");
});

test("validateContactDraft 拦截空姓名、非法邮箱与非法标签", () => {
	const errors = validateContactDraft({
		...DRAFT,
		name: "  ",
		emails: [{ value: "not-an-email", mark: "" }],
		phones: [{ value: "12345678", tags: ["#WA"], mark: "" }],
	});
	assertEqual(errors.length, 3, "三条错误");
	assert(errors[0]!.includes("姓名"), "姓名错误");
	assert(errors[1]!.includes("not-an-email"), "邮箱错误");
	assert(errors[2]!.includes("#WA"), "标签错误");
	assertEqual(validateContactDraft(DRAFT), [], "正常草稿无错误");
	assertEqual(validateContactDraft(emptyContactDraft()).length, 1, "空草稿只差姓名");
});

test("「无姓名」「官网公共」保留字能写入并往返一致", () => {
	for (const name of ["无姓名", "官网公共"]) {
		const lines = renderContactBlock({
			...DRAFT,
			name,
			role: null,
			note: "",
			phones: [],
		});
		assertEqual(lines, [`- ${name}`, "\t- don@sway-collective.com"], `${name} 首行`);
		const contact = parseContacts(`## Contact\n${lines.join("\n")}\n`).contacts[0]!;
		assertEqual(contact.name, name, `${name} 保留`);
		assertEqual(contact.role, null, `${name} 无岗位`);
		assertEqual(contact.emails, ["don@sway-collective.com"], `${name} 邮箱仍在`);
		assertEqual(contactDraftFromContact(contact).name, name, `${name} 回填`);
	}
});

test("旧数据里用邮箱当名字的，回填编辑时统一成「无姓名」", () => {
	// 旧写法：首行只写邮箱，解析端用邮箱当名字并给提示。
	const parsed = parseContacts("## Contact\n- info@acme.com\n");
	const contact = parsed.contacts[0]!;
	assertEqual(contact.name, "info@acme.com", "解析端仍用邮箱当名字");
	assertEqual(contactDraftFromContact(contact).name, "无姓名", "回填成无姓名");
});

test("渠道/岗位下拉选项", () => {
	const tags = contactTagOptions(["#Contact/WA", "#Contact/Line"]);
	assertEqual(tags[0], CONTACT_TAG_OPTIONS[0], "固定选项在前");
	assert(tags.includes("#Contact/Line"), "保留笔记里用过的标签");
	assertEqual(new Set(tags).size, tags.length, "没有重复");
	// 可读名称相同的标签只留一个（WA / WhatsApp 都是 WhatsApp）。
	const deduped = contactTagOptions(["#Contact/WhatsApp"]);
	assert(!deduped.includes("#Contact/WhatsApp"), "WhatsApp 别名被去重");
	assertEqual(channelDisplayLabel(deduped[0]!), "WhatsApp", "显示为可读名称");
	const roles = contactRoleOptions(["采购", "老板"], ["采购", "工程师"]);
	assertEqual(roles, ["采购", "老板", "工程师"], "历史 + 当前，去重");
});

test("邮箱状态标签经联系人编辑后仍保留在邮箱行上", () => {
	const source = `## Contact
- Don Swope(首席运营官) 合伙人
	- don@sway-collective.com #联系状态/不存在 #Contact/Email
	- don2@sway-collective.com
`;
	const parsed = parseContacts(source);
	const contact = parsed.contacts[0]!;
	assertEqual(contact.statuses.length, 1, "解析到一条状态标记");
	const draft = contactDraftFromContact(contact);
	const edited = renderContactBlock({ ...draft, role: "采购" });
	assert(
		edited.includes("\t- don@sway-collective.com #联系状态/不存在 #Contact/Email"),
		`标签应保留：${edited.join(" | ")}`,
	);
	assert(
		edited.includes("\t- don2@sway-collective.com"),
		"未标记的邮箱不带标签",
	);
	// 删掉那个邮箱后，它的失效标签不会再被写回。
	const removed = renderContactBlock({
		...draft,
		emails: [{ value: "don2@sway-collective.com", mark: "" }],
	});
	assert(
		!removed.join("\n").includes("#邮箱状态"),
		`邮箱删除后标签应消失：${removed.join(" | ")}`,
	);
});

test("有效沟通状态：解析、草稿、渲染都保留", () => {
	const source = `## Contact
- Kim Lucas 采购
	- kim@example.com #联系状态/有效沟通
	- kim2@example.com
`;
	const contact = parseContacts(source).contacts[0]!;
	assertEqual(emailMarkOf(contact, "kim@example.com"), "#联系状态/有效沟通", "状态标签");
	assertEqual(emailMarkOf(contact, "kim2@example.com"), "", "未标记为空");
	const draft = contactDraftFromContact(contact);
	assertEqual(
		draft.emails,
		[
			{ value: "kim@example.com", mark: "#联系状态/有效沟通" },
			{ value: "kim2@example.com", mark: "" },
		],
		"草稿带标记",
	);
	assertEqual(draftHasEffectiveEmail(draft), true, "草稿里有有效沟通");
	assertEqual(
		renderContactBlock(draft).join("\n"),
		"- Kim Lucas 采购\n\t- kim@example.com #联系状态/有效沟通\n\t- kim2@example.com",
		"渲染回邮箱行",
	);
	// 状态改成失效后就不再算有效沟通
	assertEqual(
		draftHasEffectiveEmail({
			...draft,
			emails: [{ value: "kim@example.com", mark: "#联系状态/不存在" }],
		}),
		false,
		"只有 #联系状态/有效沟通 才触发进度同步",
	);
	// 非法标记会被校验拦住
	const errors = validateContactDraft({
		...draft,
		emails: [{ value: "kim@example.com", mark: "#乱写" }],
	});
	assert(errors.some((item) => item.includes("联系状态")), "非法标记要报错");
});

test("电话/链接/其它渠道都能标有效沟通，往返一致", () => {
	const source = `## Contact
- Ron Downing(采购)
	- ron@airgas.com #Contact/Email
	- +19185514828 #联系状态/有效沟通 #Contact/WA
	- https://linkedin.com/in/ron #联系状态/有效沟通 #Contact/LinkedIn
	- wechat: ron_wx #联系状态/有效沟通 #Contact/WeChat
`;
	const contact = parseContacts(source).contacts[0]!;
	assertEqual(statusMarkOf(contact, "phone", "+19185514828"), "#联系状态/有效沟通", "电话状态");
	const draft = contactDraftFromContact(contact);
	assertEqual(
		draft.phones,
		[{ value: "+19185514828", tags: ["#Contact/WA"], mark: "#联系状态/有效沟通" }],
		"电话行带状态",
	);
	assertEqual(
		draft.links,
		[
			{
				value: "https://linkedin.com/in/ron",
				tags: ["#Contact/LinkedIn"],
				mark: "#联系状态/有效沟通",
			},
		],
		"链接行带状态",
	);
	assertEqual(
		draft.extraChannels.filter((row) => row.tag === "#Contact/WeChat"),
		[
			{
				tag: "#Contact/WeChat",
				content: "wechat: ron_wx",
				mark: "#联系状态/有效沟通",
			},
		],
		"其它渠道带状态",
	);
	assert(
		draft.extraChannels.some(
			(row) => row.tag === "#Contact/Email" && row.content === "ron@airgas.com",
		),
		"未标状态的 #Contact/Email 行仍留在 extraChannels 里往返",
	);
	const rendered = renderContactBlock(draft).join("\n");
	assert(
		rendered.includes("\t- +19185514828 #联系状态/有效沟通 #Contact/WA"),
		`电话行渲染：${rendered}`,
	);
	assert(
		rendered.includes("\t- https://linkedin.com/in/ron #联系状态/有效沟通 #Contact/LinkedIn"),
		"链接行渲染",
	);
	assert(
		rendered.includes("\t- wechat: ron_wx #联系状态/有效沟通 #Contact/WeChat"),
		"其它渠道渲染",
	);
	const again = contactDraftFromContact(
		parseContacts(`## Contact\n${rendered}\n`).contacts[0]!,
	);
	assertEqual(renderContactBlock(again), renderContactBlock(draft), "二次渲染一致");
});

test("电话行渠道选项：去掉不能按手机号联系的平台，保留旧冲突标签", () => {
	const options = phoneChannelTagOptions(CONTACT_TAG_OPTIONS);
	assert(options.includes("#Contact/WA"), "保留 WhatsApp");
	assert(options.includes("#Contact/Telegram"), "保留 Telegram");
	assert(options.includes("#Contact/WeChat"), "保留 WeChat");
	assert(options.includes("#Contact/Line"), "保留 Line");
	for (const tag of [
		"#Contact/LinkedIn",
		"#Contact/Facebook",
		"#Contact/Instagram",
		"#Contact/Email",
	]) {
		assert(!options.includes(tag), `电话行不应出现 ${tag}`);
	}
	const withCustom = phoneChannelTagOptions([
		...CONTACT_TAG_OPTIONS,
		"#Contact/Signal",
	]);
	assert(withCustom.includes("#Contact/Signal"), "自定义渠道保留");
	const withLegacy = phoneChannelTagOptions(
		CONTACT_TAG_OPTIONS,
		"#Contact/LinkedIn",
	);
	assert(withLegacy.includes("#Contact/LinkedIn"), "旧冲突标签保留为可选项");
	const alias = phoneChannelTagOptions(
		CONTACT_TAG_OPTIONS,
		"#Contact/WhatsApp",
	);
	assert(alias.includes("#Contact/WhatsApp"), "现有别名保留");
});

test("WhatsApp 电话验证链接只在 WA 标签且号码有效时生成", () => {
	assertEqual(
		phoneWhatsAppLink("+56 9 1234 5678", "#Contact/WA"),
		"https://wa.me/56912345678",
		"WA 标签生成 wa.me 链接",
	);
	assertEqual(
		phoneWhatsAppLink("+56 9 1234 5678", "#Contact/WhatsApp"),
		"https://wa.me/56912345678",
		"WhatsApp 别名同样生成",
	);
	assertEqual(
		phoneWhatsAppLink("+56 9 1234 5678", ""),
		null,
		"没有 WhatsApp 标签不生成",
	);
	assertEqual(
		phoneWhatsAppLink("+56 9 1234 5678", "#Contact/Telegram"),
		null,
		"其它渠道不生成",
	);
	assertEqual(phoneWhatsAppLink("12345", "#Contact/WA"), null, "号码太短不生成");
	assertEqual(
		phoneWhatsAppLink("https://wa.me/56912345678", "#Contact/WA"),
		null,
		"链接不当作号码",
	);
});

test("链接平台识别：常见域名命中，错误后缀与未知平台不误判", () => {
	const cases: Array<[string, string | null]> = [
		["https://www.linkedin.com/in/foo", "#Contact/LinkedIn"],
		["linkedin.com/in/foo", "#Contact/LinkedIn"],
		["https://lnkd.in/abc", "#Contact/LinkedIn"],
		["HTTP://WWW.LINKEDIN.COM/in/foo", "#Contact/LinkedIn"],
		["https://notlinkedin.com/in/foo", null],
		["https://facebook.com/foo", "#Contact/Facebook"],
		["https://fb.me/foo", "#Contact/Facebook"],
		["https://instagram.com/foo", "#Contact/Instagram"],
		["https://instagr.am/foo", "#Contact/Instagram"],
		["https://t.me/foo", "#Contact/Telegram"],
		["https://telegram.me/foo", "#Contact/Telegram"],
		["https://wa.me/56912345678", "#Contact/WA"],
		["https://api.whatsapp.com/send?phone=56912345678", "#Contact/WA"],
		["https://line.me/ti/p/~foo", "#Contact/Line"],
		["https://twitter.com/foo", null],
		["mailto:buyer@example.com", null],
		["", null],
	];
	for (const [url, expected] of cases) {
		assertEqual(detectLinkPlatformTag(url), expected, url || "空链接");
	}
});

test("任意一行标了有效沟通就算有效沟通，非法状态被拦住", () => {
	const base = emptyContactDraft();
	assertEqual(draftHasEffectiveContact(base), false, "空草稿不算");
	assertEqual(
		draftHasEffectiveContact({
			...base,
			name: "Kim",
			phones: [
				{
					value: "+17242639379",
					tags: ["#Contact/WA"],
					mark: "#联系状态/有效沟通",
				},
			],
		}),
		true,
		"电话标了有效沟通",
	);
	assertEqual(
		draftHasEffectiveContact({
			...base,
			name: "Kim",
			extraChannels: [
				{ tag: "#Contact/WeChat", content: "wechat: kim", mark: "#联系状态/有效沟通" },
			],
		}),
		true,
		"其它渠道标了有效沟通",
	);
	const errors = validateContactDraft({
		...base,
		name: "Kim",
		phones: [{ value: "+17242639379", tags: ["#Contact/WA"], mark: "#乱写" }],
	});
	assert(errors.some((item) => item.includes("联系状态")), "非法状态报错");
	// 失效类状态只跟邮箱走：电话/链接/其它渠道只能标有效沟通。
	const invalidOnPhone = validateContactDraft({
		...base,
		name: "Kim",
		phones: [
			{ value: "+17242639379", tags: ["#Contact/WA"], mark: "#联系状态/不存在" },
		],
		links: [
			{
				value: "https://linkedin.com/in/kim",
				tags: ["#Contact/LinkedIn"],
				mark: "#联系状态/失效",
			},
		],
		extraChannels: [
			{ tag: "#Contact/WeChat", content: "wechat: kim", mark: "#联系状态/已满" },
		],
	});
	assertEqual(invalidOnPhone.length, 3, "三行都报错");
	for (const message of invalidOnPhone) {
		assert(message.includes("邮箱"), `应说明失效只跟邮箱走：${message}`);
	}
});

test("电话行可同时选多个渠道：渲染、解析、草稿往返一致", () => {
	const draft: ContactDraft = {
		...DRAFT,
		phones: [
			{ value: "16192285966", tags: ["#Contact/WA", "#Contact/WeChat"], mark: "" },
		],
	};
	const lines = renderContactBlock(draft);
	assertEqual(
		lines,
		[
			"- Don Swope(首席运营官) 合伙人",
			"\t- don@sway-collective.com",
			"\t- 16192285966 #Contact/WA #Contact/WeChat",
		],
		"一行写多个渠道标签",
	);
	const contact = parseContacts(`## Contact\n${lines.join("\n")}\n`).contacts[0]!;
	assertEqual(contact.phones, ["16192285966"], "号码仍只算一个");
	assertEqual(
		contact.channels.map((channel) => channel.tag),
		["#Contact/WA", "#Contact/WeChat"],
		"解析出两个渠道标签",
	);
	assertEqual(
		contactDraftFromContact(contact).phones,
		draft.phones,
		"编辑回填保留多个标签",
	);
});

test("电话多选渠道选项：按渠道键去重，当前写法优先，旧冲突标签可取消", () => {
	const options = phoneChannelTagOptions(CONTACT_TAG_OPTIONS, [
		"#Contact/WhatsApp",
		"#Contact/WeChat",
	]);
	assert(options.includes("#Contact/WhatsApp"), "当前别名保留");
	assert(!options.includes("#Contact/WA"), "同一渠道不重复给默认标签");
	assert(options.includes("#Contact/WeChat"), "可同时选 WeChat");
	const withLegacy = phoneChannelTagOptions(CONTACT_TAG_OPTIONS, [
		"#Contact/LinkedIn",
	]);
	assert(withLegacy.includes("#Contact/LinkedIn"), "旧冲突标签仍可见以便取消");
	assertEqual(
		phoneWhatsAppLink("+56 9 1234 5678", ["#Contact/WeChat", "#Contact/WA"]),
		"https://wa.me/56912345678",
		"多选里含 WhatsApp 就生成验证链接",
	);
	const errors = validateContactDraft({
		...DRAFT,
		phones: [
			{
				value: "16192285966",
				tags: ["#Contact/WA", "#WA"],
				mark: "",
			},
		],
	});
	assert(
		errors.some((item) => item.includes("#WA")),
		"多选里的非法标签也要报错",
	);
});
