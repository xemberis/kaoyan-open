import { DAY_MS, INTERRUPTION_DAYS_THRESHOLD } from "./constants";

export type ImportanceLevel = "core" | "standard" | "extension" | "unclassified";
export type TaskSource = "evidence_retest" | "fsrs_daily" | "self_review" | "initial_core";
export type DeloadMode = "none" | "pause_new" | "top_two" | "reschedule";

export interface QueueCandidate {
  target_key: string; // e.g. `${concept_id}::${stable_point_id}`
  concept_id: string;
  stable_point_id: string;
  title: string;
  m_score: number;
  importance_level: ImportanceLevel;
  disputed_or_missing?: boolean;
  has_usable_question: boolean;
  due_at: number;
  source: TaskSource;
  estimated_minutes: number;
  schedule_id?: string | null;
  question_id?: string | null;
  window_end_at?: number | null;
}

export interface RankedTask {
  target_key: string;
  concept_id: string;
  stable_point_id: string;
  title: string;
  sources: TaskSource[];
  m_score: number;
  d_score: number;
  i_score: number;
  priority_p: number;
  due_at: number;
  estimated_minutes: number;
  schedule_id: string | null;
  question_id: string | null;
  window_end_at: number | null;
  reason: string;
}

export interface DailyQueueResult {
  tasks: RankedTask[];
  overflowCount: number;
  totalEstimatedMinutes: number;
  interruptionDays: number;
  deloadRecommended: boolean;
  isEasyDay: boolean;
  effectiveBudgetMinutes: number;
  examDaysRemaining: number | null;
  deloadOptions: Array<{ id: string; label: string; description: string }>;
}

export interface LoadBalanceInput {
  schedule_id: string;
  due_at: number;
  estimated_minutes: number;
  is_sealed_evidence: boolean;
}

export interface LoadBalanceAdjustment {
  schedule_id: string;
  old_due_at: number;
  new_due_at: number;
}

export function importanceToI(level: ImportanceLevel): number {
  switch (level) {
    case "core":
      return 1.0;
    case "standard":
      return 0.6;
    case "extension":
      return 0.2;
    case "unclassified":
    default:
      return 0.6;
  }
}

/**
 * FSRS due urgency D:
 * - Not yet due (now < dueAt): returns null (excluded from routine FSRS ranking)
 * - Exactly due: 0.5
 * - Each full 24h overdue: +1/14, capped at 1.0
 */
export function computeD(now: number, dueAt: number): number | null {
  if (now < dueAt) return null;
  const overdueFullDays = Math.floor((now - dueAt) / DAY_MS);
  return Math.min(1.0, 0.5 + overdueFullDays / 14);
}

export function computePriorityP(m: number, d: number, i: number): number {
  return Number((100 * (0.5 * m + 0.3 * d + 0.2 * i)).toFixed(4));
}

/**
 * Spread non-sealed backlog across local calendar days, with less work on easy days.
 * Strictly NEVER shifts sealed evidence_retest windows [144h, 240h).
 */
export function planNonSealedLoadBalance(
  items: LoadBalanceInput[],
  now: number,
  easyDays: number[] = [],
  dailyBudgetMinutes = 30,
): LoadBalanceAdjustment[] {
  const easySet = new Set(easyDays);
  const eligible = items
    .filter((it) => !it.is_sealed_evidence)
    .sort((a, b) => a.due_at - b.due_at);

  const adjustments: LoadBalanceAdjustment[] = [];
  const dayLoads = new Map<number, number>();
  const maxDayBudget = Math.max(15, dailyBudgetMinutes);

  let dayOffset = 1;
  for (const item of eligible) {
    // Find the next local day with available capacity, even across a clock change.
    while (dayOffset < 14) {
      const candidateDay = new Date(now);
      candidateDay.setDate(candidateDay.getDate() + dayOffset);
      const candidateMs = candidateDay.getTime();
      const dow = candidateDay.getDay();
      const cap = easySet.has(dow) ? Math.floor(maxDayBudget * 0.5) : maxDayBudget;
      const used = dayLoads.get(dayOffset) ?? 0;
      if (used + item.estimated_minutes <= cap) {
        dayLoads.set(dayOffset, used + item.estimated_minutes);
        adjustments.push({
          schedule_id: item.schedule_id,
          old_due_at: item.due_at,
          new_due_at: candidateMs,
        });
        break;
      }
      dayOffset += 1;
    }
  }
  return adjustments;
}

