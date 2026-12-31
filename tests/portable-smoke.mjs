import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getLocalInstanceId } from "../scripts/local-instance.mjs";

const repoRoot = process.cwd();
const portableSrc = path.join(repoRoot, "dist-portable", "kaoyan-open-portable-win64");
const buildIdPath = path.join("apps", "web", ".next", "BUILD_ID");
const nodeBinName = process.platform === "win32" ? "node.exe" : "node";
const protectedNames = new Set(["data-local", "data-private", "exports", "backups", "logs"]);

function listPortableEntries(source, relative = "") {
  const entries = fs.readdirSync(path.join(source, relative), { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    assert.ok(!protectedNames.has(name) && !/^\.env(?:\.|$)/.test(name),
      "便携包已使用或含本地文件，请用全新打包目录执行 smoke。");
    assert.ok(entry.isFile() || entry.isDirectory(), "便携包包含链接或特殊文件，拒绝复制。");
    const child = path.join(relative, entry.name);
    paths.push({ child, directory: entry.isDirectory() });
    if (entry.isDirectory()) paths.push(...listPortableEntries(source, child));
  }
  return paths;
}

function verifyBuild(source, buildId, pkg) {
  const manifest = JSON.parse(fs.readFileSync(path.join(source, "PORTABLE_MANIFEST.json"), "utf8"));
  assert.ok(manifest?.portable === true && manifest.name === pkg.name && manifest.version === pkg.version &&
    manifest.platform === process.platform && manifest.arch === process.arch, "便携清单与当前仓库或运行平台不符。");
  assert.ok(buildId && manifest.buildId === buildId &&
    fs.readFileSync(path.join(source, "app", buildIdPath), "utf8").trim() === buildId, "便携包构建号与当前构建不符。请重新打包。");
}

function verifySmokeInputs(entries) {
  const files = new Set(entries.filter(({ directory }) => !directory).map(({ child }) => child));
  const required = [
    path.join("runtime", nodeBinName),
    path.join("runtime", "NODE-LICENSE.txt"),
    "THIRD-PARTY-NOTICES.txt",
    "PORTABLE_SHA256SUMS.txt",
    path.join("app", "apps", "web", "server.js"),
    ...["portable-wait.mjs", "portable-self-check.mjs", "local-instance.mjs", "pack-checksum.mjs"]
      .map((script) => path.join("scripts", script)),
  ];
  if (process.platform === "win32") required.push("stop.bat", path.join("scripts", "portable-launch.mjs"));
  assert.ok(required.every((file) => files.has(file)), "便携包缺少执行烟测所需的运行文件或校验清单。");
}

let files;
let buildId;
let pkg;
let sourceRoot;
try {
  for (const dir of [path.dirname(portableSrc), portableSrc]) {
    assert.ok(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(),
      "未找到普通便携包产物目录，请先运行 npm.cmd run package:portable。");
  }
  sourceRoot = fs.realpathSync(portableSrc);
  files = listPortableEntries(sourceRoot);
  verifySmokeInputs(files);
  pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  buildId = fs.readFileSync(path.join(repoRoot, buildIdPath), "utf8").trim();
  verifyBuild(sourceRoot, buildId, pkg);
} catch (error) {
  console.error("[portable-smoke] 输入检查失败，请使用本次打包的完整目录。", error.message);
  process.exit(1);
}

const tempRoot = fs.realpathSync(os.tmpdir());
const tmpDir = fs.mkdtempSync(path.join(tempRoot, "kaoyan-portable-smoke-"));

function copyPortableEntries() {
  assert.ok(fs.lstatSync(portableSrc).isDirectory() && fs.realpathSync(portableSrc) === sourceRoot,
    "便携包复制来源在检查后发生变化。");
  for (const { child, directory } of files) {
    const source = path.join(sourceRoot, child);
    const destination = path.join(tmpDir, child);
    const type = fs.lstatSync(source);
    assert.ok(fs.realpathSync(source) === source && (directory ? type.isDirectory() : type.isFile()),
      "便携包复制来源在检查后发生变化。");
    if (directory) fs.mkdirSync(destination);
    else fs.copyFileSync(source, destination);
  }
}

async function waitHealthy(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let health;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.ok) health = await r.json();
    } catch {
      // retry
    }
    if (health !== undefined) {
      assert.equal(health?.app, "kaoyan-open", "就绪响应不是开源版学习引擎。");
      assert.equal(health.buildId, buildId, "就绪响应来自其他构建。");
      const instanceId = getLocalInstanceId(tmpDir);
      assert.ok(instanceId && health.instanceId === instanceId, "就绪响应来自其他安装目录或数据库。");
      return health;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout waiting for portable server: ${url}`);
}

const bundledNode = path.join(tmpDir, "runtime", nodeBinName);
const port = 38100 + crypto.randomInt(800);
const baseUrl = `http://127.0.0.1:${port}`;

// Stripped environment with empty PATH so system Node is completely unreachable!
const isolatedEnv = {
  SystemRoot: process.env.SystemRoot || "C:\\Windows",
  TEMP: tmpDir,
  TMP: tmpDir,
  PATH: "",
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  PORT: String(port),
  KAOYAN_OPEN_ROOT: tmpDir,
  NEXT_TELEMETRY_DISABLED: "1",
};

let server = null;
let serverLogs = "";

try {
  console.log("[portable-smoke] 1/4 复制便携包至隔离临时目录（模拟脱离源码仓）...");
  copyPortableEntries();
  verifyBuild(tmpDir, buildId, pkg);
  assert.ok(fs.existsSync(bundledNode), "Bundled node.exe must exist");
  assert.ok(fs.existsSync(path.join(tmpDir, "runtime", "NODE-LICENSE.txt")), "Node.js LICENSE must be shipped");
  const noticesPath = path.join(tmpDir, "THIRD-PARTY-NOTICES.txt");
  assert.ok(fs.existsSync(noticesPath), "THIRD-PARTY-NOTICES.txt must be shipped");
  const noticesText = fs.readFileSync(noticesPath, "utf8");
  assert.ok(noticesText.includes("Vercel"), "THIRD-PARTY-NOTICES.txt must include Next.js full copyright/license text");
  assert.ok(noticesText.includes("Joshua Wise"), "THIRD-PARTY-NOTICES.txt must include better-sqlite3 full copyright/license text");
  assert.ok(noticesText.includes("Meta Platforms") || noticesText.includes("Facebook"), "THIRD-PARTY-NOTICES.txt must include React full license text");
  assert.ok(noticesText.includes("Khan Academy"), "THIRD-PARTY-NOTICES.txt must include KaTeX full license text");
  assert.equal(
    fs.existsSync(path.join(tmpDir, "app", "apps", "web", ".next", "cache")),
    false,
    ".next/cache must be stripped from portable bundle",
  );

  // Verify unrelated service on target port returns exit code 3 (port conflict), NEVER exit code 2 (stale build)
  const mockOtherPort = 38900 + crypto.randomInt(400);
  const mockOther = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, app: "unrelated-service" }));
  });
  await new Promise((resolve) => mockOther.listen(mockOtherPort, "127.0.0.1", resolve));
  try {
    const waitStatus = await new Promise((resolve, reject) => {
      const child = spawn(
        bundledNode,
        [
          path.join(tmpDir, "scripts", "portable-wait.mjs"),
          `http://127.0.0.1:${mockOtherPort}/api/health`,
          "2000",
          "--match-build",
        ],
        { cwd: tmpDir, env: isolatedEnv, stdio: "pipe" },
      );
      child.on("error", reject);
      child.on("close", (code) => resolve(code));
    });
    assert.equal(
      waitStatus,
      3,
      `portable-wait must return exit 3 on unrelated app, got ${waitStatus}`,
    );
  } finally {
    await new Promise((resolve) => mockOther.close(resolve));
  }

  console.log("[portable-smoke] 2/4 使用内置 runtime/node.exe（PATH 清空）运行离线自检...");
  const checkRes = spawnSync(bundledNode, [path.join(tmpDir, "scripts", "portable-self-check.mjs")], {
    cwd: tmpDir,
    env: isolatedEnv,
    encoding: "utf8",
  });
  if (checkRes.status !== 0) {
    console.error(checkRes.stdout);
    console.error(checkRes.stderr);
    throw new Error(`portable-self-check failed with exit ${checkRes.status}`);
  }
  assert.ok(checkRes.stdout.includes("全部离线自检通过"), "Self-check must report PASS");
  console.log("[portable-smoke] 离线自检 PASS");

  console.log(`[portable-smoke] 3/4 启动独立便携服务 (127.0.0.1:${port}, PATH="")...`);
  server = spawn(bundledNode, [path.join(tmpDir, "app", "apps", "web", "server.js")], {
    cwd: path.join(tmpDir, "app", "apps", "web"),
    env: isolatedEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => (serverLogs += d.toString()));
  server.stderr.on("data", (d) => (serverLogs += d.toString()));

  const health = await waitHealthy(`${baseUrl}/api/health`, 30_000);
  assert.equal(health.ok, true);
  assert.equal(health.app, "kaoyan-open");
  assert.equal(health.dbReady, true);
  assert.equal(health.portableMode, true, "Portable server must detect PORTABLE_MANIFEST.json");
  assert.ok(health.enabledPackCount >= 1, "At least 1 pack should auto-import on first boot");

  console.log("[portable-smoke] 4/4 验证核心页面、诊断接口与数据目录隔离...");
  for (const route of ["/", "/study", "/practice", "/review", "/practice/print", "/tools", "/api/tools/diagnostics"]) {
    const res = await fetch(`${baseUrl}${route}`);
    assert.equal(res.status, 200, `Route ${route} expected HTTP 200, got ${res.status}`);
    const body = await res.text();
    if (route === "/") {
      assert.ok(body.includes("今日学习"), "Portable SSR / must contain real Today content");
    }
  }

  const portableDb = path.join(tmpDir, "data-local", "kaoyan-open.sqlite");
  assert.ok(fs.existsSync(portableDb), "SQLite DB must be created inside portable temp root, not repo root");

  // Verify real portable-launch + stop.bat actually stops our server AND refuses to kill unrelated node.exe
  if (process.platform === "win32") {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    server = null;

    const port2 = 38200 + crypto.randomInt(400);
    const launchRes = spawnSync(
      bundledNode,
      [path.join(tmpDir, "scripts", "portable-launch.mjs"), String(port2)],
      { cwd: tmpDir, env: isolatedEnv, encoding: "utf8" },
    );
    assert.equal(launchRes.status, 0, `portable-launch failed: ${launchRes.stderr}`);
    const pidFile = path.join(tmpDir, "logs", "server.pid");
    assert.ok(fs.existsSync(pidFile), "portable-launch must write logs/server.pid");
    const launchedPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(launchedPid > 0, "Launched PID must be positive");
    const health2 = await waitHealthy(`http://127.0.0.1:${port2}/api/health`, 30_000);
    assert.equal(health2.ok, true);

    const stopRes = spawnSync("cmd.exe", ["/c", path.join(tmpDir, "stop.bat")], {
      cwd: tmpDir,
      env: { ...process.env, PORT: String(port2) },
      encoding: "utf8",
    });
    assert.equal(stopRes.status, 0, `stop.bat failed: ${stopRes.stderr}`);
    await new Promise((r) => setTimeout(r, 600));
    let stillAlive = true;
    try {
      process.kill(launchedPid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false, "stop.bat MUST actually terminate the launched portable server PID");
    assert.equal(fs.existsSync(pidFile), false, "stop.bat must clean up logs/server.pid");

    // Unrelated node.exe PID written into logs/server.pid MUST NOT be killed
    const dummy = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: "ignore" });
    try {
      fs.mkdirSync(path.dirname(pidFile), { recursive: true });
      fs.writeFileSync(pidFile, String(dummy.pid), "utf8");
      spawnSync("cmd.exe", ["/c", path.join(tmpDir, "stop.bat")], {
        cwd: tmpDir,
        env: { ...process.env, PORT: String(port2) },
        encoding: "utf8",
      });
      await new Promise((r) => setTimeout(r, 400));
      let dummyAlive = true;
      try {
        process.kill(dummy.pid, 0);
      } catch {
        dummyAlive = false;
      }
      assert.equal(dummyAlive, true, "stop.bat must NEVER kill an unrelated node.exe process");
    } finally {
      try {
        dummy.kill("SIGTERM");
      } catch {
        // already exited
      }
    }
  }

  console.log(`[portable-smoke] PASS! Portable DB created at isolated data-local/ (${fs.statSync(portableDb).size} bytes)`);
} catch (err) {
  console.error("[portable-smoke] FAILED:", err);
  if (serverLogs) console.error("=== PORTABLE SERVER LOGS ===\n" + serverLogs);
  process.exitCode = 1;
} finally {
  if (server && !server.killed) {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 400));
  }
  const cleanupRoot = fs.realpathSync(tmpDir);
  assert.ok(cleanupRoot === tmpDir && path.dirname(cleanupRoot) === tempRoot,
    "临时目录已变动，停止清理。");
  fs.rmSync(cleanupRoot, { recursive: true, force: true });
}
