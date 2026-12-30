import {
	createEmailRecord,
	setEmailMeta,
	setEmailStatus,
} from "../src/core/ai-file";
import {
	MAX_ATTACHMENTS,
	MAX_ATTACHMENT_MB,
} from "../src/core/attachments";
import { composeMail, extractEmail, isValidEmail } from "../src/core/mail-compose";
import { prepareSignature } from "../src/core/signature";
import type { EmailRecord } from "../src/core/types";
import { suite, test, assert, assertEqual } from "./harness";

const FILES: Record<string, number> = {
	"附件/产品目录.pdf": 1024,
	"附件/报价单.xlsx": 2048,
	"附件/手套.png": 4096,
};

function statFile(path: string): number | null {
	return FILES[path] ?? null;
}

function resolveImage(path: string): string | null {
	return FILES[path] === undefined ? null : path;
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
			body: "Hola Fredy,\n\n**Somos fabricantes** desde 1956.\n\nSaludos,",
			suggestedTime: "2026-12-10 09:30",
			timezone: "America/Lima",
			timeReason: "工作日 09:30",
		}),
		"Accepted",
	);
	return { ...base, ...overrides };
}

function withAttachments(value: string): EmailRecord {
	return setEmailMeta(record(), { attachments: value });
}

suite("邮件组装");

test("邮箱校验", () => {
	assertEqual(isValidEmail("a@b.com"), true, "合法");
	assertEqual(isValidEmail("a@b"), false, "缺顶级域");
	assertEqual(extractEmail("Zoe <zoe@ppemax.com>"), "zoe@ppemax.com", "取名址");
	assertEqual(extractEmail("bad"), null, "非法");
});

test("最基本的一封：没有附件、没有内嵌图", () => {
	const result = composeMail({ record: record() });
	assert(result.ok, `应该成功：${result.ok ? "" : result.reason}`);
	if (!result.ok) return;
	assertEqual(result.to, ["fredy@example.com"], "收件人");
	assertEqual(result.attachments, [], "无附件");
	assertEqual(result.inlineImages, [], "无内嵌图");
	assert(result.htmlBody.includes("<strong>Somos fabricantes</strong>"), "HTML 保留粗体");
	assert(result.textBody.includes("**Somos fabricantes**"), "纯文本保留 Markdown");
});