export function buildDailyQueue(options: {
  now: number;
  candidates: QueueCandidate[];
  dailyBudgetMinutes: number;
  maxItems?: number;
  lastActiveAt?: number | null;
  pauseNewQuestions?: boolean;
  examDateMs?: number | null;
  easyDays?: number[];
  deloadMode?: DeloadMode;
}): DailyQueueResult {
  const {
    now,
    candidates,
    dailyBudgetMinutes,
    maxItems = 3,
    lastActiveAt = null,
    pauseNewQuestions = false,
    examDateMs = null,
    easyDays = [],
    deloadMode = "none",
  } = options;

  const todayDow = new Date(now).getDay();
  const isEasyDay = easyDays.includes(todayDow);
  const examDaysRemaining =
    examDateMs && Number.isFinite(examDateMs)
      ? Math.max(0, Math.ceil((examDateMs - now) / DAY_MS))
      : null;

  const effectivePauseNew = pauseNewQuestions || deloadMode === "pause_new";
  const effectiveBudgetMinutes = isEasyDay
    ? Math.max(10, Math.round(dailyBudgetMinutes * 0.6))
    : dailyBudgetMinutes;
  const effectiveMaxItems =
    deloadMode === "top_two"
      ? Math.min(maxItems, 2)
      : isEasyDay
        ? Math.min(maxItems, 2)
        : maxItems;

  const merged = new Map<string, RankedTask>();

  for (const c of candidates) {
    if (c.disputed_or_missing || !c.has_usable_question) continue;
    if (effectivePauseNew && c.source === "initial_core") continue;

    let dScore =
      c.source === "initial_core"
        ? 0.5
        : computeD(now, c.due_at);

    // Exam Ramp-Up: within 30 days of exam, pull near-due high-importance unrecovered items in
    if (
      dScore === null &&
      examDateMs !== null && examDateMs > now &&
      examDaysRemaining !== null &&
      examDaysRemaining <= 30 &&
      c.source === "fsrs_daily" &&
      c.importance_level === "core" &&
      c.due_at - now <= 3 * DAY_MS
    ) {
      dScore = 0.5;
    }
    if (dScore === null) continue;

    const iScore = importanceToI(c.importance_level);
    const pScore = computePriorityP(c.m_score, dScore, iScore);

    const existing = merged.get(c.target_key);
    if (existing) {
      if (!existing.sources.includes(c.source)) {
        existing.sources.push(c.source);
      }
      if (c.source === "evidence_retest") {
        existing.schedule_id = c.schedule_id ?? existing.schedule_id;
        existing.question_id = c.question_id ?? existing.question_id;
        existing.window_end_at = c.window_end_at ?? existing.window_end_at;
      }
      if (pScore > existing.priority_p) {
        existing.priority_p = pScore;
        existing.d_score = dScore;
        existing.m_score = c.m_score;
      }
      existing.due_at = Math.min(existing.due_at, c.due_at);
      existing.reason = formatTaskReason(existing);
    } else {
      const task: RankedTask = {
        target_key: c.target_key,
        concept_id: c.concept_id,
        stable_point_id: c.stable_point_id,
        title: c.title,
        sources: [c.source],
        m_score: c.m_score,
        d_score: dScore,
        i_score: iScore,
        priority_p: pScore,
        due_at: c.due_at,
        estimated_minutes: c.estimated_minutes,
        schedule_id: c.schedule_id ?? null,
        question_id: c.question_id ?? null,
        window_end_at: c.window_end_at ?? null,
        reason: "",
      };
      task.reason = formatTaskReason(task);
      merged.set(c.target_key, task);
    }
  }

  const allRanked = [...merged.values()].sort((a, b) => {
    const aExpiring =
      a.sources.includes("evidence_retest") &&
      a.window_end_at !== null &&
      a.window_end_at - now <= DAY_MS;
    const bExpiring =
      b.sources.includes("evidence_retest") &&
      b.window_end_at !== null &&
      b.window_end_at - now <= DAY_MS;
    if (aExpiring !== bExpiring) return aExpiring ? -1 : 1;
    if (Math.abs(b.priority_p - a.priority_p) > 1e-6) {
      return b.priority_p - a.priority_p;
    }
    return a.due_at - b.due_at;
  });

  const selected: RankedTask[] = [];
  let minutesUsed = 0;
  for (const task of allRanked) {
    const isExpiringRetest =
      task.sources.includes("evidence_retest") &&
      task.window_end_at !== null &&
      task.window_end_at - now <= DAY_MS;
    if (selected.length >= effectiveMaxItems && !isExpiringRetest) break;
    if (
      selected.length > 0 &&
      !isExpiringRetest &&
      minutesUsed + task.estimated_minutes > effectiveBudgetMinutes
    ) {
      continue;
    }
    selected.push(task);
    minutesUsed += task.estimated_minutes;
  }

  const reviewBacklogMinutes = allRanked
    .filter((t) => t.sources.some((s) => s !== "initial_core"))
    .reduce((sum, t) => sum + t.estimated_minutes, 0);
  const interruptionDays =
    lastActiveAt !== null
      ? Math.max(0, Math.floor((now - lastActiveAt) / DAY_MS))
      : 0;

  const deloadRecommended =
    interruptionDays >= INTERRUPTION_DAYS_THRESHOLD ||
    reviewBacklogMinutes > effectiveBudgetMinutes;

  const deloadOptions = deloadRecommended
    ? [
        {
          id: "pause_new",
          label: "暂停新题",
          description: "仅保留到期复测与已有漏点，暂停首练新题。",
        },
        {
          id: "top_two",
          label: "今天只做 2 项",
          description: "优先完成临近窗口的证据复测或最高优先值两项。",
        },
        {
          id: "reschedule",
          label: "重排剩余任务",
          description: "将非密封积压任务顺延至后续学习日，支持一键撤销，不记作错误。",
        },
      ]
    : [];

  return {
    tasks: selected,
    overflowCount: Math.max(0, allRanked.length - selected.length),
    totalEstimatedMinutes: minutesUsed,
    interruptionDays,
    deloadRecommended,
    isEasyDay,
    effectiveBudgetMinutes,
    examDaysRemaining,
    deloadOptions,
  };
}

function formatTaskReason(task: RankedTask): string {
  const sourceLabels: Record<TaskSource, string> = {
    evidence_retest: "证据复测",
    fsrs_daily: "FSRS到期",
    self_review: "自主复习",
    initial_core: "核心首练",
  };
  const label = task.sources.map((s) => sourceLabels[s]).join(" + ");
  return `${label} · 优先值 P=${task.priority_p.toFixed(2)}（M=${task.m_score.toFixed(2)}, D=${task.d_score.toFixed(2)}, I=${task.i_score.toFixed(1)}）`;
}
