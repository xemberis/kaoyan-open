export type PointVerdict = "hit" | "missed" | "pending";

export interface ScoredPointInput {
  stable_point_id: string;
  weight: number | null | undefined;
  verdict: PointVerdict;
}

export interface PointJudgmentSummary {
  mode: "conservative_interval" | "exact_weighted" | "counts_only";
  totalScore: number | null;
  maxPossibleScore: number | null;
  interval: [number, number] | null;
  counts: {
    hit: number;
    missed: number;
    pending: number;
    total: number;
  };
  pendingPointIds: string[];
  missedPointIds: string[];
  hitPointIds: string[];
}

export function summarizePointJudgments(
  points: ScoredPointInput[],
  options: { forceCountsOnly?: boolean } = {},
): PointJudgmentSummary {
  const hitPointIds: string[] = [];
  const missedPointIds: string[] = [];
  const pendingPointIds: string[] = [];

  for (const p of points) {
    if (p.verdict === "hit") hitPointIds.push(p.stable_point_id);
    else if (p.verdict === "missed") missedPointIds.push(p.stable_point_id);
    else pendingPointIds.push(p.stable_point_id);
  }

  const counts = {
    hit: hitPointIds.length,
    missed: missedPointIds.length,
    pending: pendingPointIds.length,
    total: points.length,
  };

  const allWeighted =
    !options.forceCountsOnly &&
    points.length > 0 &&
    points.every((p) => typeof p.weight === "number" && Number.isFinite(p.weight) && p.weight > 0);

  if (!allWeighted) {
    return {
      mode: "counts_only",
      totalScore: null,
      maxPossibleScore: null,
      interval: null,
      counts,
      pendingPointIds,
      missedPointIds,
      hitPointIds,
    };
  }

  let confirmed = 0;
  let pendingSum = 0;
  let maxPossible = 0;
  for (const p of points) {
    const w = p.weight as number;
    maxPossible += w;
    if (p.verdict === "hit") confirmed += w;
    else if (p.verdict === "pending") pendingSum += w;
  }

  if (pendingPointIds.length > 0) {
    return {
      mode: "conservative_interval",
      totalScore: null,
      maxPossibleScore: maxPossible,
      interval: [confirmed, confirmed + pendingSum],
      counts,
      pendingPointIds,
      missedPointIds,
      hitPointIds,
    };
  }

  return {
    mode: "exact_weighted",
    totalScore: confirmed,
    maxPossibleScore: maxPossible,
    interval: null,
    counts,
    pendingPointIds,
    missedPointIds,
    hitPointIds,
  };
}
