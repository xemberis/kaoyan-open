import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  applyRestoreBundle,
  deleteNoteWithTombstone,
  exportUserBundle,
  openDatabase,
  previewRestoreBundle,
  recordPracticeAttempt,
  scanAndImportContentPacks,
} from "@kaoyan-open/kernel-schema";

process.env.KAOYAN_OPEN_TEST_MODE = "1";

const tmpRoot = path.resolve(process.cwd(), "tmp-test", `export-verify-${Date.now()}`);
fs.mkdirSync(tmpRoot, { recursive: true });

try {
  const dbPathA = path.join(tmpRoot, "source.sqlite");
  const dbPathB = path.join(tmpRoot, "isolated-restore.sqlite");

  const dbA = openDatabase(dbPathA);
  const scanA = scanAndImportContentPacks(dbA, path.resolve(process.cwd(), "content-packs"));
  assert.ok(scanA.imported.length >= 1, "expected at least one content pack imported");

  const now = Date.now();
  // Create two notes, export early backup, then delete note 2 (creating a tombstone)
  dbA
    .prepare(
      `INSERT INTO user_notes (note_id, user_alias, exam_scope_id, concept_id, title, content, note_version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run("note-keep", "local-learner", "scope-312-2028-generic", "rel.retest", "保留笔记", "正文A", 1, now, now);
  dbA
    .prepare(
      `INSERT INTO user_notes (note_id, user_alias, exam_scope_id, concept_id, title, content, note_version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run("note-del", "local-learner", "scope-312-2028-generic", "rel.retest", "待删笔记", "正文B", 1, now, now);

  recordPracticeAttempt(dbA, {
    user_alias: "local-learner",
    exam_scope_id: "scope-312-2028-generic",
    question_id: "Q-REL-03",
    attempt_role: "initial",
    input_mode: "full_text",
    answer_text: "同一量表按学号配对算相关",
    submission_id: randomUUID(),
    started_at: now - 60_000,
    submitted_at: now,
    first_answer_viewed_at: null,
    hint_used: false,
    seen_before: false,
    status: "submitted",
  });

  const tombstone = deleteNoteWithTombstone(
    dbA,
    "note-del",
    "local-learner",
    "verify_tombstone",
    now + 1000,
  );
  assert.ok(tombstone, "tombstone must be created");

  const bundle = exportUserBundle(dbA, "local-learner", now + 2000);
  assert.equal(bundle.data.user_notes.length, 1);
  assert.equal(bundle.data.deletion_tombstones.length, 1);
  assert.equal(bundle.data.practice_attempts.length, 1);

  // Restore into a completely isolated second DB
  const dbB = openDatabase(dbPathB);
  scanAndImportContentPacks(dbB, path.resolve(process.cwd(), "content-packs"));

  const preview = previewRestoreBundle(dbB, bundle, "local-learner");
  assert.equal(preview.valid, true);
  assert.equal(preview.restorableCounts.notes, 1);
  assert.equal(preview.restorableCounts.attempts, 1);

  const applied = applyRestoreBundle(dbB, bundle, { userAlias: "local-learner" });
  assert.equal(applied.applied, true);

  const restoredNotes = dbB.prepare("SELECT note_id FROM user_notes").all() as Array<{ note_id: string }>;
  const restoredTombs = dbB.prepare("SELECT entity_id FROM deletion_tombstones").all() as Array<{ entity_id: string }>;
  const restoredAttempts = dbB.prepare("SELECT attempt_id FROM practice_attempts").all() as Array<{ attempt_id: string }>;

  assert.deepEqual(restoredNotes.map((n) => n.note_id), ["note-keep"]);
  assert.deepEqual(restoredTombs.map((t) => t.entity_id), ["note-del"]);
  assert.equal(restoredAttempts.length, 1);

  dbA.close();
  dbB.close();
  console.log("[export-verify] PASS (entities, versions, ledger & tombstones consistent)");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
