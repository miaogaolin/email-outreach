import { migrateAILinks } from "../src/obsidian/customer-links";
import type { CustomerRecord } from "../src/core/types";
import type { VaultAdapter } from "../src/obsidian/vault-adapter";
import { suite, test, assertEqual } from "./harness";

const AI_PATH = "4. AI Output/客户/Plusafe - AI开发信息.md";
const AI_TARGET = "4. AI Output/客户/Plusafe - AI开发信息";

function makeRecord(path: string, link: string): CustomerRecord {
	return {
		path,
		name: path.split("/").pop() ?? path,
		fm: { AI开发信息: link },
		tags: [],
		mtime: 0,
	};
}

function makeAdapter(resolutions: Record<string, string | null>): {
	adapter: VaultAdapter;
	writes: Array<{ path: string; value: string }>;
} {
	const writes: Array<{ path: string; value: string }> = [];
	const adapter = {
		resolveLinkPath(target: string): string | null {
			return resolutions[target] ?? null;
		},
		async updateFrontmatter(
			path: string,
			mutate: (fm: Record<string, unknown>) => void,
		): Promise<void> {
			const fm: Record<string, unknown> = { AI开发信息: "" };
			mutate(fm);
			writes.push({ path, value: String(fm["AI开发信息"]) });
		},
	} as unknown as VaultAdapter;
	return { adapter, writes };
}

suite("客户属性双链迁移");

test("带目录的 AI 开发信息双链被改成短链，且幂等", async () => {
	const { adapter, writes } = makeAdapter({
		[AI_TARGET]: AI_PATH,
		"Plusafe - AI开发信息": AI_PATH,
	});
	const records = [makeRecord("3. Project/客户/Plusafe.md", `"[[${AI_TARGET}]]"`)];
	assertEqual(await migrateAILinks(adapter, records, "AI开发信息"), 1, "改一个");
	assertEqual(
		writes,
		[{ path: "3. Project/客户/Plusafe.md", value: "[[Plusafe - AI开发信息]]" }],
		"写成短双链",
	);

	const again = [makeRecord("3. Project/客户/Plusafe.md", `"[[Plusafe - AI开发信息]]"`)];
	assertEqual(await migrateAILinks(adapter, again, "AI开发信息"), 0, "已经是短链不再改");
});

test("同名冲突（短链解析到别的文件）时保持原样", async () => {
	const { adapter, writes } = makeAdapter({
		[AI_TARGET]: AI_PATH,
		"Plusafe - AI开发信息": "归档/Plusafe - AI开发信息.md",
	});
	const records = [makeRecord("3. Project/客户/Plusafe.md", `"[[${AI_TARGET}]]"`)];
	assertEqual(await migrateAILinks(adapter, records, "AI开发信息"), 0, "不迁移");
	assertEqual(writes, [], "没有写入");
});

test("解析不到文件、非 AI 文件、空属性都不动", async () => {
	const { adapter, writes } = makeAdapter({});
	const records = [
		makeRecord("3. Project/客户/Plusafe.md", `"[[${AI_TARGET}]]"`),
		makeRecord("3. Project/客户/其它.md", ""),
		makeRecord("3. Project/客户/相对.md", `"[[../3. Project/客户/相对]]"`),
	];
	assertEqual(await migrateAILinks(adapter, records, "AI开发信息"), 0, "不迁移");
	assertEqual(writes, [], "没有写入");
});
