import fs from "node:fs";
import path from "node:path";

const ROOT_WHITELIST = new Set([
  "apps",
  "packages",
  "content-packs",
  "optional-packs",
  "tests",
  "scripts",
  "docs",
  "LICENSE",
  "CONTENT-LICENSE.md",
  "README.md",
  "SHA256SUMS.txt",
  "package.json",
  "package-lock.json",
  "tsconfig.base.json",
  ".gitignore",
  "start.bat",
  "stop.bat",
  "start.sh",
  "stop.sh",
  ".github",
  // Ignored runtime directories allowed on local disk
  "node_modules",
  "data-local",
  "exports",
  "backups",
  "logs",
  "tmp-test",
  "dist-portable",
  ".git",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  "data-local",
  "exports",
  "backups",
  "logs",
  "tmp-test",
  "dist-portable",
]);

const FORBIDDEN_PATTERNS = [
  { name: "secret_api_key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "private_key_block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "hardcoded_windows_abs_path", re: /[A-Za-z]:\\(?:code|Users|Program)/ },
  { name: "private_repo_import", re: /kaoyan-system|kaoyan-business|kaoyan-p01-pilot/ },
  { name: "politics_asset_leak", re: /毛中特|马原|史纲|思法|形策|politics_micro_lessons/ },
];

const TEXT_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".bat",
  ".sh",
  ".yml",
  ".yaml",
  ".webmanifest",
  ".md",
]);

const FRONTEND_PLACEHOLDER_PATTERNS = [
  { name: "legacy_demo_pack_id", re: /demo-reliability-stub/ },
  { name: "legacy_demo_scope_id", re: /scope-demo-generic/ },
  { name: "legacy_demo_concept_id", re: /demo\.retest_pairing/ },
];

