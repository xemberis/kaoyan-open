import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writePortableChecksums } from "./portable-integrity.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const wantZip = process.argv.includes("--zip");

if (process.platform !== "win32") {
  console.warn("[portable] 当前非 Windows 平台，仍将按当前平台 Node 运行时组装便携目录。");
}

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const bundleName = `kaoyan-open-portable-win64`;
const distRoot = path.join(repoRoot, "dist-portable");
const finalDir = path.join(distRoot, bundleName);

const SKIP_COPY_NAMES = new Set([
  "data-local",
  "data-private",
  "exports",
  "backups",
  "logs",
  "tmp-test",
  "dist-portable",
  ".git",
]);

function isExcludedCopyName(name) {
  const normalized = name.toLowerCase();
  return SKIP_COPY_NAMES.has(normalized) || normalized === ".env" || normalized.startsWith(".env.");
}

function relativeInsideDirectory(root, entry) {
  const relative = path.relative(root, entry);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return relative;
}

function copyTreeSafe(src, dst, root = path.resolve(src), ancestors = new Set()) {
  const canonical = fs.realpathSync(src);
  const relative = relativeInsideDirectory(root, canonical);
  if (relative === null || relative.split(path.sep).some(isExcludedCopyName)) {
    throw new Error("[portable] 复制源包含指向允许范围之外或被排除资源的链接。");
  }
  if (ancestors.has(canonical)) {
    throw new Error("[portable] 复制源包含目录循环链接。");
  }
  ancestors.add(canonical);
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(canonical, { withFileTypes: true })) {
    if (isExcludedCopyName(ent.name)) continue;
    if (ent.name === "cache" && path.basename(canonical) === ".next") continue;
    const sPath = path.join(canonical, ent.name);
    const dPath = path.join(dst, ent.name);
    const source = ent.isSymbolicLink() ? fs.realpathSync(sPath) : sPath;
    const sourceRelative = relativeInsideDirectory(root, source);
    const parts = sourceRelative?.split(path.sep);
    if (!parts || parts.some(isExcludedCopyName) ||
        parts.some((part, index) => part === ".next" && parts[index + 1] === "cache")) {
      throw new Error("[portable] 复制源包含指向允许范围之外或被排除资源的链接。");
    }
    const type = ent.isSymbolicLink() ? fs.statSync(source) : ent;
    if (type.isDirectory()) copyTreeSafe(source, dPath, root, ancestors);
    else if (type.isFile()) fs.copyFileSync(source, dPath);
    else throw new Error("[portable] 复制源包含不支持的文件类型。");
  }
  ancestors.delete(canonical);
}

function checkPreviousOutput() {
  const distType = fs.lstatSync(distRoot, { throwIfNoEntry: false });
  if (distType && !distType.isDirectory()) {
    throw new Error("[portable] dist-portable 必须是普通目录。");
  }
  const type = fs.lstatSync(finalDir, { throwIfNoEntry: false });
  if (!type) return;
  if (!type.isDirectory() || fs.readdirSync(finalDir).some(isExcludedCopyName)) {
    throw new Error("[portable] 目标目录包含本地数据、日志等文件，或不是普通目录。请先保留并移出该目录。");
  }
}

function publishArtifacts(stagingDir, artifacts) {
  const backupDir = path.join(stagingDir, "previous");
  fs.mkdirSync(backupDir);
  const backedUp = [];
  const published = [];
  try {
    for (const artifact of artifacts) {
      const type = fs.lstatSync(artifact.destination, { throwIfNoEntry: false });
      if (!type) continue;
      if (artifact.destination === finalDir ? !type.isDirectory() : !type.isFile()) {
        throw new Error("[portable] 输出路径与发行物类型不符，保留原目标。");
      }
      const backup = path.join(backupDir, path.basename(artifact.destination));
      fs.renameSync(artifact.destination, backup);
      backedUp.push({ ...artifact, backup });
      if (artifact.destination === finalDir && fs.readdirSync(backup).some(isExcludedCopyName)) {
        throw new Error("[portable] 原输出目录出现本地文件，恢复原目录并停止替换。");
      }
    }
    for (const artifact of artifacts) {
      fs.renameSync(artifact.source, artifact.destination);
      published.push(artifact);
    }
  } catch (error) {
    let rollbackFailed = false;
    for (const { source, destination } of published.reverse()) {
      try {
        fs.renameSync(destination, source);
      } catch {
        rollbackFailed = true;
      }
    }
    for (const { backup, destination } of backedUp.reverse()) {
      try {
        if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
          rollbackFailed = true;
        } else {
          fs.renameSync(backup, destination);
        }
      } catch {
        rollbackFailed = true;
      }
    }
    if (rollbackFailed) {
      keepStaging = true;
      console.error(`[portable] 自动恢复不完整，上一版保存在 ${path.basename(stagingDir)}/previous。`);
    }
    throw error;
  }
}

