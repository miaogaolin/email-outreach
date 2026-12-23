import {
	CONTACT_NAME_OPTIONS,
	canonicalContactName,
	contactNameForPrompt,
	contactNameKind,
	isReservedContactName,
} from "../src/core/contact-name";
import { suite, test, assert, assertEqual } from "./harness";

suite("contact-name");

test("两个常用选项是写入端唯一使用的规范写法", () => {
	assertEqual(CONTACT_NAME_OPTIONS, ["无姓名", "官网公共"], "常用选项");
	assertEqual(contactNameKind("官网公共"), "generic", "官网公共");
	assertEqual(contactNameKind("无姓名"), "missing", "无姓名");
});

test("别名只在读取端识别", () => {
	for (const name of ["官网公共邮箱", "公共邮箱", "公司公共邮箱"]) {
		assertEqual(contactNameKind(name), "generic", `${name} 算官网公共`);
	}
	for (const name of ["未具名", "未命名联系人"]) {
		assertEqual(contactNameKind(name), "missing", `${name} 算无姓名`);
	}
	assertEqual(canonicalContactName("官网公共邮箱"), "官网公共", "别名归一成规范写法");
	assertEqual(canonicalContactName("未具名"), "无姓名", "别名归一成规范写法");
});

test("空姓名、旧数据的邮箱名一律算无姓名", () => {
	for (const name of ["", "   ", null, undefined, "info@acme.com", "sales@factory.co.kr"]) {
		assertEqual(contactNameKind(name), "missing", `${String(name)} 算无姓名`);
	}
	assertEqual(contactNameForPrompt("info@acme.com"), "", "给 AI 的姓名是空串");
	assertEqual(canonicalContactName("info@acme.com"), "无姓名", "旧数据回填成无姓名");
});

test("真实姓名仍是 person，不被保留字误伤", () => {
	for (const name of ["Don Swope", "Ana Lopez", "官网销售", "Mary Ann Gallaway"]) {
		assertEqual(contactNameKind(name), "person", `${name} 是真人`);
		assert(!isReservedContactName(name), `${name} 不是保留字`);
		assertEqual(contactNameForPrompt(name), name, `${name} 原样给 AI`);
	}
	assertEqual(contactNameForPrompt("  官网公共  "), "", "保留字不给 AI 当人名");
	assertEqual(canonicalContactName(" Don Swope "), "Don Swope", "真人姓名原样回填");
});
