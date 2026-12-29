import {
	appendContactToContent,
	contactDraftFromContact,
	renderContactBlock,
	replaceContactInContent,
} from "../src/core/contact-editor";
import {
	buildContactSearchProposals,
	candidateToDraft,
	defaultSelection,
	findExistingOwner,
	isContactPlatformLink,
	linkKey,
	mergeContactCandidate,
	normalizePhone,
	phoneTagsForChannel,
	relocateContact,
	validateContactSearchResult,
} from "../src/core/contact-search";
import { parseContacts } from "../src/core/contact-parser";
import {
	buildSearchApiBody,
	buildSearchEndpoint,
	buildSearchQueries,
	decodeHtmlEntities,
	extractContactHighlights,
	formatSearchMaterial,
	isRetryableSearchStatus,
	mergeSearchHits,
	normalizeContactText,
	normalizeSearchUrl,
	parseSearchResults,
	searchErrorMessage,
	stripLooseContacts,
	websiteDomain,
} from "../src/core/web-search";
import { findWebsiteInFrontmatter } from "../src/core/website";
import {
	CONTACT_SEARCH_SYSTEM_PROMPT,
	DEFAULT_CONTACT_SEARCH_GUIDE,
	MAX_CONTACT_SEARCH_GUIDE_CHARS,
	buildContactSearchUserPrompt,
	resolveContactSearchGuide,
} from "../src/core/prompt";
import { suite, test, assert, assertEqual } from "./harness";

const NOTE = `---
地区: 美国
官网: https://www.acme-gloves.com
---
主要是劳保手套
## Contact
- Jane Doe(采购经理) 主要联系人
	- jane@acme-gloves.com
	- old@acme-gloves.com #联系状态/失效
	- +1 555 0100 #Contact/WA
- 官网公共()
	- info@acme-gloves.com
- Tom Left(销售) 已离职
	- tom@acme-gloves.com
`;

const MATERIAL = `官网联系页：info@acme-gloves.com
采购经理 Jane Doe，邮箱 jane@acme-gloves.com，新邮箱 jane.doe@acme-gloves.com
电话 +1 555 0100，WhatsApp +1 555 0199
LinkedIn: https://www.linkedin.com/in/janedoe
旧邮箱 old@acme-gloves.com 已停用`;

suite("web-search");

test("buildSearchQueries：有官网时用 site: 限定官网，再用公司名找采购联系人", () => {
	const queries = buildSearchQueries({
		customerName: "Acme Gloves",
		website: "https://www.acme-gloves.com/about",
	});
	assertEqual(queries.length, 2, "应该有 2 条查询");
	assertEqual(
		queries[0],
		"site:acme-gloves.com contact email",
		"第一条用官方支持的 site: 限定官网",
	);
	assert(queries[1]!.includes("Acme Gloves"), "第二条含客户名");
	assert(queries[1]!.toLowerCase().includes("purchasing"), "第二条含采购关键词");
});

test("buildSearchQueries：没有官网时用公司名，没有客户名时只用域名", () => {
	const noSite = buildSearchQueries({ customerName: "Acme", website: "" });
	assertEqual(noSite.length, 2, "没有官网仍给两条公司名查询");
	assert(noSite[0]!.includes("\"Acme\""), "第一条按公司名搜联系邮箱");
	const byDomain = buildSearchQueries({
		customerName: "  ",
		website: "acme-gloves.com",
	});
	assertEqual(byDomain.length, 1, "没客户名就只留 site: 查询");
	assertEqual(byDomain[0], "site:acme-gloves.com contact email", "只有 site 查询");
	assertEqual(buildSearchQueries({ customerName: "", website: "" }), [], "都没有就是空数组");
});

test("buildSearchEndpoint：同源的 /v1/tools/search", () => {
	assertEqual(
		buildSearchEndpoint("https://api.deepseek.com"),
		"https://api.deepseek.com/v1/tools/search",
		"补 /v1/tools/search",
	);
	assertEqual(
		buildSearchEndpoint("https://api.deepseek.com/v1/"),
		"https://api.deepseek.com/v1/tools/search",
		"已经有 /v1 就不重复",
	);
	assertEqual(
		buildSearchEndpoint("https://api.deepseek.com/v1/chat/completions"),
		"https://api.deepseek.com/v1/tools/search",
		"填了 chat 端点也能推出来",
	);
	assertEqual(buildSearchEndpoint("  "), "", "没地址返回空串");
});

test("buildSearchApiBody：text + count + need_content", () => {
	const body = buildSearchApiBody("  site:acme.com contact  ", { count: 5 });
	assertEqual(body.type, "text", "默认文本搜索");
	assertEqual(body.query, "site:acme.com contact", "query 去首尾空白");
	assertEqual(body.count, 5, "透传 count");
	assertEqual(body.need_content, true, "默认要页面正文（拿来抽联系方式行）");
	assertEqual(buildSearchApiBody("x", { count: 999 }).count, 50, "count 夹到 50");
	assertEqual(buildSearchApiBody("x", { count: 0 }).count, 1, "count 最小 1");
});

test("decodeHtmlEntities / normalizeContactText：HTML 实体与 [at]/[dot] 混淆写法", () => {
	assertEqual(decodeHtmlEntities("sales&#64;acme-gloves.com"), "sales@acme-gloves.com", "解数字实体");
	assertEqual(decodeHtmlEntities("sales&commat;acme&#46;com"), "sales@acme.com", "解命名实体");
	assertEqual(
		normalizeContactText("sales [at] acme-gloves [dot] com"),
		"sales@acme-gloves.com",
		"[at] / [dot] 归一",
	);
	assertEqual(
		normalizeContactText("sales(at)acme-gloves.com"),
		"sales@acme-gloves.com",
		"(at) 归一",
	);
	assertEqual(
		normalizeContactText("jane.doe at acme dot com"),
		"jane.doe at acme dot com",
		"无括号的 at/dot 不乱改",
	);
});

