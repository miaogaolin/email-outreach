/** 复制文本；Electron 里 navigator.clipboard 偶尔不可用，回退到 textarea。 */
export async function copyText(text: string): Promise<void> {
	try {
		if (
			navigator.clipboard &&
			typeof navigator.clipboard.writeText === "function"
		) {
			await navigator.clipboard.writeText(text);
			return;
		}
	} catch {
		// 继续走回退方案
	}
	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.style.position = "fixed";
	textarea.style.opacity = "0";
	document.body.appendChild(textarea);
	textarea.select();
	try {
		const ok = document.execCommand("copy");
		if (!ok) throw new Error("浏览器拒绝了复制请求");
	} finally {
		document.body.removeChild(textarea);
	}
}
