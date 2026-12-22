import { AI_FILE_SUFFIX } from "../core/filenames";
import type { CustomerRecord } from "../core/types";
import { parseSingleWikilink, shortLinkTarget, toWikilink } from "../core/wikilinks";
import type { VaultAdapter } from "./vault-adapter";

/**
 * 把客户属性里带目录的 AI 开发信息双链改成短双链（`[[X - AI开发信息]]`）。
 * 幂等：已经是短链、解析不到文件、或同名冲突（短链解析不回同一个文件）时都不改。
 * 返回实际改写的客户数量。
 */
export async function migrateAILinks(
	adapter: VaultAdapter,
	records: readonly CustomerRecord[],
	propertyName: string,
): Promise<number> {
	let migrated = 0;
	for (const record of records) {
		const raw = record.fm[propertyName];
		if (typeof raw !== "string") continue;
		const target = parseSingleWikilink(raw);
		if (!target || !target.includes("/")) continue;
		const resolved = adapter.resolveLinkPath(target, record.path);
		if (!resolved || !resolved.toLowerCase().endsWith(".md")) continue;
		const base = (resolved.split("/").pop() ?? "").replace(/\.md$/i, "");
		if (!base.endsWith(AI_FILE_SUFFIX)) continue;
		const short = shortLinkTarget(resolved, (candidate) =>
			adapter.resolveLinkPath(candidate, record.path),
		);
		if (short.includes("/") || short === target) continue;
		try {
			await adapter.updateFrontmatter(record.path, (frontmatter) => {
				frontmatter[propertyName] = toWikilink(short);
			});
			migrated++;
		} catch (error) {
			console.warn(
				"[email-outreach] 迁移客户属性双链失败",
				record.path,
				error,
			);
		}
	}
	return migrated;
}