test("extractContactHighlights：一整行压缩 HTML 也能把邮箱挖出来", () => {
	const html =
		'<html><body><nav>Home About</nav><div class="team"><h3>Jane Doe — Purchasing Manager</h3>' +
		'<p>Email: <a href="mailto:jane.doe@acme-gloves.com?subject=hi">jane.doe@acme-gloves.com</a></p>' +
		'<p>Sales: sales@acme-gloves.com, Tel: +1 555 010 0199</p>' +
		'<img src="icon@2x.png"><p>https://www.linkedin.com/in/janedoe</p>' +
		"</div></body></html>";
	const highlights = extractContactHighlights(html);
	assert(
		highlights.emails.includes("jane.doe@acme-gloves.com"),
		`mailto 里的邮箱要抽到：${JSON.stringify(highlights.emails)}`,
	);
	assert(highlights.emails.includes("sales@acme-gloves.com"), "正文里的邮箱也要抽到");
	assert(
		!highlights.emails.some((email) => email.endsWith(".png")),
		"icon@2x.png 这种静态资源不能当邮箱",
	);
	assert(
		highlights.channels.some((url) => url.includes("linkedin.com/in/janedoe")),
		"LinkedIn 链接要抽到",
	);
	assert(highlights.phones.some((phone) => phone.includes("555 010 0199")), "电话要抽到");
	const janeLine = highlights.lines.find((line) => line.includes("jane.doe@acme-gloves.com"));
	assert(janeLine, "要带出邮箱的上下文行");
	assert(janeLine!.includes("Jane Doe") || janeLine!.includes("Email"), "上下文带上姓名 / 标签");
});

test("extractContactHighlights：先抄邮箱，不被一堆号码挤掉；混淆写法归一", () => {
	const content = [
		"传真 111 222 3334",
		"电话 222 333 4445",
		"电话 333 444 5556",
		"电话 444 555 6667",
		"电话 555 666 7778",
		"电话 666 777 8889",
		"电话 777 888 9990",
		"电话 888 999 0001",
		"电话 999 000 1112",
		"采购：sales [at] acme-gloves [dot] com",
	].join("\n");
	const highlights = extractContactHighlights(content);
	assertEqual(highlights.emails, ["sales@acme-gloves.com"], "邮箱归一并能抽到");
	assert(
		highlights.lines.some((line) => line.includes("sales@acme-gloves.com")),
		"上下文行包含归一后的邮箱",
	);
	assert(highlights.phones.length <= 8, "电话条数有上限");
	// 邮箱不能出现在电话里（避免 +1 555… 把邮箱拆碎）
	assert(
		!highlights.phones.some((phone) => phone.includes("@")),
		"电话里不能带 @",
	);
});

test("parseSearchResults：summary 很长时也要保留联系方式行", () => {
	const longSummary = "很长的摘要".repeat(200);
	const parsed = parseSearchResults({
		type: "text",
		results: [
			{
				url: "https://acme-gloves.com/contact",
				title: "Contact",
				summary: longSummary,
				content:
					'<div>Sales team: <a href="mailto:sales@acme-gloves.com">mail us</a></div>',
			},
		],
	});
	assertEqual(parsed.hits.length, 1, "解析出一条来源");
	assert(
		parsed.hits[0]!.snippet.includes("sales@acme-gloves.com"),
		"长 summary 不能把联系方式行截掉",
	);
});

test("parseSearchResults：只有 mailto（页面上没写明文邮箱）也要带上邮箱", () => {
	const parsed = parseSearchResults({
		type: "text",
		results: [
			{
				url: "https://acme-gloves.com/contact",
				title: "Contact",
				summary: "Contact our sales team via the email button.",
				content:
					'<a class="btn" href="mailto:sales@acme-gloves.com?subject=Inquiry">Email us</a>',
			},
		],
	});
	assert(
		parsed.hits[0]!.snippet.includes("sales@acme-gloves.com"),
		`mailto 邮箱要进摘要：${parsed.hits[0]!.snippet}`,
	);
});

test("parseSearchResults：读 results，summary 优先 + 正文里的联系方式行，丢非法/重复 URL", () => {
	const parsed = parseSearchResults({
		type: "text",
		results: [
			{
				url: "https://acme-gloves.com/contact",
				title: "Contact us",
				snippet: "短摘要",
				summary: "Acme Gloves 联系页，销售邮箱在下方。",
				content: "About us\nSales: sales@acme-gloves.com\nTel: +1 555 010 0199",
			},
			{ url: "javascript:alert(1)", title: "bad", summary: "x" },
			{
				url: "https://acme-gloves.com/contact",
				title: "重复",
				summary: "dup",
			},
			{
				url: "https://www.linkedin.com/in/janedoe",
				title: "Jane Doe",
				summary: "Purchasing Manager at Acme Gloves",
			},
		],
	});
	assertEqual(parsed.hits.length, 2, "非法 URL 与重复 URL 都丢掉");
	const first = parsed.hits[0]!;
	assert(first.snippet.includes("Acme Gloves 联系页"), "优先用 summary");
	assert(first.snippet.includes("sales@acme-gloves.com"), "带上正文里的邮箱行");
	assert(parsed.warnings.length >= 1, "非法 URL 要有 warning");
	const missing = parseSearchResults({ foo: 1 });
	assertEqual(missing.hits.length, 0, "缺 results 返回空");
	assert(missing.warnings[0]!.includes("results"), "提示缺 results");
});

test("searchErrorMessage / isRetryableSearchStatus：按官方错误表处理", () => {
	assert(
		searchErrorMessage(401, '{"error":{"message":"bad key"}}').includes("bad key"),
		"取官方 error.message",
	);
	assert(
		searchErrorMessage(402, "").includes("余额"),
		"402 提示余额不足",
	);
	assert(
		searchErrorMessage(429, "").includes("QPS"),
		"429 提示 QPS",
	);
	assertEqual(isRetryableSearchStatus(408), true, "408 可重试");
	assertEqual(isRetryableSearchStatus(429), true, "429 可重试");
	assertEqual(isRetryableSearchStatus(504), true, "5xx 可重试");
	assertEqual(isRetryableSearchStatus(400), false, "400 不重试");
	assertEqual(isRetryableSearchStatus(402), false, "402 不重试");
});

test("websiteDomain / findWebsiteInFrontmatter", () => {
	assertEqual(
		websiteDomain("https://www.Acme-Gloves.com/about"),
		"acme-gloves.com",
		"去协议与 www",
	);
	assertEqual(websiteDomain("不是网址"), "", "不是网址返回空串");
	assertEqual(
		findWebsiteInFrontmatter({ 地区: "美国", Website: "acme-gloves.com" }),
		"https://acme-gloves.com",
		"从 frontmatter 找官网并补协议",
	);
});

