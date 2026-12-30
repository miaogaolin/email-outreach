import {
	MAX_INBOX_PICK_ENTRIES,
	emptyInboxPickState,
	lastPickedEmail,
	parseInboxPickState,
	rememberInboxPick,
	serializeInboxPickState,
} from "../src/core/inbox-pick-state";
import { assertEqual, suite, test } from "./harness";

suite("插入邮件上次选择");

test("记住、读取与规范化", () => {
	let state = emptyInboxPickState();
	assertEqual(lastPickedEmail(state, "客户/A.md"), null, "没记录返回 null");
	state = rememberInboxPick(state, "客户/A.md", "Zhang@Example.com");
	assertEqual(
		lastPickedEmail(state, "客户/A.md"),
		"zhang@example.com",
		"地址转小写保存",
	);
	const roundTrip = parseInboxPickState(serializeInboxPickState(state));
	assertEqual(
		lastPickedEmail(roundTrip, "客户/A.md"),
		"zhang@example.com",
		"往返一致",
	);
	state = rememberInboxPick(state, "客户/A.md", "li@example.com");
	assertEqual(
		lastPickedEmail(state, "客户/A.md"),
		"li@example.com",
		"同一客户覆盖成最新一次",
	);
});

test("脏数据当空状态、条数上限", () => {
	assertEqual(
		Object.keys(parseInboxPickState("not json").byCustomer).length,
		0,
		"坏 JSON 返回空状态",
	);
	assertEqual(
		Object.keys(parseInboxPickState('{"byCustomer":{"a.md":""," b.md ":42}}').byCustomer)
			.length,
		0,
		"空邮箱与非字符串丢掉",
	);
	let state = emptyInboxPickState();
	for (let i = 0; i < MAX_INBOX_PICK_ENTRIES + 5; i++) {
		state = rememberInboxPick(state, `客户/${i}.md`, `a${i}@example.com`);
	}
	const keys = Object.keys(state.byCustomer);
	assertEqual(keys.length, MAX_INBOX_PICK_ENTRIES, "只留最近若干条");
	assertEqual(lastPickedEmail(state, "客户/0.md"), null, "最旧的被丢掉");
	assertEqual(
		lastPickedEmail(state, `客户/${MAX_INBOX_PICK_ENTRIES + 4}.md`),
		`a${MAX_INBOX_PICK_ENTRIES + 4}@example.com`,
		"最新的还在",
	);
});
