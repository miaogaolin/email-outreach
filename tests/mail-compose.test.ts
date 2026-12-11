import { createEmailRecord, setEmailMeta, setEmailStatus } from "../src/core/ai-file";
import {
	composeMail,
	envelopeRecipients,
	extractEmail,
	isValidEmail,
	parseAttachmentPaths,
	parseEmailList,
	type MailComposeDefaults,
} from "../src/core/mail-compose";
import type { EmailRecord } from "../src/core/types";
import { suite, test, assert, assertEqual } from "./harness";

function defaults(overrides: Partial<MailComposeDefaults> = {}): MailComposeDefaults {
	return {
		cc: "",
		bcc: "",
		attachmentsDir: "",
		defaultAttachments: "",
		maxAttachments: 10,
		maxAttachmentMb: 20,
		fromEmail: "zoe@ppemax.com",
		...overrides,
	};
}

function record(overrides: Partial<EmailRecord> = {}): EmailRecord {
	const base = setEmailStatus(
		createEmailRecord({
			contactRaw: "Fredy Zapata",
			email: "fredy@example.com",
			language: "es",
			languageLabel: "西班牙语",
			summaryZh: "首封",
			subject: "Hola Fredy",
			body: "Hola Fredy,\n\n**Somos fabricantes** desde 1956.\n\nZoe",
			suggestedTime: "2026-12-10 09:30",
			timezone: "America/Lima",
			timeReason: "工作日 09:30",
		}),
		"Accepted",
	);
	return { ...base, ...overrides };
}

const FILES: Record<string, number> = {
	"附件/产品目录.pdf": 1024,
	"附件/报价单.xlsx": 2048,
	"附件/手套.png": 4096,
};

function statFile(path: string): number | null {
	return FILES[path] ?? null;
}

function resolveImagePath(target: string): string | null {
	if (target === "手套.png") return "附件/手套.png";
	return null;
}

suite("邮件组装");

test("邮箱解析与校验", () => {
	assertEqual(isValidEmail("a@b.com"), true, "合法邮箱");
	assertEqual(isValidEmail("a@b"), false, "缺顶级域");
	assertEqual(isValidEmail(""), false, "空串");
	assertEqual(extractEmail("Zoe <zoe@ppemax.com>"), "zoe@ppemax.com", "取名址");
	assertEqual(extractEmail("mailto:zoe@ppemax.com"), "zoe@ppemax.com", "mailto");
	assertEqual(
		parseEmailList("a@b.com, bad; c@d.com\nZoe <zoe@ppemax.com>"),
		["a@b.com", "c@d.com", "zoe@ppemax.com"],
		"混合分隔符与非法项",
	);
});

test("附件路径解析支持多种写法", () => {
	assertEqual(
		parseAttachmentPaths("附件/a.pdf, [[附件/b.pdf|catalog]], ![](附件/c.pdf)"),
		["附件/a.pdf", "附件/b.pdf", "附件/c.pdf"],
		"多种写法归一",
	);
});

test("最基本的发送内容", () => {
	const result = composeMail({ record: record(), defaults: defaults() });
	assert(result.ok, `应该成功：${result.ok ? "" : result.reason}`);
	if (!result.ok) return;
	assertEqual(result.to, ["fredy@example.com"], "收件人");
	assertEqual(result.cc, [], "没有抄送");
	assert(result.htmlBody.includes("<strong>Somos fabricantes</strong>"), "HTML 保留粗体");
	assert(result.textBody.includes("**Somos fabricantes**"), "纯文本保留 Markdown");
});

