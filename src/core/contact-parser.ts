import type {
	Contact,
	ContactChannel,
	ContactParseResult,
	ParseWarning,
} from "./types";
import { channelKey } from "./channel-labels";
import {
	EFFECTIVE_CONTACT_STATUS,
	findContactStatusTag,
	isInvalidStatus,
	normalizeEmailAddress,
	normalizeStatusValue,
	statusOfTag,
	stripContactStatusMarks,
	type ContactStatusKind,
	type ContactStatusMark,
	type ContactStatusValue,
} from "./contact-status";

const HEADING_RE = /^##[ \t]+(contact|contacts|联系人|联系方式)[ \t]*$/i;
const SECTION_END_RE = /^#{1,2}[ \t]+\S/;
const LIST_RE = /^([-*+]|\d+[.)])[ \t]+(.*)$/;
const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /https?:\/\/[^\s)\]>"']+/gi;
const LINKEDIN_RE = /(?:www\.)?linkedin\.com\/[^\s)\]>"']+/gi;
const TAG_RE = /#[A-Za-z0-9_][A-Za-z0-9_/-]*/g;
const PHONE_RE = /\+?\d[\d\s().-]{5,}\d/g;
const ROLE_LINE_RE =
	/^\s*(?:\*\*)?(职位|职位名称|职务|role|title)(?:\*\*)?\s*[：:]\s*(.+)$/i;
/** 一段小括号（中英文均可）；只匹配不嵌套的写法。 */
const PAREN_GROUP_RE = /[（(]([^（）()]*)[）)]/g;
const CJK_RE = /[\u3400-\u9fff]/;
/** 备注里出现「离职」字样（如「已离职」）就视为已离职联系人。 */
const DEPARTED_NOTE_RE = /离职/;
/**
 * 括号在行中出现时，只有括号内容像职位才当成身份，避免把
 * `Alena (Ingram) Godfrey 采购` 这种名字里的中间名误判成职位。
 */
const ROLE_WORD_RE =
	/\b(?:ceo|cto|cfo|coo|cio|cpo|owner|founder|co-?founder|president|vice[ -]?president|vp|manager|director|directora|buyer|purchas\w*|procure\w*|sourc\w*|engineer|supervisor|partner|head|lead|chief|officer|sales|account|representative|assistant|admin\w*|coordinator|specialist|analyst|consultant|gerente|jefe|presidente)\b/i;
/** `姓名(身份)` 开头；用于判定带备注的姓名行（备注可以很长或以句号结尾）。 */
const NAMED_ROLE_LINE_RE =
	/^([^（()）]{1,40}?)[ \t\u3000]*[（(]\s*([^（）()]{1,40}?)\s*[）)]/;

interface TokenBag {
	emails: string[];
	phones: string[];
	links: string[];
	tags: string[];
	rest: string;
}

function dedupe(values: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const key = value.trim().toLowerCase();
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push(value.trim());
	}
	return out;
}

function normalizeEmail(raw: string): string | null {
	const value = raw
		.trim()
		.replace(/^mailto:/i, "")
		.replace(/^[<\s]+|[>\s]+$/g, "");
	if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) {
		return null;
	}
	return value;
}

function normalizePhone(raw: string): string | null {
	const value = raw.trim().replace(/\s+/g, " ");
	const digits = value.replace(/\D/g, "");
	if (digits.length < 7 || digits.length > 15) return null;
	return value;
}

/**
 * Pull emails / phones / links / tags out of a line, leaving the remaining text.
 * Emails are only ever returned for the line they literally appear on, which is
 * what keeps contact blocks from leaking addresses into each other.
 */
