import assert from "node:assert/strict";
import test from "node:test";
import {
  DAY_MS,
  HOUR_MS,
  applyExamRampUp,
  buildDailyQueue,
  buildWeeklyReport,
  computeD,
  computeM,
  computePriorityP,
  computeRetrievability,
  explainMasteryTrail,
  importanceToI,
  planNonSealedLoadBalance,
  planRetestWindow,
  recomputeMasteryFromEvents,
  resolveSealedVariant,
  summarizePointJudgments,
  type EvidenceAttemptRecord,
  type EvidenceJudgmentRecord,
} from "@kaoyan-open/scheduler-engine";

const T0 = Date.UTC(2026, 11, 24, 9, 0, 0);

test("V2.5 Section 5.2 golden use case: retest pairing M=0.5 -> 2/3 -> self_eval unchanged -> day 7 P≈68.33 -> retest M=2/4", () => {
  assert.equal(computeM(0, 0), 0.5);

  const attempts: EvidenceAttemptRecord[] = [
    {
      attempt_id: "a1",
      user_alias: "u1",
      exam_scope_id: "scope-demo-generic",
      family_id: "fam.demo.retest",
      concept_id: "demo.retest_pairing",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-24",
      submitted_at: T0,
      is_effective_independent: true,
      question_status: "active",
      attempt_role: "initial",
    },
    // Same-day self-eval ("我会了") must NOT change M
    {
      attempt_id: "a1-self",
      user_alias: "u1",
      exam_scope_id: "scope-demo-generic",
      family_id: "fam.demo.retest",
      concept_id: "demo.retest_pairing",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-24",
      submitted_at: T0 + 2 * HOUR_MS,
      is_effective_independent: false,
      question_status: "active",
      attempt_role: "assisted_append",
    },
  ];

  const judgments: EvidenceJudgmentRecord[] = [
    {
      judgment_id: "j1",
      attempt_id: "a1",
      stable_point_id: "demo.retest.pairing",
      verdict: "missed",
      judge_source: "verified_rubric",
      supersedes_judgment_id: null,
      created_at: T0 + 1000,
    },
    {
      judgment_id: "j1-self",
      attempt_id: "a1-self",
      stable_point_id: "demo.retest.pairing",
      verdict: "hit",
      judge_source: "self_eval",
      supersedes_judgment_id: null,
      created_at: T0 + 2 * HOUR_MS + 1000,
    },
  ];

  const afterDay1 = recomputeMasteryFromEvents(attempts, judgments);
  assert.equal(afterDay1.length, 1);
  assert.equal(afterDay1[0].effective_n, 1);
  assert.equal(afterDay1[0].effective_m, 1);
  assert.ok(Math.abs(afterDay1[0].m_score - 2 / 3) < 1e-9);
  assert.equal(afterDay1[0].self_review_count, 1);

  // Day 7 exactly due: D=0.5, I=1.0 -> P ≈ 68.33
  const day7 = T0 + 7 * DAY_MS;
  const d = computeD(day7, afterDay1[0].fsrs_due_at!);
  assert.equal(d, 0.5);
  const i = importanceToI("core");
  assert.equal(i, 1.0);
  const p = computePriorityP(afterDay1[0].m_score, d!, i);
  assert.ok(Math.abs(p - 68.3333) < 0.01, `expected P≈68.33, got ${p}`);

  // Unhinted unseen variant recovery on day 7 -> M = 2/4 = 0.5
  attempts.push({
    attempt_id: "a2",
    user_alias: "u1",
    exam_scope_id: "scope-demo-generic",
    family_id: "fam.demo.retest",
    concept_id: "demo.retest_pairing",
    knowledge_version: "0.1.0",
    local_study_day: "2026-12-31",
    submitted_at: day7,
    is_effective_independent: true,
    question_status: "active",
    attempt_role: "retest",
  });
  judgments.push({
    judgment_id: "j2",
    attempt_id: "a2",
    stable_point_id: "demo.retest.pairing",
    verdict: "hit",
    judge_source: "verified_rubric",
    supersedes_judgment_id: null,
    created_at: day7 + 1000,
  });

  const afterRetest = recomputeMasteryFromEvents(attempts, judgments);
  assert.equal(afterRetest[0].effective_n, 2);
  assert.equal(afterRetest[0].effective_m, 1);
  assert.equal(afterRetest[0].m_score, 2 / 4);
  assert.equal(afterRetest[0].recovered_count, 1);
});

