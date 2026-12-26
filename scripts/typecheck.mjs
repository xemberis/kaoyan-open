import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const tscJs = path.join(root, "node_modules", "typescript", "bin", "tsc");

function run(args, cwd) {
  // Invoke node directly on typescript/bin/tsc without shell:true (eliminates Node 24 DEP0190)
  const res = spawnSync(process.execPath, [tscJs, ...args], {
    cwd,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

console.log("[typecheck] Checking packages, tests, scripts...");
run(["--noEmit", "-p", "tsconfig.base.json"], root);

console.log("[typecheck] Checking apps/web...");
run(["--noEmit"], path.join(root, "apps", "web"));

console.log("[typecheck] PASS");
