/**
 * Stage the files BRAT needs to install/update this plugin from a GitHub Release:
 *   main.js / manifest.json / styles.css (+ versions.json for reference)
 *
 * Also validates release metadata before anything is copied, so a bad version
 * bump fails locally instead of at tag time. Pure Node, no child processes.
 *
 * Usage:
 *   node scripts/brat-release.mjs          # validate + copy into release/
 *   node scripts/brat-release.mjs --check  # validate only (used by CI)
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const checkOnly = process.argv.includes("--check");
const outDir = path.join(root, "release");

const readJson = (file) =>
	JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

const manifest = readJson("manifest.json");
const versions = readJson("versions.json");
const pkg = readJson("package.json");

const errors = [];
const warnings = [];

// 1. manifest fields BRAT/Obsidian require.
for (const key of ["id", "name", "version", "minAppVersion", "description"]) {
	if (typeof manifest[key] !== "string" || manifest[key].trim() === "") {
		errors.push(`manifest.json 缺少字段或为空：${key}`);
	}
}

// 2. manifest / package.json versions should stay in sync.
if (manifest.version && pkg.version && manifest.version !== pkg.version) {
	errors.push(
		`package.json (${pkg.version}) 与 manifest.json (${manifest.version}) 版本号不一致`,
	);
}

// 3. versions.json must map the current version to its minAppVersion.
if (manifest.version) {
	const known = versions[manifest.version];
	if (!known) {
		errors.push(
			`versions.json 缺少当前版本 ${manifest.version} 的条目（应为 "${manifest.version}": "${manifest.minAppVersion}"）`,
		);
	} else if (known !== manifest.minAppVersion) {
		errors.push(
			`versions.json["${manifest.version}"] = "${known}"，与 manifest.json minAppVersion "${manifest.minAppVersion}" 不一致`,
		);
	}
}

// 4. Required release assets must exist.
const assets = ["main.js", "manifest.json", "styles.css"];
for (const file of assets) {
	const full = path.join(root, file);
	if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
		errors.push(`缺少 BRAT 所需文件：${file}（先运行 npm run build）`);
	}
}

// 5. Warn when main.js is older than source (stale build).
const mainJs = path.join(root, "main.js");
if (fs.existsSync(mainJs)) {
	const builtAt = fs.statSync(mainJs).mtimeMs;
	const stale = [];
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && entry.name.endsWith(".ts")) {
				if (fs.statSync(full).mtimeMs > builtAt) stale.push(full);
			}
		}
	};
	const srcDir = path.join(root, "src");
	if (fs.existsSync(srcDir)) walk(srcDir);
	if (stale.length > 0) {
		warnings.push(
			`main.js 比 ${stale.length} 个源码文件旧，建议先运行 npm run build`,
		);
	}
}

for (const message of warnings) console.warn(`warn: ${message}`);

if (errors.length > 0) {
	for (const message of errors) console.error(`error: ${message}`);
	process.exit(1);
}

if (checkOnly) {
	console.log(
		`brat metadata ok (version ${manifest.version}, minAppVersion ${manifest.minAppVersion})`,
	);
	process.exit(0);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const filesToCopy = [...assets, "versions.json"];
const staged = [];
for (const file of filesToCopy) {
	const from = path.join(root, file);
	const to = path.join(outDir, file);
	fs.copyFileSync(from, to);
	const size = fs.statSync(to).size;
	staged.push(`${file} (${(size / 1024).toFixed(1)} KB)`);
}

console.log(`staged BRAT release files in release/ for v${manifest.version}:`);
for (const line of staged) console.log(`  ${line}`);
console.log(
	"上传到 GitHub Release 作为资产：main.js、manifest.json、styles.css；BRAT 会按 Release 版本号更新。",
);
