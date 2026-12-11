/**
 * 零依赖的 UTF-8 / Base64 编解码。
 *
 * `src/core/**` 不允许 import "obsidian"，也不依赖 Node 的 Buffer：
 * 插件 bundle 要同时能跑在 Obsidian 桌面版和自研测试 runner 里，
 * 所以这里手写实现，行为稳定且可单测。
 */

const BASE64_ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP: Record<string, number> = (() => {
	const table: Record<string, number> = {};
	for (let i = 0; i < BASE64_ALPHABET.length; i++) {
		table[BASE64_ALPHABET[i]!] = i;
	}
	table["-"] = 62;
	table["_"] = 63;
	return table;
})();

/** 字符串 → UTF-8 字节。代理对（emoji 等）会编码成 4 字节。 */
export function utf8Encode(text: string): Uint8Array {
	const bytes: number[] = [];
	for (let i = 0; i < text.length; i++) {
		let code = text.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
			const low = text.charCodeAt(i + 1);
			if (low >= 0xdc00 && low <= 0xdfff) {
				code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
				i++;
			}
		}
		if (code < 0x80) {
			bytes.push(code);
		} else if (code < 0x800) {
			bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
		} else if (code < 0x10000) {
			bytes.push(
				0xe0 | (code >> 12),
				0x80 | ((code >> 6) & 0x3f),
				0x80 | (code & 0x3f),
			);
		} else {
			bytes.push(
				0xf0 | (code >> 18),
				0x80 | ((code >> 12) & 0x3f),
				0x80 | ((code >> 6) & 0x3f),
				0x80 | (code & 0x3f),
			);
		}
	}
	return new Uint8Array(bytes);
}

/** UTF-8 字节 → 字符串；非法字节按替换字符处理，不抛错。 */
export function utf8Decode(bytes: Uint8Array): string {
	let out = "";
	let i = 0;
	while (i < bytes.length) {
		const first = bytes[i]!;
		let code: number;
		let extra: number;
		if (first < 0x80) {
			code = first;
			extra = 0;
		} else if ((first & 0xe0) === 0xc0) {
			code = first & 0x1f;
			extra = 1;
		} else if ((first & 0xf0) === 0xe0) {
			code = first & 0x0f;
			extra = 2;
		} else if ((first & 0xf8) === 0xf0) {
			code = first & 0x07;
			extra = 3;
		} else {
			out += "\ufffd";
			i++;
			continue;
		}
		if (i + extra >= bytes.length) {
			out += "\ufffd";
			break;
		}
		let valid = true;
		for (let k = 1; k <= extra; k++) {
			const next = bytes[i + k]!;
			if ((next & 0xc0) !== 0x80) {
				valid = false;
				break;
			}
			code = (code << 6) | (next & 0x3f);
		}
		i += extra + 1;
		if (!valid) {
			out += "\ufffd";
			continue;
		}
		if (code > 0xffff) {
			const offset = code - 0x10000;
			out += String.fromCharCode(
				0xd800 + (offset >> 10),
				0xdc00 + (offset & 0x3ff),
			);
		} else {
			out += String.fromCharCode(code);
		}
	}
	return out;
}

/** 字节 → Base64；lineWidth > 0 时按 CRLF 折行（MIME 默认 76 列）。 */
export function base64Encode(bytes: Uint8Array, lineWidth = 0): string {
	let out = "";
	let i = 0;
	for (; i + 2 < bytes.length; i += 3) {
		const chunk =
			(bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
		out +=
			BASE64_ALPHABET[(chunk >> 18) & 63]! +
			BASE64_ALPHABET[(chunk >> 12) & 63]! +
			BASE64_ALPHABET[(chunk >> 6) & 63]! +
			BASE64_ALPHABET[chunk & 63]!;
	}
	if (i < bytes.length) {
		const remaining = bytes.length - i;
		const chunk = (bytes[i]! << 16) | ((remaining > 1 ? bytes[i + 1]! : 0) << 8);
		out +=
			BASE64_ALPHABET[(chunk >> 18) & 63]! +
			BASE64_ALPHABET[(chunk >> 12) & 63]! +
			(remaining > 1 ? BASE64_ALPHABET[(chunk >> 6) & 63]! : "=") +
			"=";
	}
	if (lineWidth <= 0) return out;
	const lines: string[] = [];
	for (let offset = 0; offset < out.length; offset += lineWidth) {
		lines.push(out.slice(offset, offset + lineWidth));
	}
	return lines.join("\r\n");
}

/** Base64 → 字节；忽略换行与空白，非法字符跳过。 */
export function base64Decode(text: string): Uint8Array {
	const cleaned = text.replace(/[\s\r\n]/g, "").replace(/=+$/, "");
	const bytes: number[] = [];
	let buffer = 0;
	let bits = 0;
	for (const char of cleaned) {
		const value = BASE64_LOOKUP[char];
		if (value === undefined) continue;
		buffer = (buffer << 6) | value;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			bytes.push((buffer >> bits) & 0xff);
		}
	}
	return new Uint8Array(bytes);
}

/** 便捷：字符串 → 单行 Base64（SMTP AUTH 用）。 */
export function base64OfUtf8(text: string): string {
	return base64Encode(utf8Encode(text), 0);
}