test("scoring summary enforces conservative interval when weighted+pending and counts-only when unweighted", () => {
  // Product Plan 03.1 example: 5 points * 2 pts, 3 hit / 1 missed / 1 pending -> interval [6, 8], totalScore null
  const weightedWithPending = summarizePointJudgments([
    { stable_point_id: "p1", weight: 2, verdict: "hit" },
    { stable_point_id: "p2", weight: 2, verdict: "hit" },
    { stable_point_id: "p3", weight: 2, verdict: "pending" },
    { stable_point_id: "p4", weight: 2, verdict: "hit" },
    { stable_point_id: "p5", weight: 2, verdict: "missed" },
  ]);
  assert.equal(weightedWithPending.mode, "conservative_interval");
  assert.equal(weightedWithPending.totalScore, null);
  assert.deepEqual(weightedWithPending.interval, [6, 8]);
  assert.deepEqual(weightedWithPending.pendingPointIds, ["p3"]);

  // Unweighted -> counts_only, no totalScore and no interval
  const unweighted = summarizePointJudgments([
    { stable_point_id: "u1", weight: null, verdict: "hit" },
    { stable_point_id: "u2", weight: null, verdict: "missed" },
    { stable_point_id: "u3", weight: null, verdict: "pending" },
  ]);
  assert.equal(unweighted.mode, "counts_only");
  assert.equal(unweighted.totalScore, null);
  assert.equal(unweighted.interval, null);
  assert.deepEqual(unweighted.counts, { hit: 1, missed: 1, pending: 1, total: 3 });
});

test("ocr_fix revision chain, pending exclusion, errata freeze, FSRS+retest merge, missed_dispatch, and weekly report", () => {
  // 1. Pending excluded; ocr_fix resolves pending -> counts at most once preserving original event order
  const attempts: EvidenceAttemptRecord[] = [
    {
      attempt_id: "a1",
      user_alias: "u1",
      exam_scope_id: "s1",
      family_id: "f1",
      concept_id: "c1",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-24",
      submitted_at: T0,
      is_effective_independent: true,
      question_status: "active",
      attempt_role: "initial",
    },
  ];
  const pendingJudgments: EvidenceJudgmentRecord[] = [
    {
      judgment_id: "j1",
      attempt_id: "a1",
      stable_point_id: "pt1",
      verdict: "pending",
      judge_source: "verified_rubric",
      supersedes_judgment_id: null,
      created_at: T0 + 1000,
    },
  ];
  assert.equal(recomputeMasteryFromEvents(attempts, pendingJudgments).length, 0);

  pendingJudgments.push({
    judgment_id: "j1-fix",
    attempt_id: "a1",
    stable_point_id: "pt1",
    verdict: "hit",
    judge_source: "ocr_fix",
    supersedes_judgment_id: "j1",
    created_at: T0 + 5000,
  });
  const fixed = recomputeMasteryFromEvents(attempts, pendingJudgments);
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].effective_n, 1);
  assert.equal(fixed[0].effective_m, 0);

  // Errata freeze removes affected question from formal ledger on recompute
  attempts[0].question_status = "frozen";
  assert.equal(recomputeMasteryFromEvents(attempts, pendingJudgments).length, 0);

  // 2. Retest window [144h, 240h) & FSRS same-day conflict merges into 1 dispatch with dual sources
  const win = planRetestWindow(T0);
  assert.equal(win.windowStartAt, T0 + 144 * HOUR_MS);
  assert.equal(win.windowEndAt, T0 + 240 * HOUR_MS);

  const day7 = T0 + 7 * DAY_MS;
  const queue = buildDailyQueue({
    now: day7,
    dailyBudgetMinutes: 30,
    lastActiveAt: T0, // 7-day interruption triggers deload suggestion
    candidates: [
      {
        target_key: "c1::pt1",
        concept_id: "c1",
        stable_point_id: "pt1",
        title: "重测配对",
        m_score: 2 / 3,
        importance_level: "core",
        has_usable_question: true,
        due_at: day7,
        source: "fsrs_daily",
        estimated_minutes: 5,
        question_id: "Q-1",
      },
      {
        target_key: "c1::pt1",
        concept_id: "c1",
        stable_point_id: "pt1",
        title: "重测配对",
        m_score: 2 / 3,
        importance_level: "core",
        has_usable_question: true,
        due_at: win.windowStartAt,
        source: "evidence_retest",
        estimated_minutes: 6,
        schedule_id: "sched-1",
        question_id: "Q-1-V1",
        window_end_at: win.windowEndAt,
      },
    ],
  });
  assert.equal(queue.tasks.length, 1);
  assert.deepEqual(queue.tasks[0].sources.sort(), ["evidence_retest", "fsrs_daily"]);
  assert.equal(queue.deloadRecommended, true);

  // 3. Leaked variant replacement & missed_dispatch when none left
  const swapped = resolveSealedVariant(
    [
      { question_id: "V1", status: "active", seen_or_exposed: true },
      { question_id: "V2", status: "active", seen_or_exposed: false },
    ],
    day7,
  );
  assert.equal(swapped.status, "scheduled");
  assert.equal(swapped.sealed_question_id, "V2");
  assert.equal(swapped.exposure_log.length, 1);

  const missed = resolveSealedVariant(
    [{ question_id: "V1", status: "active", seen_or_exposed: true }],
    day7,
  );
  assert.equal(missed.status, "missed_dispatch");
  assert.equal(missed.sealed_question_id, null);

  // 4. Weekly report: 0 effective minutes -> "无数据"; valid minutes -> 10*recovered/minutes
  const zeroReport = buildWeeklyReport({
    uniqueRecoveredPoints: 0,
    effectiveStudyMinutes: 0,
    organizingMinutes: 5,
    selfEvalCompletedCount: 2,
    pendingCount: 0,
    missedDispatchCount: 0,
    absentCount: 0,
  });
  assert.equal(zeroReport.recoveredPer10Min, null);
  assert.equal(zeroReport.recoveredPer10MinLabel, "无数据");

  const activeReport = buildWeeklyReport({
    uniqueRecoveredPoints: 3,
    effectiveStudyMinutes: 20,
    organizingMinutes: 4,
    selfEvalCompletedCount: 1,
    pendingCount: 0,
    missedDispatchCount: 0,
    absentCount: 0,
  });
  assert.equal(activeReport.recoveredPer10Min, 1.5);
});

