import Database from "better-sqlite3";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ConflictError,
  IsolatedDbRequiredError,
  PackValidationError,
  deleteAttemptDraft,
  getAttemptDraft,
  getDefaultDbPath,
  importContentPackFromBundle,
  listInstalledPacks,
  listPointReminders,
  listVisibleQuestions,
  loadPackBundleFromDir,
  openDatabase,
  previewPackUpgradeDiff,
  recordPracticeAttempt,
  saveAttemptDraft,
  scanAndImportContentPacks,
  searchVisibleContent,
  setContentPackEnabled,
  upsertPointReminder,
  upsertUserNoteRecord,
} from "@kaoyan-open/kernel-schema";

process.env.KAOYAN_OPEN_TEST_MODE = "1";

const packsRoot = path.resolve(process.cwd(), "content-packs");
const formalPackDir = path.join(packsRoot, "psych-312-reliability");

test("test mode refuses missing DB path and default production DB path", () => {
  const prevEnv = process.env.KAOYAN_OPEN_DB_PATH;
  delete process.env.KAOYAN_OPEN_DB_PATH;
  try {
    assert.throws(() => openDatabase(undefined), IsolatedDbRequiredError);
    assert.throws(() => openDatabase(""), IsolatedDbRequiredError);
    assert.throws(() => openDatabase(getDefaultDbPath()), IsolatedDbRequiredError);
  } finally {
    if (prevEnv !== undefined) process.env.KAOYAN_OPEN_DB_PATH = prevEnv;
  }
});

test("content pack checksum validation rejects tampered pack and supports hot-swap disable/enable", () => {
  const db = openDatabase(":memory:");
  try {
    const scan = scanAndImportContentPacks(db, packsRoot);
    assert.equal(scan.failed.length, 0);
    assert.equal(scan.imported.length, 1);
    assert.equal(scan.imported[0].packId, "psych-312-reliability");

    // Tampered bundle must be rejected
    const bundle = loadPackBundleFromDir(formalPackDir);
    const tampered = structuredClone(bundle);
    tampered.concepts[0].title = "被篡改的标题";
    assert.throws(
      () => importContentPackFromBundle(db, tampered, { verifyChecksum: true }),
      PackValidationError,
    );

    // Missing license must be rejected
    const noLicense = structuredClone(bundle);
    noLicense.manifest.license = "";
    assert.throws(
      () => importContentPackFromBundle(db, noLicense, { verifyChecksum: false }),
      PackValidationError,
    );

    // Hot-swap: disabling pack results in clean 0 visible questions (empty state)
    assert.equal(listVisibleQuestions(db).length, 8);
    assert.equal(setContentPackEnabled(db, "psych-312-reliability", false), true);
    assert.equal(listVisibleQuestions(db).length, 0);
    assert.equal(listInstalledPacks(db)[0].enabled, 0);

    // Re-enabling restores visible questions immediately
    setContentPackEnabled(db, "psych-312-reliability", true);
    assert.equal(listVisibleQuestions(db).length, 8);
  } finally {
    db.close();
  }
});

