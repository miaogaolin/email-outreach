/**
 * 联系人姓名保留字：不知道对方姓名时，姓名栏可以写这两个词之一。
 *
 * - `官网公共`：公司公共邮箱 / 官网表单这类不知道具体是谁的联系人；
 * - `无姓名`：只知道电话 / 渠道、没有姓名的人。
 *
 * 文件里就写这两个词（首行仍是 `- 姓名(岗位) 备注`），不新增字段和标签；
 * 读到非真人姓名时，提示词里会以对方公司 / 团队称呼，不让 AI 编造人名。
 */
export type ContactNameKind = "person" | "generic" | "missing";

/** 写入端正使用的规范写法。 */
export const GENERIC_CONTACT_NAME = "官网公共";
export const MISSING_CONTACT_NAME = "无姓名";
/** 姓名输入框的下拉常用选项（写进文件的就是这两个词）。 */
export const CONTACT_NAME_OPTIONS = [MISSING_CONTACT_NAME, GENERIC_CONTACT_NAME];

/** 读取端认的写法（含别名），一律按整串姓名精确匹配。 */
const GENERIC_NAMES = new Set(["官网公共", "官网公共邮箱", "公共邮箱", "公司公共邮箱"]);
const MISSING_NAMES = new Set(["无姓名", "未具名", "未命名联系人"]);

const EMAIL_LIKE_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** 把姓名归为真人 / 官网公共 / 无姓名。空名字与「名字其实是邮箱」都算无姓名。 */
export function contactNameKind(name: string | null | undefined): ContactNameKind {
	const value = (name ?? "").trim().replace(/\s+/g, " ");
	if (!value) return "missing";
	if (MISSING_NAMES.has(value)) return "missing";
	if (GENERIC_NAMES.has(value)) return "generic";
	// 旧解析端在姓名为空时会用首个邮箱当名字，这里一并当无姓名处理。
	if (EMAIL_LIKE_RE.test(value)) return "missing";
	return "person";
}

/** 姓名是不是保留字（`官网公共` / `无姓名` 及其别名）。 */
export function isReservedContactName(name: string | null | undefined): boolean {
	return contactNameKind(name) !== "person";
}

/** 给 AI 的姓名：非真人一律给空串，避免它把保留字当人名去称呼。 */
export function contactNameForPrompt(name: string | null | undefined): string {
	return contactNameKind(name) === "person" ? (name ?? "").trim() : "";
}

/**
 * 回填到编辑表单里的姓名：保留字（含别名、「名字其实是邮箱」的旧数据）统一成规范写法，
 * 真人姓名原样保留。
 */
export function canonicalContactName(name: string | null | undefined): string {
	const kind = contactNameKind(name);
	if (kind === "generic") return GENERIC_CONTACT_NAME;
	if (kind === "missing") return MISSING_CONTACT_NAME;
	return (name ?? "").trim();
}
