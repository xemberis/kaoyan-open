import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const tableFile = "PORTABLE_SHA256SUMS.txt";
const requiredTrees = ["app/apps/web/.next/static", "app/apps/web/.next/server", "content-packs"];
const optionalTrees = ["app/apps/web/public", "optional-packs"];
const optionalFiles = ["LICENSE", "CONTENT-LICENSE.md"];
const localNames = new Set(["data-local", "data-private", "exports", "backups", "logs", "tmp-test", "dist-portable", ".git"]);

function requiredFiles(nodeBinary) {
  return [
    `runtime/${nodeBinary}`,
    "runtime/NODE-LICENSE.txt",
    "THIRD-PARTY-NOTICES.txt",
    "start.bat",
    "stop.bat",
    "self-check.bat",
    "README-PORTABLE.txt",
    "PORTABLE_MANIFEST.json",
    "scripts/portable-launch.mjs",
    "scripts/portable-wait.mjs",
    "scripts/portable-self-check.mjs",
    "scripts/local-instance.mjs",
    "scripts/pack-checksum.mjs",
    "scripts/portable-integrity.mjs",
    "app/apps/web/server.js",
    "app/apps/web/.next/BUILD_ID",
    "app/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
  ];
}

function validComponents(relative) {
  const parts = relative.split("/");
  return parts.every((part) =>
    part && !/[\\:\x00-\x1f]/.test(part) && !/[. ]$/.test(part) &&
    !localNames.has(part.toLowerCase()) && !/^\.env(?:\.|$)/i.test(part)
  );
}

function findArtifact(root, relative) {
  if (!validComponents(relative)) throw new Error("发行校验清单包含范围之外的路径。");
  let current = root;
  let entry;
  const parts = relative.split("/");
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return null;
    if (entry.isSymbolicLink() || (index < parts.length - 1 && !entry.isDirectory())) {
      throw new Error(`发行路径包含链接或无效目录：${relative}`);
    }
  }
  return { location: current, entry };
}

function collectFiles(root, relative, targets) {
  const artifact = findArtifact(root, relative);
  if (!artifact) return;
  if (artifact.entry.isDirectory()) {
    for (const name of fs.readdirSync(artifact.location)) {
      collectFiles(root, `${relative}/${name}`, targets);
    }
  } else if (artifact.entry.isFile()) {
    targets.add(relative);
  } else {
    throw new Error(`不支持的发行文件类型：${relative}`);
  }
}

function verifyCoverage(paths, files) {
  for (const required of files) {
    if (!paths.has(required)) throw new Error(`发行校验清单缺少：${required}`);
  }
  const names = [...paths.keys()];
  for (const tree of requiredTrees) {
    if (!names.some((relative) => relative.startsWith(tree + "/"))) {
      throw new Error(`发行校验清单缺少资源目录：${tree}`);
    }
  }
}

async function hashArtifact(root, relative) {
  const artifact = findArtifact(root, relative);
  if (!artifact?.entry.isFile()) throw new Error(`缺少发行文件：${relative}`);
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(artifact.location)) hash.update(chunk);
  return hash.digest("hex");
}

export async function writePortableChecksums(root, nodeBinary) {
  const files = requiredFiles(nodeBinary);
  const paths = new Set(files);
  for (const relative of [...requiredTrees, ...optionalTrees]) {
    const artifact = findArtifact(root, relative);
    if (!artifact) continue;
    if (!artifact.entry.isDirectory()) throw new Error(`发行资源应为目录：${relative}`);
    collectFiles(root, relative, paths);
  }
  for (const relative of optionalFiles) {
    if (findArtifact(root, relative)) paths.add(relative);
  }
  verifyCoverage(paths, files);
  const lines = [];
  for (const relative of [...paths].sort()) {
    lines.push(`${await hashArtifact(root, relative)}  ${relative}`);
  }
  fs.writeFileSync(path.join(root, tableFile), lines.join("\n") + "\n", "utf8");
}

export async function verifyPortableChecksums(root, nodeBinary) {
  const table = findArtifact(root, tableFile);
  if (!table?.entry.isFile()) throw new Error("缺少发行校验清单。");
  const files = requiredFiles(nodeBinary);
  const fixed = new Set([...files, ...optionalFiles]);
  const trees = [...requiredTrees, ...optionalTrees];
  const entries = new Map();
  for (const line of fs.readFileSync(table.location, "utf8").trimEnd().split(/\r?\n/)) {
    const row = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!row) throw new Error("发行校验清单格式有误。");
    const [, hash, relative] = row;
    if (!validComponents(relative) || !(fixed.has(relative) || trees.some((tree) => relative.startsWith(tree + "/")))) {
      throw new Error("发行校验清单包含范围之外的路径。");
    }
    if (entries.has(relative)) throw new Error(`发行校验清单有重复记录：${relative}`);
    entries.set(relative, hash);
  }
  verifyCoverage(entries, files);
  for (const [relative, expected] of entries) {
    if (await hashArtifact(root, relative) !== expected) throw new Error(`发行文件校验不一致：${relative}`);
  }
  return entries.size;
}
