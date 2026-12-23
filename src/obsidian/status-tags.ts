/**
 * 把客户笔记联系人区段里的旧状态标签 `#邮箱状态/…` 迁移成 `#联系状态/…`。
 *
 * 幂等：已经迁移过的、没有联系人区段、或区段里没有旧标签的文件都不写盘。
 * 只改联系人区段，区段外与其它文本一概不动。
 */

import { migrateEmailStatusTagsInContent } from "../core/contact-status";
import type { CustomerRecord } from "../core/types";
import type { VaultAdapter } from "./vault-adapter";

/** 返回实际改写的客户笔记数量。 */
export async function migrateContactStatusTags(
	adapter: VaultAdapter,
	records: readonly CustomerRecord[],
): Promise<number> {
	let migrated = 0;
	for (const record of records) {
		let content: string;
		try {
			content = await adapter.read(record.path);
		} catch (error) {
			console.warn(
				"[email-outreach] 读取客户笔记失败",
				record.path,
				error,
			);
			continue;
		}
		const result = migrateEmailStatusTagsInContent(content);
		if (!result.changed || result.content === content) continue;
		try {
			await adapter.write(record.path, result.content);
			migrated++;
		} catch (error) {
			console.warn(
				"[email-outreach] 迁移联系状态标签失败",
				record.path,
				error,
			);
		}
	}
	return migrated;
}
