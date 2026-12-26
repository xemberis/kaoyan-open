import {
  HOUR_MS,
  RETEST_WINDOW_END_HOURS,
  RETEST_WINDOW_START_HOURS,
} from "./constants";

export interface RetestWindowPlan {
  windowStartAt: number;
  windowEndAt: number;
  dueAt: number;
}

export interface VariantCandidate {
  question_id: string;
  status: "active" | "frozen" | "retired";
  seen_or_exposed: boolean;
}

export interface VariantSelectionResult {
  status: "scheduled" | "missed_dispatch";
  sealed_question_id: string | null;
  exposure_log: Array<{
    question_id: string;
    reason: string;
    at: number;
  }>;
}

export function planRetestWindow(originalSubmittedAt: number): RetestWindowPlan {
  const windowStartAt =
    originalSubmittedAt + RETEST_WINDOW_START_HOURS * HOUR_MS;
  const windowEndAt = originalSubmittedAt + RETEST_WINDOW_END_HOURS * HOUR_MS;
  // Target day 7 (168h) inside the [144h, 240h) window
  const dueAt = originalSubmittedAt + 168 * HOUR_MS;
  return { windowStartAt, windowEndAt, dueAt };
}

export function resolveSealedVariant(
  candidates: VariantCandidate[],
  now: number,
  priorExposureLog: Array<{ question_id: string; reason: string; at: number }> = [],
): VariantSelectionResult {
  const exposureLog = [...priorExposureLog];
  for (const item of candidates) {
    if (item.status !== "active") {
      exposureLog.push({
        question_id: item.question_id,
        reason: `status_${item.status}`,
        at: now,
      });
      continue;
    }
    if (item.seen_or_exposed) {
      exposureLog.push({
        question_id: item.question_id,
        reason: "already_seen_or_leaked",
        at: now,
      });
      continue;
    }
    return {
      status: "scheduled",
      sealed_question_id: item.question_id,
      exposure_log: exposureLog,
    };
  }
  return {
    status: "missed_dispatch",
    sealed_question_id: null,
    exposure_log: exposureLog,
  };
}

export function evaluateWindowState(
  now: number,
  windowStartAt: number,
  windowEndAt: number,
  currentStatus: string,
): "locked_early" | "open" | "absent_expired" | "completed" | "missed_dispatch" {
  if (currentStatus === "completed") return "completed";
  if (currentStatus === "missed_dispatch") return "missed_dispatch";
  if (now < windowStartAt) return "locked_early";
  if (now >= windowEndAt) return "absent_expired";
  return "open";
}
