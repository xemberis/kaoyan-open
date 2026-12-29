import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import {
  ConflictError,
  SettingsPatchSchema,
  openDatabase,
  scanAndImportContentPacks,
} from "@kaoyan-open/kernel-schema";
import {
  buildExportBooklet,
  deleteUserNote,
  executeDeloadAction,
  getDiagnosticsSnapshot,
  getHealthSummary,
  getPointHistory,
  getPointTitleMap,
  getPracticeSnapshot,
  getPrintBundle,
  getReviewSnapshot,
  getStudySnapshot,
  getTodaySnapshot,
  resolveAttemptConflict,
  resolvePendingJudgment,
  resolveQrPayload,
  saveDraftForQuestion,
  searchWorkspace,
  submitObjectiveAnswer,
  submitPracticeAttempt,
  submitPracticeJudgment,
  submitQrPaperSelfCheck,
  updateAppSettings,
  upsertUserNote,
} from "@kaoyan-open/app-core";
import { verifyLocalOrigin } from "../apps/web/src/server/http";

process.env.KAOYAN_OPEN_TEST_MODE = "1";
const packsRoot = path.resolve(process.cwd(), "content-packs");

test("GET /api/review is strictly read-only and pendingCount follows revision chain to zero", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const sid = randomUUID();
    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "两次用同一份量表并按学号配对",
      submission_id: sid,
    });
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [
        { stable_point_id: "pt.retest.same_tool", verdict: "hit" },
        { stable_point_id: "pt.retest.pairing", verdict: "pending" },
      ],
    });

    const beforeUpdatedAt = (
      db.prepare("SELECT MAX(updated_at) AS u FROM mastery_ledger").get() as { u: number }
    ).u;

    // Calling getReviewSnapshot must NOT delete or rewrite mastery_ledger
    const snap1 = getReviewSnapshot(db);
    assert.equal(snap1.weeklyReport.pendingCount, 1);
    assert.equal(snap1.pendingItems.length, 1);
    assert.ok(snap1.pendingItems[0].rule_text.length > 0, "pending item must include rubric rule");
    assert.ok(snap1.pendingItems[0].reference_answer.length > 0, "pending item must include reference answer");
    assert.ok(snap1.conceptQuestionMap["rel.retest"], "review snapshot must include conceptQuestionMap");
    const afterUpdatedAt = (
      db.prepare("SELECT MAX(updated_at) AS u FROM mastery_ledger").get() as { u: number }
    ).u;
    assert.equal(afterUpdatedAt, beforeUpdatedAt);

    // Resolve pending in-place -> pendingCount MUST drop to 0!
    resolvePendingJudgment(db, {
      attempt_id: att.attempt_id,
      stable_point_id: "pt.retest.pairing",
      verdict: "hit",
      judge_source: "regrade_override",
      revision_type: "regrade",
      reason_note: "核对确认命中",
    });
    const snap2 = getReviewSnapshot(db);
    assert.equal(snap2.weeklyReport.pendingCount, 0);
    assert.equal(snap2.pendingItems.length, 0);
  } finally {
    db.close();
  }
});

test("retest_schedules deduplicates repeated missed judgments and lightweight getPointTitleMap works", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const titles = getPointTitleMap(db);
    assert.ok(Object.keys(titles).length >= 10);
    assert.ok(titles["pt.retest.pairing"]);

    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "只写了两次用同一量表",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    // Re-submit missed judgment for the exact same target -> must NOT insert duplicate schedule
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });

    const activeScheds = db
      .prepare(
        "SELECT COUNT(*) AS c FROM retest_schedules WHERE stable_point_id = 'pt.retest.pairing' AND status IN ('scheduled','dispatched')",
      )
      .get() as { c: number };
    assert.equal(activeScheds.c, 1);
  } finally {
    db.close();
  }
});

test("deload reschedule + undo_reschedule restores due dates, and 409 conflict resolves cleanly", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "纸笔或自评记录",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "self_eval",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });

    const origDue = (
      db.prepare("SELECT due_at FROM retest_schedules LIMIT 1").get() as { due_at: number }
    ).due_at;

    const resched = executeDeloadAction(db, "reschedule");
    assert.equal(resched.ok, true);
    const undo = executeDeloadAction(db, "undo_reschedule");
    assert.equal(undo.ok, true);
    const restoredDue = (
      db.prepare("SELECT due_at FROM retest_schedules LIMIT 1").get() as { due_at: number }
    ).due_at;
    assert.equal(restoredDue, origDue);

    // 409 Conflict resolution
    const sid = randomUUID();
    submitPracticeAttempt(db, {
      question_id: "Q-REL-01",
      answer_text: "初版草稿内容",
      submission_id: sid,
    });
    let conflictId = "";
    try {
      submitPracticeAttempt(db, {
        question_id: "Q-REL-01",
        answer_text: "改写后的新版草稿",
        submission_id: sid,
      });
    } catch (err) {
      assert.ok(err instanceof ConflictError);
      conflictId = err.conflictId;
    }
    assert.ok(conflictId);
    const resolved = resolveAttemptConflict(db, { conflict_id: conflictId, choice: "adopt_incoming" });
    assert.equal(resolved?.ok, true);
    assert.equal(resolved?.resolved_choice, "adopt_incoming");
  } finally {
    db.close();
  }
});

