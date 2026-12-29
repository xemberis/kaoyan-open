import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const port = process.argv[2] || "3120";
const logsDir = path.join(repoRoot, "logs");
fs.mkdirSync(logsDir, { recursive: true });

const logFile = path.join(logsDir, "server.log");
const out = fs.openSync(logFile, "a");
const nextBin = path.join(repoRoot, "node_modules", "next", "dist", "bin", "next");

const child = spawn(
  process.execPath,
  [nextBin, "start", "-H", "127.0.0.1", "-p", port],
  {
    cwd: path.join(repoRoot, "apps", "web"),
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  },
);

child.unref();
fs.writeFileSync(path.join(logsDir, "server.pid"), String(child.pid), "utf8");
console.log(`[launch] Started background server PID ${child.pid} on 127.0.0.1:${port}`);
