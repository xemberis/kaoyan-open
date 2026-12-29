import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const nextBin = path.join(repoRoot, "node_modules", "next", "dist", "bin", "next");
const mode = process.argv[2] || "dev";

const argsByMode = {
  dev: ["dev", "-H", "127.0.0.1", "-p", "3120"],
  build: ["build", "--webpack"],
  start: ["start", "-H", "127.0.0.1", "-p", "3120"],
};

const args = argsByMode[mode] ?? [mode, ...process.argv.slice(3)];
const res = spawnSync(process.execPath, [nextBin, ...args], {
  cwd: path.join(repoRoot, "apps", "web"),
  env: {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: "inherit",
});
process.exit(res.status ?? 1);
