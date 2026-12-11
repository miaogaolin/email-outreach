/**
 * 扩展名 → MIME 类型。附件头（`Content-Type`）全靠它，
 * 不做内容探测（vault 里读到的只是字节，猜错反而更糟）。
 */

const MIME_BY_EXTENSION: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	bmp: "image/bmp",
	svg: "image/svg+xml",
	tif: "image/tiff",
	tiff: "image/tiff",
	heic: "image/heic",
	pdf: "application/pdf",
	txt: "text/plain",
	csv: "text/csv",
	md: "text/markdown",
	json: "application/json",
	xml: "application/xml",
	html: "text/html",
	htm: "text/html",
	doc: "application/msword",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xls: "application/vnd.ms-excel",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ppt: "application/vnd.ms-powerpoint",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	zip: "application/zip",
	rar: "application/vnd.rar",
	"7z": "application/x-7z-compressed",
	rar5: "application/vnd.rar",
	dwg: "image/vnd.dwg",
	step: "application/step",
	stp: "application/step",
	igs: "model/iges",
	iges: "model/iges",
};

/** 按扩展名取 MIME；未知或没有扩展名回落二进制流。 */
export function mimeTypeForPath(path: string): string {
	const name = path.split(/[\\/]/).pop() ?? path;
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) return "application/octet-stream";
	const extension = name.slice(dot + 1).toLowerCase();
	return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

/** 是否图片（决定能不能作为内嵌图放进 HTML 正文）。 */
export function isImageMimeType(mimeType: string): boolean {
	return /^image\//i.test(mimeType) && !/svg/i.test(mimeType);
}

/** 声明为图片、但扩展名不认识时，用来判断「正文里引用的是不是图片」。 */
export function isImagePath(path: string): boolean {
	return isImageMimeType(mimeTypeForPath(path));
}
