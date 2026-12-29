/**
 * 电话号码规范化：统一成带国际区号的 E.164 写法（`+` + 数字）。
 * 客户地区来自客户笔记 frontmatter 的 `地区`，用于给缺少 `+` 的本地号码补国家区号。
 */

interface DialEntry {
	dial: string;
	names: string[];
}

const DIAL_ENTRIES: DialEntry[] = [
	// 东亚
	{ dial: "86", names: ["中国", "china", "cn", "中华人民共和国"] },
	{ dial: "886", names: ["台湾", "taiwan", "tw"] },
	{ dial: "852", names: ["香港", "hong kong", "hk"] },
	{ dial: "853", names: ["澳门", "macau", "macao", "mo"] },
	{ dial: "81", names: ["日本", "japan", "jp"] },
	{ dial: "82", names: ["韩国", "南韩", "south korea", "korea", "kr"] },
	{ dial: "850", names: ["朝鲜", "north korea"] },
	{ dial: "976", names: ["蒙古", "mongolia", "mn"] },
	// 东南亚
	{ dial: "84", names: ["越南", "vietnam", "viet nam", "vn"] },
	{ dial: "66", names: ["泰国", "thailand", "th"] },
	{ dial: "62", names: ["印尼", "印度尼西亚", "indonesia", "id"] },
	{ dial: "60", names: ["马来西亚", "malaysia", "my"] },
	{ dial: "65", names: ["新加坡", "singapore", "sg"] },
	{ dial: "63", names: ["菲律宾", "philippines", "ph"] },
	{ dial: "855", names: ["柬埔寨", "cambodia", "kh"] },
	{ dial: "95", names: ["缅甸", "myanmar", "burma", "mm"] },
	{ dial: "856", names: ["老挝", "laos", "la"] },
	{ dial: "673", names: ["文莱", "brunei", "bn"] },
	// 南亚
	{ dial: "91", names: ["印度", "india", "in"] },
	{ dial: "92", names: ["巴基斯坦", "pakistan", "pk"] },
	{ dial: "880", names: ["孟加拉", "孟加拉国", "bangladesh", "bd"] },
	{ dial: "94", names: ["斯里兰卡", "sri lanka", "lk"] },
	{ dial: "977", names: ["尼泊尔", "nepal", "np"] },
	{ dial: "975", names: ["不丹", "bhutan", "bt"] },
	{ dial: "960", names: ["马尔代夫", "maldives", "mv"] },
	// 中亚 / 高加索
	{ dial: "7", names: ["哈萨克斯坦", "kazakhstan", "kz"] },
	{ dial: "998", names: ["乌兹别克斯坦", "uzbekistan", "uz"] },
	{ dial: "996", names: ["吉尔吉斯斯坦", "kyrgyzstan", "kg"] },
	{ dial: "992", names: ["塔吉克斯坦", "tajikistan", "tj"] },
	{ dial: "993", names: ["土库曼斯坦", "turkmenistan", "tm"] },
	{ dial: "994", names: ["阿塞拜疆", "azerbaijan", "az"] },
	{ dial: "995", names: ["格鲁吉亚", "georgia", "ge"] },
	{ dial: "374", names: ["亚美尼亚", "armenia", "am"] },
	// 中东
	{ dial: "90", names: ["土耳其", "turkey", "türkiye", "tr"] },
	{ dial: "972", names: ["以色列", "israel", "il"] },
	{ dial: "962", names: ["约旦", "jordan", "jo"] },
	{ dial: "966", names: ["沙特阿拉伯", "沙特", "saudi arabia", "sa"] },
	{ dial: "971", names: ["阿联酋", "uae", "united arab emirates", "ae", "迪拜"] },
	{ dial: "974", names: ["卡塔尔", "qatar", "qa"] },
	{ dial: "965", names: ["科威特", "kuwait", "kw"] },
	{ dial: "968", names: ["阿曼", "oman", "om"] },
	{ dial: "973", names: ["巴林", "bahrain", "bh"] },
	{ dial: "964", names: ["伊拉克", "iraq", "iq"] },
	{ dial: "98", names: ["伊朗", "iran", "ir"] },
	{ dial: "961", names: ["黎巴嫩", "lebanon", "lb"] },
	{ dial: "963", names: ["叙利亚", "syria", "sy"] },
	{ dial: "967", names: ["也门", "yemen", "ye"] },
	// 欧洲
	{ dial: "44", names: ["英国", "uk", "united kingdom", "england", "gb", "britain"] },
	{ dial: "353", names: ["爱尔兰", "ireland", "ie"] },
	{ dial: "33", names: ["法国", "france", "fr"] },
	{ dial: "49", names: ["德国", "germany", "de", "deutschland"] },
	{ dial: "39", names: ["意大利", "italy", "it"] },
	{ dial: "34", names: ["西班牙", "spain", "es"] },
	{ dial: "351", names: ["葡萄牙", "portugal", "pt"] },
	{ dial: "31", names: ["荷兰", "netherlands", "holland", "nl"] },
	{ dial: "32", names: ["比利时", "belgium", "be"] },
	{ dial: "352", names: ["卢森堡", "luxembourg", "lu"] },
	{ dial: "41", names: ["瑞士", "switzerland", "ch"] },
	{ dial: "43", names: ["奥地利", "austria", "at"] },
	{ dial: "46", names: ["瑞典", "sweden", "se"] },
	{ dial: "47", names: ["挪威", "norway", "no"] },
	{ dial: "45", names: ["丹麦", "denmark", "dk"] },
	{ dial: "358", names: ["芬兰", "finland", "fi"] },
	{ dial: "354", names: ["冰岛", "iceland", "is"] },
	{ dial: "48", names: ["波兰", "poland", "pl"] },
	{ dial: "420", names: ["捷克", "czech", "cz", "czechia"] },
	{ dial: "421", names: ["斯洛伐克", "slovakia", "sk"] },
	{ dial: "36", names: ["匈牙利", "hungary", "hu"] },
	{ dial: "40", names: ["罗马尼亚", "romania", "ro"] },
	{ dial: "359", names: ["保加利亚", "bulgaria", "bg"] },
	{ dial: "30", names: ["希腊", "greece", "gr"] },
	{ dial: "385", names: ["克罗地亚", "croatia", "hr"] },
	{ dial: "381", names: ["塞尔维亚", "serbia", "rs"] },
	{ dial: "386", names: ["斯洛文尼亚", "slovenia", "si"] },
	{ dial: "387", names: ["波黑", "波斯尼亚", "bosnia", "ba"] },
	{ dial: "382", names: ["黑山", "montenegro", "me"] },
	{ dial: "389", names: ["北马其顿", "macedonia", "mk"] },
	{ dial: "355", names: ["阿尔巴尼亚", "albania", "al"] },
	{ dial: "380", names: ["乌克兰", "ukraine", "ua"] },
	{ dial: "375", names: ["白俄罗斯", "belarus", "by"] },
	{ dial: "7", names: ["俄罗斯", "russia", "ru", "俄国"] },
	{ dial: "370", names: ["立陶宛", "lithuania", "lt"] },
	{ dial: "371", names: ["拉脱维亚", "latvia", "lv"] },
	{ dial: "372", names: ["爱沙尼亚", "estonia", "ee"] },
	{ dial: "373", names: ["摩尔多瓦", "moldova", "md"] },
	{ dial: "357", names: ["塞浦路斯", "cyprus", "cy"] },
	{ dial: "356", names: ["马耳他", "malta", "mt"] },
	// 北美
	{ dial: "1", names: ["美国", "usa", "us", "united states", "america"] },
	{ dial: "1", names: ["加拿大", "canada", "ca"] },
	// 拉美
	{ dial: "52", names: ["墨西哥", "mexico", "mx"] },
	{ dial: "55", names: ["巴西", "brazil", "br", "brasil"] },
	{ dial: "54", names: ["阿根廷", "argentina", "ar"] },
	{ dial: "56", names: ["智利", "chile", "cl"] },
	{ dial: "51", names: ["秘鲁", "peru", "pe"] },
	{ dial: "57", names: ["哥伦比亚", "colombia", "co"] },
	{ dial: "593", names: ["厄瓜多尔", "ecuador", "ec"] },
	{ dial: "591", names: ["玻利维亚", "bolivia", "bo"] },
	{ dial: "58", names: ["委内瑞拉", "venezuela", "ve"] },
	{ dial: "598", names: ["乌拉圭", "uruguay", "uy"] },
	{ dial: "595", names: ["巴拉圭", "paraguay", "py"] },
	{ dial: "592", names: ["圭亚那", "guyana", "gy"] },
	{ dial: "597", names: ["苏里南", "suriname", "sr"] },
	{ dial: "507", names: ["巴拿马", "panama", "pa"] },
	{ dial: "506", names: ["哥斯达黎加", "costa rica", "cr"] },
	{ dial: "502", names: ["危地马拉", "guatemala", "gt"] },
	{ dial: "503", names: ["萨尔瓦多", "el salvador", "sv"] },
	{ dial: "504", names: ["洪都拉斯", "honduras", "hn"] },
	{ dial: "505", names: ["尼加拉瓜", "nicaragua", "ni"] },
	{ dial: "1", names: ["多米尼加", "dominican republic", "do"] },
	{ dial: "53", names: ["古巴", "cuba", "cu"] },
	{ dial: "1", names: ["波多黎各", "puerto rico", "pr"] },
	{ dial: "1", names: ["牙买加", "jamaica", "jm"] },
	{ dial: "1", names: ["特立尼达和多巴哥", "trinidad", "tt"] },
	{ dial: "501", names: ["伯利兹", "belize", "bz"] },
	// 非洲
	{ dial: "27", names: ["南非", "south africa", "za"] },
	{ dial: "20", names: ["埃及", "egypt", "eg"] },
	{ dial: "212", names: ["摩洛哥", "morocco", "ma"] },
	{ dial: "213", names: ["阿尔及利亚", "algeria", "dz"] },
	{ dial: "216", names: ["突尼斯", "tunisia", "tn"] },
	{ dial: "218", names: ["利比亚", "libya", "ly"] },
	{ dial: "234", names: ["尼日利亚", "nigeria", "ng"] },
	{ dial: "233", names: ["加纳", "ghana", "gh"] },
	{ dial: "254", names: ["肯尼亚", "kenya", "ke"] },
	{ dial: "255", names: ["坦桑尼亚", "tanzania", "tz"] },
	{ dial: "256", names: ["乌干达", "uganda", "ug"] },
	{ dial: "251", names: ["埃塞俄比亚", "ethiopia", "et"] },
	{ dial: "249", names: ["苏丹", "sudan", "sd"] },
	{ dial: "237", names: ["喀麦隆", "cameroon", "cm"] },
	{ dial: "225", names: ["科特迪瓦", "ivory coast", "cote d'ivoire", "ci"] },
	{ dial: "221", names: ["塞内加尔", "senegal", "sn"] },
	{ dial: "263", names: ["津巴布韦", "zimbabwe", "zw"] },
	{ dial: "260", names: ["赞比亚", "zambia", "zm"] },
	{ dial: "258", names: ["莫桑比克", "mozambique", "mz"] },
	{ dial: "244", names: ["安哥拉", "angola", "ao"] },
	{ dial: "267", names: ["博茨瓦纳", "botswana", "bw"] },
	{ dial: "264", names: ["纳米比亚", "namibia", "na"] },
	{ dial: "250", names: ["卢旺达", "rwanda", "rw"] },
	{ dial: "261", names: ["马达加斯加", "madagascar", "mg"] },
	{ dial: "230", names: ["毛里求斯", "mauritius", "mu"] },
	// 大洋洲
	{ dial: "61", names: ["澳大利亚", "australia", "au"] },
	{ dial: "64", names: ["新西兰", "new zealand", "nz"] },
];