test("FSRS-5/6 retrievability curve, dynamic stability growth, and explainMasteryTrail", () => {
  // At t = S, retrievability must equal 0.90 exactly
  const rAtS = computeRetrievability(10, 10);
  assert.ok(Math.abs(rAtS - 0.9) < 1e-6, `expected 0.9, got ${rAtS}`);
  assert.ok(computeRetrievability(20, 10) < rAtS);

  const attempts: EvidenceAttemptRecord[] = [
    {
      attempt_id: "a1",
      user_alias: "u1",
      exam_scope_id: "s1",
      family_id: "f1",
      concept_id: "c1",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-01",
      submitted_at: T0,
      is_effective_independent: true,
      question_status: "active",
      attempt_role: "initial",
    },
    {
      attempt_id: "a2",
      user_alias: "u1",
      exam_scope_id: "s1",
      family_id: "f1",
      concept_id: "c1",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-01",
      submitted_at: T0 + HOUR_MS,
      is_effective_independent: false,
      question_status: "active",
      attempt_role: "assisted_append",
    },
    {
      attempt_id: "a3",
      user_alias: "u1",
      exam_scope_id: "s1",
      family_id: "f1",
      concept_id: "c1",
      knowledge_version: "0.1.0",
      local_study_day: "2026-12-08",
      submitted_at: T0 + 7 * DAY_MS,
      is_effective_independent: true,
      question_status: "active",
      attempt_role: "retest",
    },
  ];
  const judgments: EvidenceJudgmentRecord[] = [
    {
      judgment_id: "j1",
      attempt_id: "a1",
      stable_point_id: "p1",
      verdict: "missed",
      judge_source: "verified_rubric",
      supersedes_judgment_id: null,
      created_at: T0 + 1000,
    },
    {
      judgment_id: "j2",
      attempt_id: "a2",
      stable_point_id: "p1",
      verdict: "hit",
      judge_source: "self_eval",
      supersedes_judgment_id: null,
      created_at: T0 + HOUR_MS + 1000,
    },
    {
      judgment_id: "j3",
      attempt_id: "a3",
      stable_point_id: "p1",
      verdict: "hit",
      judge_source: "verified_rubric",
      supersedes_judgment_id: null,
      created_at: T0 + 7 * DAY_MS + 1000,
    },
  ];

  const trail = explainMasteryTrail(attempts, judgments, { concept_id: "c1", stable_point_id: "p1" });
  assert.equal(trail.length, 3);
  assert.equal(trail[0].counted_in_nm, true);
  assert.equal(trail[1].counted_in_nm, false);
  assert.equal(trail[2].counted_in_nm, true);
  assert.equal(trail[2].m_after, 0.5);
  assert.ok(trail[2].stability_after > 7.0);
});

