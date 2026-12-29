import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const matchBuild = args.includes("--match-build");
const positional = args.filter((a) => !a.startsWith("--"));
const url = positional[0] || "http://127.0.0.1:3120/api/health";
const timeoutMs = Number(positional[1] || 30_000);
const deadline = Date.now() + timeoutMs;

let expectedBuildId = null;
if (matchBuild) {
  const buildIdPath = path.join(process.cwd(), "apps", "web", ".next", "BUILD_ID");
  if (fs.existsSync(buildIdPath)) {
    expectedBuildId = fs.readFileSync(buildIdPath, "utf8").trim() || null;
  }
}

async function fetchWithTimeout(targetUrl, ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(targetUrl, { signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  while (Date.now() < deadline) {
    try {
      const res = await fetchWithTimeout(url, 2000);
      if (res.ok) {
        if (matchBuild && expectedBuildId) {
          const data = await res.json().catch(() => null);
          if (data?.app !== "kaoyan-open") {
            console.error(
              `[ready] Port conflict: another application is listening on ${url} (app=${String(data?.app ?? "unknown")})`,
            );
            process.exitCode = 3;
            return;
          }
          const liveBuildId = data?.buildId ?? null;
          if (liveBuildId !== expectedBuildId) {
            console.log(
              `[ready] Stale server build detected (live=${liveBuildId}, disk=${expectedBuildId})`,
            );
            process.exitCode = 2;
            return;
          }
        } else {
          await res.body?.cancel();
        }
        console.log(`[ready] ${url} -> HTTP ${res.status}`);
        process.exitCode = 0;
        return;
      }
    } catch {
      // keep polling until deadline
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  console.error(`[ready] Timeout waiting for ${url}`);
  process.exitCode = 1;
}

await main();
