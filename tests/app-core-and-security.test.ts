import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import {
  computePackChecksum,
  ConflictError,
  importContentPackFromBundle,
  loadPackBundleFromDir,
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
  handlePackAction,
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
import { DAY_MS } from "@kaoyan-open/scheduler-engine";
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

test("repeat deload preserves the first undo baseline and only reschedules overdue reviews", (t) => {
  const now = Date.parse("2028-11-12T15:55:00Z");
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const addReview = (question: string, point: string) => {
      const attempt = submitPracticeAttempt(db, {
        question_id: question, answer_text: "合成自评", submission_id: randomUUID(),
      });
      submitPracticeJudgment(db, {
        attempt_id: attempt.attempt_id,
        judge_source: "self_eval",
        points: [{ stable_point_id: point, verdict: "missed" }],
      });
    };
    addReview("Q-REL-01", "pt.ctt.assumptions");
    clock.mock.mockImplementation(() => now + 7 * DAY_MS);
    addReview("Q-REL-03", "pt.retest.pairing");
    const dueDates = () => db.prepare(
      "SELECT due_at FROM retest_schedules ORDER BY created_at",
    ).all().map((row) => (row as { due_at: number }).due_at);
    assert.equal(dueDates().length, 2);
    const initial = dueDates();
    executeDeloadAction(db, "top_two");
    executeDeloadAction(db, "top_two");
    assert.equal(executeDeloadAction(db, "reschedule").ok, true);
    const once = dueDates();
    clock.mock.mockImplementation(() => now + 7 * DAY_MS + 60_000);
    assert.equal(executeDeloadAction(db, "reschedule").ok, true);
    const twice = dueDates();
    const undo = executeDeloadAction(db, "undo_reschedule");
    const state = {
      futureStayed: initial[1] === once[1],
      retriedDates: twice,
      restoredDates: dueDates(),
      originalLimit: undo.settings.deload_max_items,
      originalPause: undo.settings.pause_new_questions,
    };
    assert.deepEqual(state, {
      futureStayed: true, retriedDates: once, restoredDates: initial,
      originalLimit: null, originalPause: false,
    });
    assert.ok(once[0] > now + 7 * DAY_MS);
    assert.equal(executeDeloadAction(db, "undo_reschedule").ok, false);
  } finally {
    db.close();
  }
});

test("exam ramp-up includes a near-due review before the Beijing exam date only", (t) => {
  const exam = Date.parse("2028-12-23T08:30:00+08:00");
  const clock = t.mock.method(Date, "now", () => exam - 1);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    updateAppSettings(db, { exam_date: "2028-12-23", pause_new_questions: true });
    db.prepare(`INSERT INTO mastery_ledger (
      user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version,
      effective_n, fsrs_due_at, updated_at
    ) VALUES ('local-learner', 'scope-312-2028-generic', 'rel.retest',
      'pt.retest.pairing', '0.1.0', 1, ?, ?)`).run(exam + DAY_MS, exam - 1);
    assert.equal(getTodaySnapshot(db).queue.tasks[0]?.question_id, "Q-REL-03");
    clock.mock.mockImplementation(() => exam);
    assert.equal(getTodaySnapshot(db).queue.tasks.length, 0);
  } finally {
    db.close();
  }
});

test("a judgment inside the last 24 hours persists its pulled review before the exam", (t) => {
  const exam = Date.parse("2028-12-23T08:30:00+08:00");
  t.mock.method(Date, "now", () => exam - DAY_MS / 2);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    updateAppSettings(db, { exam_date: "2028-12-23", pause_new_questions: true });
    const attempt = submitPracticeAttempt(db, {
      question_id: "Q-REL-03", answer_text: "合成闭卷答案", submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: attempt.attempt_id, judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "hit" }],
    });
    const due = db.prepare("SELECT fsrs_due_at FROM mastery_ledger WHERE stable_point_id = ?")
      .get("pt.retest.pairing") as { fsrs_due_at: number };
    assert.ok(due.fsrs_due_at < exam, `stored review due: ${new Date(due.fsrs_due_at).toISOString()}`);
    assert.equal(getTodaySnapshot(db).queue.tasks[0]?.question_id, "Q-REL-03");
  } finally {
    db.close();
  }
});