test("normalizeSearchUrl / mergeSearchHits：去重并截断", () => {
	assertEqual(normalizeSearchUrl("ftp://x.com"), null, "只接受 http(s)");
	assertEqual(
		normalizeSearchUrl("acme-gloves.com"),
		null,
		"没有协议不算合法 URL",
	);
	assertEqual(normalizeSearchUrl("//acme-gloves.com/a"), "https://acme-gloves.com/a", "补 https");
	const merged = mergeSearchHits(
		[
			{ title: "A", url: "https://acme.com/a", snippet: "  hello   world  " },
			{ title: "A2", url: "https://acme.com/a", snippet: "dup" },
			{ title: "", url: "https://acme.com/b", snippet: "" },
		],
		5,
	);
	assertEqual(merged.length, 2, "重复 URL 只留第一条");
	assertEqual(merged[0]!.snippet, "hello world", "摘要空白折叠");
	assertEqual(merged[1]!.title, "https://acme.com/b", "没有标题时用 URL 当标题");
});

test("formatSearchMaterial：超长截断并标记", () => {
	const hits = [
		{ title: "A", url: "https://acme.com/a", snippet: "x".repeat(400) },
		{ title: "B", url: "https://acme.com/b", snippet: "y".repeat(400) },
	];
	const full = formatSearchMaterial(hits, 10000);
	assertEqual(full.included, 2, "足够长时应全部包含");
	assertEqual(full.truncated, false, "没超长不标记截断");
	assert(full.text.includes("[1] A — https://acme.com/a"), "渲染标题与链接");
	const cut = formatSearchMaterial(hits, 120);
	assertEqual(cut.included, 0, "第一条就超长时一条都不放");
	assertEqual(cut.truncated, true, "标记截断");
});

test("parseSearchResults：保留页面正文摘录（姓名/岗位不在邮箱旁边时也不丢）", () => {
	const parsed = parseSearchResults({
		type: "text",
		results: [
			{
				url: "https://acme-gloves.com/team",
				title: "Team",
				summary: "Acme Gloves 团队页。",
				content:
					"<h1>Our Team</h1><div>采购部负责人：张伟，负责北美与欧洲区劳保手套采购，兼管物流。</div>" +
					"<div>联系邮箱：<a href=\"mailto:zhang@acme-gloves.com\">zhang@acme-gloves.com</a></div>",
			},
		],
	});
	assertEqual(parsed.hits.length, 1, "解析出一条来源");
	const snippet = parsed.hits[0]!.snippet;
	assert(snippet.includes("采购部负责人：张伟"), `正文摘录要带出姓名与岗位：${snippet}`);
	assert(snippet.includes("zhang@acme-gloves.com"), "邮箱仍在");
});

test("parseSearchResults：一条来源里的多个邮箱都保留，summary 超长也不截掉联系方式", () => {
	const emails = [
		"info@acme-gloves.com",
		"sales@acme-gloves.com",
		"purchasing@acme-gloves.com",
		"buyer@acme-gloves.com",
		"hr@acme-gloves.com",
	];
	const parsed = parseSearchResults({
		type: "text",
		results: [
			{
				url: "https://acme-gloves.com/contact",
				title: "Contact",
				summary: "很长的摘要".repeat(300),
				content: emails.map((email) => `联系：${email}`).join("\n"),
			},
		],
	});
	const snippet = parsed.hits[0]!.snippet;
	for (const email of emails) {
		assert(snippet.includes(email), `邮箱不能丢：${email}`);
	}
});

suite("contact-search");

function contactsOf(note = NOTE) {
	return parseContacts(note).contacts;
}

test("validateContactSearchResult：材料只是参考，不在材料里的合法联系方式也保留并提示", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					note: "",
					emails: ["jane.doe@acme-gloves.com", "fake@evil.com"],
					phones: [
						{ value: "+1 555 0199", channel: "WhatsApp" },
						{ value: "+1 999 8888", channel: null },
					],
					links: [
						"https://www.linkedin.com/in/janedoe",
						"https://evil.com/fake",
					],
					sources: ["https://www.linkedin.com/in/janedoe"],
					evidence: "采购经理 Jane Doe",
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `应该通过校验：${result.errors.join("；")}`);
	assertEqual(result.contacts.length, 1, "保留一条候选");
	const candidate = result.contacts[0]!;
	assertEqual(
		candidate.emails,
		["jane.doe@acme-gloves.com", "fake@evil.com"],
		"不在材料里的合法邮箱也要保留",
	);
	assertEqual(candidate.phones.length, 2, "不在材料里的合法电话也要保留");
	assertEqual(candidate.phones[0]!.channel, "WhatsApp", "保留渠道标签");
	assertEqual(
		candidate.links,
		["https://www.linkedin.com/in/janedoe"],
		"只保留社媒 / 即时通讯资料链接，网站链接（evil.com）丢弃",
	);
	assert(
		!result.warnings.some((w) => w.includes("fake@evil.com") || w.includes("材料里")),
		"模型补全的邮箱 / 链接不弹「材料里没有」提示",
	);
});

test("validateContactSearchResult：备注里的裸网址和网站链接会被清掉", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					note: "负责北美采购，官网：www.acme-gloves.com，主页 acme-gloves.com/contact",
					emails: ["jane@acme-gloves.com"],
					phones: [],
					links: ["https://acme-gloves.com/contact"],
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	const candidate = result.contacts[0]!;
	assertEqual(candidate.links, [], "网站链接不能留下");
	assert(
		!candidate.note.includes("acme-gloves.com") && !candidate.note.includes("www."),
		`备注里不能残留网址：${candidate.note}`,
	);
	assert(candidate.note.includes("负责北美采购"), "正常备注保留");
});