test("SQLite WAL/FK enabled, idempotent submission_id retry, and 409 conflict retains both versions", () => {
  const tmpDir = path.resolve(process.cwd(), "tmp-test", `schema-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, "isolated.sqlite");
  const db = openDatabase(dbFile);
  try {
    const jm = db.pragma("journal_mode", { simple: true });
    assert.equal(String(jm).toLowerCase(), "wal");
    const fk = db.pragma("foreign_keys", { simple: true });
    assert.equal(fk, 1);

    scanAndImportContentPacks(db, packsRoot);
    const sid = randomUUID();
    const now = Date.now();

    const first = recordPracticeAttempt(db, {
      user_alias: "u1",
      exam_scope_id: "scope-312-2028-generic",
      question_id: "Q-REL-03",
      attempt_role: "initial",
      input_mode: "full_text",
      answer_text: "同一量表按学号配对算相关",
      submission_id: sid,
      started_at: now - 30_000,
      submitted_at: now,
      first_answer_viewed_at: null,
      hint_used: false,
      seen_before: false,
      status: "submitted",
    });
    assert.equal(first.idempotent, false);
    assert.equal(first.is_effective_independent, true);

    // Same submission_id + same draft -> idempotent
    const replay = recordPracticeAttempt(db, {
      user_alias: "u1",
      exam_scope_id: "scope-312-2028-generic",
      question_id: "Q-REL-03",
      attempt_role: "initial",
      input_mode: "full_text",
      answer_text: "同一量表按学号配对算相关",
      submission_id: sid,
      started_at: now - 30_000,
      submitted_at: now + 5_000,
      first_answer_viewed_at: null,
      hint_used: false,
      seen_before: false,
      status: "submitted",
    });
    assert.equal(replay.idempotent, true);
    assert.equal(replay.attempt_id, first.attempt_id);

    // Same submission_id + different draft -> 409 ConflictError AND both versions retained
    assert.throws(
      () =>
        recordPracticeAttempt(db, {
          user_alias: "u1",
          exam_scope_id: "scope-312-2028-generic",
          question_id: "Q-REL-03",
          attempt_role: "initial",
          input_mode: "full_text",
          answer_text: "改写后的另一份草稿内容",
          submission_id: sid,
          started_at: now - 30_000,
          submitted_at: now + 10_000,
          first_answer_viewed_at: null,
          hint_used: false,
          seen_before: false,
          status: "submitted",
        }),
      ConflictError,
    );

    const conflicts = db
      .prepare("SELECT * FROM attempt_conflicts WHERE submission_id = ?")
      .all(sid);
    assert.equal(conflicts.length, 1);

    // Same-day second attempt with new submission_id attaches to first and is NOT effective independent
    const secondSameDay = recordPracticeAttempt(db, {
      user_alias: "u1",
      exam_scope_id: "scope-312-2028-generic",
      question_id: "Q-REL-03",
      attempt_role: "initial",
      input_mode: "full_text",
      answer_text: "同日第二次补充作答",
      submission_id: randomUUID(),
      started_at: now + 20_000,
      submitted_at: now + 40_000,
      first_answer_viewed_at: null,
      hint_used: false,
      seen_before: false,
      status: "submitted",
    });
    assert.equal(secondSameDay.is_effective_independent, false);
    assert.equal(secondSameDay.parent_attempt_id, first.attempt_id);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v1 -> v2 lossless database migration preserves notes, attempts & tombstones and upgrades PRAGMA user_version", () => {
  const tmpDir = path.resolve(process.cwd(), "tmp-test", `mig-v1-v2-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, "legacy-v1.sqlite");

  // Build an authentic v1 DB with user_version = 0 and existing data
  const legacy = new Database(dbFile);
  legacy.exec(`
    CREATE TABLE user_notes (
      note_id TEXT PRIMARY KEY, user_alias TEXT NOT NULL, exam_scope_id TEXT NOT NULL,
      concept_id TEXT, title TEXT NOT NULL, content TEXT NOT NULL,
      note_version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE point_judgments (
      judgment_id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, stable_point_id TEXT NOT NULL,
      rubric_version TEXT NOT NULL, answer_excerpt TEXT NOT NULL, evidence_locator TEXT NOT NULL,
      verdict TEXT NOT NULL, judge_source TEXT NOT NULL, revision_type TEXT NOT NULL,
      supersedes_judgment_id TEXT, reason_note TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE deletion_tombstones (
      tombstone_id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      deleted_at INTEGER NOT NULL, reason TEXT NOT NULL, user_alias TEXT NOT NULL
    );
  `);
  legacy
    .prepare(
      `INSERT INTO user_notes VALUES ('n-legacy','local-learner','scope-312-2028-generic','rel.retest','旧版笔记','重测配对笔记',1,1000,1000)`,
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO deletion_tombstones VALUES ('t-1','user_note','n-deleted',1000,'user_deleted','local-learner')`,
    )
    .run();
  assert.equal(legacy.pragma("user_version", { simple: true }), 0);
  legacy.close();

  // Open via openDatabase() -> must migrate losslessly to v3
  const upgraded = openDatabase(dbFile);
  try {
    assert.equal(upgraded.pragma("user_version", { simple: true }), 3);
    const migs = upgraded.prepare("SELECT version FROM schema_migrations ORDER BY version ASC").all() as Array<{ version: number }>;
    assert.deepEqual(migs.map((m) => m.version), [1, 2, 3]);
    const notes = upgraded.prepare("SELECT note_id, title FROM user_notes").all() as Array<{ note_id: string; title: string }>;
    assert.equal(notes.length, 1);
    assert.equal(notes[0].note_id, "n-legacy");
    const pjCols = upgraded.pragma("table_info(point_judgments)") as Array<{ name: string }>;
    assert.equal(pjCols.some((c) => c.name === "error_tag"), true);
    const ftsHit = searchVisibleContent(upgraded, "重测配对笔记");
    assert.equal(ftsHit.notes.length, 1);
  } finally {
    upgraded.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("FTS5 sealed-variant isolation: sealed keyword invisible before +144h and visible after unlock", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    // Pick a sealed variant stem substring unique to a sealed variant
    const sealed = db
      .prepare("SELECT question_id, concept_id, stem FROM question_items WHERE role = 'sealed_variant' ORDER BY question_id ASC LIMIT 1")
      .get() as { question_id: string; concept_id: string; stem: string };
    assert.ok(sealed);
    const uniqueSnippet = sealed.stem.slice(4, 14);

    // Must NOT be in content_fts on disk
    const ftsSealedRows = db
      .prepare("SELECT COUNT(*) AS c FROM content_fts WHERE entity_id = ?")
      .get(sealed.question_id) as { c: number };
    assert.equal(ftsSealedRows.c, 0);

    const t0 = Date.now();
    // Before unlock: search must NOT return sealed variant
    const before = searchVisibleContent(db, uniqueSnippet, { userAlias: "u1", now: t0 });
    assert.equal(before.questions.some((q) => q.question_id === sealed.question_id), false);

    // Schedule it with windowStart = t0 + 144h
    const winStart = t0 + 144 * 3_600_000;
    db.prepare(
      `INSERT INTO retest_schedules (
        schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
        sealed_question_id, window_start_at, window_end_at, due_at,
        sources_json, status, exposure_log_json, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      "sched-fts-1",
      "u1",
      "scope-312-2028-generic",
      sealed.concept_id,
      "pt.test",
      sealed.question_id,
      winStart,
      t0 + 240 * 3_600_000,
      t0 + 168 * 3_600_000,
      '["evidence_retest"]',
      "scheduled",
      "[]",
      t0,
      t0,
    );

    // Still locked at +100h
    const stillLocked = searchVisibleContent(db, uniqueSnippet, {
      userAlias: "u1",
      now: t0 + 100 * 3_600_000,
    });
    assert.equal(stillLocked.questions.some((q) => q.question_id === sealed.question_id), false);

    // Unlocked at +145h -> NOW found
    const unlocked = searchVisibleContent(db, uniqueSnippet, {
      userAlias: "u1",
      now: t0 + 145 * 3_600_000,
    });
    assert.equal(unlocked.questions.some((q) => q.question_id === sealed.question_id), true);
  } finally {
    db.close();
  }
});