function normalizeRegion(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/[()（）【】[\]]/g, "");
}

interface DialKey {
	key: string;
	dial: string;
}

const DIAL_KEYS: DialKey[] = [];
for (const entry of DIAL_ENTRIES) {
	for (const name of entry.names) {
		const key = normalizeRegion(name);
		if (!key) continue;
		DIAL_KEYS.push({ key, dial: entry.dial });
		DIAL_KEYS.push({ key: normalizeRegion(name.replace(/\s+/g, "")), dial: entry.dial });
	}
}
DIAL_KEYS.sort((a, b) => b.key.length - a.key.length);

const DIRECT_DIAL = new Map(DIAL_KEYS.map((item) => [item.key, item.dial]));

/** 从客户地区文本推断国家区号（不含 `+`）；无法识别返回 null。 */
export function guessDialCode(region: unknown): string | null {
	if (typeof region !== "string") return null;
	const raw = normalizeRegion(region);
	if (!raw) return null;
	const direct = DIRECT_DIAL.get(raw);
	if (direct) return direct;
	for (const item of DIAL_KEYS) {
		// 两字母 ISO 码太容易误伤英文单词，只在整词匹配时使用
		if (item.key.length <= 2) {
			if (raw.split(/[^a-z0-9]+/).includes(item.key)) return item.dial;
			continue;
		}
		if (raw.includes(item.key)) return item.dial;
	}
	return null;
}