test("validateContactSearchResult：重要备注完整保留且按原顺序排在最前", () => {
	const contacts = contactsOf();
	const important = "采购决策人；负责北美采购与劳保手套品类；兼任可持续发展负责人";
	const extra = "；".repeat(1) + "其余补充".repeat(80);
	const note = `${important}${extra}`;
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					note,
					emails: ["jane@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	const candidate = result.contacts[0]!;
	assert(candidate.note.length > 300, "备注不再按 300 字截断");
	assert(candidate.note.startsWith(important), "重要信息保留在最前面");
});

test("validateContactSearchResult：备注只留补充信息，去掉无姓名/无岗位和重复的姓名岗位", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					note:
						"姓名：Jane Doe；岗位：采购经理；无姓名；没有岗位；岗位未知；负责北美采购；无岗位；英语沟通；公司简介；地址；采购经理",
					emails: ["jane@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	assertEqual(
		result.contacts[0]!.note,
		"负责北美采购；英语沟通",
		"备注只剩对发邮件有帮助的补充信息且顺序不变",
	);

	const unnamed = validateContactSearchResult(
		{
			contacts: [
				{
					name: "",
					role: "",
					note: "没有名称，没有岗位，负责北美采购",
					emails: ["buyer@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(unnamed.ok, `校验应通过：${unnamed.errors.join("；")}`);
	assertEqual(unnamed.contacts[0]!.note, "负责北美采购", "无姓名无岗位的空话被清掉");
});

test("validateContactSearchResult：姓名保留字归一、候选去重、非空列表全非法报错", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "",
					emails: ["info@acme-gloves.com"],
					phones: [],
					links: [],
				},
				{
					name: "公共邮箱",
					emails: ["info@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, "有合法候选时 ok");
	assertEqual(result.contacts.length, 1, "同邮箱的重复候选只留第一条");
	assertEqual(result.contacts[0]!.name, "无姓名", "空名字写成「无姓名」");

	const allBad = validateContactSearchResult(
		{ contacts: [{ name: "X", emails: ["not-an-email"], phones: [], links: [] }] },
		{ contacts, material: MATERIAL },
	);
	assertEqual(allBad.ok, false, "全部候选都没通过校验时 ok=false");
	assert(allBad.errors.length > 0, "给出错误让调用方触发修复");

	const shape = validateContactSearchResult("nope", { contacts, material: MATERIAL });
	assertEqual(shape.ok, false, "不是对象直接失败");
	const missing = validateContactSearchResult({}, { contacts, material: MATERIAL });
	assert(missing.errors[0]!.includes("缺少联系人数据"), "缺少联系人数据要说明（不暴露字段名）");
});

test("validateContactSearchResult：update 的 contact_id 必须存在，已离职的不更新", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [],
			updates: [
				{ contact_id: "C1", emails: ["jane.doe@acme-gloves.com"] },
				{ contact_id: "C99", emails: ["jane.doe@acme-gloves.com"] },
				{ contact_id: "C3", emails: ["info@acme-gloves.com"] },
			],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, "有合法更新时 ok");
	assertEqual(result.updates.length, 1, "只有 C1 的更新有效");
	assertEqual(result.updates[0]!.contactId, "C1", "保留 C1");
	assert(
		result.warnings.some((w) => w.includes("不在当前笔记")),
		"未知联系人要提示（不暴露内部 id）",
	);
	assert(!result.warnings.some((w) => w.includes("C99")), "提示里不暴露内部联系人 id");
	assert(result.warnings.some((w) => w.includes("离职")), "已离职要告警");
	assert(
		result.warnings.every((w) => !/contacts\[|updates\[|\.emails|\.phones|\.links/.test(w)),
		`提示里不暴露字段路径：${result.warnings.join("；")}`,
	);
});

test("mergeContactCandidate：只增补，保留状态标签与人工备注", () => {
	const contacts = contactsOf();
	const jane = contacts[0]!;
	const merged = mergeContactCandidate(jane, {
		name: "Other Name",
		role: "采购总监",
		note: "主要联系人",
		emails: ["jane.doe@acme-gloves.com", "old@acme-gloves.com"],
		phones: [{ value: "+1 555 0199", channel: "WhatsApp" }],
		links: ["https://www.linkedin.com/in/janedoe"],
	});
	assert(merged, "有新信息就产出提案");
	assertEqual(merged!.draft.name, "Jane Doe", "真人姓名不被覆盖");
	assertEqual(merged!.draft.role, "采购总监", "岗位按候选更新");
	assertEqual(merged!.draft.note, "主要联系人", "已有备注不被覆盖");
	assert(merged!.changes.includes("岗位：采购经理 → 采购总监"), "记下岗位差异");
	assert(merged!.changes.includes("+ 邮箱 jane.doe@acme-gloves.com"), "记下新增邮箱");
	assert(merged!.changes.includes("+ 电话 +15550199"), "记下新增电话");
	const oldEmail = merged!.draft.emails.find((row) => row.value === "old@acme-gloves.com");
	assert(oldEmail, "已标失效的旧邮箱仍在草稿里（不删除）");
	assert(oldEmail!.mark.includes("联系状态/失效"), "旧邮箱的失效标签必须保留");
	assertEqual(
		merged!.draft.emails.length,
		3,
		"旧邮箱不会因为候选里又出现而重复添加",
	);
	const wa = merged!.draft.phones.find((row) => row.value === "+15550199");
	assertEqual(wa!.tags, ["#Contact/WA"], "WhatsApp 渠道写成标签");
	assertEqual(
		merged!.draft.links[0]!.tags,
		[],
		"LinkedIn 链接不加 #Contact 标签（是否已连接只能人工确认）",
	);
});

test("mergeContactCandidate：无变化返回 null，保留字姓名可被真人姓名补全", () => {
	const contacts = contactsOf();
	const jane = contacts[0]!;
	const noChange = mergeContactCandidate(jane, {
		name: "Jane Doe",
		role: "采购经理",
		note: "",
		emails: ["jane@acme-gloves.com"],
		phones: [{ value: "+1 555 0100", channel: null }],
		links: [],
	});
	assertEqual(noChange, null, "没有新信息就不产出提案");

	const generic = contacts[1]!;
	const filled = mergeContactCandidate(generic, {
		name: "Bob Public",
		role: "Sales",
		note: "",
		emails: [],
		phones: [],
		links: [],
	});
	assert(filled, "保留字姓名补成真人姓名应算变化");
	assertEqual(filled!.draft.name, "Bob Public", "姓名被补全");
	assert(
		filled!.changes.includes("姓名：官网公共 → Bob Public"),
		"记下姓名差异",
	);
});

test("buildContactSearchProposals：同邮箱的新候选转成更新提案，新增默认勾选/更新默认不选", () => {
	const contacts = contactsOf();
	const validation = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					emails: ["jane@acme-gloves.com"],
					phones: [{ value: "+1 555 0199", channel: "WhatsApp" }],
					links: [],
				},
				{
					name: "Bob Public",
					role: "Sales",
					emails: ["info@acme-gloves.com"],
					phones: [],
					links: [],
				},
				{
					name: "Brand New",
					role: "Buyer",
					emails: ["new@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{
			contacts,
			material: `${MATERIAL}\nnew@acme-gloves.com Bob Public Sales`,
		},
	);
	assert(validation.ok, `校验通过：${validation.errors.join("；")}`);
	const proposals = buildContactSearchProposals(validation, contacts);
	const news = proposals.filter((item) => item.kind === "new");
	const updates = proposals.filter((item) => item.kind === "update");
	assertEqual(news.length, 1, "只有 Brand New 是新增");
	assertEqual(news[0]!.draft.name, "Brand New", "新增候选姓名");
	assertEqual(updates.length, 2, "Jane 与官网公共都转成更新提案");
	const janeUpdate = updates.find((item) => item.contactId === "C1")!;
	assert(janeUpdate.changes.includes("+ 电话 +15550199"), "Jane 多了新电话");
	const genericUpdate = updates.find((item) => item.contactId === "C2")!;
	assert(
		genericUpdate.changes.includes("姓名：官网公共 → Bob Public"),
		"官网公共补成真人姓名",
	);
	const selection = defaultSelection(proposals);
	assertEqual(
		selection.filter(Boolean).length,
		1,
		"默认只勾选新增项",
	);
	proposals.forEach((proposal, index) => {
		assertEqual(
			selection[index],
			proposal.kind === "new",
			"新增默认勾选、更新默认不勾选",
		);
	});
});

test("candidateToDraft + appendContactToContent + parseContacts 往返", () => {
	const draft = candidateToDraft({
		name: "",
		role: "Buyer",
		note: "展会名片",
		emails: ["buyer@acme-gloves.com"],
		phones: [{ value: "+1 555 0177", channel: "WhatsApp" }],
		links: ["https://www.linkedin.com/in/buyer"],
		sources: ["https://acme-gloves.com/contact"],
		evidence: "x",
	});
	assertEqual(draft.name, "无姓名", "空姓名归一成无姓名");
	const appended = appendContactToContent(NOTE, draft);
	assert(appended.ok, `追加成功：${appended.error ?? ""}`);
	const parsed = parseContacts(appended.content).contacts;
	const added = parsed.find((contact) => contact.emails.includes("buyer@acme-gloves.com"))!;
	assert(added, "追加的联系人能被解析回来");
	assertEqual(added.name, "无姓名", "姓名解析一致");
	assertEqual(added.role, "Buyer", "岗位解析一致");
	assert(added.notes.includes("展会名片"), "备注保留");
	assertEqual(added.phones, ["+15550177"], "电话解析一致");
	assertEqual(added.channels[0]!.tag, "#Contact/WA", "WhatsApp 渠道标签");
	assertEqual(added.links[0]!, "https://www.linkedin.com/in/buyer", "链接原样保留");
	assertEqual(
		added.channels.some((channel) => channel.tag === "#Contact/LinkedIn"),
		false,
		"LinkedIn 链接不加 #Contact 标签",
	);
	assertEqual(added.statuses.length, 0, "新联系人没有状态标签");
});


test("mergeContactCandidate：网站链接不会从候选或旧备注里被写进 links", () => {
	const jane = contactsOf()[0]!;
	const withSiteNote = {
		...jane,
		notes: ["主要联系人", "官网：https://www.acme-gloves.com/about"],
	};
	const merged = mergeContactCandidate(withSiteNote, {
		name: "Jane Doe",
		role: "采购经理",
		note: "",
		emails: [],
		phones: [],
		links: [
			"https://www.acme-gloves.com/contact",
			"https://www.linkedin.com/in/janedoe",
		],
	});
	assert(merged, "有新信息（领英资料页 / 清理备注网站）时产出提案");
	const links = merged!.draft.links.map((row) => row.value);
	assert(
		!links.some((url) => url.includes("acme-gloves.com")),
		`网站链接不能进 links：${links.join(", ")}`,
	);
	assert(
		links.includes("https://www.linkedin.com/in/janedoe"),
		"领英资料页可以写入 links",
	);
	const linkedin = merged!.draft.links.find((row) => row.value.includes("linkedin.com"));
	assertEqual(linkedin!.tags, [], "领英链接不带 #Contact 标签");
});

test("candidateToDraft：即使候选里夹着网站链接也不渲染进联系人", () => {
	const draft = candidateToDraft({
		name: "Jane Doe",
		role: "Buyer",
		note: "",
		emails: ["jane@acme-gloves.com"],
		phones: [],
		links: ["https://acme-gloves.com/contact", "https://t.me/janedoe"],
		sources: [],
		evidence: "",
	});
	assertEqual(
		draft.links.map((row) => row.value),
		["https://t.me/janedoe"],
		"只保留社媒 / 即时通讯资料链接",
	);
	assertEqual(draft.links[0]!.tags, ["#Contact/Telegram"], "Telegram 链接自动识别平台");
});

test("replaceContactInContent：勾选更新后只多出新信息，旧标签仍在", () => {
	const contacts = contactsOf();
	const jane = contacts[0]!;
	const merged = mergeContactCandidate(jane, {
		name: "",
		role: "采购经理",
		note: "",
		emails: ["jane.doe@acme-gloves.com"],
		phones: [],
		links: [],
	})!;
	const result = replaceContactInContent(
		NOTE,
		{ line: jane.line, raw: jane.raw },
		merged.draft,
	);
	assert(result.ok, `替换成功：${result.error ?? ""}`);
	const after = parseContacts(result.content).contacts[0]!;
	assert(after.emails.includes("jane@acme-gloves.com"), "原邮箱还在");
	assert(after.emails.includes("old@acme-gloves.com"), "失效邮箱还在");
	assert(after.emails.includes("jane.doe@acme-gloves.com"), "新邮箱已写入");
	const oldStatus = after.statuses.find(
		(mark) => mark.kind === "email" && mark.value === "old@acme-gloves.com",
	);
	assert(oldStatus, "失效状态标签保留");
	assert(after.phones.includes("+1 555 0100"), "原电话还在");
	assert(after.notes.includes("主要联系人"), "人工备注还在");
	assert(!result.content.includes("jane.doe@acme-gloves.com #联系状态"), "新邮箱不带状态标签");
	assertEqual(
		result.content.includes("AI开发信息"),
		NOTE.includes("AI开发信息"),
		"frontmatter 没被改动",
	);
});

test("relocateContact / findExistingOwner：按 line+raw、邮箱、姓名重新定位", () => {
	const contacts = contactsOf();
	const jane = contacts[0]!;
	const proposal = buildContactSearchProposals(
		validateContactSearchResult(
			{
				contacts: [],
				updates: [
					{
						contact_id: "C1",
						emails: ["jane.doe@acme-gloves.com"],
					},
				],
			},
			{ contacts, material: MATERIAL },
		),
		contacts,
	)[0]!;
	const exact = relocateContact(contacts, proposal);
	assertEqual(exact?.id, "C1", "line+raw 能定位");
	// 文件被改过：line 变了、前面插了一个联系人
	const moved = parseContacts(
		`## Contact\n- Inserted()\n\t- inserted@acme-gloves.com\n${NOTE.split("## Contact\n")[1]}`,
	).contacts;
	const relocated = relocateContact(moved, proposal);
	assertEqual(relocated?.name, "Jane Doe", "line 变了按草稿邮箱还能定位");
	const missing = relocateContact(
		parseContacts("## Contact\n- Other()\n\t- other@x.com\n").contacts,
		{ ...proposal, contactLine: 99, contactRaw: "gone" },
	);
	assertEqual(missing, null, "找不到就返回 null 让调用方跳过");

	const owner = findExistingOwner(contacts, {
		name: "Jane Doe",
		emails: ["jane@acme-gloves.com"],
		phones: [],
	});
	assertEqual(owner?.id, "C1", "同邮箱命中已有联系人");
	const byName = findExistingOwner(contacts, {
		name: "Jane Doe",
		emails: ["brand-new@acme-gloves.com"],
		phones: [],
	});
	assertEqual(byName?.id, "C1", "同名命中已有联系人");
	const none = findExistingOwner(contacts, {
		name: "Brand New",
		emails: ["brand-new@acme-gloves.com"],
		phones: [],
	});
	assertEqual(none, null, "没有命中就是新联系人");
});

test("validateContactSearchResult：粘贴内容里是混淆写法时，AI 归一的邮箱也算真实", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "New Buyer",
					role: "Buyer",
					emails: ["buyer@acme-gloves.com"],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{
			contacts,
			material: "联系页写着：采购 buyer [at] acme-gloves [dot] com",
		},
	);
	assert(
		result.ok && result.contacts.length === 1,
		`混淆写法归一后应通过校验：${result.warnings.join("；")}`,
	);
});

test("stripLooseContacts：把写在备注里的邮箱 / 电话 / 链接拆出来并清掉残留标签", () => {
	const stray = stripLooseContacts(
		"主要联系人 · Email: jane.doe@acme-gloves.com Tel: +1 555 010 0199 https://www.linkedin.com/in/janedoe",
	);
	assertEqual(stray.emails, ["jane.doe@acme-gloves.com"], "邮箱拆出来");
	assertEqual(stray.phones, ["+1 555 010 0199"], "电话拆出来");
	assert(
		stray.urls.some((url) => url.includes("linkedin.com/in/janedoe")),
		"链接拆出来",
	);
	assertEqual(stray.text, "主要联系人", "剩下的才是备注");
	assertEqual(stripLooseContacts("邮箱：").text, "", "只剩标签词时清空");
	assertEqual(
		stripLooseContacts("采购 buyer [at] acme-gloves [dot] com").emails[0],
		"buyer@acme-gloves.com",
		"混淆写法也能拆出来",
	);
});

test("validateContactSearchResult：邮箱写进 note / name 时挖回来，不当备注写进首行", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe <jane.doe@acme-gloves.com>",
					role: "采购总监",
					note: "负责北美采购 Email: buyer@acme-gloves.com Tel: +1 555 0199",
					emails: [],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	const candidate = result.contacts[0]!;
	assertEqual(candidate.name, "Jane Doe", "姓名里的邮箱要拆掉");
	assert(
		candidate.emails.includes("jane.doe@acme-gloves.com"),
		"emails 数组为空时要从 name 里溶邮箱",
	);
	assert(
		candidate.emails.includes("buyer@acme-gloves.com"),
		"备注里的合法邮箱拆回 emails 后保留（即使材料里没有）",
	);
	assert(
		!candidate.note.includes("jane@") && !candidate.note.includes("@"),
		`备注里不能再带邮箱：${candidate.note}`,
	);
	assert(!candidate.note.includes("555 0199"), "备注里不能再带电话");
	assert(
		candidate.note.includes("负责北美采购"),
		"备注里真正的说明要保留",
	);
	const draft = candidateToDraft(candidate);
	assert(
		draft.emails.some((row) => row.value === "jane.doe@acme-gloves.com"),
		"草稿有独立邮箱行",
	);
	const appended = appendContactToContent(NOTE, draft);
	assert(appended.ok, `追加成功：${appended.error ?? ""}`);
	const written = parseContacts(appended.content).contacts.find((item) =>
		item.emails.includes("jane.doe@acme-gloves.com"),
	)!;
	assert(written, "写入后能解析出邮箱");
	assertEqual(
		written.emails,
		["jane.doe@acme-gloves.com", "buyer@acme-gloves.com"],
		"邮箱都是独立行（含备注里拆出来的）",
	);
	assert(!written.raw.includes("@"), "首行备注里不能出现邮箱");
});

test("validateContactSearchResult：update 的备注里带了邮箱也能挤回 emails，且名字 / 邮箱为对象写法时容错", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "New Buyer",
					role: "Buyer",
					emails: [{ email: "info@acme-gloves.com" }],
					phones: [],
					links: [{ url: "https://www.linkedin.com/in/janedoe" }],
				},
			],
			updates: [
				{
					contact_id: "C1",
					note: "采购 jane.doe@acme-gloves.com",
				},
			],
		},
		{ contacts, material: MATERIAL },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	assertEqual(
		result.contacts[0]!.emails,
		["info@acme-gloves.com"],
		"对象写法的邮箱也能读出来",
	);
	assertEqual(
		result.contacts[0]!.links,
		["https://www.linkedin.com/in/janedoe"],
		"对象写法的链接也能读出来",
	);
	const update = result.updates[0]!;
	assertEqual(update.emails, ["jane.doe@acme-gloves.com"], "更新备注里的邮箱挤回 emails");
	assertEqual(update.note, "采购", "备注清掉邮箱");
	const proposals = buildContactSearchProposals(result, contacts);
	const janeUpdate = proposals.find(
		(item) => item.kind === "update" && item.contactId === "C1",
	)!;
	assert(janeUpdate, "C1 应该有更新提案");
	assert(
		janeUpdate.changes.includes("+ 邮箱 jane.doe@acme-gloves.com"),
		"更新提案里能看到新增邮箱",
	);
});

