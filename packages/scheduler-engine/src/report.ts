import type { ImportanceLevel } from "./priority";

export interface WeeklyReportInput {
  uniqueRecoveredPoints: number;
  effectiveStudyMinutes: number;
  organizingMinutes: number;
  selfEvalCompletedCount: number;
  pendingCount: number;
  missedDispatchCount: number;
  absentCount: number;
}

export interface WeeklyReportSummary {
  uniqueRecoveredPoints: number;
  effectiveStudyMinutes: number;
  organizingMinutes: number;
  recoveredPer10Min: number | null;
  recoveredPer10MinLabel: string;
  selfEvalCompletedCount: number;
  pendingCount: number;
  missedDispatchCount: number;
  absentCount: number;
  singleSuggestion: string;
}

export interface ChecklistItemInput {
  concept_id: string;
  stable_point_id: string;
  title: string;
  importance_level: ImportanceLevel;
  effective_n: number;
  effective_m: number;
  recovered_count: number;
  evidence_locator: string;
  last_excerpt?: string;
}

export interface PreExamChecklist {
  rewriteAgain: ChecklistItemInput[];
  quickGlance: ChecklistItemInput[];
  deferrable: ChecklistItemInput[];
}

export function buildWeeklyReport(
  input: WeeklyReportInput,
): WeeklyReportSummary {
  const validMinutes =
    Number.isFinite(input.effectiveStudyMinutes) &&
    input.effectiveStudyMinutes > 0;
  const recoveredPer10Min = validMinutes
    ? Number(
        (
          (10 * input.uniqueRecoveredPoints) /
          input.effectiveStudyMinutes
        ).toFixed(2),
      )
    : null;

  let singleSuggestion = "保持当前节奏，优先完成已到期的高重要性无提示复测。";
  if (!validMinutes) {
    singleSuggestion =
      "本周尚无有效闭卷学习分钟记录，建议先选 1 个核心考点完成一次 10 分钟闭卷独答。";
  } else if (input.pendingCount > 0) {
    singleSuggestion = `当前有 ${input.pendingCount} 个待核采分点，建议先对照依据完成核定，再安排下一轮换题复测。`;
  } else if (input.missedDispatchCount > 0) {
    singleSuggestion = `有 ${input.missedDispatchCount} 项复测因缺少未见变式记为漏派，建议补充变式或切回自主复习。`;
  } else if (input.absentCount > 0) {
    singleSuggestion = `有 ${input.absentCount} 项证据复测错过 144–240 小时窗口，建议下周压缩每日新题量优先保窗口。`;
  } else if (input.organizingMinutes > input.effectiveStudyMinutes) {
    singleSuggestion =
      "本周整理耗时高于有效作答时长，建议直接用复盘清单与分印题册，减少手工搬运。";
  }

  return {
    ...input,
    recoveredPer10Min,
    recoveredPer10MinLabel:
      recoveredPer10Min === null ? "无数据" : `${recoveredPer10Min} 点 / 10分钟`,
    singleSuggestion,
  };
}

export function buildPreExamChecklist(
  items: ChecklistItemInput[],
): PreExamChecklist {
  const rewriteAgain: ChecklistItemInput[] = [];
  const quickGlance: ChecklistItemInput[] = [];
  const deferrable: ChecklistItemInput[] = [];

  for (const item of items) {
    const highImp = item.importance_level === "core" || item.importance_level === "standard";
    const hasUnrecoveredMiss = item.effective_m > 0 && item.recovered_count === 0;
    if (highImp && hasUnrecoveredMiss) {
      rewriteAgain.push(item);
    } else if (highImp) {
      quickGlance.push(item);
    } else {
      deferrable.push(item);
    }
  }

  return { rewriteAgain, quickGlance, deferrable };
}