checkPreviousOutput();
console.log("[portable] 1/5 构建 Next.js 独立运行产物 (KAOYAN_OPEN_STANDALONE=1)...");
const buildRes = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "run-next.mjs"), "build"], {
  cwd: repoRoot,
  env: {
    ...process.env,
    KAOYAN_OPEN_STANDALONE: "1",
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: "inherit",
});
if (buildRes.status !== 0) {
  console.error("[portable] Next.js standalone 构建失败");
  process.exit(buildRes.status ?? 1);
}

const webNextDir = path.join(repoRoot, "apps", "web", ".next");
const standaloneDir = path.join(webNextDir, "standalone");
const standaloneServer = path.join(standaloneDir, "apps", "web", "server.js");
if (!fs.statSync(standaloneServer, { throwIfNoEntry: false })?.isFile()) {
  console.error(`[portable] 未找到 standalone 入口文件: ${standaloneServer}`);
  process.exit(1);
}
const staticSrc = path.join(webNextDir, "static");
const buildIdSrc = path.join(webNextDir, "BUILD_ID");
const standaloneBuildIdSrc = path.join(path.dirname(standaloneServer), ".next", "BUILD_ID");
const buildId = fs.existsSync(buildIdSrc) ? fs.readFileSync(buildIdSrc, "utf8").trim() : "";
const standaloneBuildId = fs.existsSync(standaloneBuildIdSrc)
  ? fs.readFileSync(standaloneBuildIdSrc, "utf8").trim()
  : "";
if (!buildId || standaloneBuildId !== buildId) {
  throw new Error("[portable] 独立服务与前端构建号不一致或缺失。");
}
if (!fs.statSync(staticSrc, { throwIfNoEntry: false })?.isDirectory() || !fs.readdirSync(staticSrc).length) {
  throw new Error("[portable] 缺少 Next.js 前端静态资源。");
}

console.log("[portable] 2/5 组装绿色免安装目录...");
fs.mkdirSync(distRoot, { recursive: true });
if (!fs.lstatSync(distRoot).isDirectory()) {
  throw new Error("[portable] dist-portable 必须是普通目录。");
}
const stagingDir = fs.mkdtempSync(path.join(distRoot, ".portable-build-"));
const outDir = path.join(stagingDir, bundleName);
let keepStaging = false;
process.on("exit", () => {
  if (keepStaging) return;
  try {
    const target = fs.realpathSync(stagingDir);
    if (path.dirname(target) !== fs.realpathSync(distRoot) ||
        path.basename(target) !== path.basename(stagingDir) ||
        !fs.lstatSync(stagingDir).isDirectory()) {
      throw new Error("invalid staging directory");
    }
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    console.warn(`[portable] 暂存目录未能清理：${path.basename(stagingDir)}`);
  }
});
fs.mkdirSync(outDir, { recursive: true });

// 1) Bundled Node.js executable (ABI-matched with compiled better_sqlite3.node) + Node.js LICENSE
const runtimeDir = path.join(outDir, "runtime");
fs.mkdirSync(runtimeDir, { recursive: true });
const nodeBinName = process.platform === "win32" ? "node.exe" : "node";
fs.copyFileSync(process.execPath, path.join(runtimeDir, nodeBinName));
const nodeLicenseCandidates = [
  path.join(path.dirname(process.execPath), "LICENSE"),
  path.join(repoRoot, "scripts", "licenses", "NODEJS-LICENSE.txt"),
];
const nodeLicenseSrc = nodeLicenseCandidates.find((p) => fs.existsSync(p));
if (!nodeLicenseSrc) {
  console.error("[portable] 致命错误：缺少对应 Node.js 运行时许可文件 scripts/licenses/NODEJS-LICENSE.txt");
  process.exit(1);
}
fs.copyFileSync(nodeLicenseSrc, path.join(runtimeDir, "NODE-LICENSE.txt"));