test("Exam Ramp-Up, Easy Days, non-sealed load balancing, and deloadMode top_two", () => {
  const examDateMs = T0 + 10 * DAY_MS;
  const farDue = T0 + 25 * DAY_MS;
  const pulled = applyExamRampUp(farDue, T0, examDateMs);
  assert.ok(pulled !== null && pulled < examDateMs, "due date should be pulled before exam");

  // Easy day (day of week of T0) reduces budget and caps items to 2
  const t0Dow = new Date(T0).getDay();
  const cands = [1, 2, 3, 4].map((idx) => ({
    target_key: `c${idx}::p${idx}`,
    concept_id: `c${idx}`,
    stable_point_id: `p${idx}`,
    title: `考点${idx}`,
    m_score: 0.6,
    importance_level: "core" as const,
    has_usable_question: true,
    due_at: T0,
    source: "initial_core" as const,
    estimated_minutes: 8,
    question_id: `Q${idx}`,
  }));
  const easyQ = buildDailyQueue({
    now: T0,
    candidates: cands,
    dailyBudgetMinutes: 40,
    easyDays: [t0Dow],
  });
  assert.equal(easyQ.isEasyDay, true);
  assert.ok(easyQ.tasks.length <= 2);

  const topTwoQ = buildDailyQueue({
    now: T0,
    candidates: cands,
    dailyBudgetMinutes: 60,
    deloadMode: "top_two",
  });
  assert.equal(topTwoQ.tasks.length, 2);

  // Load balancer MUST skip sealed evidence_retest items
  const balanced = planNonSealedLoadBalance(
    [
      { schedule_id: "s-sealed", due_at: T0, estimated_minutes: 6, is_sealed_evidence: true },
      { schedule_id: "s-self-1", due_at: T0, estimated_minutes: 6, is_sealed_evidence: false },
      { schedule_id: "s-self-2", due_at: T0, estimated_minutes: 6, is_sealed_evidence: false },
    ],
    T0,
    [],
    30,
  );
  assert.equal(balanced.some((b) => b.schedule_id === "s-sealed"), false);
  assert.equal(balanced.length, 2);

  // Brand-new Day 0 user with only unstarted initial_core concepts must NOT trigger deloadRecommended
  const freshDay0 = buildDailyQueue({
    now: T0,
    candidates: cands,
    dailyBudgetMinutes: 15,
    lastActiveAt: null,
  });
  assert.equal(freshDay0.deloadRecommended, false);
});

test("load balancing uses calendar days across the spring clock change", () => {
  const originalTimezone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const saturdayNight = new Date(2028, 2, 11, 23, 30);
    const sundayNight = new Date(2028, 2, 12, 23, 30);
    const mondayNight = new Date(2028, 2, 13, 23, 30);
    assert.equal(sundayNight.getTime() - saturdayNight.getTime(), 23 * 3_600_000);
    const balanced = planNonSealedLoadBalance(
      ["first", "second"].map((schedule_id) => ({
        schedule_id, due_at: saturdayNight.getTime(),
        estimated_minutes: 6, is_sealed_evidence: false,
      })),
      saturdayNight.getTime(),
      [0],
      18,
    );
    assert.deepEqual(balanced.map((task) => task.new_due_at),
      [sundayNight.getTime(), mondayNight.getTime()]);
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});
