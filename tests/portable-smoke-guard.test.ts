import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { getLocalInstanceId } from "../scripts/local-instance.mjs";

type Scenario = "fresh" | "used" | "nested-link" | "no-manifest" | "stale-build" | "missing-workspace-build" | "missing-entry" |
  "wrong-build-response" | "wrong-instance-response" | "wrong-launch-response";

const source = fs.readFileSync(new URL("./portable-smoke.mjs", import.meta.url), "utf8")
  .replace(/^import [^\r\n]+\r?\n/gm, "");
const exit = Symbol("fixture exit");

async function simulateSmoke(scenario: Scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-smoke-regression-"));
  const repo = path.join(root, "fake-repo");
  const portable = path.join(repo, "dist-portable", "kaoyan-open-portable-win64");
  const outside = path.join(root, "synthetic-outside");
  const packageBuild = scenario === "stale-build" ? "old-build" : "new-build";
  let copiedFiles = 0;
  let copiedPrivateFile = false;
  let started = 0;
  let stopped = 0;
  let runRoot = "";
  let launched = false;
  let childAlive = false;
  const messages: string[] = [];

  const write = (file: string, content = "fixture") => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const checkInside = (file: unknown) => {
    assert.equal(typeof file, "string");
    const relative = path.relative(root, file as string);
    assert.ok(!relative.startsWith("..") && !path.isAbsolute(relative), "escaped synthetic fixture");
  };
  const removeFixture = (file: string) => {
    checkInside(file);
    const type = fs.lstatSync(file);
    if (type.isDirectory() && !type.isSymbolicLink()) {
      for (const child of fs.readdirSync(file)) removeFixture(path.join(file, child));
      fs.rmdirSync(file);
    } else {
      fs.unlinkSync(file);
    }
  };

  try {
    write(path.join(repo, "package.json"), JSON.stringify({ name: "kaoyan-open", version: "0.0.1" }));
    if (scenario !== "missing-workspace-build") write(path.join(repo, "apps/web/.next/BUILD_ID"), "new-build");
    write(path.join(portable, "app/apps/web/.next/BUILD_ID"), packageBuild);
    if (scenario !== "no-manifest") {
      write(path.join(portable, "PORTABLE_MANIFEST.json"), JSON.stringify({
        name: "kaoyan-open", version: "0.0.1", portable: true, buildId: packageBuild, platform: "win32", arch: "x64",
      }));
    }
    write(path.join(portable, "THIRD-PARTY-NOTICES.txt"), "Vercel Joshua Wise Meta Platforms Khan Academy");
    for (const entry of ["runtime/node.exe", "runtime/NODE-LICENSE.txt", "start.bat", "stop.bat", "app/apps/web/server.js",
      "app/apps/web/.next/static/chunk.js", "scripts/portable-wait.mjs", "scripts/portable-self-check.mjs",
      "scripts/portable-launch.mjs", "scripts/local-instance.mjs", "scripts/pack-checksum.mjs",
      "PORTABLE_SHA256SUMS.txt"]) {
      write(path.join(portable, entry));
    }
    if (scenario === "missing-entry") fs.unlinkSync(path.join(portable, "app/apps/web/server.js"));
    if (scenario === "used") write(path.join(portable, "data-local", "synthetic.sqlite"), "private-marker");
    if (scenario === "nested-link") {
      write(path.join(outside, "marker"));
      fs.symlinkSync(outside, path.join(portable, "app", "fixture-link"), "junction");
    }

    const proc = {
      cwd: () => repo, argv: ["node", "tests/portable-smoke.mjs"], env: {}, platform: "win32", arch: "x64",
      execPath: "synthetic node", exitCode: 0, exit(code: number) { this.exitCode = code; throw exit; },
      kill(pid: number) {
        if (pid === 1234 && !childAlive) throw new Error("fixture portable child gone");
      },
    };
    const safeFs = new Proxy(fs, {
      get(target, key: keyof typeof fs) {
        const method = target[key];
        if (typeof method !== "function") return method;
        return (...args: unknown[]) => {
          checkInside(args[0]);
          if (key === "copyFileSync") {
            checkInside(args[1]);
            copiedFiles += 1;
            copiedPrivateFile ||= (args[0] as string).includes("synthetic.sqlite");
          }
          return Reflect.apply(method, target, args);
        };
      },
    });
    const spawn = (_command: string, args: string[], options: { env?: { KAOYAN_OPEN_ROOT?: string } }) => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter; stderr: EventEmitter; pid: number; killed: boolean; kill: () => void;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 4321;
      child.kill = () => { child.killed = true; };
      if (args[0].endsWith("portable-wait.mjs")) {
        queueMicrotask(() => child.emit("close", 3));
      } else if (args[0].endsWith("server.js")) {
        started += 1;
        runRoot = options.env?.KAOYAN_OPEN_ROOT || "";
        checkInside(runRoot);
        write(path.join(runRoot, "data-local", "kaoyan-open.sqlite"));
      }
      return child;
    };
    const spawnSync = (command: string, args: string[]) => {
      if (args[0].endsWith("portable-launch.mjs")) {
        launched = childAlive = true;
        write(path.join(runRoot, "logs", "server.pid"), "1234");
      }
      if (command === "cmd.exe") {
        stopped += 1;
        childAlive = false;
        fs.unlinkSync(path.join(runRoot, "logs", "server.pid"));
      }
      return { status: 0, stdout: "全部离线自检通过", stderr: "" };
    };
    const fetch = async (target: string) => ({
      ok: true, status: 200, text: async () => "今日学习",
      json: async () => ({
        ok: true, app: "kaoyan-open", dbReady: true, portableMode: true, enabledPackCount: 1,
        buildId: scenario === "wrong-build-response" ? "old-build" : packageBuild,
        instanceId: (scenario === "wrong-instance-response" || (scenario === "wrong-launch-response" && launched))
          ? "other-directory" : getLocalInstanceId(runRoot),
        request: target,
      }),
    });
    const http = {
      createServer: () => ({
        listen: (_port: number, _host: string, callback: () => void) => callback(),
        close: (callback: () => void) => callback(),
      }),
    };
    try {
      await vm.runInNewContext("(async () => {\n" + source + "\n})()", {
        fs: safeFs, path, crypto, os: { tmpdir: () => root }, spawn, spawnSync, http, getLocalInstanceId, fetch,
        AbortSignal, assert, process: proc, setTimeout: queueMicrotask,
        console: { log: () => {}, error: (...args: unknown[]) => messages.push(args.join(" ")) },
      });
    } catch (error) {
      if (error !== exit) throw error;
    }
    return { exit: proc.exitCode, copiedFiles, copiedPrivateFile, started, stopped, messages };
  } finally {
    removeFixture(root);
  }
}

