import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return (
    "{" +
    keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",") +
    "}"
  );
}

const repoRoot = process.cwd();
const packsDir = path.join(repoRoot, "content-packs");

if (fs.existsSync(packsDir)) {
  for (const ent of fs.readdirSync(packsDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(packsDir, ent.name);
    const mPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(mPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(mPath, "utf8"));
    const examScopes = JSON.parse(fs.readFileSync(path.join(dir, "exam-scopes.json"), "utf8"));
    const concepts = JSON.parse(fs.readFileSync(path.join(dir, "concepts.json"), "utf8"));
    const questions = JSON.parse(fs.readFileSync(path.join(dir, "questions.json"), "utf8"));
    const rubrics = JSON.parse(fs.readFileSync(path.join(dir, "rubrics.json"), "utf8"));

    const familyIds = new Set();
    for (const c of concepts) for (const f of c.family_ids) familyIds.add(f);
    for (const q of questions) familyIds.add(q.family_id);

    manifest.counts = {
      exam_scopes: examScopes.length,
      concepts: concepts.length,
      question_families: familyIds.size,
      initial_questions: questions.filter((q) => q.role === "initial").length,
      sealed_variants: questions.filter((q) => q.role === "sealed_variant").length,
      micro_checks: questions.filter((q) => q.role === "micro_check").length,
      total_questions: questions.length,
      rubric_points: rubrics.length,
    };

    const { checksum_sha256: _old, ...manifestNoHash } = manifest;
    const hash = createHash("sha256")
      .update(
        stableStringify({
          manifest: manifestNoHash,
          examScopes,
          concepts,
          questions,
          rubrics,
        }),
        "utf8",
      )
      .digest("hex");

    manifest.checksum_sha256 = hash;
    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    console.log(`[checksums] Updated ${ent.name}/manifest.json -> ${hash.slice(0, 16)}...`);
  }
}

const optionalPacksDir = path.join(repoRoot, "optional-packs");
if (fs.existsSync(optionalPacksDir)) {
  for (const ent of fs.readdirSync(optionalPacksDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(optionalPacksDir, ent.name);
    const mPath = path.join(dir, "manifest.json");
    const aPath = path.join(dir, "rights-audit.json");
    const wPath = path.join(dir, "words.json");
    if (!fs.existsSync(mPath) || !fs.existsSync(aPath) || !fs.existsSync(wPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(mPath, "utf8"));
    const rightsAudit = JSON.parse(fs.readFileSync(aPath, "utf8"));
    const words = JSON.parse(fs.readFileSync(wPath, "utf8"));
    manifest.counts = {
      total_words: words.length,
      syllabus_words: words.filter((w) => Boolean(w.syllabus_covered)).length,
      cleared_examples: words.filter((w) => w.example_status === "cleared_original").length,
      redacted_examples: words.filter((w) => w.example_status === "redacted_unlicensed").length,
    };
    const { checksum_sha256: _old, ...manifestNoHash } = manifest;
    const hash = createHash("sha256")
      .update(stableStringify({ manifest: manifestNoHash, rightsAudit, words }), "utf8")
      .digest("hex");
    manifest.checksum_sha256 = hash;
    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    console.log(`[checksums] Updated optional-packs/${ent.name}/manifest.json -> ${hash.slice(0, 16)}...`);
  }
}

// Generate root SHA256SUMS.txt over key deliverables
const targets = [
  "LICENSE",
  "CONTENT-LICENSE.md",
  "README.md",
  "package.json",
  "tsconfig.base.json",
  "start.bat",
  "stop.bat",
  "start.sh",
  "stop.sh",
  ".github/workflows/ci.yml",
];

function collectFiles(relDir) {
  const full = path.join(repoRoot, relDir);
  if (!fs.existsSync(full)) return;
  for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
    const childRel = path.join(relDir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === ".next" || ent.name === "node_modules") continue;
      collectFiles(childRel);
    } else {
      targets.push(childRel);
    }
  }
}

collectFiles("content-packs");
collectFiles("optional-packs");
collectFiles("packages");
collectFiles("scripts");

const lines = [];
for (const rel of targets.sort()) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) continue;
  const h = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  lines.push(`${h}  ${rel.replace(/\\/g, "/")}`);
}

fs.writeFileSync(path.join(repoRoot, "SHA256SUMS.txt"), lines.join("\n") + "\n", "utf8");
console.log(`[checksums] Wrote SHA256SUMS.txt (${lines.length} entries)`);