const PHONE_RE = /\+?\d[\d\s().-]{4,}\d/;
const PHONE_LIMIT = 15;
const PHONE_MIN_DIGITS = 6;

function collapse(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/**
 * 归一电话号码并统一成带国际区号的格式 `+<区号><号码>`（E.164，仅 `+` 和数字）。
 * - 已有 `+` 或 `00` 国际前缀：保留其国际区号，去掉分隔符；
 * - 没有国际前缀：用客户地区推断国家区号后补上（本地号码开头的 `0` 去掉）；
 * - 地区无法识别且没有国际前缀：保留原号码文本（只清多余空白），不编造区号。
 */
export function normalizePhone(
	raw: string | null | undefined,
	region?: unknown,
): string | null {
	const value = collapse(raw ?? "");
	if (!value || /[A-Za-z]{2,}/.test(value)) return null;
	const match = PHONE_RE.exec(value);
	if (!match) return null;
	const text = collapse(match[0]);
	let digits = text.replace(/\D/g, "");
	if (digits.length < PHONE_MIN_DIGITS) return null;

	let international = text.startsWith("+");
	if (!international && digits.startsWith("00")) {
		digits = digits.slice(2);
		international = true;
	}
	if (!international) {
		const dial = guessDialCode(region);
		if (!dial) return text;
		const national = digits.replace(/^0+/, "");
		if (!national) return null;
		digits = national.startsWith(dial) && national.length >= dial.length + 7
			? national
			: `${dial}${national}`;
	}
	if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_LIMIT) return null;
	return `+${digits}`;
}

/** 电话比较键：只留数字（去掉国际前缀里的 +）。 */
export function phoneDigits(value: string): string {
	return (value ?? "").replace(/\D/g, "");
}
