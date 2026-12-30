import { base64Decode, utf8Decode, utf8Encode } from "../src/core/base64";
import {
	buildMimeMessage,
	encodeHeaderText,
	formatRfc5322Date,
	listInlineCids,
	rfc2231Encode,
	type MimePartAttachment,
} from "../src/core/mime";
import { suite, test, assert, assertEqual } from "./harness";

function boundaryFactory(): () => string {
	let counter = 0;
	return () => `BOUNDARY${++counter}`;
}

function build(overrides: Partial<Parameters<typeof buildMimeMessage>[0]> = {}) {
	return buildMimeMessage({
		from: { name: "Zoe Zhang", email: "zoe@ppemax.com" },
		to: ["buyer@example.com"],
		cc: [],
		bcc: [],
		replyTo: null,
		subject: "Insulating gloves",
		text: "Hola,\n\nSomos fabricantes.\n\nZoe",
		html: "<div><p>Hola,</p></div>",
		attachments: [],
		date: new Date(2026, 11, 10, 9, 30, 0),
		makeBoundary: boundaryFactory(),
		makeId: () => "fixedid",
		...overrides,
	});
}

function noBareLf(message: string): boolean {
	return !/(^|[^\r])\n/.test(message);
}

interface Entity {
	headers: string;
	body: string;
	contentType: string;
	boundary: string | null;
}

function splitEntity(raw: string): Entity {
	const normalized = raw.replace(/^(?:\r\n)+/, "");
	const splitAt = normalized.indexOf("\r\n\r\n");
	const headers = splitAt >= 0 ? normalized.slice(0, splitAt) : normalized;
	const body = splitAt >= 0 ? normalized.slice(splitAt + 4) : "";
	const contentType = /^Content-Type:\s*([^\r\n]+)/im.exec(headers)?.[1] ?? "";
	const boundary = /boundary="([^"]+)"/.exec(contentType)?.[1] ?? null;
	return { headers, body, contentType, boundary };
}

function childrenOf(entity: Entity): Entity[] {
	if (!entity.boundary) return [];
	const marker = `--${entity.boundary}`;
	const chunks = entity.body.split(marker);
	const out: Entity[] = [];
	for (const chunk of chunks.slice(1)) {
		if (chunk.startsWith("--")) break;
		out.push(splitEntity(chunk));
	}
	return out;
}

function walk(entity: Entity, visit: (item: Entity) => void): void {
	visit(entity);
	for (const child of childrenOf(entity)) walk(child, visit);
}

function allEntities(message: string): Entity[] {
	const collected: Entity[] = [];
	walk(splitEntity(message), (item) => collected.push(item));
	return collected;
}

function decodeBody(entity: Entity): string {
	return utf8Decode(base64Decode(entity.body));
}

function findEntity(message: string, predicate: (item: Entity) => boolean): Entity | null {
	return allEntities(message).find(predicate) ?? null;
}

suite("MIME 构建");

test("纯文本 + HTML 走 multipart/alternative，且不使用裸 LF", () => {
	const message = build();
	assert(message.includes("multipart/alternative"), "alternative 结构");
	assert(message.includes("Content-Type: text/plain; charset=UTF-8"), "纯文本 part");
	assert(message.includes("Content-Type: text/html; charset=UTF-8"), "HTML part");
	assert(noBareLf(message), "全部 CRLF");
	assert(message.includes("MIME-Version: 1.0"), "MIME 版本");
	assert(message.includes("Message-ID: <fixedid@ppemax.com>"), "Message-ID 用发件域");
	assert(message.includes("To: buyer@example.com"), "收件人头部");
});

test("主题与发件人名用 RFC 2047 编码，头部保持 ASCII", () => {
	const message = build({
		subject: "绝缘手套报价 · Clase 0",
		from: { name: "张佐伊", email: "zoe@ppemax.com" },
	});
	assert(message.includes("Subject: =?UTF-8?B?"), "主题被编码");
	assert(message.includes('"=?UTF-8?B?'), "显示名被引号包裹");
	const subjectLine = message
		.split("\r\n")
		.find((line) => line.startsWith("Subject:"));
	assert(
		subjectLine !== undefined && /^[\x20-\x7e]*$/.test(subjectLine),
		"头部保持 ASCII",
	);
});

test("密送不出现在头部", () => {
	const message = build({ bcc: ["secret@example.com"] });
	assert(!message.includes("secret@example.com"), "头部不含密送地址");
	assert(!/\r\nBcc:/i.test(message), "没有 Bcc 头");
});

test("附件走 multipart/mixed，文件名带 ASCII 兜底与 RFC 2231", () => {
	const attachment: MimePartAttachment = {
		name: "产品目录 2026.pdf",
		mimeType: "application/pdf",
		bytes: utf8Encode("%PDF-1.4 test"),
	};
	const message = build({ attachments: [attachment] });
	assert(message.includes("multipart/mixed"), "mixed 结构");
	assert(message.includes("Content-Disposition: attachment;"), "附件 disposition");
	assert(message.includes("filename*=UTF-8''"), "RFC 2231 文件名");
	assert(
		message.includes('filename="____ 2026.pdf"'),
		`中文被替换成下划线兜底（实际：${message.match(/filename="[^"]*"/)?.[0]}）`,
	);
	assertEqual(
		rfc2231Encode("报价单.xlsx"),
		"%E6%8A%A5%E4%BB%B7%E5%8D%95.xlsx",
		"RFC 2231 编码正确",
	);
	const part = findEntity(message, (item) =>
		/^Content-Disposition:\s*attachment/im.test(item.headers),
	);
	assert(part !== null, "找到附件 part");
	assertEqual(decodeBody(part!), "%PDF-1.4 test", "附件内容可解码还原");
});