export function runHygieneAudit(repoRoot = process.cwd()) {
  const issues = [];

  // 1. Root whitelist check
  for (const entry of fs.readdirSync(repoRoot)) {
    if (!ROOT_WHITELIST.has(entry)) {
      issues.push(`根目录出现非白名单项: ${entry}`);
    }
  }

  // 2. Scan source & content files
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(repoRoot, full);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (ent.name.endsWith(".sqlite") || ent.name.endsWith(".db")) {
        issues.push(`源码树内禁止存放数据库文件: ${rel}`);
        continue;
      }
      const ext = path.extname(ent.name).toLowerCase();
      if (!TEXT_EXTS.has(ext)) continue;
      // Skip auditing hygiene-audit.mjs itself for pattern definitions
      if (rel === path.join("scripts", "hygiene-audit.mjs")) continue;
      // Skip lockfile
      if (ent.name === "package-lock.json") continue;

      const text = fs.readFileSync(full, "utf8");
      for (const pat of FORBIDDEN_PATTERNS) {
        if (pat.re.test(text)) {
          issues.push(`违规内容 (${pat.name}): ${rel}`);
        }
      }
      if (rel.startsWith(path.join("apps", "web", "src"))) {
        for (const pat of FRONTEND_PLACEHOLDER_PATTERNS) {
          if (pat.re.test(text)) {
            issues.push(`前台残留占位标识符 (${pat.name}): ${rel}`);
          }
        }
      }
    }
  }
  walk(repoRoot);

  // 3. Verify README contains mandatory MIT trademark disclaimer (V2.5 Section 2.2)
  const readmePath = path.join(repoRoot, "README.md");
  if (!fs.existsSync(readmePath)) {
    issues.push("缺少根目录 README.md");
  } else {
    const readmeText = fs.readFileSync(readmePath, "utf8");
    if (
      !readmeText.includes("不包含项目名称、标识及官方在线服务品牌授权") ||
      !readmeText.includes("不得以官方名义宣传")
    ) {
      issues.push("README.md 缺少 V2.5 2.2 节强制要求的 MIT 商标与非官方名义再分发声明");
    }
  }

  // 4. Verify every content pack has explicit license, checksum, CONTENT-LICENSE registration, and at least 1 formal pack
  const contentLicensePath = path.join(repoRoot, "CONTENT-LICENSE.md");
  const contentLicenseText = fs.existsSync(contentLicensePath)
    ? fs.readFileSync(contentLicensePath, "utf8")
    : "";
  let formalPackCount = 0;
  const packsDir = path.join(repoRoot, "content-packs");
  if (fs.existsSync(packsDir)) {
    for (const ent of fs.readdirSync(packsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const mPath = path.join(packsDir, ent.name, "manifest.json");
      if (!fs.existsSync(mPath)) {
        issues.push(`内容包缺少 manifest.json: ${ent.name}`);
        continue;
      }
      const m = JSON.parse(fs.readFileSync(mPath, "utf8"));
      if (!m.license) issues.push(`内容包缺少 license: ${ent.name}`);
      if (!m.checksum_sha256 || m.checksum_sha256 === "PENDING_CHECKSUM") {
        issues.push(`内容包尚未生成有效 checksum_sha256: ${ent.name}`);
      }
      if (!contentLicenseText.includes(m.pack_id || ent.name)) {
        issues.push(`CONTENT-LICENSE.md 未登记内容包: ${m.pack_id || ent.name}`);
      }
      if (m.demo_placeholder !== true) {
        formalPackCount += 1;
        // Doc-vs-manifest count consistency sentinel
        const sealedCount = Number(m.counts?.sealed_variants ?? 0);
        const totalCount = Number(m.counts?.total_questions ?? 0);
        const readmeText = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8") : "";
        if (sealedCount > 0) {
          const expectedSealed = `${sealedCount} 道未见密封变式`;
          if (!readmeText.includes(expectedSealed)) {
            issues.push(`README.md 密封变式计数与 manifest.json 不一致（期望包含「${expectedSealed}」）`);
          }
          if (!contentLicenseText.includes(expectedSealed)) {
            issues.push(`CONTENT-LICENSE.md 密封变式计数与 manifest.json 不一致（期望包含「${expectedSealed}」）`);
          }
        }
        if (totalCount > 0) {
          const expectedTotal = `${totalCount} 题`;
          if (!readmeText.includes(expectedTotal)) {
            issues.push(`README.md 总题数与 manifest.json 不一致（期望包含「${expectedTotal}」）`);
          }
          if (!contentLicenseText.includes(expectedTotal)) {
            issues.push(`CONTENT-LICENSE.md 总题数与 manifest.json 不一致（期望包含「${expectedTotal}」）`);
          }
        }
      }
    }
  }
  if (formalPackCount === 0) {
    issues.push("content-packs/ 至少需要包含 1 个非占位正式内容包 (demo_placeholder: false)");
  }

  // 5. Verify optional-packs (e.g. english-vocab-5544) license, rights-audit, checksum & zero redacted-example leak
  const optionalDir = path.join(repoRoot, "optional-packs");
  if (fs.existsSync(optionalDir)) {
    for (const ent of fs.readdirSync(optionalDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(optionalDir, ent.name);
      const mPath = path.join(dir, "manifest.json");
      const aPath = path.join(dir, "rights-audit.json");
      const wPath = path.join(dir, "words.json");
      if (!fs.existsSync(mPath) || !fs.existsSync(aPath) || !fs.existsSync(wPath)) {
        issues.push(`可选扩展包缺少必需文件 (manifest/rights-audit/words): ${ent.name}`);
        continue;
      }
      const m = JSON.parse(fs.readFileSync(mPath, "utf8"));
      if (!m.license) issues.push(`可选扩展包缺少 license: ${ent.name}`);
      if (!m.checksum_sha256 || m.checksum_sha256 === "PENDING_CHECKSUM") {
        issues.push(`可选扩展包缺少有效 checksum_sha256: ${ent.name}`);
      }
      if (!contentLicenseText.includes(m.pack_id || ent.name)) {
        issues.push(`CONTENT-LICENSE.md 未登记可选扩展包: ${m.pack_id || ent.name}`);
      }
      const wordsRaw = fs.readFileSync(wPath, "utf8");
      if (wordsRaw.includes("reading_passage:") || wordsRaw.includes("past_exam:")) {
        issues.push(`可选扩展包 words.json 存在未剥离来源标识: ${ent.name}`);
      }
      const words = JSON.parse(wordsRaw);
      if (Array.isArray(words)) {
        const leaked = words.filter(
          (w) => w.example_status === "redacted_unlicensed" && String(w.example || "").trim() !== "",
        );
        if (leaked.length > 0) {
          issues.push(`可选扩展包存在 ${leaked.length} 条未清空受限例句: ${ent.name}`);
        }
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isCli) {
  const res = runHygieneAudit(process.cwd());
  if (!res.ok) {
    console.error("[hygiene-audit] FAILED:");
    for (const i of res.issues) console.error(" -", i);
    process.exit(1);
  }
  console.log("[hygiene-audit] PASS (0 issues)");
}
