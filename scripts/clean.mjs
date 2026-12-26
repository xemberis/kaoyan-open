import fs from "node:fs";
import path from "node:path";

/**
 * Safe cache cleaner (V2.5 Section 2.2 & 2.3):
 * - Deletes ONLY regenerable temporary cache entries explicitly listed in WHITELIST_CACHES.
 * - Resolves symlinks/junctions and checks repository boundary BEFORE any deletion.
 * - Always protects real SQLite + WAL/SHM files, user exports, backups, deletion tombstones, and secrets.
 */

export const WHITELIST_CACHES = [
  path.join("apps", "web", ".next", "cache"),
  path.join("tmp-test", "cache"),
];

const PROTECTED_PATTERNS = [
  /\.sqlite($|-wal$|-shm$)/i,
  /export/i,
  /backup/i,
  /tombstone/i,
  /byok\.json$/i,
  /data-local/i,
];

export function safeCleanCaches(
  repoRoot = process.cwd(),
  targets = WHITELIST_CACHES,
) {
  const realRoot = fs.realpathSync(repoRoot);
  const removed = [];
  const skipped = [];

  for (const relTarget of targets) {
    if (path.isAbsolute(relTarget)) {
      throw new Error(`拒绝清理绝对路径目标: ${relTarget}`);
    }
    const candidate = path.resolve(realRoot, relTarget);
    const relFromRoot = path.relative(realRoot, candidate);
    if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
      throw new Error(`拒绝清理越界路径: ${relTarget}`);
    }
    if (!fs.existsSync(candidate)) {
      skipped.push(relTarget);
      continue;
    }

    // Check symlink on the target itself or any parent segment inside repoRoot
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      throw new Error(`拒绝清理符号链接目标: ${relTarget}`);
    }

    const realCandidate = fs.realpathSync(candidate);
    const realRel = path.relative(realRoot, realCandidate);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error(`真实路径越出仓库边界，拒绝清理: ${relTarget}`);
    }

    // Scan recursively before deleting: refuse if any symlink points outside or to a protected file
    inspectSubtreeSafety(realCandidate, realRoot);

    fs.rmSync(realCandidate, { recursive: true, force: true });
    removed.push(relTarget);
  }

  return { removed, skipped };
}

function inspectSubtreeSafety(dirOrFile, realRoot) {
  const lst = fs.lstatSync(dirOrFile);
  if (lst.isSymbolicLink()) {
    throw new Error(`清理目标内包含符号链接，已拒绝执行: ${path.relative(realRoot, dirOrFile)}`);
  }
  const base = path.basename(dirOrFile);
  for (const pat of PROTECTED_PATTERNS) {
    if (pat.test(base)) {
      throw new Error(`清理目标内包含受保护用户数据，已拒绝执行: ${path.relative(realRoot, dirOrFile)}`);
    }
  }
  if (lst.isDirectory()) {
    for (const entry of fs.readdirSync(dirOrFile)) {
      inspectSubtreeSafety(path.join(dirOrFile, entry), realRoot);
    }
  }
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isCli) {
  try {
    const res = safeCleanCaches(process.cwd());
    console.log("[clean] PASS:", JSON.stringify(res));
  } catch (err) {
    console.error("[clean] BLOCKED:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