test("undo leaves a review that was subsequently upgraded to a sealed retest intact", (t) => {
  const now = Date.parse("2028-11-12T15:55:00Z");
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const attempt = submitPracticeAttempt(db, {
      question_id: "Q-REL-03", answer_text: "合成闭卷答案", submission_id: randomUUID(),
    });
    const judge = (source: "self_eval" | "verified_rubric") => submitPracticeJudgment(db, {
      attempt_id: attempt.attempt_id, judge_source: source,
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    judge("self_eval");
    clock.mock.mockImplementation(() => now + 8 * DAY_MS);
    const deload = executeDeloadAction(db, "reschedule");
    assert.equal(deload.rescheduledCount, 1);
    judge("verified_rubric");
    const schedule = db.prepare(
      "SELECT sealed_question_id, window_start_at, window_end_at, due_at FROM retest_schedules",
    );
    const upgraded = schedule.get() as { sealed_question_id: string; window_start_at: number };
    assert.ok(upgraded.sealed_question_id);
    assert.equal(upgraded.window_start_at, now + 6 * DAY_MS);
    const undo = executeDeloadAction(db, "undo_reschedule");
    assert.equal(undo.restoredCount, 0);
    assert.deepEqual(schedule.get(), upgraded);
  } finally {
    db.close();
  }
});

test("the sealed retest closes exactly at 240h and a successful opening-edge retry is idempotent", (t) => {
  const now = Date.parse("2028-11-13T00:30:00+08:00");
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const attempt = submitPracticeAttempt(db, {
      question_id: "Q-REL-03", answer_text: "合成首答", submission_id: randomUUID(),
    });
    submitPracticeJudgment(db, {
      attempt_id: attempt.attempt_id, judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    const schedule = db.prepare(
      "SELECT schedule_id, sealed_question_id FROM retest_schedules",
    ).get() as { schedule_id: string; sealed_question_id: string };
    const payload = {
      question_id: schedule.sealed_question_id, schedule_id: schedule.schedule_id,
      attempt_role: "retest" as const, answer_text: "合成复测答案", submission_id: randomUUID(),
    };
    clock.mock.mockImplementation(() => now + 10 * DAY_MS);
    assert.equal(getReviewSnapshot(db).evidenceSchedules[0].window_state, "absent_expired");
    assert.throws(() => submitPracticeAttempt(db, payload), /窗口不匹配/);
    clock.mock.mockImplementation(() => now + 6 * DAY_MS - 1);
    assert.equal(getPracticeSnapshot(db, { scheduleId: schedule.schedule_id })
      .questions.some((q) => q.question_id === schedule.sealed_question_id), false);
    clock.mock.mockImplementation(() => now + 6 * DAY_MS);
    assert.equal(getPracticeSnapshot(db, { scheduleId: schedule.schedule_id })
      .questions.some((q) => q.question_id === schedule.sealed_question_id), true);
    const first = submitPracticeAttempt(db, payload);
    const retry = submitPracticeAttempt(db, payload);
    assert.equal(retry.idempotent, true);
    assert.equal(retry.attempt_id, first.attempt_id);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM practice_attempts").get() as { n: number }).n, 2);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM study_sessions_log").get() as { n: number }).n, 2);
  } finally {
    db.close();
  }
});

test("a practice view holding an obsolete version cannot write attempts or objective signals", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const view = getPracticeSnapshot(db, { questionId: "Q-REL-01" });
    const objective = view.objectiveQuestions.find((q) => q.question_id === "Q-REL-01-MC")!;
    const subjective = view.selected!;
    const staleObjective = {
      question_id: objective.question_id, picked_option: "A",
      question_version: objective.question_version,
      pack_version: objective.pack_version,
    };
    const staleSubjective = {
      question_id: subjective.question_id, submission_id: randomUUID(), answer_text: "合成旧版作答",
      question_version: subjective.question_version,
      pack_version: subjective.pack_version,
      rubric_version: subjective.rubric_version,
    };
    const receipt = submitPracticeAttempt(db, {
      ...staleSubjective, submission_id: randomUUID(), answer_text: "合成已交作答",
    });
    const upgrade = loadPackBundleFromDir(path.join(packsRoot, "psych-312-reliability"));
    upgrade.manifest.pack_version = "0.99.0";
    for (const question of upgrade.questions) {
      if ([objective.question_id, subjective.question_id].includes(question.question_id)) {
        question.question_version = "revision-test";
      }
    }
    upgrade.manifest.checksum_sha256 = computePackChecksum(upgrade);
    importContentPackFromBundle(db, upgrade);
    const refusals = [
      () => submitObjectiveAnswer(db, staleObjective),
      () => submitPracticeAttempt(db, staleSubjective),
    ].map((submit) => {
      try { submit(); return false; }
      catch (err) { return err instanceof Error && /刷新/.test(err.message); }
    });
    assert.deepEqual(refusals, [true, true]);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM stage_events").get() as { n: number }).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM practice_attempts").get() as { n: number }).n, 1);
    const retry = submitPracticeAttempt(db, {
      ...staleSubjective, submission_id: db.prepare("SELECT submission_id FROM practice_attempts WHERE attempt_id = ?")
        .pluck().get(receipt.attempt_id) as string,
      answer_text: "合成已交作答",
    });
    assert.deepEqual(retry, { ...receipt, idempotent: true });

    assert.equal(submitObjectiveAnswer(db, { question_id: objective.question_id, picked_option: "A" })?.ok, true);
    const fresh = submitPracticeAttempt(db, {
      question_id: subjective.question_id, submission_id: staleSubjective.submission_id,
      answer_text: "未带版本的兼容作答",
    });
    assert.equal(fresh.ok, true);
    assert.deepEqual(db.prepare("SELECT pack_version, question_version FROM practice_attempts WHERE attempt_id = ?")
      .get(fresh.attempt_id), { pack_version: "0.99.0", question_version: "revision-test" });
  } finally {
    db.close();
  }
});