test("validateContactSearchResult：数组项带标签 / mailto / 尖括号，或整个字段给成字符串时也能抽回邮箱", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理 邮箱 jane.doe@acme-gloves.com",
					note: "主要联系人",
					emails: [
						"邮箱：jane@acme-gloves.com",
						"mailto:jane.doe@acme-gloves.com",
						"<info@acme-gloves.com>",
					],
					phones: "tel: +1 555 0100",
					links: "LinkedIn: https://www.linkedin.com/in/janedoe",
				},
			],
			updates: [],
		},
		{
			contacts,
			material: `${MATERIAL}\n邮箱：jane@acme-gloves.com`,
		},
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	const candidate = result.contacts[0]!;
	assertEqual(
		candidate.emails,
		[
			"jane@acme-gloves.com",
			"jane.doe@acme-gloves.com",
			"info@acme-gloves.com",
		],
		"带标签 / mailto / 尖括号的邮箱都要能抽回",
	);
	assertEqual(candidate.phones.length, 1, "字符串形式的 phones 也能读");
	assertEqual(candidate.phones[0]!.value, "+15550100", "tel: 前缀被剥掉并统一成国际格式");
	assertEqual(
		candidate.links,
		["https://www.linkedin.com/in/janedoe"],
		"带标签的链接也能读",
	);
	assert(
		!candidate.role || !candidate.role.includes("@"),
		`岗位里不能再带邮箱：${candidate.role}`,
	);
});