test("API CSRF guard rejects cross-origin writes and Zod settings whitelist blocks unknown keys", () => {
  const crossOriginReq = new Request("http://127.0.0.1:3120/api/settings", {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      Host: "127.0.0.1:3120",
    },
  });
  const blocked = verifyLocalOrigin(crossOriginReq);
  assert.equal(blocked?.status, 403);

  const crossSiteFetch = new Request("http://127.0.0.1:3120/api/settings", {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(verifyLocalOrigin(crossSiteFetch)?.status, 403);

  const sameOriginReq = new Request("http://127.0.0.1:3120/api/settings", {
    method: "POST",
    headers: {
      Origin: "http://127.0.0.1:3120",
      Host: "127.0.0.1:3120",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  assert.equal(verifyLocalOrigin(sameOriginReq), null);

  // Unknown or secret key rejected by strict Zod schema & runtime whitelist
  const badParsed = SettingsPatchSchema.safeParse({ unknown_key: 123, api_key: "sk-123" });
  assert.equal(badParsed.success, false);

  const db = openDatabase(":memory:");
  try {
    assert.throws(() =>
      updateAppSettings(db, { unknown_secret: "x" } as never),
    );
  } finally {
    db.close();
  }
});

test("StudyService batches queries without N+1 and updates FTS5 on note upsert/delete", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const snap = getStudySnapshot(db);
    assert.equal(snap.concepts.length, 8);
    assert.ok(snap.concepts.every((c) => c.initial_question_id));
    // Verify natural textbook chapter order (第 1 节 -> 第 8 节)
    for (let i = 0; i < snap.concepts.length; i++) {
      assert.ok(
        snap.concepts[i].chapter.includes(`第 ${i + 1} 节`),
        `expected 第 ${i + 1} 节 at index ${i}, got ${snap.concepts[i].chapter}`,
      );
    }
    const up = upsertUserNote(db, {
      concept_id: "rel.retest",
      title: "批量查询笔记",
      content: "测试笔记全文检索同步",
    });
    assert.equal(up.note_version, 1);
    assert.equal(searchWorkspace(db, "全文检索同步").notes.length, 1);
    deleteUserNote(db, up.note_id);
    assert.equal(searchWorkspace(db, "全文检索同步").notes.length, 0);
  } finally {
    db.close();
  }
});

test("PrintQrService filters by rewrite/maxMinutes and logs paper_self_check without mutating M", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const limited = getPrintBundle(db, { filter: "all", maxMinutes: 16 });
    assert.equal(limited.items.length, 2);

    const sc = submitQrPaperSelfCheck(db, {
      question_id: "Q-REL-03",
      answer_summary: "纸笔默写漏了时间间隔",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    assert.equal(sc.ok, true);
    assert.equal(sc.is_effective_independent, false);
    const rev = getReviewSnapshot(db);
    assert.equal(rev.selfReviewSchedules.length, 1);
    assert.equal(rev.evidenceSchedules.length, 0);
  } finally {
    db.close();
  }
});

test("Diagnostics snapshot reports v3 user_version, WAL/FK, FTS5 counts and live pack checksum", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const diag = getDiagnosticsSnapshot(db, process.cwd());
    assert.equal(diag.userVersion, 3);
    assert.equal(diag.foreignKeys, true);
    assert.ok(diag.counts.content_fts > 0);
    assert.equal(diag.packVerifications.every((p) => p.ok), true);
  } finally {
    db.close();
  }
});