test("an answer awaiting its first judgment is protected across pack toggles and rubric upgrades", () => {
  const db = openDatabase(":memory:");
  const questionId = "Q-REL-03";
  const pointId = "pt.retest.pairing";
  const packId = "psych-312-reliability";
  try {
    scanAndImportContentPacks(db, packsRoot);
    const submit = (answer_text: string) => submitPracticeAttempt(db, {
      question_id: questionId, submission_id: randomUUID(), answer_text,
    });
    const judge = (attempt_id: string) => submitPracticeJudgment(db, {
      attempt_id, judge_source: "verified_rubric",
      points: [{ stable_point_id: pointId, verdict: "hit" }],
    });
    const waiting = submit("旧版本待核对的合成原答");

    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: false });
    assert.throws(() => judge(waiting.attempt_id), /停用/);
    assert.equal(getPointHistory(db, { stablePointId: pointId }).judgments.length, 0);
    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: true });
    const judged = submit("旧版本另一条用于核对历史的合成原答");
    assert.equal(judge(judged.attempt_id)?.ok, true);
    const beforeHistory = getPointHistory(db, { stablePointId: pointId }).judgments[0];

    const upgrade = loadPackBundleFromDir(path.join(packsRoot, packId));
    upgrade.manifest.pack_version = "0.99.1";
    const changed = upgrade.questions.find((q) => q.question_id === questionId)!;
    changed.question_version = "question-synthetic-b5";
    changed.rubric_version = "rubric-synthetic-b5";
    changed.stem = "合成新版题干，用于验证旧原答与新版量规隔离。";
    for (const r of upgrade.rubrics.filter((r) => r.question_id === questionId)) {
      r.rubric_version = changed.rubric_version;
    }
    upgrade.manifest.checksum_sha256 = computePackChecksum(upgrade);
    importContentPackFromBundle(db, upgrade);

    assert.throws(() => judge(waiting.attempt_id), /更新/);
    const oldHistory = getPointHistory(db, { stablePointId: pointId }).judgments;
    assert.equal(oldHistory.length, 1);
    assert.equal(oldHistory[0].answer_text, "旧版本另一条用于核对历史的合成原答");
    assert.equal(oldHistory[0].judgment_id, beforeHistory.judgment_id);
    assert.equal(oldHistory[0].rubric_version, "rubric-rel-v1");
    assert.equal(oldHistory[0].stem, null);

    const fresh = submit("合成新版原答");
    assert.equal(judge(fresh.attempt_id)?.ok, true);
    assert.deepEqual(db.prepare(`
      SELECT rubric_version FROM point_judgments WHERE attempt_id = ?
    `).get(fresh.attempt_id), { rubric_version: "rubric-synthetic-b5" });
  } finally {
    db.close();
  }
});

test("replaying a completed original judgment does not create another retest or revision", (t) => {
  const now = Date.parse("2028-11-13T10:00:00+08:00");
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const first = submitPracticeAttempt(db, {
      question_id: "Q-REL-03", submission_id: randomUUID(), answer_text: "合成旧作答",
    });
    const judgment = {
      attempt_id: first.attempt_id,
      judge_source: "verified_rubric" as const,
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" as const }],
    };
    assert.equal(submitPracticeJudgment(db, judgment)?.ok, true);
    const originalSchedule = db.prepare("SELECT schedule_id, sealed_question_id FROM retest_schedules").get() as {
      schedule_id: string;
      sealed_question_id: string;
    };
    const earlyRetry = submitPracticeJudgment(db, judgment);
    assert.equal(earlyRetry?.scheduled[0].scheduleId, originalSchedule.schedule_id);
    assert.equal(earlyRetry?.scheduled[0].sealedQuestionId, null);
    clock.mock.mockImplementation(() => now + 6 * DAY_MS);
    submitPracticeAttempt(db, {
      question_id: originalSchedule.sealed_question_id, schedule_id: originalSchedule.schedule_id,
      submission_id: randomUUID(), attempt_role: "retest", answer_text: "合成复测作答",
    });
    submitPracticeJudgment(db, judgment);
    assert.deepEqual(db.prepare("SELECT schedule_id, status FROM retest_schedules").all(), [
      { schedule_id: originalSchedule.schedule_id, status: "completed" },
    ]);
    assert.equal(getPointHistory(db, { stablePointId: "pt.retest.pairing" }).judgments.length, 1);
  } finally {
    db.close();
  }
});