test("抄送 = 邮件元数据 + 全局默认，去重并剔除自己与收件人", () => {
	const withMeta = setEmailMeta(record(), {
		cc: "boss@ppemax.com, fredy@example.com",
		bcc: "archive@ppemax.com",
	});
	const result = composeMail({
		record: withMeta,
		defaults: defaults({
			cc: "BOSS@ppemax.com; helper@ppemax.com",
			bcc: "zoe@ppemax.com",
		}),
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(
		result.cc,
		["boss@ppemax.com", "helper@ppemax.com"],
		"去重、剔除收件人与自己",
	);
	assertEqual(result.bcc, ["archive@ppemax.com"], "密送剔除自己");
});

test("附件 = 邮件元数据 + 目录文件 + 全局默认，按路径去重", () => {
	const withMeta = setEmailMeta(record(), {
		attachments: "附件/产品目录.pdf",
	});
	const result = composeMail({
		record: withMeta,
		defaults: defaults({
			defaultAttachments: "附件/报价单.xlsx, 附件/产品目录.pdf",
		}),
		dirFiles: ["附件/手套.png"],
		statFile,
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(
		result.attachments,
		["附件/产品目录.pdf", "附件/手套.png", "附件/报价单.xlsx"],
		"顺序：元数据 → 目录 → 默认",
	);
});

test("附件不存在时拒绝发送", () => {
	const result = composeMail({
		record: setEmailMeta(record(), { attachments: "附件/不存在.pdf" }),
		defaults: defaults(),
		statFile,
	});
	assert(!result.ok, "应该失败");
	if (result.ok) return;
	assert(result.reason.includes("附件不存在"), `原因：${result.reason}`);
});

test("附件数量与总大小超限时拒绝发送", () => {
	const tooMany = composeMail({
		record: record(),
		defaults: defaults({ maxAttachments: 1 }),
		dirFiles: ["附件/产品目录.pdf", "附件/报价单.xlsx"],
		statFile,
	});
	assert(!tooMany.ok, "数量超限失败");

	const tooBig = composeMail({
		record: record(),
		defaults: defaults({ maxAttachmentMb: 0.0005 }),
		dirFiles: ["附件/手套.png"],
		statFile,
	});
	assert(!tooBig.ok, "体积超限失败");
	if (!tooBig.ok) assert(tooBig.reason.includes("超过上限"), tooBig.reason);
});

test("正文图片变成内嵌图，并从纯文本里移除", () => {
	const withImage = record({
		body: "Hola,\n\n![[手套.png]]\n\nZoe",
	});
	const result = composeMail({
		record: withImage,
		defaults: defaults(),
		resolveImagePath,
		statFile,
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(result.inlineImages.length, 1, "一张内嵌图");
	assertEqual(result.inlineImages[0]?.cid, "eo-image-1", "cid 递增");
	assert(result.htmlBody.includes('src="cid:eo-image-1"'), "HTML 引用 cid");
	assert(!result.textBody.includes("![["), "纯文本不含图片嵌入");
	assertEqual(result.attachments, [], "内嵌图不再作为普通附件");
});

test("正文图片找不到时拒绝发送（不静默丢图）", () => {
	const result = composeMail({
		record: record({ body: "Hi\n\n![[缺失图.png]]" }),
		defaults: defaults(),
		resolveImagePath: () => null,
		statFile,
	});
	assert(!result.ok, "应该失败");
	if (result.ok) return;
	assert(result.reason.includes("图片找不到"), result.reason);
});

test("收件邮箱无效 / 正文为空时拒绝发送", () => {
	const noEmail = composeMail({
		record: record({ email: "not-an-email" }),
		defaults: defaults(),
	});
	assert(!noEmail.ok, "邮箱无效失败");

	const noBody = composeMail({
		record: record({ body: "   " }),
		defaults: defaults(),
	});
	assert(!noBody.ok, "正文为空失败");
});

test("信封收件人是 To + Cc + Bcc 去重", () => {
	assertEqual(
		envelopeRecipients({
			to: ["a@b.com"],
			cc: ["A@B.com", "c@d.com"],
			bcc: ["c@d.com", "e@f.com"],
		}),
		["a@b.com", "c@d.com", "e@f.com"],
		"去重顺序",
	);
});