test("portable smoke guard rejects previously used or mismatched artifacts before copying", async (context) => {
  const cases = ["used", "nested-link", "no-manifest", "stale-build", "missing-workspace-build", "missing-entry"] as const;
  const results = await Promise.all(cases.map(async (scenario) => [scenario, await simulateSmoke(scenario)] as const));
  context.diagnostic(JSON.stringify(results.map(([scenario, { exit, copiedFiles, copiedPrivateFile, started }]) => ({
    scenario, exit, copiedFiles, copiedPrivateFile, started,
  }))));
  for (const [scenario, result] of results) {
    assert.equal(result.exit, 1, scenario);
    assert.equal(result.copiedFiles, 0, scenario);
    assert.equal(result.copiedPrivateFile, false, scenario);
    assert.equal(result.started, 0, scenario);
  }
});

test("portable smoke guard verifies the build and both startup responses belong to its test copy", async (context) => {
  const fresh = await simulateSmoke("fresh");
  assert.equal(fresh.exit, 0);
  assert.equal(fresh.started, 1);
  assert.equal(fresh.stopped, 2);
  const cases = ["wrong-build-response", "wrong-instance-response", "wrong-launch-response"] as const;
  const results = await Promise.all(cases.map(async (scenario) => [scenario, await simulateSmoke(scenario)] as const));
  context.diagnostic(JSON.stringify([["fresh", fresh] as const, ...results].map(([scenario, { exit, started, stopped }]) => ({
    scenario, exit, started, stopped,
  }))));
  for (const [scenario, result] of results) {
    assert.equal(result.exit, 1, scenario);
    assert.equal(result.started, 1, scenario);
    assert.equal(result.stopped, 0, scenario);
  }
});