test("validateContactSearchResult：备注里邮箱带空格（sales @ host . com）也能抽回", () => {
	const contacts = contactsOf();
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Spaced Email",
					role: "",
					note: "采购 buyer @ acme-gloves . com",
					emails: [],
					phones: [],
					links: [],
				},
			],
			updates: [],
		},
		{ contacts, material: `${MATERIAL}\n采购 buyer @ acme-gloves . com` },
	);
	assert(result.ok, `校验应通过：${result.errors.join("；")}`);
	assertEqual(
		result.contacts[0]!.emails,
		["buyer@acme-gloves.com"],
		"空格混淆的邮箱也要能抽回",
	);
	assertEqual(result.contacts[0]!.note, "采购", "备注里只剩说明");
});

test("mergeContactCandidate：已有备注里混着邮箱时拆回 emails，写入后首行不再带邮箱", () => {
	const note = `## Contact\n- Jane Doe(采购经理) 主要联系人 jane [at] acme-gloves [dot] com\n\t- jane@acme-gloves.com\n`;
	const jane = parseContacts(note).contacts[0]!;
	const merged = mergeContactCandidate(jane, {
		name: null,
		role: null,
		note: "",
		emails: [],
		phones: [{ value: "+1 555 0199", channel: "WhatsApp" }],
		links: [],
	})!;
	assert(
		merged.changes.some(
			(line) => line.includes("备注：移除") && line.includes("jane@acme-gloves.com"),
		),
		`差异里要能看到备注被清理：${JSON.stringify(merged.changes)}`,
	);
	assertEqual(merged.draft.note, "主要联系人", "备注只剩说明");
	assertEqual(
		merged.draft.emails.map((row) => row.value),
		["jane@acme-gloves.com"],
		"邮箱不重复，但留在 emails 里",
	);
	const result = replaceContactInContent(
		note,
		{ line: jane.line, raw: jane.raw },
		merged.draft,
	);
	assert(result.ok, `替换成功：${result.error ?? ""}`);
	const after = parseContacts(result.content).contacts[0]!;
	assert(!after.raw.includes("@"), `首行不应再带邮箱：${after.raw}`);
	assert(after.emails.includes("jane@acme-gloves.com"), "邮箱仍是独立一行");
	assert(after.phones.includes("+15550199"), "新电话已写入");
});

