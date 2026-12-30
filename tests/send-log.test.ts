import {
	latestFailureFor,
	parseSendLog,
	SEND_LOG_MAX_ENTRIES,
	serializeSendLogEntry,
	trimSendLog,
	truncateReply,
	type SendLogEntry,
} from "../src/core/send-log";
import { suite, test, assert, assertEqual } from "./harness";

function entry(overrides: Partial<SendLogEntry> = {}): SendLogEntry {
	return {
		at: "2026-12-10T14:30:00+08:00",
		trigger: "scheduled",
		filePath: "/out/客户.md",
		emailId: "001",
		to: ["buyer@example.com"],
		cc: [],
		attachmentCount: 2,
		warnings: ["附件找不到，已跳过：附件/x.pdf"],
		ok: true,
		stage: null,
		reply: "250 queued as 1",
		durationMs: 1200,
		error: null,
		...overrides,
	};
}

suite("发送日志");

test("序列化 → 解析往返", () => {
	const raw = serializeSendLogEntry(entry());
	const parsed = parseSendLog(raw);
	assertEqual(parsed.length, 1, "一条记录");
	assertEqual(parsed[0]?.emailId, "001", "邮件 ID");
	assertEqual(parsed[0]?.trigger, "scheduled", "触发来源");
	assertEqual(parsed[0]?.attachmentCount, 2, "附件数");
	assertEqual(parsed[0]?.ok, true, "成功标记");
});

test("坏行被跳过，不影响其它记录", () => {
	const raw = `${serializeSendLogEntry(entry())}not-json\n${serializeSendLogEntry(entry({ emailId: "002" }))}`;
	const parsed = parseSendLog(raw);
	assertEqual(parsed.map((item) => item.emailId), ["001", "002"], "跳过坏行");
});

test("服务器应答被截断，避免日志爆掉", () => {
	const long = "x".repeat(1000);
	const raw = serializeSendLogEntry(entry({ reply: long }));
	const parsed = parseSendLog(raw);
	const reply = parsed[0]?.reply ?? "";
	assert(reply.length <= 301, `长度 ${reply.length}`);
	assert(reply.endsWith("…"), "带省略号");
	assertEqual(truncateReply("  多  空格  "), "多 空格", "空白归一");
});

test("只保留最近 N 条", () => {
	const lines: string[] = [];
	for (let index = 1; index <= SEND_LOG_MAX_ENTRIES + 5; index++) {
		lines.push(serializeSendLogEntry(entry({ emailId: String(index) })));
	}
	const trimmed = trimSendLog(lines.join(""));
	const parsed = parseSendLog(trimmed);
	assertEqual(parsed.length, SEND_LOG_MAX_ENTRIES, "上限");
	assertEqual(parsed[parsed.length - 1]?.emailId, String(SEND_LOG_MAX_ENTRIES + 5), "保留最新的");
});

test("latestFailureFor 只找同一封邮件的失败记录", () => {
	const raw = [
		serializeSendLogEntry(entry({ ok: false, stage: "auth", error: "535 bad" })),
		serializeSendLogEntry(entry({ ok: true, stage: null, error: null })),
		serializeSendLogEntry(entry({ emailId: "002", ok: false, error: "other" })),
	].join("");
	const failure = latestFailureFor(raw, "/out/客户.md", "001");
	assert(failure !== null, "找到失败记录");
	assertEqual(failure?.stage, "auth", "阶段");
	assert(latestFailureFor(raw, "/out/客户.md", "999") === null, "其它邮件没有");
});

test("抄送字段可写入且旧日志缺省为空数组", () => {
	const raw = serializeSendLogEntry(
		entry({ cc: ["boss@acme.com", "sales@acme.com"] }),
	);
	assertEqual(
		parseSendLog(raw)[0]?.cc,
		["boss@acme.com", "sales@acme.com"],
		"cc 往返",
	);
	const legacy = JSON.stringify({
		at: "2026-12-10T14:30:00+08:00",
		trigger: "manual",
		filePath: "/out/客户.md",
		emailId: "001",
		to: ["buyer@example.com"],
		attachmentCount: 0,
		warnings: [],
		ok: true,
		stage: null,
		reply: "250 ok",
		durationMs: 1,
		error: null,
	});
	assertEqual(parseSendLog(`${legacy}\n`)[0]?.cc, [], "旧日志缺省为空数组");
});