function extractTokens(
	text: string,
	keepPhones = false,
	keepLinks = false,
): TokenBag {
	const emails: string[] = [];
	const phones: string[] = [];
	const links: string[] = [];
	const tags: string[] = [];
	let rest = text;

	const takeEmails = (candidate: string): string => {
		const found = candidate.match(EMAIL_RE) ?? [];
		for (const item of found) {
			const normalized = normalizeEmail(item);
			if (normalized) emails.push(normalized);
		}
		return found.length > 0 ? candidate.replace(EMAIL_RE, " ") : candidate;
	};

	// [label](mailto:addr)
	rest = rest.replace(
		/\[([^\]]*)\]\(\s*mailto:([^)\s]+)\s*\)/gi,
		(_match, _label: string, address: string) => {
			const normalized = normalizeEmail(address);
			if (normalized) emails.push(normalized);
			return " ";
		},
	);

	if (!keepLinks) {
		// [label](https://...)
		rest = rest.replace(
			/\[([^\]]*)\]\(\s*(https?:\/\/[^)\s]+)\s*\)/gi,
			(_match, _label: string, url: string) => {
				links.push(url);
				return " ";
			},
		);

		rest = rest.replace(URL_RE, (match) => {
			links.push(match);
			return " ";
		});
		rest = rest.replace(LINKEDIN_RE, (match) => {
			links.push(/^https?:\/\//i.test(match) ? match : `https://${match}`);
			return " ";
		});
	}
	rest = takeEmails(rest);

	rest = rest.replace(TAG_RE, (match) => {
		tags.push(match);
		return " ";
	});

	if (keepPhones) {
		// 备注里的号码原样留着：`(222) 3333` 这类备注被拆成电话会丢信息。
	} else {
		rest = rest.replace(PHONE_RE, (match) => {
			// Skip things that are clearly not phone numbers (dates, long ids).
			const phone = normalizePhone(match);
			if (phone) {
				phones.push(phone);
				return " ";
			}
			return match;
		});
	}

	return {
		emails: dedupe(emails),
		phones: dedupe(phones),
		links: dedupe(links),
		tags: dedupe(tags),
		rest,
	};
}

function cleanText(text: string): string {
	return stripContactStatusMarks(text)
		.replace(/\*\*/g, "")
		.replace(/[\u200b-\u200d\ufeff]/g, "")
		.replace(/\s+/g, " ")
		.replace(/^[\s\-–—:：,，、|]+/, "")
		.replace(/[\s\-–—:：,，、|]+$/, "")
		.trim();
}

/**
 * 联系人行里的 `#Contact/...` 渠道标签：标签保留原样，内容取同一行去掉
 * 该标签后的说明（电话、链接或备注）。支持标签在值后面或前面。
 * 同一行的 `#联系状态/…` 标签不属于内容，而是这条渠道的状态。
 */
