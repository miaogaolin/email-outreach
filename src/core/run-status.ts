import type {
	CustomerDevStatus,
	CustomerDevStatusKind,
	DevStatusMap,
	RunStatusFile,
} from "./types";

const KINDS: CustomerDevStatusKind[] = [
	"generated",
	"no_contact",
	"no_suitable",
	"failed",
];

export function isDevStatusKind(value: unknown): value is CustomerDevStatusKind {
	return (
		typeof value === "string" &&
		(KINDS as string[]).includes(value)
	);
}

export function statusLabel(status: CustomerDevStatus): string {
	switch (status.kind) {
		case "generated": {
			const greetings = status.greetingCount ?? 0;
			if (greetings > 0) {
				const parts: string[] = [];
				if (status.emailCount > 0) parts.push(`已生成 ${status.emailCount} 封`);
				parts.push(`破冰文案 ${greetings} 条`);
				return parts.join("，");
			}
			return `已生成 ${status.emailCount} 封`;
		}
		case "no_contact":
			return "无可用联系人";
		case "no_suitable":
			return "未找到合适联系人";
		case "failed":
			return "执行失败";
	}
}

export function statusLevel(
	status: CustomerDevStatus,
): "ok" | "warn" | "error" {
	switch (status.kind) {
		case "generated":
			return "ok";
		case "failed":
			return "error";
		default:
			return "warn";
	}
}

export function statusNeedsAttention(status: CustomerDevStatus): boolean {
	return status.kind !== "generated";
}

export interface RunStatusSummary {
	generatedCustomers: number;
	generatedEmailCount: number;
	/** 本次生成的渠道破冰文案条数（旧状态没有该字段）。 */
	greetingCount: number;
	noContact: number;
	noSuitable: number;
	failed: number;
	attention: CustomerDevStatus[];
}

export function summarizeRunStatuses(map: DevStatusMap): RunStatusSummary {
	const summary: RunStatusSummary = {
		generatedCustomers: 0,
		generatedEmailCount: 0,
		greetingCount: 0,
		noContact: 0,
		noSuitable: 0,
		failed: 0,
		attention: [],
	};
	for (const status of Object.values(map)) {
		switch (status.kind) {
			case "generated":
				summary.generatedCustomers++;
				summary.generatedEmailCount += status.emailCount;
				summary.greetingCount += status.greetingCount ?? 0;
				break;
			case "no_contact":
				summary.noContact++;
				break;
			case "no_suitable":
				summary.noSuitable++;
				break;
			case "failed":
				summary.failed++;
				break;
		}
		if (statusNeedsAttention(status)) summary.attention.push(status);
	}
	summary.attention.sort((a, b) =>
		a.customerName.localeCompare(b.customerName, "zh-CN"),
	);
	return summary;
}

function parseStatus(value: unknown): CustomerDevStatus | null {
	if (typeof value !== "object" || value === null) return null;
	const record = value as Record<string, unknown>;
	const kind = record.kind;
	if (!isDevStatusKind(kind)) return null;
	const customerName =
		typeof record.customerName === "string" ? record.customerName.trim() : "";
	if (!customerName) return null;
	const rawCount = Number(record.emailCount);
	const emailCount = Number.isFinite(rawCount) && rawCount >= 0
		? Math.floor(rawCount)
		: 0;
	const message = typeof record.message === "string" ? record.message : "";
	const at = typeof record.at === "string" ? record.at : "";
	const rawGreetings = Number(record.greetingCount);
	const greetingCount =
		Number.isFinite(rawGreetings) && rawGreetings > 0
			? Math.floor(rawGreetings)
			: undefined;
	return greetingCount === undefined
		? { kind, customerName, emailCount, message, at }
		: { kind, customerName, emailCount, greetingCount, message, at };
}

/**
 * 解析「客户路径 → 上次尝试结果」的 map。
 * 坏条目跳过；结构不是对象时返回空 map。
 */
export function parseDevStatusMap(value: unknown): DevStatusMap {
	const customers: DevStatusMap = {};
	if (
		typeof value !== "object" ||
		value === null ||
		Array.isArray(value)
	) {
		return customers;
	}
	for (const [path, raw] of Object.entries(
		value as Record<string, unknown>,
	)) {
		if (!path.trim()) continue;
		const status = parseStatus(raw);
		if (status) customers[path] = status;
	}
	return customers;
}

/** 按客户合并：本次出现的客户覆盖自己的旧记录，未出现的保留。 */
export function mergeDevStatuses(
	base: DevStatusMap,
	updates: DevStatusMap,
): DevStatusMap {
	return { ...base, ...updates };
}

/**
 * 读取 `.state/customer-status.json`。
 * 文件不存在或结构不对返回 null，让调用方决定是否用 last-run 做升级种子。
 */
export function parseCustomerStatusFile(value: unknown): DevStatusMap | null {
	let data = value;
	if (typeof value === "string") {
		try {
			data = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (typeof data !== "object" || data === null) return null;
	const customersRaw = (data as Record<string, unknown>).customers;
	if (
		typeof customersRaw !== "object" ||
		customersRaw === null ||
		Array.isArray(customersRaw)
	) {
		return null;
	}
	return parseDevStatusMap(customersRaw);
}

/**
 * 读取 `.state/last-run.json`。
 * 接受已解析对象或 JSON 字符串；任何不合法内容都返回 null，避免坏状态影响列表。
 */
export function parseRunStatusFile(value: unknown): RunStatusFile | null {
	let data = value;
	if (typeof value === "string") {
		try {
			data = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (typeof data !== "object" || data === null) return null;
	const record = data as Record<string, unknown>;
	const at = typeof record.at === "string" ? record.at : "";
	const customersRaw = record.customers;
	if (
		typeof customersRaw !== "object" ||
		customersRaw === null ||
		Array.isArray(customersRaw)
	) {
		return null;
	}
	return { at, customers: parseDevStatusMap(customersRaw) };
}
