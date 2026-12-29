import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  applyRestoreBundle,
  exportUserBundle,
  openDatabase,
  previewRestoreBundle,
  scanAndImportContentPacks,
} from "@kaoyan-open/kernel-schema";
import {
  getReviewSnapshot,
  getVocabSnapshot,
  listOptionalVocabPacks,
  mountOptionalVocabPack,
  submitObjectiveAnswer,
  submitPracticeAttempt,
  submitPracticeJudgment,
  submitVocabReview,
  syncMasteryLedger,
  toggleOptionalVocabPack,
  updateAppSettings,
  validateOptionalVocabPackDir,
} from "@kaoyan-open/app-core";

process.env.KAOYAN_OPEN_TEST_MODE = "1";
const repoRoot = process.cwd();
const packsRoot = path.resolve(repoRoot, "content-packs");
const vocabPackDir = path.resolve(repoRoot, "optional-packs", "english-vocab-5544");

test("optional-packs/english-vocab-5544 passes field-level rights audit and SHA-256 verification", () => {
  const { manifest, rightsAudit, words, checksum } = validateOptionalVocabPackDir(vocabPackDir);
  assert.equal(manifest.pack_id, "english-vocab-5544");
  assert.equal(manifest.optional_flag, true);
  assert.equal(manifest.checksum_sha256, checksum);
  assert.equal(words.length, 5544);
  assert.equal(manifest.counts.total_words, 5544);
  assert.equal(manifest.counts.syllabus_words, 4135);
  assert.equal(manifest.counts.cleared_examples, 4447);
  assert.equal(manifest.counts.redacted_examples, 1097);
  assert.equal(rightsAudit.personal_progress_stripped, true);
  assert.equal(rightsAudit.psychology_ledger_isolated, true);

  let cleared = 0;
  let redacted = 0;
  let syllabus = 0;
  for (const w of words) {
    if (w.syllabus_covered) syllabus += 1;
    if (w.example_status === "cleared_original") {
      cleared += 1;
      assert.ok(w.example.trim().length > 0, `cleared word ${w.word} should have non-empty example`);
    } else if (w.example_status === "redacted_unlicensed") {
      redacted += 1;
      assert.equal(w.example, "", `redacted word ${w.word} MUST have empty example`);
    } else {
      assert.fail(`unexpected example_status: ${w.example_status}`);
    }
  }
  assert.equal(syllabus, 4135);
  assert.equal(cleared, 4447);
  assert.equal(redacted, 1097);

  // Raw file must not leak reading_passage / past_exam source markers
  const rawWords = fs.readFileSync(path.join(vocabPackDir, "words.json"), "utf8");
  assert.equal(rawWords.includes("reading_passage:"), false);
  assert.equal(rawWords.includes("past_exam:"), false);
});

test("vocab mount, daily cap, 4-level ratings, search/filter, toggle preserve & backup/restore round-trip", () => {
  const db = openDatabase(":memory:");
  try {
    const beforeList = listOptionalVocabPacks(db, repoRoot);
    assert.equal(beforeList.length, 1);
    assert.equal(beforeList[0].pack_id, "english-vocab-5544");
    assert.equal(beforeList[0].installed, false);
    assert.equal(getVocabSnapshot(db, { repoRoot }).mounted, false);

    // Mount
    const mounted = mountOptionalVocabPack(db, "english-vocab-5544", repoRoot);
    assert.equal(mounted.ok, true);
    assert.equal(mounted.wordCount, 5544);

    // Adjust daily limit to 5 and verify independent queue cap
    updateAppSettings(db, { vocab_daily_limit: 5 });
    const snap1 = getVocabSnapshot(db, { repoRoot });
    assert.equal(snap1.mounted, true);
    assert.equal(snap1.dailyLimit, 5);
    assert.equal(snap1.reviewedToday, 0);
    assert.equal(snap1.remainingToday, 5);
    assert.equal(snap1.queue.length, 5);

    // Rate 4 different words with again / hard / good / easy
    const ratings = ["again", "hard", "good", "easy"] as const;
    const ratedWordIds: string[] = [];
    for (let i = 0; i < ratings.length; i++) {
      const cur = getVocabSnapshot(db, { repoRoot }).queue[0];
      assert.ok(cur, `expected queue card at step ${i}`);
      ratedWordIds.push(cur.word_id);
      const res = submitVocabReview(db, { word_id: cur.word_id, rating: ratings[i] });
      assert.ok(res && res.ok);
      assert.equal(getVocabSnapshot(db, { repoRoot }).reviewedToday, i + 1);
    }

    // Complete the 5th card -> remainingToday hits 0 and queue empties
    const fifth = getVocabSnapshot(db, { repoRoot }).queue[0];
    assert.ok(fifth);
    const res5 = submitVocabReview(db, { word_id: fifth.word_id, rating: "good" });
    assert.ok(res5 && res5.ok);
    const after5 = getVocabSnapshot(db, { repoRoot });
    assert.equal(after5.reviewedToday, 5);
    assert.equal(after5.remainingToday, 0);
    assert.equal(after5.queue.length, 0);

    // Search & filters
    const searchSnap = getVocabSnapshot(db, { repoRoot, query: "approach" });
    assert.ok(searchSnap.browseTotal >= 1);
    assert.ok(searchSnap.browseItems.some((w) => w.word.toLowerCase() === "approach"));

    const redactedSnap = getVocabSnapshot(db, { repoRoot, filter: "redacted_example" });
    assert.equal(redactedSnap.browseTotal, 1097);
    assert.ok(redactedSnap.browseItems.every((w) => w.example === ""));

    // Toggle off -> unmounted in snapshot, progress preserved on re-enable
    const off = toggleOptionalVocabPack(db, "english-vocab-5544", false);
    assert.equal(off.ok, true);
    assert.equal(getVocabSnapshot(db, { repoRoot }).mounted, false);

    const on = toggleOptionalVocabPack(db, "english-vocab-5544", true);
    assert.equal(on.ok, true);
    const snapAfterToggle = getVocabSnapshot(db, { repoRoot });
    assert.equal(snapAfterToggle.mounted, true);
    assert.ok(snapAfterToggle.stats.studiedWords >= 4);

    // Export -> restore into fresh DB preserves vocab_progress
    const exported = exportUserBundle(db);
    assert.ok(Array.isArray(exported.data.vocab_progress) && exported.data.vocab_progress.length >= 4);

    const db2 = openDatabase(":memory:");
    try {
      mountOptionalVocabPack(db2, "english-vocab-5544", repoRoot);
      const preview = previewRestoreBundle(db2, exported);
      assert.equal(preview.valid, true);
      const applied = applyRestoreBundle(db2, exported);
      assert.equal(applied.applied, true);

      const restoredSnap = getVocabSnapshot(db2, { repoRoot });
      assert.equal(restoredSnap.stats.studiedWords, snapAfterToggle.stats.studiedWords);
    } finally {
      db2.close();
    }
  } finally {
    db.close();
  }
});