test("validateContactSearchResult：不再为简洁丢邮箱 / 电话 / 链接，重复候选合并同一个人", () => {
	const contacts = contactsOf();
	const emails = [
		"info@acme-gloves.com",
		"sales@acme-gloves.com",
		"purchasing@acme-gloves.com",
		"buyer@acme-gloves.com",
		"hr@acme-gloves.com",
	];
	const material = `${emails.join(" ")} +1 555 0101 +1 555 0102 +1 555 0103 +1 555 0104 https://www.linkedin.com/in/janedoe https://acme-gloves.com/contact`;
	const result = validateContactSearchResult(
		{
			contacts: [
				{
					name: "Jane Doe",
					role: "采购经理",
					emails: emails.slice(0, 4),
					phones: [
						{ value: "+1 555 0101", channel: "" },
						{ value: "+1 555 0102", channel: "WhatsApp" },
						{ value: "+1 555 0103", channel: "" },
						{ value: "+1 555 0104", channel: "" },
					],
					links: ["https://www.linkedin.com/in/janedoe"],
					sources: [],
					evidence: "",
				},
				{
					// 同一个人被 AI 拆成第二条：只带新邮箱 / 链接，不能整条丢掉
					name: "jane doe",
					role: "",
					emails: ["hr@acme-gloves.com"],
					phones: [],
					links: ["https://acme-gloves.com/contact"],
					sources: [],
					evidence: "",
				},
			],
			updates: [],
		},
		{ contacts, material },
	);
	assert(result.ok, `校验通过：${result.errors.join("；")}`);
	assertEqual(result.contacts.length, 1, "同一个人合并成一条");
	const candidate = result.contacts[0]!;
	for (const email of emails) {
		assert(candidate.emails.includes(email), `邮箱不能丢：${email}`);
	}
	assertEqual(candidate.phones.length, 4, "4 个电话都保留");
	assert(
		!candidate.links.includes("https://acme-gloves.com/contact"),
		"公司网站联系页不是联系方式，不能进 links",
	);
	assert(
		!result.warnings.some((warning) => warning.includes("acme-gloves.com/contact")),
		"网站链接静默丢弃，不刷提示",
	);
	assert(
		result.warnings.some((warning) => warning.includes("已合并")),
		"合并重复候选要有提示",
	);

	// 同一家公司共用电话 / 邮箱的两位不同真人姓名：各自保留，不合并
	const twoPeople = validateContactSearchResult(
		{
			contacts: [
				{ name: "Jane Doe", role: "", emails: ["info@acme-gloves.com"], phones: [], links: [] },
				{ name: "Bob Smith", role: "", emails: ["info@acme-gloves.com"], phones: [], links: [] },
			],
			updates: [],
		},
		{ contacts, material },
	);
	assert(twoPeople.ok, "两位不同联系人都应通过");
	assertEqual(twoPeople.contacts.length, 2, "不同姓名的人不合并");
});