// 2) Next.js standalone app + static assets + public + BUILD_ID
const appDir = path.join(outDir, "app");
copyTreeSafe(standaloneDir, appDir);

const staticDst = path.join(appDir, "apps", "web", ".next", "static");
copyTreeSafe(staticSrc, staticDst);
const publicSrc = path.join(repoRoot, "apps", "web", "public");
const publicDst = path.join(appDir, "apps", "web", "public");
if (fs.existsSync(publicSrc)) {
  copyTreeSafe(publicSrc, publicDst);
}
// 3) Native better-sqlite3 addon guard (ensure compiled .node binary & runtime helpers exist)
const nativeCheck = path.join(
  appDir,
  "node_modules",
  "better-sqlite3",
  "build",
  "Release",
  "better_sqlite3.node",
);
if (!fs.existsSync(nativeCheck)) {
  console.log("[portable] 补充复制原生 better-sqlite3 及依赖至 app/node_modules...");
  for (const dep of ["better-sqlite3", "bindings", "file-uri-to-path"]) {
    const depSrc = path.join(repoRoot, "node_modules", dep);
    const depDst = path.join(appDir, "node_modules", dep);
    if (fs.existsSync(depSrc)) {
      copyTreeSafe(depSrc, depDst);
    }
  }
}
if (!fs.existsSync(nativeCheck)) {
  console.error("[portable] 致命错误：便携包内缺少 better_sqlite3.node 原生二进制！");
  process.exit(1);
}

// 4) Content packs, optional packs & licenses
copyTreeSafe(path.join(repoRoot, "content-packs"), path.join(outDir, "content-packs"));
const optionalPacksSrc = path.join(repoRoot, "optional-packs");
if (fs.existsSync(optionalPacksSrc)) {
  copyTreeSafe(optionalPacksSrc, path.join(outDir, "optional-packs"));
}
for (const doc of ["LICENSE", "CONTENT-LICENSE.md"]) {
  const src = path.join(repoRoot, doc);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, doc));
}

// 4b) Generate THIRD-PARTY-NOTICES.txt with full copyright & license texts for all bundled packages
const noticeLines = [
  "THIRD-PARTY SOFTWARE NOTICES AND LICENSES",
  "=========================================",
  "",
  `This portable distribution of kaoyan-open (v${pkg.version}, MIT) bundles the following third-party software:`,
  "",
  `1. Node.js Runtime (${process.version})`,
  "   License: MIT & third-party licenses (full text included at runtime/NODE-LICENSE.txt)",
  "",
  "2. Bundled npm runtime & frontend dependencies (full license texts appended below):",
];
const bundledPkgNames = new Set();
const scanNmNames = (dir, prefix = "") => {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name === ".bin") continue;
    if (ent.name.startsWith("@")) {
      scanNmNames(path.join(dir, ent.name), `${ent.name}/`);
      continue;
    }
    bundledPkgNames.add(`${prefix}${ent.name}`);
  }
};
scanNmNames(path.join(appDir, "node_modules"));
scanNmNames(path.join(appDir, "apps", "web", "node_modules"));
for (const depPkgJson of [path.join(repoRoot, "package.json"), path.join(repoRoot, "apps", "web", "package.json")]) {
  if (!fs.existsSync(depPkgJson)) continue;
  const depMeta = JSON.parse(fs.readFileSync(depPkgJson, "utf8"));
  for (const depName of Object.keys(depMeta.dependencies ?? {})) {
    if (!depName.startsWith("@kaoyan-open/")) bundledPkgNames.add(depName);
  }
}