test("内嵌图走 multipart/related，并使用 Content-ID", () => {
	const inline: MimePartAttachment = {
		name: "gloves.png",
		mimeType: "image/png",
		bytes: new Uint8Array([1, 2, 3, 4]),
		cid: "eo-image-1",
	};
	const html = '<div><img src="cid:eo-image-1"></div>';
	const message = build({ html, attachments: [inline] });
	assert(message.includes("multipart/related"), "related 结构");
	assert(message.includes("Content-ID: <eo-image-1>"), "Content-ID");
	assert(message.includes("Content-Disposition: inline;"), "inline disposition");
	assertEqual(listInlineCids(html), ["eo-image-1"], "HTML 里的 cid 能被识别");

	const htmlPart = findEntity(message, (item) => /text\/html/.test(item.contentType));
	assert(htmlPart !== null, "找到 HTML part");
	assert(decodeBody(htmlPart!).includes('src="cid:eo-image-1"'), "HTML 正文引用 cid");

	const imagePart = findEntity(message, (item) =>
		/Content-ID:\s*<eo-image-1>/i.test(item.headers),
	);
	assertEqual(
		[...(imagePart ? base64Decode(imagePart.body) : [])],
		[1, 2, 3, 4],
		"内嵌图字节可还原",
	);
});

test("内嵌图 + 附件 = mixed(related)", () => {
	const message = build({
		html: '<div><img src="cid:eo-image-1"></div>',
		attachments: [
			{
				name: "p.png",
				mimeType: "image/png",
				bytes: new Uint8Array([1, 2]),
				cid: "eo-image-1",
			},
			{
				name: "catalog.pdf",
				mimeType: "application/pdf",
				bytes: new Uint8Array([9, 9, 9]),
			},
		],
	});
	const mixedAt = message.indexOf("multipart/mixed");
	const relatedAt = message.indexOf("multipart/related");
	assert(mixedAt >= 0 && relatedAt > mixedAt, "mixed 在外层");
	const attachments = allEntities(message).filter((item) =>
		/^Content-Disposition:\s*attachment/im.test(item.headers),
	);
	assertEqual(attachments.length, 1, "只有一个普通附件");
	assertEqual(
		attachments.map((item) => [...base64Decode(item.body)]),
		[[9, 9, 9]],
		"附件字节正确",
	);
});

test("没有 HTML 时不生成 alternative，内嵌图退化为附件", () => {
	const message = build({
		html: "",
		attachments: [
			{
				name: "p.png",
				mimeType: "image/png",
				bytes: new Uint8Array([1]),
				cid: "eo-image-1",
			},
		],
	});
	assert(message.includes("Content-Type: text/plain"), "纯文本 part");
	assert(!message.includes("multipart/alternative"), "没有 alternative");
	assert(!message.includes("Content-ID:"), "cid 被降级");
	assert(message.includes("multipart/mixed"), "退化成普通附件");
});

test("纯文本 part 的 base64 能解码回原文", () => {
	const text = "Hola,\n\nSomos fabricantes.\n\nZoe";
	const message = build({ html: "", text });
	const part = findEntity(message, (item) => /text\/plain/.test(item.contentType));
	assert(part !== null, "找到纯文本 part");
	assertEqual(decodeBody(part!), text, "base64 正文还原");
});

test("RFC 5322 日期格式", () => {
	const formatted = formatRfc5322Date(new Date(2026, 11, 10, 9, 30, 0));
	assert(
		/^Thu, 10 Dec 2026 09:30:00 [+-]\d{4}$/.test(formatted),
		`日期格式（实际：${formatted}）`,
	);
});

test("长中文主题按码点切分，拼回原文不丢字符", () => {
	const subject = "绝缘手套".repeat(20);
	const encoded = encodeHeaderText(subject);
	const chunks = encoded.split("\r\n ");
	assert(chunks.length > 1, "被折成多行");
	const decodedParts: string[] = [];
	for (const chunk of chunks) {
		const match = /^=\?UTF-8\?B\?(.*)\?=$/.exec(chunk);
		assert(match !== null, "每段都是合法 encoded-word");
		const decoded = utf8Decode(base64Decode(match?.[1] ?? ""));
		assert(!decoded.includes("\ufffd"), "没有产生替换字符");
		decodedParts.push(decoded);
	}
	assertEqual(decodedParts.join(""), subject, "拼回原文");
});

test("边界串重名时自动加后缀，保证各层互不相同", () => {
	const message = build({
		html: '<img src="cid:eo-image-1">',
		attachments: [
			{
				name: "a.png",
				mimeType: "image/png",
				bytes: new Uint8Array([1]),
				cid: "eo-image-1",
			},
			{ name: "b.pdf", mimeType: "application/pdf", bytes: new Uint8Array([2]) },
		],
		makeBoundary: () => "SAME",
	});
	const boundaries = [...message.matchAll(/boundary="([^"]+)"/g)].map(
		(match) => match[1] ?? "",
	);
	assertEqual(boundaries.length, 3, "三层 multipart");
	assertEqual(new Set(boundaries).size, 3, "边界互不相同");
	const unique = allEntities(message).filter((item) => item.boundary !== null);
	assertEqual(unique.length, 3, "mixed / related / alternative 三层都能解析");
});

test("带抄送时写出 Cc 头并折行", () => {
	const message = build({
		cc: ["boss@acme.com", "sales@acme.com"],
	});
	assert(
		message.includes("Cc: boss@acme.com, sales@acme.com\r\n"),
		"Cc 头包含全部抄送地址",
	);
	assert(message.includes("To: buyer@example.com\r\n"), "To 头不变");
});
