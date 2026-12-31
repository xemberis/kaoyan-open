import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  applyRestoreBundle,
  deleteNoteWithTombstone,
  exportUserBundle,
  exportUserMarkdown,
  openDatabase,
  previewRestoreBundle,
  scanAndImportContentPacks,
  upsertPointReminder,
} from "@kaoyan-open/kernel-schema";
import { safeCleanCaches } from "../scripts/clean.mjs";

process.env.KAOYAN_OPEN_TEST_MODE = "1";

function fileSha256(p: string): string {
  return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

test("V2.5 Section 2.3 reverse test 1: clean deletes ONLY whitelisted cache and preserves sibling export checksum", () => {
  const sandbox = path.resolve(process.cwd(), "tmp-test", `clean-rev1-${Date.now()}`);
  const cacheDir = path.join(sandbox, "tmp-test", "cache");
  const exportFile = path.join(sandbox, "tmp-test", "user-export-valid.json");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, "temp.bin"), "regenerable-cache");
  fs.writeFileSync(exportFile, JSON.stringify({ important: "user-export-data" }));

  const beforeHash = fileSha256(exportFile);
  try {
    const res = safeCleanCaches(sandbox, [path.join("tmp-test", "cache")]);
    assert.deepEqual(res.removed, [path.join("tmp-test", "cache")]);
    assert.equal(fs.existsSync(cacheDir), false);
    assert.equal(fs.existsSync(exportFile), true);
    assert.equal(fileSha256(exportFile), beforeHash);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test("V2.5 Section 2.3 reverse test 2: clean refuses symlink/protected file or boundary escape", () => {
  const sandbox = path.resolve(process.cwd(), "tmp-test", `clean-rev2-${Date.now()}`);
  const cacheDir = path.join(sandbox, "tmp-test", "cache");
  const dbDir = path.join(sandbox, "data-local");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });
  const fakeRealDb = path.join(dbDir, "kaoyan-open.sqlite");
  fs.writeFileSync(fakeRealDb, "REAL_DB_BYTES");

  try {
    // Escaping repo boundary must fail
    assert.throws(() => safeCleanCaches(sandbox, ["../outside-dir"]));

    // Protected sqlite file inside cache dir must block deletion
    fs.writeFileSync(path.join(cacheDir, "kaoyan-open.sqlite"), "SHOULD_NOT_DELETE");
    assert.throws(() => safeCleanCaches(sandbox, [path.join("tmp-test", "cache")]));
    assert.equal(fs.existsSync(fakeRealDb), true);

    // Junction/symlink pointing to data-local must be rejected
    const linkPath = path.join(sandbox, "tmp-test", "link-to-db");
    fs.symlinkSync(dbDir, linkPath, "junction");
    assert.throws(() => safeCleanCaches(sandbox, [path.join("tmp-test", "link-to-db")]));
    assert.equal(fs.existsSync(fakeRealDb), true);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test("V2.5 Section 2.3 reverse test 3: delete note then import earlier backup merges tombstones, warns, and blocks resurrection", () => {
  const db = openDatabase(":memory:");
  try {
    const t0 = Date.now() - 10_000;
    db.prepare(
      `INSERT INTO user_notes (note_id, user_alias, exam_scope_id, concept_id, title, content, note_version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run("n-1", "u1", "scope-312-2028-generic", "rel.retest", "笔记1", "保留内容", 1, t0, t0);
    db.prepare(
      `INSERT INTO user_notes (note_id, user_alias, exam_scope_id, concept_id, title, content, note_version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run("n-2", "u1", "scope-312-2028-generic", "rel.retest", "笔记2（稍后删除）", "将被删除", 1, t0, t0);

    // Take an EARLIER backup before n-2 is deleted
    const olderBackup = exportUserBundle(db, "u1", t0 + 1000);
    assert.equal(olderBackup.data.user_notes.length, 2);
    assert.equal(olderBackup.data.deletion_tombstones.length, 0);

    // Now delete n-2 (creates tombstone)
    const tomb = deleteNoteWithTombstone(db, "n-2", "u1", "user_deleted", t0 + 5000);
    assert.ok(tomb);

    // Preview importing the earlier backup -> MUST warn and filter n-2
    const preview = previewRestoreBundle(db, olderBackup, "u1");
    assert.equal(preview.valid, true);
    assert.equal(preview.staleBackupWarning, true);
    assert.equal(preview.filteredByTombstone.length, 1);
    assert.equal(preview.filteredByTombstone[0].entity_id, "n-2");
    assert.equal(preview.restorableCounts.notes, 0);
    assert.equal(preview.notesPreview.find((note) => note.note_id === "n-1")?.alreadyPresent, true);

    // Apply restore -> n-2 MUST NOT be resurrected
    const applied = applyRestoreBundle(db, olderBackup, { userAlias: "u1" });
    assert.equal(applied.applied, true);
    const remaining = db
      .prepare("SELECT note_id FROM user_notes WHERE user_alias = ?")
      .all("u1") as Array<{ note_id: string }>;
    assert.deepEqual(
      remaining.map((r) => r.note_id),
      ["n-1"],
    );
  } finally {
    db.close();
  }
});

test("restore protects newer local notes, accepts legacy v1 checksum, restores conflicts & settings, and exports Markdown", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, path.resolve(process.cwd(), "content-packs"));
    const t0 = Date.now() - 20_000;
    db.prepare(
      `INSERT INTO user_notes (note_id, user_alias, exam_scope_id, concept_id, title, content, note_version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run("n-edit", "u1", "scope-312-2028-generic", "rel.retest", "旧标题", "旧内容", 1, t0, t0);
    upsertPointReminder(db, {
      user_alias: "u1",
      stable_point_id: "pt.retest.pairing",
      concept_id: "rel.retest",
      content: "写清按学号一一配对",
      now: t0,
    });

    const backup = exportUserBundle(db, "u1", t0 + 1000);
    assert.equal(backup.data.point_reminders?.length, 1);

    // Update note locally to v2 (newer than backup)
    db.prepare(
      "UPDATE user_notes SET title = '本机新版标题', content = '本机新版内容', note_version = 2, updated_at = ? WHERE note_id = 'n-edit'",
    ).run(t0 + 10_000);

    const preview = previewRestoreBundle(db, backup, "u1");
    assert.equal(preview.valid, true);
    assert.equal(preview.newerLocalProtectedCount, 1);
    assert.equal(preview.notesPreview[0].newerLocalExists, true);

    const applied = applyRestoreBundle(db, backup, { userAlias: "u1" });
    assert.equal(applied.applied, true);
    const localNote = db.prepare("SELECT title, note_version FROM user_notes WHERE note_id = 'n-edit'").get() as {
      title: string;
      note_version: number;
    };
    assert.equal(localNote.title, "本机新版标题");
    assert.equal(localNote.note_version, 2);

    // Legacy v1 checksum (JSON.stringify) remains backward-compatible
    const { checksum_sha256: _c, ...rest } = backup;
    const legacyHash = createHash("sha256").update(JSON.stringify(rest), "utf8").digest("hex");
    const legacyPreview = previewRestoreBundle(db, { ...rest, checksum_sha256: legacyHash }, "u1");
    assert.equal(legacyPreview.valid, true);

    // Human-readable Markdown export contains notes + reminders and ZERO sealed variants or secrets
    const md = exportUserMarkdown(db, "u1", t0 + 15_000);
    assert.ok(md.includes("本机新版标题"));
    assert.ok(md.includes("考前止血清单"));
    assert.equal(md.includes("sk-"), false);
  } finally {
    db.close();
  }
});