const fullLicenseBlocks = [];
for (const pkgName of [...bundledPkgNames].sort()) {
  const candidateDirs = [
    path.join(repoRoot, "node_modules", pkgName),
    path.join(appDir, "node_modules", pkgName),
    path.join(appDir, "apps", "web", "node_modules", pkgName),
  ];
  const pkgDir = candidateDirs.find((d) => fs.existsSync(path.join(d, "package.json")));
  if (!pkgDir) continue;
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    const lic = typeof pj.license === "string" ? pj.license : JSON.stringify(pj.license ?? "See package");
    noticeLines.push(`   - ${pkgName}@${pj.version ?? "unknown"} (${lic})`);

    const licFiles = fs
      .readdirSync(pkgDir)
      .filter((f) => /^(?:licen[sc]e|notice|copying)(?:\.(?:txt|md))?$/i.test(f))
      .sort();
    const blockLines = [
      "================================================================================",
      `${pkgName}@${pj.version ?? "unknown"} — License: ${lic}`,
    ];
    if (pj.homepage) blockLines.push(`Homepage: ${pj.homepage}`);
    if (licFiles.length > 0) {
      for (const lf of licFiles) {
        const raw = fs.readFileSync(path.join(pkgDir, lf), "utf8").trim();
        if (raw) {
          blockLines.push(`--- ${lf} ---`, raw);
        }
      }
    } else {
      const authorStr =
        typeof pj.author === "string"
          ? pj.author
          : pj.author?.name
            ? pj.author.name
            : "Original package authors";
      blockLines.push(`Copyright: ${authorStr}`, `Declared SPDX License: ${lic}`);
    }
    fullLicenseBlocks.push(blockLines.join("\r\n"));
  } catch {
    // ignore unreadable package.json
  }
}
noticeLines.push(
  "",
  "3. KaTeX Web Fonts",
  "   Bundled for offline math rendering under SIL Open Font License 1.1 / MIT (see katex license text below).",
  "",
  ...fullLicenseBlocks,
  "",
);
fs.writeFileSync(path.join(outDir, "THIRD-PARTY-NOTICES.txt"), noticeLines.join("\r\n"), "utf8");

// 5) Zero-dependency portable scripts
console.log("[portable] 3/5 生成零依赖启动器、停服脚本与一键离线自检...");
const portableScriptsDir = path.join(outDir, "scripts");
fs.mkdirSync(portableScriptsDir, { recursive: true });

const portableLaunchScript = `import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = (process.env.KAOYAN_OPEN_ROOT || process.cwd()).replace(/[\\\\/]+$/, "");
const port = process.argv[2] || process.env.PORT || "3120";
const logsDir = path.join(root, "logs");
fs.mkdirSync(logsDir, { recursive: true });

const logFile = path.join(logsDir, "server.log");
const out = fs.openSync(logFile, "a");
const serverEntry = path.join(root, "app", "apps", "web", "server.js");

if (!fs.existsSync(serverEntry)) {
  console.error("[portable-launch] 未找到服务入口，请重新解压完整便携包。");
  process.exit(1);
}

const child = spawn(process.execPath, [serverEntry], {
  cwd: path.join(root, "app", "apps", "web"),
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    KAOYAN_OPEN_ROOT: root,
    NEXT_TELEMETRY_DISABLED: "1",
  },
  detached: true,
  windowsHide: true,
  stdio: ["ignore", out, out],
});

child.unref();
fs.writeFileSync(path.join(logsDir, "server.pid"), String(child.pid), "utf8");
console.log(\`[portable-launch] 已启动本机便携服务 PID \${child.pid} -> http://127.0.0.1:\${port}\`);
`;