test("小工具：normalizePhone / phoneTagsForChannel / linkKey", () => {
	assertEqual(normalizePhone("+1 (555) 010-0199"), "+15550100199", "统一成带国际区号的数字");
	assertEqual(normalizePhone("555 010 0199", "美国"), "+15550100199", "本地号码按地区补国际区号");
	assertEqual(normalizePhone("0555 010 0199", "英国"), "+445550100199", "去掉本地开头 0 再补区号");
	assertEqual(normalizePhone("00 86 138 0013 8000"), "+8613800138000", "00 国际前缀转成 +");
	assertEqual(normalizePhone("abc"), null, "非号码返回 null");
	assertEqual(normalizePhone("123"), null, "位数不够返回 null");
	assertEqual(phoneTagsForChannel("WhatsApp"), ["#Contact/WA"], "WhatsApp → WA 标签");
	assertEqual(phoneTagsForChannel("WeChat"), ["#Contact/WeChat"], "WeChat → WeChat 标签");
	assertEqual(phoneTagsForChannel("微信"), ["#Contact/WeChat"], "中文微信 → WeChat 标签");
	assertEqual(phoneTagsForChannel("LinkedIn"), [], "电话不能挂 LinkedIn");
	assertEqual(phoneTagsForChannel(null), [], "没有渠道就是空数组");
	assert(isContactPlatformLink("https://www.linkedin.com/in/janedoe"), "领英资料页可保留");
	assert(isContactPlatformLink("https://wa.me/15550100"), "WhatsApp 链接可保留");
	assert(!isContactPlatformLink("https://acme-gloves.com/contact"), "公司联系页网站丢弃");
	assert(!isContactPlatformLink("https://news.example.com/about"), "新闻 / 目录页丢弃");
	assertEqual(
		linkKey("https://www.LinkedIn.com/in/janedoe/?utm_source=x"),
		"linkedin.com/in/janedoe",
		"链接比较键去掉协议 / www / 查询串",
	);
	assertEqual(
		renderContactBlock(contactDraftFromContact(contactsOf()[0]!))[0],
		"- Jane Doe(采购经理) 主要联系人",
		"原有联系人渲染不被破坏",
	);
});

const SEARCH_CUSTOMER = {
	name: "Acme Gloves",
	path: "3. Project/客户/Acme Gloves.md",
	frontmatterText: "地区: US",
	contactSection: "",
	bodyExcerpt: "",
	bodyTruncated: false,
};

function searchPrompt(guide: string): string {
	return buildContactSearchUserPrompt({
		knowledge: null,
		customer: SEARCH_CUSTOMER,
		contacts: [],
		userText: "",
		searchMaterial: "",
		guide,
	});
}

suite("联网查找：人物筛选与排序指导");

test("空指导回退内置默认，不产生告警", () => {
	const resolved = resolveContactSearchGuide("");
	assertEqual(resolved.text, DEFAULT_CONTACT_SEARCH_GUIDE, "空字符串回退默认");
	assertEqual(resolved.warnings, [], "没有告警");
	assertEqual(
		resolveContactSearchGuide(null).text,
		DEFAULT_CONTACT_SEARCH_GUIDE,
		"null 也回退默认",
	);
	assert(
		searchPrompt("  ").includes(DEFAULT_CONTACT_SEARCH_GUIDE),
		"提示词里用默认指导",
	);
});

test("自定义指导渲染成独立区块", () => {
	const custom = "最多保留 3 位，老板优先，其次采购。";
	const prompt = searchPrompt(custom);
	const title = prompt.indexOf("## 人物筛选与排序指导");
	assert(title >= 0, "有区块标题");
	assert(prompt.includes(custom), "包含自定义指导原文");
	assert(title < prompt.indexOf("## 客户资料"), "指导在客户资料之前");
	assert(title > prompt.indexOf("## 本次任务"), "指导在本次任务之后");
});

test("指导超长时截断并告警", () => {
	const long = "字".repeat(MAX_CONTACT_SEARCH_GUIDE_CHARS + 50);
	const resolved = resolveContactSearchGuide(long);
	assertEqual(
		resolved.text.length,
		MAX_CONTACT_SEARCH_GUIDE_CHARS,
		"按上限截断",
	);
	assert(resolved.warnings.length === 1, "带一条告警");
});

test("默认指导不涉及返回数据结构，固定提示词不写筛选规则", () => {
	for (const field of [
		"contacts",
		"updates",
		"contact_id",
		"emails",
		"phones",
		"links",
		"sources",
		"evidence",
	]) {
		assert(
			!DEFAULT_CONTACT_SEARCH_GUIDE.includes(field),
			`默认指导不含字段名 ${field}`,
		);
	}
	assert(
		CONTACT_SEARCH_SYSTEM_PROMPT.includes('"contacts"'),
		"JSON 骨架仍在固定系统提示词里",
	);
	assert(
		!CONTACT_SEARCH_SYSTEM_PROMPT.includes("优先找采购"),
		"固定提示词不再写找谁优先",
	);
	assert(
		!CONTACT_SEARCH_SYSTEM_PROMPT.includes("完整优先"),
		"固定提示词不再写完整度偏好",
	);
});
