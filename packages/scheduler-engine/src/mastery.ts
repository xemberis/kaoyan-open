import { DAY_MS, MAX_EVIDENCE_WINDOW } from "./constants";
import type { PointVerdict } from "./scoring";

export type JudgeSource =
  | "self_eval"
  | "verified_rubric"
  | "ocr_fix"
  | "regrade_override"
  | "errata_recalc";

/**
 * Standard FSRS-5/6 compatible default parameters (w0..w18).
 * Pure deterministic constants — zero network or stochastic behavior.
 */
export const FSRS5_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655,
  0.6621,
] as const;

export const FSRS_FACTOR = 19 / 81;
export const FSRS_DECAY = -0.5;

export function computeRetrievability(
  elapsedDays: number,
  stability: number,
): number {
  const s = Math.max(0.1, stability);
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + FSRS_FACTOR * (t / s), FSRS_DECAY);
}

/**
 * Exam Ramp-Up: if an exam date is configured and a non-sealed FSRS review
 * falls after the pre-exam ramp window, smoothly pull it earlier before the exam.
 * Never mutates sealed [144h, 240h) evidence retest windows.
 */
export function applyExamRampUp(
  dueAt: number | null,
  now: number,
  examDateMs: number | null | undefined,
): number | null {
  if (dueAt === null || !examDateMs || !Number.isFinite(examDateMs)) return dueAt;
  if (examDateMs <= now) return dueAt;
  const daysToExam = (examDateMs - now) / DAY_MS;
  const safetyBufferDays = Math.max(2, Math.min(7, Math.round(daysToExam * 0.15)));
  const latestAllowed = examDateMs - safetyBufferDays * DAY_MS;
  if (dueAt > latestAllowed) {
    return Math.min(dueAt, examDateMs - 1, Math.max(now + DAY_MS, latestAllowed));
  }
  return dueAt;
}

export interface EvidenceAttemptRecord {
  attempt_id: string;
  user_alias: string;
  exam_scope_id: string;
  family_id: string;
  concept_id: string;
  knowledge_version: string;
  local_study_day: string;
  submitted_at: number;
  is_effective_independent: boolean;
  question_status: "active" | "frozen" | "retired";
  attempt_role: "initial" | "retest" | "assisted_append" | "mock_exam";
}

export interface EvidenceJudgmentRecord {
  judgment_id: string;
  attempt_id: string;
  stable_point_id: string;
  verdict: PointVerdict;
  judge_source: JudgeSource;
  supersedes_judgment_id: string | null;
  created_at: number;
  revision_type?: string;
}

export interface WeakSignalRecord {
  user_alias: string;
  exam_scope_id: string;
  concept_id: string;
  event_source: string;
}

export interface MasteryState {
  user_alias: string;
  exam_scope_id: string;
  concept_id: string;
  stable_point_id: string;
  knowledge_version: string;
  effective_n: number;
  effective_m: number;
  m_score: number;
  fsrs_stability: number;
  fsrs_difficulty: number;
  fsrs_due_at: number | null;
  last_evidence_at: number | null;
  self_review_count: number;
  recovered_count: number;
  recent_verdicts: Array<"hit" | "missed">;
}

export interface MasteryTrailStep {
  at: number;
  attempt_id: string;
  attempt_role: EvidenceAttemptRecord["attempt_role"];
  judge_source: JudgeSource;
  revision_type: string;
  verdict: PointVerdict;
  counted_in_nm: boolean;
  reason: string;
  m_before: number;
  m_after: number;
  effective_n: number;
  effective_m: number;
  stability_after: number;
  difficulty_after: number;
  retrievability: number | null;
}

const VERIFIED_JUDGE_SOURCES = new Set<JudgeSource>([
  "verified_rubric",
  "ocr_fix",
  "regrade_override",
  "errata_recalc",
]);