const portableSelfCheckScript = `import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { computePackChecksum, stableStringify } from "./pack-checksum.mjs";
import { verifyPortableChecksums } from "./portable-integrity.mjs";

const root = (process.env.KAOYAN_OPEN_ROOT || process.cwd()).replace(/[\\\\/]+$/, "");
const port = Number(process.env.PORT || 3120);
let failed = 0;

function pass(title, detail) {
  console.log(\`  [PASS] \${title} — \${detail}\`);
}
function fail(title, detail) {
  failed += 1;
  console.error(\`  [FAIL] \${title} — \${detail}\`);
}

console.log("\\n=== 心理学考研工具开源版 · 便携包离线自检 ===\\n");

// 1. Runtime check
pass("内置 Node 运行时", \`\${process.version} (\${process.platform}/\${process.arch})\`);

// 2. Verify shipped files before loading the native module.
try {
  const count = await verifyPortableChecksums(root, process.platform === "win32" ? "node.exe" : "node");
  pass("便携发行文件校验", \`\${count} 个发行文件通过 SHA-256 检查\`);
} catch (err) {
  fail("便携发行文件校验", err instanceof Error ? err.message : String(err));
  process.exit(1);
}

// 3. Native SQLite + FTS5 self-test
try {
  const req = createRequire(path.join(root, "app", "package.json"));
  const Database = req(path.join(root, "app", "node_modules", "better-sqlite3"));
  const mem = new Database(":memory:");
  mem.exec("CREATE VIRTUAL TABLE t USING fts5(body, tokenize='trigram'); INSERT INTO t VALUES ('重测信度个体配对');");
  const row = mem.prepare("SELECT COUNT(*) AS c FROM t WHERE t MATCH '\\"重测信度\\"'").get();
  mem.close();
  if (Number(row?.c ?? 0) === 1) {
    pass("本机 SQLite 与 FTS5 中文索引", "原生模块加载及离线全文检索正常");
  } else {
    fail("本机 SQLite 与 FTS5 中文索引", "FTS5 检索返回异常");
  }
} catch (err) {
  fail("本机 SQLite 原生模块加载失败", err instanceof Error ? err.message : String(err));
}

// 4. Content packs SHA-256 verification
const packsDir = path.join(root, "content-packs");
let verifiedPacks = 0;
if (fs.existsSync(packsDir)) {
  for (const ent of fs.readdirSync(packsDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(packsDir, ent.name);
    const mPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(mPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(mPath, "utf8"));
      const examScopes = JSON.parse(fs.readFileSync(path.join(dir, "exam-scopes.json"), "utf8"));
      const concepts = JSON.parse(fs.readFileSync(path.join(dir, "concepts.json"), "utf8"));
      const questions = JSON.parse(fs.readFileSync(path.join(dir, "questions.json"), "utf8"));
      const rubrics = JSON.parse(fs.readFileSync(path.join(dir, "rubrics.json"), "utf8"));
      const computed = computePackChecksum({ manifest, examScopes, concepts, questions, rubrics });
      if (computed === manifest.checksum_sha256) {
        verifiedPacks += 1;
        pass(\`内容包验签 (\${manifest.pack_id})\`, \`v\${manifest.pack_version} · SHA-256 一致\`);
      } else {
        fail(\`内容包验签 (\${manifest.pack_id})\`, "SHA-256 不一致，文件可能已损坏");
      }
    } catch (err) {
      fail(\`内容包读取 (\${ent.name})\`, err instanceof Error ? err.message : String(err));
    }
  }
}
if (verifiedPacks === 0) {
  fail("内容包检查", "未发现任何已验签的内容包");
}

// 4b. Optional packs SHA-256 verification
const optPacksDir = path.join(root, "optional-packs");
if (fs.existsSync(optPacksDir)) {
  for (const ent of fs.readdirSync(optPacksDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(optPacksDir, ent.name);
    const mPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(mPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(mPath, "utf8"));
      const rightsAudit = JSON.parse(fs.readFileSync(path.join(dir, "rights-audit.json"), "utf8"));
      const words = JSON.parse(fs.readFileSync(path.join(dir, "words.json"), "utf8"));
      const { checksum_sha256, ...manifestNoHash } = manifest;
      const computed = createHash("sha256")
        .update(stableStringify({ manifest: manifestNoHash, rightsAudit, words }), "utf8")
        .digest("hex");
      if (computed === checksum_sha256) {
        pass(\`可选扩展包验签 (\${manifest.pack_id})\`, \`v\${manifest.pack_version} · \${words.length} 词 · SHA-256 一致\`);
      } else {
        fail(\`可选扩展包验签 (\${manifest.pack_id})\`, "SHA-256 不一致，文件可能已损坏");
      }
    } catch (err) {
      fail(\`可选扩展包读取 (\${ent.name})\`, err instanceof Error ? err.message : String(err));
    }
  }
}

// 5. Writable data-local directory check
try {
  const dataDir = path.join(root, "data-local");
  fs.mkdirSync(dataDir, { recursive: true });
  const probe = path.join(dataDir, ".write-probe");
  fs.writeFileSync(probe, "ok", "utf8");
  fs.unlinkSync(probe);
  pass("本机数据目录写入权限", "data-local/ 可正常读写");
} catch (err) {
  fail("本机数据目录不可写", "请勿将便携包放在只读目录或 Program Files 下");
}

// 6. Port availability check (non-fatal if already running this app)
await new Promise((resolve) => {
  const srv = net.createServer();
  srv.once("error", () => {
    pass(\`端口 127.0.0.1:\${port} 状态\`, "端口已被占用（若为本应用已运行则直接打开即可；否则可设 set PORT=3121）");
    resolve();
  });
  srv.once("listening", () => {
    srv.close(() => {
      pass(\`端口 127.0.0.1:\${port} 状态\`, "端口空闲，可直接启动");
      resolve();
    });
  });
  srv.listen(port, "127.0.0.1");
});

console.log("");
if (failed > 0) {
  console.error(\`自检未通过：共有 \${failed} 项异常，请按上方提示排查。\\n\`);
  process.exit(1);
}
console.log("全部离线自检通过！可直接双击 start.bat 启动学习引擎。\\n");
`;