function extractContactChannels(text: string): ContactChannel[] {
	const channels: ContactChannel[] = [];
	const seen = new Set<string>();
	const foundTag = findContactStatusTag(text);
	const foundStatus = foundTag ? statusOfTag(foundTag) : null;
	// 失效类状态只跟邮箱走：渠道行只认「有效沟通」，其余一律当没标记。
	const status =
		foundStatus === EFFECTIVE_CONTACT_STATUS ? foundStatus : null;
	const statusTag = status ? foundTag : null;
	// 同一行可以有多个渠道标签（例如一个号码既是 WhatsApp 又是 WeChat）：
	// 每个标签都单独成一条渠道，内容 = 去掉该行所有 `#Contact/...` 标签后的说明。
	const contactTags = [...text.matchAll(TAG_RE)]
		.map((match) => match[0] ?? "")
		.filter((tag) => /^#Contact\b/i.test(tag));
	if (contactTags.length === 0) return channels;
	const content = cleanText(
		contactTags.reduce((rest, tag) => rest.replace(tag, " "), text),
	);
	for (const tag of contactTags) {
		const key = `${tag}\u0000${content}`;
		if (seen.has(key)) continue;
		seen.add(key);
		channels.push(
			statusTag
				? { tag, content, statusTag, status }
				: { tag, content },
		);
	}
	return channels;
}

/**
 * Split a contact line into name / parenthesized role / trailing remark.
 *
 * Supported shapes (both full-width and ASCII parentheses, spaces allowed
 * between the name and the parenthesis):
 * - `Daniel Mueller(采购)`
 * - `Daniel Mueller （采购） — 负责德国`
 * - `John Smith (Buyer) intro call next week`
 *
 * The text after the parenthesis is returned as `rest` so callers can keep it
 * as a note. A mid-line parenthesis only counts as a role when its content
 * looks like one, so `Alena (Ingram) Godfrey 采购` keeps its full name.
 *
 * 空小括号（`- Ana Lopez() 备注`）是插件写出的「岗位未知」占位符：它把姓名
 * 和后面的备注切开，即使姓名里有空格也不会混淆。
 */
function splitNameAndRole(text: string): {
	name: string;
	role: string | null;
	rest: string;
} {
	const cleaned = cleanText(text);
	for (const match of cleaned.matchAll(PAREN_GROUP_RE)) {
		const role = cleanText(match[1] ?? "");
		const index = match.index ?? 0;
		const before = cleanText(cleaned.slice(0, index));
		const after = cleanText(cleaned.slice(index + match[0].length));
		if (!role) {
			if (before) return { name: stripTrailingOpenParen(before), role: null, rest: after };
			continue;
		}
		const atEnd = after.length === 0;
		const looksLikeRole = CJK_RE.test(role) || ROLE_WORD_RE.test(role);
		// 插件写出的格式是 `姓名(岗位)`：括号紧贴姓名（中间没有空格）或括号里
		// 只有号码/符号时，也当岗位分隔符，避免 `姓名(222) 备注` 这类写法把括号漏进姓名。
		const attached = index > 0 && !/\s/.test(cleaned[index - 1] ?? "");
		const symbolOnly = /^[\d\s+\-.()#]+$/.test(role);
		if (!atEnd && !looksLikeRole && !attached && !symbolOnly) continue;
		return { name: stripTrailingOpenParen(before), role, rest: after };
	}
	return { name: stripTrailingOpenParen(cleaned), role: null, rest: "" };
}

/** 去掉没有配对的括号（脏数据里可能出现），避免落单括号跑进姓名。 */
function stripTrailingOpenParen(text: string): string {
	const value = text.trim();
	if (!/[（(]/.test(value)) return value;
	const drop = new Set<number>();
	const stack: number[] = [];
	for (let i = 0; i < value.length; i++) {
		const char = value[i];
		if (char === "(" || char === "（") stack.push(i);
		else if (char === ")" || char === "）") stack.pop();
	}
	for (const index of stack) drop.add(index);
	if (drop.size === 0) return value;
	let out = "";
	for (let i = 0; i < value.length; i++) {
		if (drop.has(i)) continue;
		out += value[i];
	}
	return out.replace(/\s{2,}/g, " ").trim();
}

/**
 * 解析联系人首行（`姓名(岗位) 备注`）。
 * 先在原文上切姓名/岗位/备注，再对姓名和备注分别提取邮箱/电话/链接，
 * 这样备注里的号码或括号不会把括号和姓名切断。
 */
function parseHeaderLine(text: string): {
	name: string;
	role: string | null;
	emails: string[];
	phones: string[];
	links: string[];
	notes: string[];
	channels: ContactChannel[];
} {
	const split = splitNameAndRole(text);
	const nameTokens = extractTokens(split.name);
	// 备注里的号码、括号和链接原样保留：`(222) 3333` 不会被拆成电话，
	// 网址也不会从备注里被挪走（否则编辑弹窗里备注会少一截，保存后顺序也变了）。
	const restTokens = extractTokens(split.rest, true, true);
	return {
		name: cleanText(nameTokens.rest),
		role: split.role,
		emails: dedupe([...nameTokens.emails, ...restTokens.emails]),
		phones: nameTokens.phones,
		links: dedupe([...nameTokens.links, ...restTokens.links]),
		notes: contactNotes(cleanText(restTokens.rest), [
			...nameTokens.tags,
			...restTokens.tags,
		]),
		channels: extractContactChannels(text),
	};
}

/** `raw` 里去掉「岗位未知」的空小括号，避免它出现在 AI 提示词和邮件元数据里。 */
function cleanRaw(text: string): string {
	return stripContactStatusMarks(text)
		.replace(/[（(]\s*[）)]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** 名称行里括号身份后面的备注 + 标签，一起收进联系人备注。 */
function contactNotes(rest: string, tags: string[]): string[] {
	const notes: string[] = [];
	// 括号后面只剩句末标点时不算备注。
	if (rest && !/^[。.!！?？;；]+$/.test(rest)) notes.push(rest);
	if (tags.length > 0) notes.push(`标签：${tags.join(" ")}`);
	return notes;
}

function normalizeIndent(line: string): string {
	return line.replace(/\t/g, "    ");
}

function leadingSpaces(line: string): number {
	const match = line.match(/^ */);
	return match ? match[0].length : 0;
}

/**
 * Parse the `## Contact` / `## 联系人` section of a customer note.
 *
 * Rules:
 * - A level-1 list item starts a contact; everything indented below it belongs
 *   to that contact.
 * - Emails are extracted only from a contact's own block.
 * - Contact names are preserved verbatim (raw), with a best-effort display name.
 */
export function parseContacts(markdown: string): ContactParseResult {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const warnings: ParseWarning[] = [];
	let headingLine: number | null = null;
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		if (HEADING_RE.test(lines[i] ?? "")) {
			headingLine = i + 1;
			start = i + 1;
			break;
		}
	}
	if (start < 0) {
		return { headingFound: false, headingLine: null, contacts: [], warnings };
	}
	let end = lines.length;
	for (let i = start; i < lines.length; i++) {
		if (SECTION_END_RE.test(lines[i] ?? "")) {
			end = i;
			break;
		}
	}

	const contacts: Contact[] = [];
	let plainMode = false;
	let current:
		| {
				raw: string;
				name: string;
				role: string | null;
				emails: string[];
				statuses: ContactStatusMark[];
				phones: string[];
				links: string[];
				notes: string[];
				channels: ContactChannel[];
				line: number;
				endLine: number;
		  }
		| null = null;

	/**
	 * 同一行里出现的状态标签（`#联系状态/…` 或旧 `#邮箱状态/…`）作用于该行所有取值。
	 */
	const marksOnLine = (
		line: string,
		values: {
			emails?: string[];
			phones?: string[];
			links?: string[];
			channels?: ContactChannel[];
		},
	): ContactStatusMark[] => {
		const tag = findContactStatusTag(line);
		if (!tag) return [];
		const status = statusOfTag(tag);
		if (!status) return [];
		const marks: ContactStatusMark[] = [];
		const seen = new Set<string>();
		const seenValues = new Set<string>();
		const push = (kind: ContactStatusKind, value: string): void => {
			// 失效类状态只跟邮箱走：电话/链接/其它渠道行上的失效标签当没写。
			if (kind !== "email" && isInvalidStatus(status)) return;
			const normalized = normalizeStatusValue(kind, value);
			if (!normalized) return;
			const key = `${kind}\u0000${normalized}`;
			if (seen.has(key)) return;
			seen.add(key);
			marks.push({ kind, value: normalized, status, tag });
			if (kind !== "channel") {
				seenValues.add(normalized);
				const digits = normalized.replace(/\D/g, "");
				if (digits.length >= 7) seenValues.add(digits);
			}
		};
		for (const email of values.emails ?? []) push("email", email);
		for (const phone of values.phones ?? []) push("phone", phone);
		for (const link of values.links ?? []) push("link", link);
		for (const channel of values.channels ?? []) {
			// 邮箱/电话/链接行上的渠道标签就是同一行，不重复记一条。
			const content = normalizeStatusValue("channel", channel.content);
			if (
				content &&
				(seenValues.has(content) ||
					seenValues.has(content.replace(/\D/g, "")))
			) {
				continue;
			}
			push("channel", channel.content);
		}
		return marks;
	};

	const flush = (): void => {
		if (!current) return;
		const fallbackEmail = current.emails[0];
		let name = current.name;
		if (!name) {
			name = fallbackEmail ?? "未命名联系人";
			warnings.push({
				line: current.line,
				message:
					"联系人姓名为空，已用邮箱或占位名称代替；可在「管理当前客户联系人」里把姓名写成「无姓名」",
				text: current.raw,
			});
		}
		contacts.push({
			id: `C${contacts.length + 1}`,
			raw: current.raw,
			name,
			role: current.role,
			emails: current.emails,
			statuses: current.statuses,
			phones: current.phones,
			links: current.links,
			notes: current.notes,
			departed:
				DEPARTED_NOTE_RE.test(current.raw) ||
				current.notes.some((note) => DEPARTED_NOTE_RE.test(note)),
			channels: current.channels,
			line: current.line,
			endLine: current.endLine,
		});
		current = null;
		plainMode = false;
	};

	/**
	 * `姓名(身份)` 开头的行即使备注很长、以句号结尾，也仍然按姓名行处理，
	 * 否则括号后的备注会让整条联系人被当成散文吞掉。
	 */
	const looksLikeNamedRoleLine = (value: string): boolean => {
		if (value.length > 120) return false;
		if (/^[|>]/.test(value)) return false;
		const match = value.match(NAMED_ROLE_LINE_RE);
		if (!match) return false;
		const namePart = (match[1] ?? "").trim();
		const rolePart = (match[2] ?? "").trim();
		if (!namePart || !rolePart) return false;
		// 中文和英文混在姓名里更像散文（“我们和 John”），不当联系人。
		if (CJK_RE.test(namePart) && /[A-Za-z]/.test(namePart)) return false;
		return CJK_RE.test(rolePart) || ROLE_WORD_RE.test(rolePart);
	};

	const looksLikeNameLine = (text: string): boolean => {
		const value = text.trim();
		if (!value) return false;
		if (
			value.length <= 60 &&
			!/[。.!！?？；;:：]$/.test(value) &&
			!/^[|>]/.test(value)
		) {
			return true;
		}
		return looksLikeNamedRoleLine(value);
	};

	const nextNonEmptyIndent = (from: number): number => {
		for (let j = from; j < end; j++) {
			const candidate = normalizeIndent(lines[j] ?? "");
			if (candidate.trim()) return leadingSpaces(candidate);
		}
		return -1;
	};

	for (let i = start; i < end; i++) {
		const original = lines[i] ?? "";
		const line = normalizeIndent(original);
		const trimmed = line.trim();
		if (!trimmed) continue;
		const indent = leadingSpaces(line);
		const list = trimmed.match(LIST_RE);

		// Some customer notes put the contact name on a plain line and the
		// details in top-level bullets below it (no nested indentation).
		if (!list && indent === 0) {
			if (!looksLikeNameLine(trimmed)) {
				if (current) {
					current.notes.push(trimmed);
					current.endLine = i + 1;
				} else {
					warnings.push({
						line: i + 1,
						message: "联系人区段中出现无法归属到联系人的内容",
						text: trimmed,
					});
				}
				continue;
			}
			flush();
			const header = parseHeaderLine(trimmed);
			current = {
				raw: cleanRaw(trimmed),
				name: header.name,
				role: header.role,
				emails: header.emails,
				statuses: marksOnLine(trimmed, {
					emails: header.emails,
					phones: header.phones,
					links: header.links,
					channels: header.channels,
				}),
				phones: header.phones,
				links: header.links,
				notes: header.notes,
				channels: header.channels,
				line: i + 1,
				endLine: i + 1,
			};
			plainMode = true;
			continue;
		}

		if (list && indent === 0) {
			const body = list[2] ?? "";
			const preview = extractTokens(body);
			const looksLikeNewBulletContact =
				!plainMode ||
				(preview.emails.length === 0 &&
					preview.phones.length === 0 &&
					preview.links.length === 0 &&
					looksLikeNameLine(cleanText(preview.rest)) &&
					nextNonEmptyIndent(i + 1) > 0);
			if (looksLikeNewBulletContact) {
				flush();
				const header = parseHeaderLine(body);
				current = {
					raw: cleanRaw(trimmed.replace(/^[-*+]\s+/, "")),
					name: header.name,
					role: header.role,
					emails: header.emails,
					statuses: marksOnLine(body, {
						emails: header.emails,
						phones: header.phones,
						links: header.links,
						channels: header.channels,
					}),
					phones: header.phones,
					links: header.links,
					notes: header.notes,
					channels: header.channels,
					line: i + 1,
					endLine: i + 1,
				};
				plainMode = false;
				continue;
			}
		}

		if (!current) {
			warnings.push({
				line: i + 1,
				message: "联系人区段中出现无法归属到联系人的内容",
				text: trimmed,
			});
			continue;
		}

		const bodyText = list ? (list[2] ?? "") : trimmed;
		const tokens = extractTokens(bodyText);
		const lineChannels = extractContactChannels(bodyText);
		current.endLine = i + 1;
		current.emails.push(...tokens.emails);
		current.statuses.push(
			...marksOnLine(bodyText, {
				emails: tokens.emails,
				phones: tokens.phones,
				links: tokens.links,
				channels: lineChannels,
			}),
		);
		current.phones.push(...tokens.phones);
		current.links.push(...tokens.links);
		current.channels.push(...lineChannels);

		const roleMatch = bodyText.match(ROLE_LINE_RE);
		if (roleMatch) {
			const role = cleanText(roleMatch[2] ?? "");
			if (role && !current.role) current.role = role;
			continue;
		}

		const rest = cleanText(tokens.rest);
		// 整行就是一条渠道（如 `wechat: ron_wx #Contact/WeChat`）时，内容不算备注，
		// 否则「其它渠道」行每过一次表单就会多出一份备注。
		const channelTexts = new Set(
			lineChannels.map((channel) => channel.content.trim().toLowerCase()),
		);
		if (rest && !channelTexts.has(rest.toLowerCase())) {
			current.notes.push(rest);
		}
	}

	flush();

	// Deduplicate per contact while keeping order.
	for (const contact of contacts) {
		contact.emails = dedupe(contact.emails);
		const seenStatus = new Set<string>();
		contact.statuses = contact.statuses.filter((mark) => {
			const key = `${mark.kind}\u0000${mark.value}`;
			if (!mark.value || seenStatus.has(key)) return false;
			seenStatus.add(key);
			return true;
		});
		contact.phones = dedupe(contact.phones);
		contact.links = dedupe(contact.links);
		const seenChannels = new Set<string>();
		contact.channels = contact.channels.filter((channel) => {
			const key = `${channel.tag}\u0000${channel.content}`;
			if (seenChannels.has(key)) return false;
			seenChannels.add(key);
			return true;
		});
	}

	if (contacts.length === 0) {
		warnings.push({
			line: headingLine ?? 1,
			message: "找到联系人标题，但没有解析出任何联系人",
			text: "## Contact",
		});
	}

	return {
		headingFound: true,
		headingLine,
		contacts,
		warnings,
		sectionStartLine: start + 1,
		sectionEndLine: end,
	};
}

/** 联系人是否已在备注里标记离职（备注含「离职」字样）。 */
export function isDepartedContact(contact: Contact): boolean {
	if (contact.departed === true) return true;
	// 首行备注可能因为没写 `(岗位)` 而整段留在 raw 里，所以 raw 也一起看。
	if (DEPARTED_NOTE_RE.test(contact.raw ?? "")) return true;
	return (contact.notes ?? []).some((note) => DEPARTED_NOTE_RE.test(note));
}

/** Contacts that can actually receive an email. */
export function contactsWithEmail(contacts: Contact[]): Contact[] {
	return contacts.filter(
		(contact) => !isDepartedContact(contact) && contact.emails.length > 0,
	);
}

/** 联系人里状态不是「失效」的邮箱，保持原顺序；已离职联系人没有可用邮箱。 */
export function usableEmails(contact: Contact): string[] {
	if (isDepartedContact(contact)) return [];
	const blocked = new Set(
		(contact.statuses ?? [])
			.filter(
				(mark) => mark.kind === "email" && isInvalidStatus(mark.status),
			)
			.map((mark) => mark.value),
	);
	return contact.emails.filter(
		(address) => !blocked.has(normalizeEmailAddress(address)),
	);
}

function emailDomainOf(address: string): string {
	const at = address.lastIndexOf("@");
	return at < 0 ? "" : address.slice(at + 1).trim().toLowerCase();
}

/** 邮箱域名与公司域名相同，或互为点号边界的子域（不区分大小写）。 */
export function emailMatchesCompanyDomain(
	email: string,
	companyDomain: string,
): boolean {
	const emailDomain = emailDomainOf(email);
	const domain = companyDomain
		.trim()
		.toLowerCase()
		.replace(/^www\./, "")
		.replace(/\.$/, "");
	if (!emailDomain || !domain) return false;
	return (
		emailDomain === domain ||
		emailDomain.endsWith(`.${domain}`) ||
		domain.endsWith(`.${emailDomain}`)
	);
}

function dedupeEmails(emails: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of emails) {
		const address = raw.trim();
		if (!address) continue;
		const key = address.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(address);
	}
	return out;
}

/**
 * 主收件人 + 抄送名单：
 * - 主收件人取第一个域名匹配公司官网域名的可用邮箱，没有官网或无匹配时退回第一个可用邮箱；
 * - 其余可用邮箱按原顺序、不区分大小写去重后全部抄送。
 */
export function selectPrimaryAndCcEmails(
	contact: Contact,
	companyDomain?: string | null,
): { primary: string; cc: string[] } {
	const usable = dedupeEmails(usableEmails(contact));
	if (usable.length === 0) return { primary: "", cc: [] };
	const domain = (companyDomain ?? "").trim();
	const matched = domain
		? usable.find((address) => emailMatchesCompanyDomain(address, domain))
		: undefined;
	const primary = matched ?? usable[0]!;
	const cc = usable.filter(
		(address) => address.toLowerCase() !== primary.toLowerCase(),
	);
	return { primary, cc };
}

/** 某联系人除主收件人外的其余可用邮箱（抄送名单）。 */
export function ccEmailsForPrimary(
	contact: Contact,
	primaryEmail: string,
): string[] {
	const usable = dedupeEmails(usableEmails(contact));
	const key = primaryEmail.trim().toLowerCase();
	return usable.filter((address) => address.toLowerCase() !== key);
}

/** 某个联系方式行的状态；没被标记返回 null。 */
export function statusOf(
	contact: Contact,
	target: { kind: ContactStatusKind; value: string },
): ContactStatusValue | null {
	const value = normalizeStatusValue(target.kind, target.value);
	if (!value) return null;
	const mark = (contact.statuses ?? []).find(
		(item) => item.kind === target.kind && item.value === value,
	);
	return mark ? mark.status : null;
}

/** 某个邮箱的状态；没被标记返回 null。 */
export function emailStatusOf(
	contact: Contact,
	email: string | null | undefined,
): ContactStatusValue | null {
	return statusOf(contact, { kind: "email", value: email ?? "" });
}

/** 状态不是「失效」的电话，保持原顺序；已离职联系人没有可用电话。 */
export function usablePhones(contact: Contact): string[] {
	if (isDepartedContact(contact)) return [];
	const blocked = new Set(
		(contact.statuses ?? [])
			.filter(
				(mark) => mark.kind === "phone" && isInvalidStatus(mark.status),
			)
			.map((mark) => mark.value),
	);
	return contact.phones.filter(
		(phone) => !blocked.has(normalizeStatusValue("phone", phone)),
	);
}

/** 状态不是「失效」的链接，保持原顺序；已离职联系人没有可用链接。 */
export function usableLinks(contact: Contact): string[] {
	if (isDepartedContact(contact)) return [];
	const blocked = new Set(
		(contact.statuses ?? [])
			.filter(
				(mark) => mark.kind === "link" && isInvalidStatus(mark.status),
			)
			.map((mark) => mark.value),
	);
	return contact.links.filter(
		(link) => !blocked.has(normalizeStatusValue("link", link)),
	);
}

/** 这条渠道能不能用：没有状态标签或不是「失效」。 */
export function isChannelUsable(channel: ContactChannel): boolean {
	const status = channel.status ?? null;
	return status === null ? true : !isInvalidStatus(status);
}

/** 状态不是「失效」的渠道，保持原顺序；已离职联系人没有可用渠道。 */
export function usableChannels(contact: Contact): ContactChannel[] {
	if (isDepartedContact(contact)) return [];
	return (contact.channels ?? []).filter(isChannelUsable);
}

/** 某个邮箱被标了失效状态时返回该状态；否则 null。 */
export function invalidStatusOf(
	contact: Contact,
	email: string | null | undefined,
): ContactStatusValue | null {
	const status = emailStatusOf(contact, email);
	return status && isInvalidStatus(status) ? status : null;
}

/** 还有可用邮箱的联系人（已离职的排除）。 */
export function contactsWithUsableEmail(contacts: Contact[]): Contact[] {
	return contacts.filter((contact) => usableEmails(contact).length > 0);
}

/**
 * 有效联系人：还有可用邮箱，或有带 `#Contact/…` 标签的渠道。
 * 只有电话 / 链接（没有 `#Contact` 标签）的不算有效；
 * 备注标记离职的联系人直接不算有效。
 */
export function isUsableContact(contact: Contact): boolean {
	if (isDepartedContact(contact)) return false;
	return (
		usableEmails(contact).length > 0 ||
		usableChannels(contact).length > 0
	);
}

export interface ContactCounts {
	/** 有效联系人数量（有可用邮箱或带 `#Contact` 标签的渠道）。 */
	usable: number;
	/** 解析出的联系人条目总数（不含备注标记离职的）。 */
	total: number;
}

/** 数一份客户笔记的联系人：有效数 + 总条目数；已离职（备注含「离职」）不计入。 */
export function countContacts(contacts: Contact[]): ContactCounts {
	const active = contacts.filter((contact) => !isDepartedContact(contact));
	return {
		usable: active.filter(isUsableContact).length,
		total: active.length,
	};
}

/** 按联系渠道统计联系人数量（同一人可同时计入多个渠道）。 */
export interface ContactReachCounts {
	email: number;
	whatsapp: number;
	linkedin: number;
}

export function emptyContactReachCounts(): ContactReachCounts {
	return { email: 0, whatsapp: 0, linkedin: 0 };
}

export function addContactReachCounts(
	left: ContactReachCounts,
	right: ContactReachCounts,
): ContactReachCounts {
	return {
		email: left.email + right.email,
		whatsapp: left.whatsapp + right.whatsapp,
		linkedin: left.linkedin + right.linkedin,
	};
}

/**
 * 数联系人里可用的邮箱 / WhatsApp / LinkedIn 触达人数。
 * 除邮箱外，只有显式带 `#Contact/...` 标签（且未失效）的渠道才算已可联系；
 * 普通电话、普通 LinkedIn 链接没有标签时不计入，也不会被联系。
 */
export function countContactReach(contacts: Contact[]): ContactReachCounts {
	const counts = emptyContactReachCounts();
	for (const contact of contacts) {
		if (isDepartedContact(contact)) continue;
		if (usableEmails(contact).length > 0) counts.email++;
		const channels = usableChannels(contact);
		if (channels.some((channel) => channelKey(channel.tag) === "whatsapp")) {
			counts.whatsapp++;
		}
		if (channels.some((channel) => channelKey(channel.tag) === "linkedin")) {
			counts.linkedin++;
		}
	}
	return counts;
}

/** 生成确认弹窗里的统计文案；为 0 的渠道不显示。 */
export function describeContactReachCounts(
	counts: ContactReachCounts,
): string[] {
	const lines: string[] = [];
	if (counts.email > 0) lines.push(`邮箱联系：${counts.email} 人`);
	if (counts.whatsapp > 0) lines.push(`WhatsApp 联系：${counts.whatsapp} 人`);
	if (counts.linkedin > 0) lines.push(`领英联系：${counts.linkedin} 人`);
	return lines;
}

/** 某个邮箱是否被标了 `#联系状态/有效沟通`。 */
export function isEffectiveEmail(
	contact: Contact,
	email: string | null | undefined,
): boolean {
	return emailStatusOf(contact, email) === EFFECTIVE_CONTACT_STATUS;
}

/**
 * 联系人区段里是否至少有一行带 `#联系状态/有效沟通` 标签（邮箱 / 电话 /
 * 链接 / 其它渠道任一类型都算）；只看标签，不看客户进度字段。
 */
export function hasEffectiveContactStatus(contacts: Contact[]): boolean {
	return contacts.some((contact) =>
		(contact.statuses ?? []).some(
			(mark) => mark.status === EFFECTIVE_CONTACT_STATUS,
		),
	);
}

/** Return the raw `## Contact` / `## 联系人` section, or an empty string. */
export function extractContactSection(markdown: string): string {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		if (HEADING_RE.test(lines[i] ?? "")) {
			start = i;
			break;
		}
	}
	if (start < 0) return "";
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (SECTION_END_RE.test(lines[i] ?? "")) {
			end = i;
			break;
		}
	}
	return lines.slice(start, end).join("\n").trim();
}

/** Remove the YAML frontmatter block from a note body. */
export function stripFrontmatter(markdown: string): string {
	const text = markdown.replace(/\r\n?/g, "\n");
	if (!text.startsWith("---")) return text;
	const end = text.indexOf("\n---", 3);
	if (end < 0) return text;
	const after = text.indexOf("\n", end + 4);
	return after < 0 ? "" : text.slice(after + 1);
}

export function findContact(
	contacts: Contact[],
	contactId: string | null | undefined,
): Contact | null {
	if (!contactId) return null;
	return contacts.find((contact) => contact.id === contactId) ?? null;
}

/** 根据已落盘邮件里的邮箱/联系人原文找到原联系人（重新生成用）。 */
export function findContactByEmail(
	contacts: Contact[],
	email: string | null | undefined,
	contactRaw?: string | null,
): Contact | null {
	const normalizedEmail = (email ?? "").trim().toLowerCase();
	if (normalizedEmail) {
		const byEmail = contacts.find((contact) =>
			contact.emails.some(
				(address) => address.toLowerCase() === normalizedEmail,
			),
		);
		if (byEmail) return byEmail;
	}
	const raw = (contactRaw ?? "").trim();
	if (!raw) return null;
	return (
		contacts.find((contact) => contact.raw.trim() === raw) ?? null
	);
}
