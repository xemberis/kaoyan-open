import fs from "node:fs";
import path from "node:path";
import { getLocalInstanceId } from "./local-instance.mjs";

const args = process.argv.slice(2);
const matchBuild = args.includes("--match-build");
const positional = args.filter((a) => !a.startsWith("--"));
const url = positional[0] || "http://127.0.0.1:3120/api/health";
const timeoutMs = Number(positional[1] || 30_000);
const deadline = Date.now() + timeoutMs;
const configuredRoot = process.env.KAOYAN_OPEN_ROOT?.trim();
const instanceRoot =
  configuredRoot && fs.existsSync(configuredRoot) ? path.resolve(configuredRoot) : process.cwd();
const portable = fs.existsSync(path.join(instanceRoot, "PORTABLE_MANIFEST.json"));
const buildRoot = portable ? path.join(instanceRoot, "app") : process.cwd();
const serverCwd = path.join(buildRoot, "apps", "web");

let expectedBuildId = null;
if (matchBuild) {
  const buildIdPath = path.join(serverCwd, ".next", "BUILD_ID");
  if (fs.existsSync(buildIdPath)) {
    expectedBuildId = fs.readFileSync(buildIdPath, "utf8").trim() || null;
  }
}

async function fetchWithTimeout(targetUrl, ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const response = await fetch(targetUrl, { signal: ac.signal });
    if (!response.ok) {
      await response.body?.cancel();
      return { ok: false };
    }
    return { ok: true, status: response.status, data: await response.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  let sawUnreadyService = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetchWithTimeout(url, 2000);
      if (res.ok) {
        const data = res.data;
        if (data?.app !== "kaoyan-open") {
          console.error("[ready] The port is occupied by another application. Use a different PORT.");
          return 3;
        }
        if (typeof data.instanceId !== "string" || !data.instanceId) {
          console.error("[ready] The running version does not report its instance. It was left running. Use a different PORT.");
          return 4;
        }
        const expectedInstanceId = getLocalInstanceId(instanceRoot, process.env.KAOYAN_OPEN_DB_PATH, serverCwd);
        if (!expectedInstanceId || data.instanceId !== expectedInstanceId) {
          console.error("[ready] Cannot verify the running service uses this installation and data selection. Use a different PORT.");
          return 3;
        }
        if (expectedBuildId && data.buildId !== expectedBuildId) {
          console.error("[ready] This installation is still running an earlier build. Stop it from its own launcher or use a different PORT.");
          return 2;
        }
        console.log(`[ready] ${url} -> HTTP ${res.status}`);
        return 0;
      }
      sawUnreadyService = true;
    } catch {
      // keep polling until deadline
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (sawUnreadyService) {
    console.error("[ready] The port responded but readiness could not be verified. Use a different PORT if the service is still running.");
    return 3;
  }
  console.error(`[ready] Timeout waiting for ${url}`);
  return 1;
}

process.exitCode = await main();
