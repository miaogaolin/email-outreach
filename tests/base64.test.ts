import {
	base64Decode,
	base64Encode,
	utf8Decode,
	utf8Encode,
} from "../src/core/base64";
import { suite, test, assert, assertEqual } from "./harness";

suite("base64 / UTF-8");

test("ASCII 往返", () => {
	const text = "Hello, PPE MAX!";
	assertEqual(utf8Decode(utf8Encode(text)), text, "往返一致");
	assertEqual(base64Encode(utf8Encode("abc"), 0), "YWJj", "3 字节");
	assertEqual(base64Encode(utf8Encode("ab"), 0), "YWI=", "1 个填充");
	assertEqual(base64Encode(utf8Encode("a"), 0), "YQ==", "2 个填充");
});

test("中文与 emoji 编解码", () => {
	const text = "西语邮件：Hola Señor — 🔌 绝缘手套";
	const bytes = utf8Encode(text);
	assertEqual(utf8Decode(bytes), text, "多字节往返一致");
	assertEqual(
		utf8Decode(base64Decode(base64Encode(bytes, 0))),
		text,
		"base64 往返一致",
	);
});

test("按 76 列折行，解码忽略换行", () => {
	const bytes = utf8Encode("x".repeat(200));
	const encoded = base64Encode(bytes, 76);
	for (const line of encoded.split("\r\n")) {
		assert(line.length <= 76, "每行不超过 76 字符");
	}
	assertEqual(base64Decode(encoded).length, 200, "解码后长度一致");
});

test("AUTH PLAIN 需要的 \\0 分隔能正确编码", () => {
	const payload = base64Encode(utf8Encode("\u0000user@example.com\u0000pass"), 0);
	assertEqual(utf8Decode(base64Decode(payload)), "\u0000user@example.com\u0000pass", "payload 可还原");
});