export function computeM(effectiveN: number, effectiveM: number): number {
  return (effectiveM + 1) / (effectiveN + 2);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function stepFsrs5(
  prevStability: number,
  prevDifficulty: number,
  elapsedDays: number,
  verdict: "hit" | "missed",
  isFirstReview: boolean,
): { stability: number; difficulty: number; retrievability: number | null } {
  const w = FSRS5_WEIGHTS;
  if (isFirstReview) {
    if (verdict === "missed") {
      return {
        stability: 7.0, // Anchored to V2.5 §5.2 7-day retest horizon
        difficulty: clamp(w[4] - Math.exp(w[5] * (1 - 1)) + 1, 1, 10),
        retrievability: null,
      };
    }
    // First-review Good (grade 3)
    return {
      stability: Number(w[2].toFixed(2)),
      difficulty: clamp(w[4] - Math.exp(w[5] * (3 - 1)) + 1, 1, 10),
      retrievability: null,
    };
  }

  const r = computeRetrievability(elapsedDays, prevStability);
  const d0Good = clamp(w[4] - Math.exp(w[5] * 2) + 1, 1, 10);

  if (verdict === "missed") {
    // FSRS-5 lapse update (grade 1 = Again)
    const nextD = clamp(
      w[7] * d0Good + (1 - w[7]) * (prevDifficulty - w[6] * (1 - 3)),
      1,
      10,
    );
    const sFail =
      w[11] *
      Math.pow(nextD, -w[12]) *
      (Math.pow(prevStability + 1, w[13]) - 1) *
      Math.exp(w[14] * (1 - r));
    return {
      stability: clamp(sFail, 1.0, 7.0),
      difficulty: nextD,
      retrievability: Number(r.toFixed(4)),
    };
  }

  // FSRS-5 recall success (grade 3 = Good)
  const nextD = clamp(
    w[7] * d0Good + (1 - w[7]) * (prevDifficulty - w[6] * (3 - 3) - 0.35),
    1,
    10,
  );
  const sInc =
    Math.exp(w[8]) *
    (11 - nextD) *
    Math.pow(Math.max(0.1, prevStability), -w[9]) *
    (Math.exp(w[10] * (1 - r)) - 1);
  const nextS = clamp(prevStability * (1 + Math.max(0.15, sInc)), 1.0, 365.0);
  return {
    stability: nextS,
    difficulty: nextD,
    retrievability: Number(r.toFixed(4)),
  };
}

/**
 * Resolve the latest effective judgment for each (attempt_id, stable_point_id)
 * following revision chains (supersedes_judgment_id) and created_at order.
 */
export function resolveLatestJudgments(
  judgments: EvidenceJudgmentRecord[],
): Map<string, EvidenceJudgmentRecord> {
  const supersededIds = new Set<string>();
  for (const j of judgments) {
    if (j.supersedes_judgment_id) {
      supersededIds.add(j.supersedes_judgment_id);
    }
  }
  const byKey = new Map<string, EvidenceJudgmentRecord>();
  const sorted = [...judgments].sort((a, b) => a.created_at - b.created_at);
  for (const j of sorted) {
    if (supersededIds.has(j.judgment_id)) continue;
    const key = `${j.attempt_id}::${j.stable_point_id}`;
    byKey.set(key, j);
  }
  return byKey;
}

/**
 * Recompute formal mastery ledger purely from immutable attempts + judgment chains.
 * - Weak signals, self_eval, assisted_append, pending, and frozen questions NEVER mutate n/m.
 * - Deduped by (user_alias, exam_scope_id, family_id, local_study_day, stable_point_id):
 *   only the earliest effective independent attempt per family/day counts.
 */
export function recomputeMasteryFromEvents(
  attempts: EvidenceAttemptRecord[],
  judgments: EvidenceJudgmentRecord[],
  options: { examDateMs?: number | null; now?: number } = {},
): MasteryState[] {
  const latestMap = resolveLatestJudgments(judgments);
  const attemptMap = new Map<string, EvidenceAttemptRecord>();
  for (const a of attempts) attemptMap.set(a.attempt_id, a);

  const selfReviewCountByKey = new Map<string, number>();

  interface QualifiedSample {
    ledgerKey: string;
    dedupKey: string;
    user_alias: string;
    exam_scope_id: string;
    concept_id: string;
    stable_point_id: string;
    knowledge_version: string;
    submitted_at: number;
    verdict: "hit" | "missed";
    attempt_role: EvidenceAttemptRecord["attempt_role"];
  }

  const samples: QualifiedSample[] = [];

  for (const j of latestMap.values()) {
    const attempt = attemptMap.get(j.attempt_id);
    if (!attempt) continue;

    const ledgerKey = [
      attempt.user_alias,
      attempt.exam_scope_id,
      attempt.concept_id,
      j.stable_point_id,
      attempt.knowledge_version,
    ].join("::");

    if (j.judge_source === "self_eval") {
      selfReviewCountByKey.set(
        ledgerKey,
        (selfReviewCountByKey.get(ledgerKey) ?? 0) + 1,
      );
      continue;
    }

    if (!VERIFIED_JUDGE_SOURCES.has(j.judge_source)) continue;
    if (!attempt.is_effective_independent) continue;
    if (attempt.attempt_role === "assisted_append") continue;
    if (attempt.question_status === "frozen") continue;
    if (j.verdict === "pending") continue;

    const dedupKey = [
      attempt.user_alias,
      attempt.exam_scope_id,
      attempt.family_id,
      attempt.local_study_day,
      j.stable_point_id,
    ].join("::");

    samples.push({
      ledgerKey,
      dedupKey,
      user_alias: attempt.user_alias,
      exam_scope_id: attempt.exam_scope_id,
      concept_id: attempt.concept_id,
      stable_point_id: j.stable_point_id,
      knowledge_version: attempt.knowledge_version,
      submitted_at: attempt.submitted_at,
      verdict: j.verdict,
      attempt_role: attempt.attempt_role,
    });
  }

  samples.sort((a, b) => a.submitted_at - b.submitted_at);

  const seenDedup = new Set<string>();
  const grouped = new Map<string, QualifiedSample[]>();
  for (const s of samples) {
    if (seenDedup.has(s.dedupKey)) continue;
    seenDedup.add(s.dedupKey);
    const list = grouped.get(s.ledgerKey) ?? [];
    list.push(s);
    grouped.set(s.ledgerKey, list);
  }

  const allKeys = new Set<string>([
    ...grouped.keys(),
    ...selfReviewCountByKey.keys(),
  ]);

  const results: MasteryState[] = [];
  for (const key of allKeys) {
    const list = grouped.get(key) ?? [];
    const [user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version] =
      key.split("::");

    const recent = list.slice(-MAX_EVIDENCE_WINDOW);
    const effective_n = recent.length;
    const effective_m = recent.filter((x) => x.verdict === "missed").length;
    const m_score = computeM(effective_n, effective_m);

    let stability = 1.0;
    let difficulty = 5.0;
    let dueAt: number | null = null;
    let prevSubmittedAt: number | null = null;
    let hadPriorMiss = false;
    let recoveredCount = 0;

    for (let idx = 0; idx < list.length; idx++) {
      const s = list[idx];
      const elapsedDays =
        prevSubmittedAt !== null
          ? Math.max(0, (s.submitted_at - prevSubmittedAt) / DAY_MS)
          : 0;
      const stepped = stepFsrs5(
        stability,
        difficulty,
        elapsedDays,
        s.verdict,
        idx === 0,
      );
      stability = stepped.stability;
      difficulty = stepped.difficulty;

      if (s.verdict === "missed") {
        hadPriorMiss = true;
        // Anchor missed evidence to 7-day retest horizon (V2.5 §5.2 golden invariant)
        dueAt = s.submitted_at + 7 * DAY_MS;
      } else {
        if (hadPriorMiss) {
          recoveredCount += 1;
          hadPriorMiss = false;
        }
        const rawDue = s.submitted_at + Math.max(1, Math.round(stability)) * DAY_MS;
        dueAt = options.examDateMs
          ? applyExamRampUp(rawDue, options.now ?? s.submitted_at, options.examDateMs)
          : rawDue;
      }
      prevSubmittedAt = s.submitted_at;
    }

    const lastEvidenceAt =
      list.length > 0 ? list[list.length - 1].submitted_at : null;

    results.push({
      user_alias,
      exam_scope_id,
      concept_id,
      stable_point_id,
      knowledge_version,
      effective_n,
      effective_m,
      m_score,
      fsrs_stability: Number(stability.toFixed(2)),
      fsrs_difficulty: Number(difficulty.toFixed(2)),
      fsrs_due_at: dueAt,
      last_evidence_at: lastEvidenceAt,
      self_review_count: selfReviewCountByKey.get(key) ?? 0,
      recovered_count: recoveredCount,
      recent_verdicts: recent.map((x) => x.verdict),
    });
  }

  return results;
}

/**
 * Pure causal explainer for a single (concept_id, stable_point_id) trail,
 * used by the Review drawer to show exactly why M changed or stayed unchanged.
 */
export function explainMasteryTrail(
  attempts: EvidenceAttemptRecord[],
  judgments: EvidenceJudgmentRecord[],
  target: { concept_id?: string; stable_point_id: string },
): MasteryTrailStep[] {
  const latestMap = resolveLatestJudgments(judgments);
  const attemptMap = new Map<string, EvidenceAttemptRecord>();
  for (const a of attempts) attemptMap.set(a.attempt_id, a);

  const relevant: Array<{ attempt: EvidenceAttemptRecord; judgment: EvidenceJudgmentRecord }> = [];
  for (const j of latestMap.values()) {
    if (j.stable_point_id !== target.stable_point_id) continue;
    const attempt = attemptMap.get(j.attempt_id);
    if (!attempt) continue;
    if (target.concept_id && attempt.concept_id !== target.concept_id) continue;
    relevant.push({ attempt, judgment: j });
  }

  relevant.sort((a, b) => a.attempt.submitted_at - b.attempt.submitted_at);

  const seenDedup = new Set<string>();
  const windowVerdicts: Array<"hit" | "missed"> = [];
  let stability = 1.0;
  let difficulty = 5.0;
  let prevSubmittedAt: number | null = null;
  let countedIdx = 0;

  const trail: MasteryTrailStep[] = [];
  for (const { attempt, judgment } of relevant) {
    const mBefore = computeM(
      windowVerdicts.length,
      windowVerdicts.filter((v) => v === "missed").length,
    );
    const dedupKey = `${attempt.user_alias}::${attempt.exam_scope_id}::${attempt.family_id}::${attempt.local_study_day}::${judgment.stable_point_id}`;

    let counted = true;
    let reason =
      attempt.attempt_role === "retest"
        ? "窗口内无提示换题复测，计入正式掌握度"
        : "首次无提示闭卷独答，计入正式掌握度";

    if (judgment.judge_source === "self_eval") {
      counted = false;
      reason = "自主自评 / 纸笔自核，单独计数，不改写正式掌握度";
    } else if (!VERIFIED_JUDGE_SOURCES.has(judgment.judge_source)) {
      counted = false;
      reason = "非核定判定来源，不计入正式掌握度";
    } else if (attempt.question_status === "frozen") {
      counted = false;
      reason = "该题已因勘误冻结，不计入正式掌握度";
    } else if (attempt.attempt_role === "assisted_append" || !attempt.is_effective_independent) {
      counted = false;
      reason = "看过答案后的辅助补写或非独立作答，不计入正式掌握度";
    } else if (judgment.verdict === "pending") {
      counted = false;
      reason = "当前处于待核状态，核定前暂不计入正式掌握度";
    } else if (seenDedup.has(dedupKey)) {
      counted = false;
      reason = "同题族当日已有更早有效独答，本次附回首答不重复计入";
    } else if (judgment.judge_source === "ocr_fix" || judgment.judge_source === "regrade_override") {
      reason = "经修订链复核更正，按原作答时间重新计入正式掌握度";
    }

    let retrievability: number | null = null;
    if (counted && (judgment.verdict === "hit" || judgment.verdict === "missed")) {
      seenDedup.add(dedupKey);
      windowVerdicts.push(judgment.verdict);
      if (windowVerdicts.length > MAX_EVIDENCE_WINDOW) {
        windowVerdicts.shift();
      }
      const elapsedDays =
        prevSubmittedAt !== null
          ? Math.max(0, (attempt.submitted_at - prevSubmittedAt) / DAY_MS)
          : 0;
      const stepped = stepFsrs5(
        stability,
        difficulty,
        elapsedDays,
        judgment.verdict,
        countedIdx === 0,
      );
      stability = stepped.stability;
      difficulty = stepped.difficulty;
      retrievability = stepped.retrievability;
      prevSubmittedAt = attempt.submitted_at;
      countedIdx += 1;
    }

    const effN = windowVerdicts.length;
    const effM = windowVerdicts.filter((v) => v === "missed").length;
    const mAfter = computeM(effN, effM);

    trail.push({
      at: attempt.submitted_at,
      attempt_id: attempt.attempt_id,
      attempt_role: attempt.attempt_role,
      judge_source: judgment.judge_source,
      revision_type: judgment.revision_type ?? "initial",
      verdict: judgment.verdict,
      counted_in_nm: counted,
      reason,
      m_before: Number(mBefore.toFixed(4)),
      m_after: Number(mAfter.toFixed(4)),
      effective_n: effN,
      effective_m: effM,
      stability_after: Number(stability.toFixed(2)),
      difficulty_after: Number(difficulty.toFixed(2)),
      retrievability,
    });
  }

  return trail;
}
