/**
 * 失效邮箱索引：把客户笔记 `## Contact` / `## 联系人` 区段里带失效状态标签
 * （`#联系状态/失效|不存在|已满|拒收`）的邮箱按客户缓存起来，给列表徽标、统计、
 * 到期队列筛选用；发送 / 验收 / 重新生成前仍会重读该客户笔记复核。
 *
 * 唯一真源是笔记里的标签，这里只是缓存：笔记不存在或没有联系人区段
 * 就等于「该客户没有失效邮箱」，不会阻挠任何操作。
 */

import { parseContacts } from "../core/contact-parser";
import {
	isInvalidStatus,
	type ContactStatusValue,
} from "../core/contact-status";
import type { Settings } from "./settings";
import type { VaultAdapter } from "./vault-adapter";

export interface InvalidEmailIndexHost {
	getSettings(): Settings;
	adapter: VaultAdapter;
}

export class InvalidEmailIndex {
	/** 客户笔记路径 → (小写邮箱 → 失效状态)。 */
	private byPath = new Map<string, Map<string, ContactStatusValue>>();
	/** 客户笔记文件名（不含 .md）→ 同上；同名冲突时第一条生效。 */
	private byName = new Map<string, Map<string, ContactStatusValue>>();

	constructor(private host: InvalidEmailIndexHost) {}

	/** 解析一份客户笔记里的失效邮箱（只收失效状态，「有效沟通」不算）。 */
	private static scan(content: string): Map<string, ContactStatusValue> {
		const map = new Map<string, ContactStatusValue>();
		for (const contact of parseContacts(content).contacts) {
			for (const mark of contact.statuses ?? []) {
				if (mark.kind !== "email") continue;
				if (!isInvalidStatus(mark.status)) continue;
				const email = mark.value;
				if (!email || map.has(email)) continue;
				map.set(email, mark.status);
			}
		}
		return map;
	}

	/** 全量重建（插件启动、切目录、批量后调用）。 */
	async refresh(): Promise<void> {
		const dir = this.host.getSettings().customerDir.trim();
		this.byPath = new Map();
		this.byName = new Map();
		if (!dir) return;
		for (const file of this.host.adapter.listMarkdown(dir)) {
			await this.refreshFile(file.path);
		}
	}

	/** 只重解析一份客户笔记；文件已不存在时从索引里摘掉。 */
	async refreshFile(path: string): Promise<void> {
		const name = path.split("/").pop()?.replace(/\.md$/i, "") ?? "";
		this.byPath.delete(path);
		if (name) this.byName.delete(name);
		if (!this.host.adapter.exists(path)) return;
		let content: string;
		try {
			content = await this.host.adapter.read(path);
		} catch (error) {
			console.error("[email-outreach] 读取客户笔记失败", path, error);
			return;
		}
		const found = InvalidEmailIndex.scan(content);
		this.byPath.set(path, found);
		if (name && !this.byName.has(name)) this.byName.set(name, found);
	}

	/** 按客户笔记路径查（读的是索引；需要最新请先 refreshFile）。 */
	statusInFile(
		path: string,
		email: string | null | undefined,
	): ContactStatusValue | null {
		const target = (email ?? "").trim().toLowerCase();
		if (!target) return null;
		return this.byPath.get(path)?.get(target) ?? null;
	}

	/** 按客户名查（邮件列表行的 `customerName` 就是客户笔记文件名）。 */
	statusForCustomer(
		customerName: string,
		email: string | null | undefined,
	): ContactStatusValue | null {
		const target = (email ?? "").trim().toLowerCase();
		if (!target) return null;
		const name = customerName.trim();
		if (!name) return null;
		return this.byName.get(name)?.get(target) ?? null;
	}

	/** 直接读盘检查某份客户笔记（发送 / 验收 / 重新生成的权威判定）。 */
	async readStatusFromFile(
		path: string,
		email: string | null | undefined,
	): Promise<ContactStatusValue | null> {
		const target = (email ?? "").trim().toLowerCase();
		if (!target) return null;
		if (!this.host.adapter.exists(path)) return null;
		let content: string;
		try {
			content = await this.host.adapter.read(path);
		} catch (error) {
			console.error("[email-outreach] 读取客户笔记失败", path, error);
			return null;
		}
		return InvalidEmailIndex.scan(content).get(target) ?? null;
	}

	/** 全部客户笔记里出现过的失效邮箱（仅用于统计/自检，不用于跳过发送）。 */
	allMarks(): Array<{ email: string; status: ContactStatusValue }> {
		const out: Array<{ email: string; status: ContactStatusValue }> = [];
		const seen = new Set<string>();
		for (const map of this.byPath.values()) {
			for (const [email, status] of map) {
				if (seen.has(email)) continue;
				seen.add(email);
				out.push({ email, status });
			}
		}
		return out;
	}
}