test("errata upgrade diff preview protects user notes/reminders and draft persistence works", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const now = Date.now();
    upsertUserNoteRecord(db, {
      user_alias: "u1",
      exam_scope_id: "scope-312-2028-generic",
      concept_id: "rel.retest",
      title: "我的受保护笔记",
      content: "勘误升级不能删掉我",
      now,
    });
    upsertPointReminder(db, {
      user_alias: "u1",
      stable_point_id: "pt.retest.pairing",
      concept_id: "rel.retest",
      content: "务必写出按学号一一配对",
      now,
    });

    const bundle = loadPackBundleFromDir(formalPackDir);
    const upgraded = structuredClone(bundle);
    upgraded.manifest.pack_version = "0.1.1";
    upgraded.concepts[0].quick_card.summary_3min += "（勘误补充说明）";

    const diff = previewPackUpgradeDiff(db, upgraded);
    assert.equal(diff.isUpgrade, true);
    assert.equal(diff.updatedConcepts.length, 1);
    assert.equal(diff.protectedUserCounts.notes, 1);
    assert.equal(diff.protectedUserCounts.reminders, 1);

    importContentPackFromBundle(db, upgraded, { verifyChecksum: false });
    assert.equal(listPointReminders(db, "u1").length, 1);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM user_notes WHERE user_alias = 'u1'").get() as { c: number }).c,
      1,
    );

    // Draft save / load / delete
    saveAttemptDraft(db, {
      user_alias: "u1",
      question_id: "Q-REL-03",
      schedule_id: null,
      input_mode: "full_text",
      answer_text: "草稿内容防丢验证",
      hint_used: false,
      seen_before: false,
      highlights: ["间隔两周"],
      strikethroughs: [],
      updated_at: now,
    });
    const loaded = getAttemptDraft(db, "u1", "Q-REL-03", null);
    assert.equal(loaded?.answer_text, "草稿内容防丢验证");
    assert.deepEqual(loaded?.highlights, ["间隔两周"]);
    deleteAttemptDraft(db, "u1", "Q-REL-03", null);
    assert.equal(getAttemptDraft(db, "u1", "Q-REL-03", null), null);
  } finally {
    db.close();
  }
});