test("附件只来自邮件块元数据；图片放进 attachments 也按附件发送", () => {
	const result = composeMail({
		record: withAttachments(
			"[[附件/产品目录.pdf]], [[附件/手套.png]]",
		),
		resolveImagePath: resolveImage,
		statFile,
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(
		result.attachments,
		["附件/产品目录.pdf", "附件/手套.png"],
		"两条都是普通附件",
	);
	assertEqual(result.inlineImages, [], "attachments 里的图片不内嵌");
	assert(!result.htmlBody.includes("cid:"), "HTML 里没有 cid 引用");
});

test("正文 ![[图片]] 才内嵌，位置跟着正文", () => {
	const result = composeMail({
		record: record({
			body: "Hola,\n\n![[附件/手套.png]]\n\nSaludos,",
		}),
		resolveImagePath: resolveImage,
		statFile,
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(result.inlineImages.length, 1, "一张内嵌图");
	assertEqual(result.inlineImages[0]?.cid, "eo-image-1", "cid");
	assert(result.htmlBody.includes('src="cid:eo-image-1"'), "HTML 引用 cid");
	assert(!result.textBody.includes("![["), "纯文本不含图片语法");
	assertEqual(result.attachments, [], "不重复算成附件");
});

test("正文缺失图片被移除但不阻断发送", () => {
	const result = composeMail({
		record: record({ body: "Hola,\n\n![[附件/不存在.png]]\n\nSaludos," }),
		resolveImagePath: resolveImage,
		statFile,
	});
	assert(result.ok, "仍然可以发");
	if (!result.ok) return;
	assert(!result.htmlBody.includes("不存在"), "图片引用被移除");
	assert(result.htmlBody.includes("Hola"), "正文保留");
	assert(
		result.warnings.some((warning) => warning.includes("正文图片找不到")),
		"给出警告",
	);
});

test("附件文件缺失时丢弃该附件并告警", () => {
	const result = composeMail({
		record: withAttachments("[[附件/产品目录.pdf]], [[附件/不存在.pdf]]"),
		statFile,
	});
	assert(result.ok, "仍然可以发");
	if (!result.ok) return;
	assertEqual(result.attachments, ["附件/产品目录.pdf"], "只保留存在的");
	assert(
		result.warnings.some((warning) => warning.includes("附件找不到")),
		"给出警告",
	);
});

test(`附件数量超过 ${MAX_ATTACHMENTS} 个整封拒发`, () => {
	const many = Array.from(
		{ length: MAX_ATTACHMENTS + 1 },
		(_value, index) => `[[附件/${index}.pdf]]`,
	).join(", ");
	const result = composeMail({ record: withAttachments(many) });
	assert(!result.ok, "应该失败");
	if (result.ok) return;
	assert(result.reason.includes("数量超过上限"), result.reason);
});

test(`附件总大小超过 ${MAX_ATTACHMENT_MB} MB 整封拒发`, () => {
	const big = MAX_ATTACHMENT_MB * 1024 * 1024 + 1;
	const result = composeMail({
		record: withAttachments("[[附件/big.pdf]]"),
		statFile: () => big,
	});
	assert(!result.ok, "应该失败");
	if (result.ok) return;
	assert(result.reason.includes("超过上限"), result.reason);
});

test("签名附加在 HTML 末尾与纯文本末尾", () => {
	const prepared = prepareSignature(
		'<div><strong>Zoe Zhang</strong></div><div>sales8@ppemax.com</div>',
	);
	const result = composeMail({ record: record(), signature: prepared });
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assert(result.htmlBody.includes("sales8@ppemax.com"), "HTML 带签名");
	assert(
		result.htmlBody.indexOf("sales8@ppemax.com") >
			result.htmlBody.indexOf("Somos fabricantes"),
		"签名在正文之后",
	);
	assert(
		result.textBody.endsWith("sales8@ppemax.com"),
		`纯文本以签名结尾（实际：${JSON.stringify(result.textBody.slice(-40))}）`,
	);
	assert(result.textBody.includes("-- "), "纯文本签名有分隔符");
});

test("签名为空时什么都不加", () => {
	const disabled = prepareSignature("");
	const result = composeMail({ record: record(), signature: disabled });
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assert(!result.textBody.includes("-- "), "没有分隔符");
	assert(!result.htmlBody.includes("margin-top:16px"), "没有签名间距");
});

test("签名里的图片走内嵌图并计入附件数", () => {
	const prepared = prepareSignature('<div>![[附件/手套.png]]</div>');
	const result = composeMail({
		record: record(),
		signature: prepared,
		resolveImagePath: resolveImage,
		statFile,
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(result.inlineImages.length, 1, "签名图片被内嵌");
	assert(result.htmlBody.includes('src="cid:eo-image-1"'), "HTML 引用 cid");
});

test("收件邮箱无效 / 正文为空时拒绝发送", () => {
	const noEmail = composeMail({ record: record({ email: "not-an-email" }) });
	assert(!noEmail.ok, "邮箱无效");
	const noBody = composeMail({ record: record({ body: "   " }) });
	assert(!noBody.ok, "正文为空");
});


test("正文里的 ![[非图片]] 与找不到的 [[链接]] 都记 warning，但邮件仍可发送", () => {
	const base = setEmailStatus(
		createEmailRecord({
			contactRaw: "Ana",
			email: "ana@example.com",
			language: "es",
			languageLabel: "西班牙语",
			summaryZh: "摘要",
			subject: "Hola",
			body: "Ver ![[附件/目录.pdf]] y [[缺失/文件]].",
			suggestedTime: "2026-12-10 09:30",
			timezone: "America/Lima",
			timeReason: "工作日",
		}),
		"Accepted",
	);
	const result = composeMail({
		record: base,
		resolveImagePath: (target) =>
			target === "附件/目录.pdf" ? "附件/目录.pdf" : null,
		statFile: () => 10,
	});
	assert(result.ok, "邮件有效");
	if (!result.ok) return;
	assert(
		result.warnings.some((warning) => warning.includes("不是图片")),
		"非图片嵌入有告警",
	);
	assert(
		result.warnings.some((warning) => warning.includes("正文引用找不到")),
		"找不到的链接有告警",
	);
	assert(!result.htmlBody.includes("<img"), "非图片不生成内嵌图");
	assert(result.htmlBody.includes("附件/目录.pdf"), "按文字显示");
	assert(!result.textBody.includes("![[") && !result.textBody.includes("[[缺失"), "纯文本去掉双链语法");
	assert(result.textBody.includes("附件/目录.pdf"), "非图片嵌入在纯文本里保留文字");
});

test("抄送地址校验、去重并排除主收件人", () => {
	const result = composeMail({
		record: record(),
		cc: [
			"fredy@example.com",
			"boss@acme.com",
			"BOSS@acme.com",
			"Sales <sales@acme.com>",
		],
	});
	assert(result.ok, "应该成功");
	if (!result.ok) return;
	assertEqual(result.to, ["fredy@example.com"], "主收件人不变");
	assertEqual(
		result.cc,
		["boss@acme.com", "sales@acme.com"],
		"去重、去主收件人并归一地址",
	);
});

test("抄送地址格式非法时整封拒发", () => {
	const result = composeMail({
		record: record(),
		cc: ["ok@acme.com", "not-an-email"],
	});
	assert(!result.ok, "不允许静默丢弃非法抄送地址");
	if (result.ok) return;
	assert(result.reason.includes("抄送邮箱格式无效"), "原因说明清楚");
});