fs.writeFileSync(path.join(portableScriptsDir, "portable-launch.mjs"), portableLaunchScript, "utf8");
fs.copyFileSync(path.join(repoRoot, "scripts", "wait-ready.mjs"), path.join(portableScriptsDir, "portable-wait.mjs"));
fs.copyFileSync(path.join(repoRoot, "scripts", "local-instance.mjs"), path.join(portableScriptsDir, "local-instance.mjs"));
fs.copyFileSync(path.join(repoRoot, "scripts", "portable-integrity.mjs"), path.join(portableScriptsDir, "portable-integrity.mjs"));
fs.copyFileSync(
  path.join(repoRoot, "packages", "kernel-schema", "src", "pack-checksum.js"),
  path.join(portableScriptsDir, "pack-checksum.mjs"),
);
fs.writeFileSync(path.join(portableScriptsDir, "portable-self-check.mjs"), portableSelfCheckScript, "utf8");

// Pure ASCII .bat launchers with UTF-8 codepage
const startBat = `@echo off
chcp 65001 >nul
setlocal
title Kaoyan Open Portable
cd /d "%~dp0"
set "KAOYAN_OPEN_ROOT=%~dp0"
if "%PORT%"=="" set "PORT=3120"
set "URL=http://127.0.0.1:%PORT%"
set "NO_BROWSER=0"
if /i "%~1"=="--no-browser" set "NO_BROWSER=1"
set "NODE_BIN=%~dp0runtime\\node.exe"
if not exist "%NODE_BIN%" (
  echo [ERROR] 未找到内置运行时 runtime\\node.exe，请重新解压完整便携包。
  if "%NO_BROWSER%"=="0" pause
  exit /b 1
)
echo.
echo  ===================================================
echo   心理学考研工具开源版 · Windows 绿色便携版
echo   访问地址: %URL%
echo  ===================================================
echo.
"%NODE_BIN%" scripts\\portable-wait.mjs "%URL%/api/health" 1200 --match-build >nul 2>&1
if "%errorlevel%"=="0" goto :open_browser
if "%errorlevel%"=="3" (
  echo  [ERROR] 无法确认端口 %PORT% 上的服务使用本安装及指定数据。请执行 set PORT=3121 后重试。
  goto :failed
)
if "%errorlevel%"=="4" (
  echo  [ERROR] 旧服务无法报告所属实例。请从原文件夹手动停服，或执行 set PORT=3121 后重试。
  goto :failed
)
if "%errorlevel%"=="2" (
  echo  [ERROR] 本目录仍在运行旧构建。请手动停服后重试，或执行 set PORT=3121。
  goto :failed
)
if not "%errorlevel%"=="1" goto :failed
echo  正在启动本机离线服务 (127.0.0.1:%PORT%) ...
"%NODE_BIN%" scripts\\portable-launch.mjs %PORT%
if not "%errorlevel%"=="0" goto :failed
"%NODE_BIN%" scripts\\portable-wait.mjs "%URL%/api/health" 30000 --match-build
if not "%errorlevel%"=="0" goto :failed
:open_browser
echo  服务已就绪: %URL%
echo  关闭时请运行 stop.bat 安全停服。
if "%NO_BROWSER%"=="0" start "" "%URL%"
exit /b 0
:failed
echo  [ERROR] 启动失败，请查看 logs\\server.log 或先运行 self-check.bat 排查。
if "%NO_BROWSER%"=="0" pause
exit /b 1
`;

