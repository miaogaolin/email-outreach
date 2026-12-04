import {
	channelDisplayLabel,
	isWhatsAppChannel,
	isWhatsAppLabel,
	whatsAppLink,
	whatsAppNumber,
} from "../src/core/channel-labels";
import { assert, assertEqual, suite, test } from "./harness";

suite("channel labels");

test("常见渠道缩写转可读名称", () => {
	assertEqual(channelDisplayLabel("#Contact/WA"), "WhatsApp", "WA");
	assertEqual(channelDisplayLabel("#Contact/whatsapp"), "WhatsApp", "小写 whatsapp");
	assertEqual(channelDisplayLabel("#Contact/LinkedIn"), "LinkedIn", "LinkedIn");
	assertEqual(channelDisplayLabel("#Contact/WeChat"), "WeChat", "WeChat");
	assertEqual(channelDisplayLabel("#Contact/wx"), "WeChat", "wx");
	assertEqual(channelDisplayLabel("#Contact/TG"), "Telegram", "TG");
	assertEqual(channelDisplayLabel("#Contact/FB"), "Facebook", "FB");
	assertEqual(channelDisplayLabel("#Contact/IG"), "Instagram", "IG");
	assertEqual(channelDisplayLabel("#Contact/X"), "X (Twitter)", "X");
	assertEqual(channelDisplayLabel("#Contact/Phone"), "Phone", "Phone");
});

test("未知后缀原样保留，空后缀回退", () => {
	assertEqual(channelDisplayLabel("#Contact/Signal"), "Signal", "未知后缀");
	assertEqual(channelDisplayLabel("#Contact"), "其它渠道", "无后缀");
	assertEqual(channelDisplayLabel("  #Contact/WA  "), "WhatsApp", "首尾空格");
});

test("只把 WA / WhatsApp 认成 WhatsApp 渠道", () => {
	assert(isWhatsAppChannel("#Contact/WA"), "WA");
	assert(isWhatsAppChannel("#Contact/whatsapp"), "whatsapp");
	assert(isWhatsAppChannel("  #Contact/WhatsApp  "), "首尾空格");
	assert(!isWhatsAppChannel("#Contact/LinkedIn"), "LinkedIn 不是");
	assert(!isWhatsAppChannel("#Contact/Phone"), "Phone 不是");
	assert(!isWhatsAppChannel(""), "空标签不是");
	assert(!isWhatsAppChannel("#Contact"), "无后缀不是");

	assert(isWhatsAppLabel("WhatsApp"), "渲染名 WhatsApp");
	assert(isWhatsAppLabel(" whatsapp "), "忽略大小写和空格");
	assert(!isWhatsAppLabel("LinkedIn"), "LinkedIn 不是");
});

test("wa.me 链接只保留号码数字", () => {
	assertEqual(whatsAppNumber("50487921620"), "50487921620", "纯数字");
	assertEqual(whatsAppNumber("+19185514828"), "19185514828", "去掉加号");
	assertEqual(
		whatsAppNumber("+52 55 1234 5678"),
		"525512345678",
		"去掉加号和空格",
	);
	assertEqual(
		whatsAppNumber("(504) 879-21620"),
		"50487921620",
		"去掉括号和连字符",
	);
	assertEqual(
		whatsAppNumber("50487921620 (备用)"),
		"50487921620",
		"取内容里的号码",
	);

	assertEqual(whatsAppLink("50487921620"), "https://wa.me/50487921620", "拼链接");
	assertEqual(whatsAppLink("12345"), null, "位数太少");
	assertEqual(whatsAppLink("号码见备注"), null, "不是号码");
	assertEqual(
		whatsAppLink("https://wa.me/50487921620"),
		null,
		"内容已是链接不再重复加",
	);
});
