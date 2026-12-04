import {
	channelDisplayLabel,
	findWhatsAppPhone,
	isWhatsAppChannel,
	isWhatsAppLabelLine,
	isWhatsAppTagText,
	mentionsWhatsApp,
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
});

test("识别渲染时的 WhatsApp 标签、标签行与任务标题", () => {
	assert(isWhatsAppTagText("- +51991851749 #Contact/WA"), "标签在号码后");
	assert(isWhatsAppTagText("#Contact/WhatsApp 号码"), "标签在前");
	assert(isWhatsAppTagText("+1 555 #contact/wa"), "大小写不敏感");
	assert(!isWhatsAppTagText("#Contact/LinkedIn"), "LinkedIn 不算");
	assert(!isWhatsAppTagText("#Contact/Wallet"), "前缀不同不算");

	assert(isWhatsAppLabelLine("- WhatsApp：51 957 011 912"), "旧格式渠道行");
	assert(isWhatsAppLabelLine("  whatsapp: +1 555"), "半角冒号、小写");
	assert(!isWhatsAppLabelLine("- 51 957 011 912"), "纯号码不是标签行");

	assert(mentionsWhatsApp("- [ ] [[c]] · WhatsApp 联系 张三 (@2026-12-03 22:30)"), "任务标题");
	assert(!mentionsWhatsApp("- [ ] [[c]] · LinkedIn 联系 张三"), "其它渠道不算");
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

test("findWhatsAppPhone 给出号码在文本里的位置", () => {
	const tagged = findWhatsAppPhone("- +51991851749 #Contact/WA");
	assert(tagged !== null, "应找到号码");
	assertEqual(tagged!.digits, "51991851749", "纯数字");
	assertEqual(tagged!.href, "https://wa.me/51991851749", "链接");
	assertEqual(
		"- +51991851749 #Contact/WA".slice(tagged!.start, tagged!.end),
		"+51991851749",
		"位置对应号码原文",
	);

	const label = findWhatsAppPhone("WhatsApp：51 957 011 912");
	assertEqual(label?.digits, "51957011912", "带空格");
	assertEqual(label?.start, 9, "位置从号码开始");

	assertEqual(findWhatsAppPhone("邮箱 ron@airgas.com"), null, "邮箱不是号码");
	assertEqual(findWhatsAppPhone("1234567890123456"), null, "超过 15 位");
});