test("replaying an old judgment does not restore its superseded point reminder", () => {
  const db = openDatabase(":memory:");
  const point = "pt.retest.pairing";
  try {
    scanAndImportContentPacks(db, packsRoot);
    const record = (answer_text: string, personal_reminder: string) => ({
      attempt_id: submitPracticeAttempt(db, {
        question_id: "Q-REL-03", answer_text, submission_id: randomUUID(),
      }).attempt_id,
      judge_source: "self_eval" as const,
      points: [{ stable_point_id: point, verdict: "hit" as const, personal_reminder }],
    });
    const first = record("合成第一次作答", "第一次提醒");
    submitPracticeJudgment(db, first);
    submitPracticeJudgment(db, record("合成第二次作答", "后来新提醒"));
    assert.equal(getPointHistory(db, { stablePointId: point }).personal_reminder, "后来新提醒");
    submitPracticeJudgment(db, first);
    assert.equal(getPointHistory(db, { stablePointId: point }).personal_reminder, "后来新提醒");
  } finally {
    db.close();
  }
});

test("replaying an initial pending judgment does not supersede a later explicit decision", (t) => {
  const now = Date.UTC(2028, 10, 13);
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  const stable_point_id = "pt.retest.pairing";
  try {
    scanAndImportContentPacks(db, packsRoot);
    const { attempt_id } = submitPracticeAttempt(db, {
      question_id: "Q-REL-03", answer_text: "合成待核原答", submission_id: randomUUID(),
    });
    const first = {
      attempt_id, judge_source: "verified_rubric" as const,
      points: [{ stable_point_id, verdict: "pending" as const }],
    };
    submitPracticeJudgment(db, first);
    const revise = (verdict: "hit" | "missed") => resolvePendingJudgment(db, {
      attempt_id, stable_point_id, verdict, judge_source: "regrade_override",
      revision_type: "regrade", reason_note: "合成显式复盘改判",
    });
    clock.mock.mockImplementation(() => now + 1000);
    assert.ok(revise("hit")?.ok);
    clock.mock.mockImplementation(() => now + 2000);
    const retry = submitPracticeJudgment(db, first);
    assert.equal(retry?.summary.counts.hit, 1);
    assert.equal(retry?.summary.counts.pending, 0);
    const history = () => getPointHistory(db, { stablePointId: stable_point_id }).judgments;
    assert.deepEqual(history().map((row) => row.verdict), ["hit", "pending"]);
    assert.equal(getReviewSnapshot(db).weeklyReport.pendingCount, 0);
    clock.mock.mockImplementation(() => now + 3000);
    assert.ok(revise("missed")?.ok);
    assert.deepEqual(history().map((row) => row.verdict), ["missed", "hit", "pending"]);
  } finally {
    db.close();
  }
});

test("pending review shows prior answers without borrowing an upgraded reference or rubric", () => {
  const db = openDatabase(":memory:");
  const questionId = "Q-REL-03";
  const pointId = "pt.retest.pairing";
  try {
    scanAndImportContentPacks(db, packsRoot);
    const attempt = submitPracticeAttempt(db, {
      question_id: questionId, submission_id: randomUUID(), answer_text: "待核旧版合成原答",
    });
    submitPracticeJudgment(db, {
      attempt_id: attempt.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: pointId, verdict: "pending" }],
    });
    const original = getReviewSnapshot(db).pendingItems[0];
    assert.ok(original.reference_answer);
    assert.ok(original.rule_text);
    const upgrade = loadPackBundleFromDir(path.join(packsRoot, "psych-312-reliability"));
    upgrade.manifest.pack_version = "0.99.3";
    const question = upgrade.questions.find((q) => q.question_id === questionId)!;
    question.reference_answer = "合成新版参考答案";
    const rubric = upgrade.rubrics.find((r) => r.question_id === questionId && r.stable_point_id === pointId)!;
    rubric.rule_text = "合成新版核对规则";
    upgrade.manifest.checksum_sha256 = computePackChecksum(upgrade);
    importContentPackFromBundle(db, upgrade);

    const pending = getReviewSnapshot(db).pendingItems[0];
    assert.equal(pending.judgment_id, original.judgment_id);
    assert.equal(pending.answer_text, "待核旧版合成原答");
    assert.deepEqual([pending.reference_answer, pending.rule_text], ["", ""]);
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