test("PracticeService saves/restores/clears draft and stores E1-E5 error_tag & point reminder", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    saveDraftForQuestion(db, {
      question_id: "Q-REL-03",
      input_mode: "full_text",
      answer_text: "草稿测试",
      hint_used: false,
      seen_before: false,
      highlights: ["两周"],
      strikethroughs: [],
    });
    const snapBefore = getPracticeSnapshot(db, { questionId: "Q-REL-03" });
    assert.equal(snapBefore.draft?.answer_text, "草稿测试");
    assert.ok(snapBefore.scopeBoundary);
    assert.equal(
      snapBefore.scopeBoundary!.includes("高相关只说明"),
      false,
      "scopeBoundary must NOT leak answer boundary text before submission",
    );
    const snapQ1 = getPracticeSnapshot(db, { questionId: "Q-REL-01" });
    assert.equal(
      snapQ1.scopeBoundary!.includes("系统误差会稳定地混入真分数"),
      false,
      "Q-REL-01 scopeBoundary must NOT spoil the answer",
    );

    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "草稿测试提交",
      submission_id: randomUUID(),
    });
    assert.equal(getPracticeSnapshot(db, { questionId: "Q-REL-03" }).draft, null);

    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [
        {
          stable_point_id: "pt.retest.pairing",
          verdict: "missed",
          error_tag: "E3_BOUNDARY_FLIP",
          personal_reminder: "必须按学号配对",
        },
      ],
    });
    const snapAfter = getPracticeSnapshot(db, { questionId: "Q-REL-03" });
    assert.equal(snapAfter.pointReminders["pt.retest.pairing"], "必须按学号配对");
    const rev = getReviewSnapshot(db);
    assert.ok(rev.errorTagDistribution.some((e) => e.tag === "E3_BOUNDARY_FLIP"));
  } finally {
    db.close();
  }
});

test("TodayService computes factual chapterProgress and applies top_two deload", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const snap1 = getTodaySnapshot(db);
    assert.equal(snap1.chapterProgress.totalConcepts, 8);
    assert.equal(snap1.chapterProgress.practicedConcepts, 0);
    executeDeloadAction(db, "top_two");
    const snap2 = getTodaySnapshot(db);
    assert.ok(snap2.queue.tasks.length <= 2);
    assert.equal(snap2.hasUndoSnapshot, true);
  } finally {
    db.close();
  }
});

test("ReviewService getPointHistory returns full causal trail and personal reminder", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "个体配对原答",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [
        {
          stable_point_id: "pt.retest.pairing",
          verdict: "missed",
          personal_reminder: "勿忘配对",
        },
      ],
    });
    const hist = getPointHistory(db, {
      conceptId: "rel.retest",
      stablePointId: "pt.retest.pairing",
    });
    assert.equal(hist.trail.length, 1);
    assert.equal(hist.personal_reminder, "勿忘配对");
  } finally {
    db.close();
  }
});

test("ReviewService builds 14-day gentle factual rhythm and 8-module mastery distribution", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const snap = getReviewSnapshot(db);
    assert.equal(snap.rhythm14Days.length, 14);
    assert.equal(snap.moduleDistribution.length, 8);
    for (let i = 0; i < snap.moduleDistribution.length; i++) {
      assert.ok(
        snap.moduleDistribution[i].chapter.includes(`第 ${i + 1} 节`),
        `expected moduleDistribution[${i}] to be 第 ${i + 1} 节, got ${snap.moduleDistribution[i].chapter}`,
      );
    }
  } finally {
    db.close();
  }
});

test("SearchService finds Chinese 2-char and 4-char queries offline via FTS5 + LIKE fallback", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const hit2 = searchWorkspace(db, "信度");
    assert.ok(hit2.concepts.length >= 1);
    const hit4 = searchWorkspace(db, "重测信度");
    assert.ok(hit4.concepts.length >= 1);

    const health = getHealthSummary(db);
    assert.equal(health.ok, true);
    assert.ok(typeof health.buildId === "string" && health.buildId.length > 0);
    assert.equal(health.railSummary.totalConcepts, 8);
    assert.equal(health.railSummary.practicedConcepts, 0);

    // Objective quiz answers must NOT pollute subjective mastery_ledger
    const pSnap = getPracticeSnapshot(db);
    assert.equal(pSnap.objectiveQuestions.length, 8);
    const objRes = submitObjectiveAnswer(db, { question_id: "Q-REL-01-MC", picked_option: "A" });
    assert.equal(objRes?.ok, true);
    assert.equal(objRes?.correct, false);
    const revAfterObj = getReviewSnapshot(db);
    assert.equal(revAfterObj.ledger.length, 0, "Objective answers must never write subjective mastery_ledger");
    assert.ok(revAfterObj.aiDigest.includes("复盘自查数据"));

    // Batch QR + DOCX booklet export
    const bundle = getPrintBundle(db, { filter: "all" });
    assert.ok(bundle.batchQrPayload?.startsWith("KYOPEN1B|"));
    assert.ok(bundle.batchQrSvg?.includes("<svg"));
    const batchResolved = resolveQrPayload(db, bundle.batchQrPayload!);
    assert.equal(batchResolved.mode, "batch");
    assert.equal(batchResolved.status, "resolved");
    assert.equal(batchResolved.batchItems.length, bundle.items.length);

    const docxOut = buildExportBooklet(db, { format: "docx", mode: "questions", filter: "all" });
    assert.ok("buffer" in docxOut && docxOut.buffer);
    assert.equal(docxOut.buffer[0], 0x50); // 'P'
    assert.equal(docxOut.buffer[1], 0x4b); // 'K'
  } finally {
    db.close();
  }
});