test("HARD ISOLATION: vocab_card_review NEVER mutates psychology mastery_ledger, attempts, or retest_schedules", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    mountOptionalVocabPack(db, "english-vocab-5544", repoRoot);

    // 1) Create real psychology subjective practice + judgment
    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "两次施测使用同一量表，并按个体学号配对计算相关系数。",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [
        { stable_point_id: "pt.retest.same_tool", verdict: "hit" },
        { stable_point_id: "pt.retest.pairing", verdict: "missed" },
      ],
    });

    const beforeLedger = db
      .prepare("SELECT * FROM mastery_ledger ORDER BY stable_point_id ASC")
      .all();
    const beforeAttempts = db
      .prepare("SELECT * FROM practice_attempts ORDER BY attempt_id ASC")
      .all();
    const beforeJudgments = db
      .prepare("SELECT * FROM point_judgments ORDER BY judgment_id ASC")
      .all();
    const beforeSchedules = db
      .prepare("SELECT * FROM retest_schedules ORDER BY schedule_id ASC")
      .all();
    const beforeReview = getReviewSnapshot(db);

    // 2) Run 10 English vocab reviews across all 4 ratings
    const cycle = ["again", "hard", "good", "easy"] as const;
    for (let i = 0; i < 10; i++) {
      const card = getVocabSnapshot(db, { repoRoot }).queue[0];
      assert.ok(card);
      submitVocabReview(db, { word_id: card.word_id, rating: cycle[i % 4] });
    }

    // Force a full psychology ledger resync as well
    syncMasteryLedger(db, "local-learner");

    // 3) Assert ZERO mutation to psychology tables & review snapshot
    const afterLedger = db
      .prepare("SELECT * FROM mastery_ledger ORDER BY stable_point_id ASC")
      .all();
    const afterAttempts = db
      .prepare("SELECT * FROM practice_attempts ORDER BY attempt_id ASC")
      .all();
    const afterJudgments = db
      .prepare("SELECT * FROM point_judgments ORDER BY judgment_id ASC")
      .all();
    const afterSchedules = db
      .prepare("SELECT * FROM retest_schedules ORDER BY schedule_id ASC")
      .all();
    const afterReview = getReviewSnapshot(db);

    assert.deepEqual(afterAttempts, beforeAttempts);
    assert.deepEqual(afterJudgments, beforeJudgments);
    assert.deepEqual(afterSchedules, beforeSchedules);
    assert.deepEqual(
      afterLedger.map((r: any) => ({
        id: r.stable_point_id,
        m: r.mastery_m,
        n: r.independent_hits_n,
        t: r.total_evidence_m,
      })),
      beforeLedger.map((r: any) => ({
        id: r.stable_point_id,
        m: r.mastery_m,
        n: r.independent_hits_n,
        t: r.total_evidence_m,
      })),
    );
    assert.equal(afterReview.weeklyReport.pendingCount, beforeReview.weeklyReport.pendingCount);
    assert.equal(afterReview.evidenceSchedules.length, beforeReview.evidenceSchedules.length);
  } finally {
    db.close();
  }
});

test("CROSS-SUBJECT ISOLATION: correct psychology objective answers log objective_correct and NEVER consume English vocab daily limit", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    mountOptionalVocabPack(db, "english-vocab-5544", repoRoot);
    updateAppSettings(db, { vocab_daily_limit: 5 });

    const objRows = db
      .prepare(
        "SELECT question_id, correct_option FROM question_items WHERE question_type = 'objective' ORDER BY question_id ASC LIMIT 6",
      )
      .all() as Array<{ question_id: string; correct_option: string }>;
    assert.ok(objRows.length >= 5);

    for (const q of objRows) {
      const res = submitObjectiveAnswer(db, {
        question_id: q.question_id,
        picked_option: q.correct_option,
      });
      assert.ok(res && res.ok && res.correct);
    }

    const evtSources = db
      .prepare("SELECT DISTINCT event_source FROM stage_events")
      .all() as Array<{ event_source: string }>;
    assert.deepEqual(
      evtSources.map((e) => e.event_source),
      ["objective_correct"],
    );

    const vocabSnap = getVocabSnapshot(db, { repoRoot });
    assert.equal(vocabSnap.reviewedToday, 0);
    assert.equal(vocabSnap.remainingToday, 5);
    assert.equal(vocabSnap.queue.length, 5);
  } finally {
    db.close();
  }
});
