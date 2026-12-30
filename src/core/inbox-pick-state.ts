/**
 * 「插入收件箱邮件」弹窗的上次选择（`.state/inbox-pick.json`）。
 *
 * 记「客户笔记路径 → 上次选的邮箱地址」，下次打开同一客户的弹窗时默认选中它。
 * 只留最近 `MAX_INBOX_PICK_ENTRIES` 条；解析不了的脏数据一律当空状态。
 */

export const INBOX_PICK_FILE_NAME = "inbox-pick.json";
export const MAX_INBOX_PICK_ENTRIES = 200;

export interface InboxPickState {
	/** key = 客户笔记路径（normalize 后的相对路径），value = 邮箱地址。 */
	byCustomer: Record<string, string>;
}

export function emptyInboxPickState(): InboxPickState {
	return { byCustomer: {} };
}

function normalizeEmail(value: unknown): string {
	return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** 解析 `.state/inbox-pick.json`；失败或格式不对返回空状态。 */
export function parseInboxPickState(raw: string | null): InboxPickState {
	if (!raw) return emptyInboxPickState();
	try {
		const data = JSON.parse(raw) as Record<string, unknown>;
		const source = (data?.["byCustomer"] ?? {}) as Record<string, unknown>;
		const byCustomer: Record<string, string> = {};
		for (const [key, value] of Object.entries(source)) {
			const path = key.trim();
			const email = normalizeEmail(value);
			if (!path || !email) continue;
			byCustomer[path] = email;
		}
		return { byCustomer };
	} catch {
		return emptyInboxPickState();
	}
}

export function serializeInboxPickState(state: InboxPickState): string {
	return `${JSON.stringify({ version: 1, byCustomer: state.byCustomer }, null, 2)}\n`;
}

/** 上次给这个客户选的邮箱；没有返回 null。 */
export function lastPickedEmail(
	state: InboxPickState,
	customerPath: string,
): string | null {
	const key = (customerPath ?? "").trim();
	if (!key) return null;
	return state.byCustomer[key] ?? null;
}

/** 记住这次选的邮箱；放回末尾（最近使用），超过上限丢最旧的。 */
export function rememberInboxPick(
	state: InboxPickState,
	customerPath: string,
	email: string,
): InboxPickState {
	const key = (customerPath ?? "").trim();
	const value = normalizeEmail(email);
	if (!key || !value) return state;
	const byCustomer: Record<string, string> = { ...state.byCustomer };
	delete byCustomer[key];
	byCustomer[key] = value;
	const entries = Object.entries(byCustomer);
	const trimmed = entries.slice(
		Math.max(0, entries.length - MAX_INBOX_PICK_ENTRIES),
	);
	return { byCustomer: Object.fromEntries(trimmed) };
}