const stopBat = `@echo off
chcp 65001 >nul
setlocal
title Stop Kaoyan Open Portable
cd /d "%~dp0"
if "%PORT%"=="" set "PORT=3120"
set "PID_FILE=logs\\server.pid"
set "KAOYAN_OPEN_ROOT=%~dp0"
set "FOUND=0"

if not exist "%PID_FILE%" goto :done
set "SAVED_PID="
set /p SAVED_PID=<"%PID_FILE%"
if "%SAVED_PID%"=="" goto :cleanup_pid

powershell -NoProfile -Command "$root = [System.IO.Path]::GetFullPath($env:KAOYAN_OPEN_ROOT).TrimEnd('\\'); $expectedNode = Join-Path $root 'runtime\\node.exe'; $expectedServer = Join-Path $root 'app\\apps\\web\\server.js'; $pidVal = 0; if (-not [int]::TryParse($env:SAVED_PID, [ref]$pidVal)) { exit 1 }; $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $pidVal) -ErrorAction SilentlyContinue; if ($p -and $p.ExecutablePath -ieq $expectedNode -and $p.CommandLine -and $p.CommandLine.IndexOf($expectedServer, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { Stop-Process -Id $p.ProcessId -Force; exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 goto :cleanup_pid
echo 正在停止本机便携服务 PID %SAVED_PID% ...
set "FOUND=1"

:cleanup_pid
del /f /q "%PID_FILE%" >nul 2>&1

:done
if "%FOUND%"=="0" echo 当前没有由本便携包记录的运行中服务 (127.0.0.1:%PORT%)；若端口被其他程序占用请改用 set PORT=3121。
if "%FOUND%"=="1" echo 本机便携服务已安全停止。
exit /b 0
`;

const selfCheckBat = `@echo off
chcp 65001 >nul
setlocal
title Kaoyan Open Portable Self-Check
cd /d "%~dp0"
set "KAOYAN_OPEN_ROOT=%~dp0"
set "NODE_BIN=%~dp0runtime\\node.exe"
if not exist "%NODE_BIN%" (
  echo [FAIL] 未找到内置运行时 runtime\\node.exe
  pause
  exit /b 1
)
"%NODE_BIN%" scripts\\portable-self-check.mjs
set "RC=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %RC%
`;

const readmePortable = `心理学考研工具开源版（kaoyan-open v${pkg.version}）· Windows 绿色免安装便携版
====================================================================

1. 快速开始（无需安装 Node.js，完全离线可用）
   - 请将整个文件夹解压到非系统只读目录（例如桌面或 D 盘普通文件夹）。
   - 双击 start.bat：自动启动本机离线服务并打开浏览器 http://127.0.0.1:3120。
   - 双击 stop.bat：安全停止后台服务。
   - 双击 self-check.bat：离线自检运行时、SQLite 中文检索、内容包校验和与写入权限。
   - 若 3120 端口被其他程序占用，可在命令行先执行 set PORT=3121 再运行 start.bat。

2. 新增其他章节、可选英语词卡或个人内容包
   - 将合规内容包目录放入本文件夹下的 content-packs\\ 中；
   - 打开「设置与工具 → 题库与资料」，点击「刷新本地题库」即可热插拔挂载；
   - 已随包附带可选英语 5,544 词扩展包（optional-packs\\english-vocab-5544），可在「英语词卡」页一键验签挂载，采用独立队列与每日上限，不影响专业课掌握度。

3. 你的学习数据存在哪里
   - 全部记录仅保存在本便携目录的 data-local\\kaoyan-open.sqlite 中，绝不自动上传。
   - 换电脑或升级便携版前，请在「设置与工具 → 数据备份」导出 JSON 备份文件。

4. 许可与商标边界
   - 软件源码采用 MIT 许可（见 LICENSE）。MIT 仅授权源代码本身，不包含项目名称、标识及官方在线服务品牌授权；任何第三方再分发或打包版本不得以官方名义宣传。
   - 内容包按包独立管理许可、来源与使用权（见 CONTENT-LICENSE.md）。
`;

fs.writeFileSync(path.join(outDir, "start.bat"), startBat.replace(/\n/g, "\r\n"), "utf8");
fs.writeFileSync(path.join(outDir, "stop.bat"), stopBat.replace(/\n/g, "\r\n"), "utf8");
fs.writeFileSync(path.join(outDir, "self-check.bat"), selfCheckBat.replace(/\n/g, "\r\n"), "utf8");
fs.writeFileSync(path.join(outDir, "README-PORTABLE.txt"), readmePortable.replace(/\n/g, "\r\n"), "utf8");

// 6) Verify zero private/runtime leak inside outDir
console.log("[portable] 4/5 核验零私有数据泄漏并写入清单与校验和...");
for (const forbidden of ["data-local", "data-private", "exports", "backups", "logs", ".env", ".env.local"]) {
  if (fs.existsSync(path.join(outDir, forbidden))) {
    console.error(`[portable] 检测到违规残留目录或文件: ${forbidden}`);
    process.exit(1);
  }
}

const packsInfo = [];
for (const ent of fs.readdirSync(path.join(outDir, "content-packs"), { withFileTypes: true })) {
  if (!ent.isDirectory()) continue;
  const mPath = path.join(outDir, "content-packs", ent.name, "manifest.json");
  if (!fs.existsSync(mPath)) continue;
  const m = JSON.parse(fs.readFileSync(mPath, "utf8"));
  packsInfo.push({
    pack_id: m.pack_id,
    pack_version: m.pack_version,
    checksum_sha256: m.checksum_sha256,
  });
}

let totalFiles = 0;
function countAll(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) countAll(full);
    else totalFiles += 1;
  }
}
countAll(outDir);

const manifestObj = {
  name: pkg.name,
  version: pkg.version,
  portable: true,
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.version,
  buildId,
  builtAt: new Date().toISOString(),
  packs: packsInfo,
  fileCount: totalFiles + 2,
};
fs.writeFileSync(
  path.join(outDir, "PORTABLE_MANIFEST.json"),
  JSON.stringify(manifestObj, null, 2) + "\n",
  "utf8",
);

await writePortableChecksums(outDir, nodeBinName);

const artifacts = [{ source: outDir, destination: finalDir }];
let zipPath;
if (wantZip && process.platform === "win32") {
  console.log("[portable] 5/5 压缩生成 .zip 便携发行包...");
  const zipName = `${bundleName}-v${pkg.version}.zip`;
  zipPath = path.join(distRoot, zipName);
  const stagedZip = path.join(stagingDir, zipName);
  const zipRes = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference = 'Stop'; [void][System.Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem'); [System.IO.Compression.ZipFile]::CreateFromDirectory($env:KAOYAN_PORTABLE_ZIP_SOURCE, $env:KAOYAN_PORTABLE_ZIP_TARGET, [System.IO.Compression.CompressionLevel]::Optimal, $true)",
    ],
    {
      stdio: "inherit",
      env: { ...process.env, KAOYAN_PORTABLE_ZIP_SOURCE: outDir, KAOYAN_PORTABLE_ZIP_TARGET: stagedZip },
    },
  );
  if (zipRes.status !== 0) {
    console.error("[portable] 生成 .zip 失败");
    process.exit(zipRes.status ?? 1);
  }
  if (!fs.statSync(stagedZip, { throwIfNoEntry: false })?.size) {
    throw new Error("[portable] 未生成完整的 .zip 文件。");
  }
  artifacts.push({ source: stagedZip, destination: zipPath });
} else {
  console.log("[portable] 5/5 完成目录构建（如需同步打 zip 可加 --zip 参数）。");
}

checkPreviousOutput();
publishArtifacts(stagingDir, artifacts);
if (zipPath) console.log(`[portable] 已生成压缩包: ${zipPath}`);
console.log(`[portable] PASS -> ${finalDir} (packs=${packsInfo.length}, files=${manifestObj.fileCount})`);
