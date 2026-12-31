import type Database from "better-sqlite3";
import { listInstalledPacks, listVisibleQuestions } from "@kaoyan-open/kernel-schema";
import {
  buildDailyQueue,
  planNonSealedLoadBalance,
  type ImportanceLevel,
  type QueueCandidate,
} from "@kaoyan-open/scheduler-engine";
import {
  DEFAULT_USER_ALIAS,
  getAppSettings,
  getEffectiveNow,
  parseExamDateMs,
  updateAppSettings,
  type DeloadUndoSnapshot,
} from "./runtime";
import { getStageConfig, STUDY_STAGES } from "./study-stages";

export function getTodaySnapshot(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const packs = listInstalledPacks(db);
  const enabledPacks = packs.filter((p) => p.enabled === 1);

  const scopes = db
    .prepare(
      `SELECT e.* FROM exam_scopes e
       JOIN content_packs p ON p.pack_id = e.pack_id
       WHERE p.enabled = 1 ORDER BY e.exam_scope_id ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  const activeScope =
    scopes.find((s) => s.exam_scope_id === settings.active_exam_scope_id) ??
    scopes[0] ??
    null;

  const concepts = db
    .prepare(
      `SELECT c.*, p.title AS pack_title FROM concepts c
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE p.enabled = 1 ORDER BY c.importance_weight DESC, c.concept_id ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  const conceptMap = new Map<string, Record<string, unknown>>();
  const conceptPackMap: Record<string, { pack_id: string; pack_title: string }> = {};
  for (const c of concepts) {
    const cid = String(c.concept_id);
    conceptMap.set(cid, c);
    conceptPackMap[cid] = {
      pack_id: String(c.pack_id),
      pack_title: String(c.pack_title ?? c.pack_id),
    };
  }

  const visibleQuestions = listVisibleQuestions(db, {
    userAlias,
    now: clock.now,
  });

  const candidates: QueueCandidate[] = [];

  const schedules = db
    .prepare(
      `SELECT * FROM retest_schedules
       WHERE user_alias = ? AND status IN ('scheduled', 'dispatched')`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  const ledgerRows = db
    .prepare(
      `SELECT l.* FROM mastery_ledger l
       JOIN concepts c ON c.concept_id = l.concept_id
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE l.user_alias = ? AND p.enabled = 1`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;
  const ledgerByPoint = new Map<string, Record<string, unknown>>();
  for (const l of ledgerRows) {
    ledgerByPoint.set(`${l.concept_id}::${l.stable_point_id}`, l);
  }

  for (const s of schedules) {
    const cId = String(s.concept_id);
    const pId = String(s.stable_point_id);
    const concept = conceptMap.get(cId);
    if (!concept) continue;
    const sources: string[] = JSON.parse(String(s.sources_json || "[]"));
    const primarySource = sources.includes("evidence_retest")
      ? "evidence_retest"
      : "self_review";
    const ledger = ledgerByPoint.get(`${cId}::${pId}`);
    const mScore = ledger ? Number(ledger.m_score) : 2 / 3;
    const windowStart = Number(s.window_start_at);
    const windowEnd = Number(s.window_end_at);

    const effectiveDue =
      primarySource === "evidence_retest" ? windowStart : Number(s.due_at);
    if (primarySource === "evidence_retest" && clock.now >= windowEnd) {
      continue;
    }

    const qId = s.sealed_question_id
      ? String(s.sealed_question_id)
      : visibleQuestions.find((q) => q.concept_id === cId && q.role === "initial")
          ?.question_id ?? null;

    candidates.push({
      target_key: `${cId}::${pId}`,
      concept_id: cId,
      stable_point_id: pId,
      title: `${String(concept.title)} · ${pId}`,
      m_score: mScore,
      importance_level: String(concept.importance_level) as ImportanceLevel,
      disputed_or_missing: Boolean(concept.disputed_or_missing),
      has_usable_question: Boolean(qId),
      due_at: effectiveDue,
      source: primarySource,
      estimated_minutes: 6,
      schedule_id: String(s.schedule_id),
      question_id: qId,
      window_end_at: windowEnd,
    });
  }

  for (const l of ledgerRows) {
    if (!l.fsrs_due_at) continue;
    const cId = String(l.concept_id);
    const pId = String(l.stable_point_id);
    const concept = conceptMap.get(cId);
    if (!concept) continue;
    const qId =
      visibleQuestions.find((q) => q.concept_id === cId && q.role === "initial")
        ?.question_id ?? null;

    candidates.push({
      target_key: `${cId}::${pId}`,
      concept_id: cId,
      stable_point_id: pId,
      title: `${String(concept.title)} · ${pId}`,
      m_score: Number(l.m_score),
      importance_level: String(concept.importance_level) as ImportanceLevel,
      disputed_or_missing: Boolean(concept.disputed_or_missing),
      has_usable_question: Boolean(qId),
      due_at: Number(l.fsrs_due_at),
      source: "fsrs_daily",
      estimated_minutes: 5,
      question_id: qId,
    });
  }

  const practicedConceptIds = new Set(
    (
      db
        .prepare("SELECT DISTINCT concept_id FROM practice_attempts WHERE user_alias = ?")
        .all(userAlias) as Array<{ concept_id: string }>
    ).map((r) => r.concept_id),
  );

  for (const c of concepts) {
    const cId = String(c.concept_id);
    if (practicedConceptIds.has(cId)) continue;
    const initQ = visibleQuestions.find(
      (q) => q.concept_id === cId && q.role === "initial",
    );
    if (!initQ) continue;
    candidates.push({
      target_key: `${cId}::initial`,
      concept_id: cId,
      stable_point_id: "initial",
      title: `${String(c.title)}（首练闭卷）`,
      m_score: 0.5,
      importance_level: String(c.importance_level) as ImportanceLevel,
      disputed_or_missing: Boolean(c.disputed_or_missing),
      has_usable_question: true,
      due_at: clock.now,
      source: "initial_core",
      estimated_minutes: 8,
      question_id: initQ.question_id,
    });
  }

  const lastAttempt = db
    .prepare(
      "SELECT submitted_at, question_id FROM practice_attempts WHERE user_alias = ? ORDER BY submitted_at DESC LIMIT 1",
    )
    .get(userAlias) as { submitted_at: number; question_id: string } | undefined;

  const examDateMs = parseExamDateMs(settings.exam_date);
  const queue = buildDailyQueue({
    now: clock.now,
    candidates,
    dailyBudgetMinutes: settings.daily_budget_minutes,
    maxItems: settings.deload_max_items ?? 3,
    lastActiveAt: lastAttempt?.submitted_at ?? null,
    pauseNewQuestions: settings.pause_new_questions,
    examDateMs,
    easyDays: settings.easy_days ?? [],
    deloadMode: settings.deload_max_items === 2 ? "top_two" : "none",
  });

  // Factual chapter mastery progress (zero anxiety, no streaks)
  const totalConcepts = concepts.length;
  const practicedConcepts = concepts.filter((c) =>
    practicedConceptIds.has(String(c.concept_id)),
  ).length;
  const recoveredPoints = ledgerRows.filter((l) => Number(l.recovered_count) > 0).length;
  const totalEffectivePoints = ledgerRows.filter((l) => Number(l.effective_n) > 0).length;

  const packBreakdown = enabledPacks.map((p) => {
    const pConcepts = concepts.filter((c) => String(c.pack_id) === p.pack_id);
    const pConceptIdSet = new Set(pConcepts.map((c) => String(c.concept_id)));
    const pPracticed = pConcepts.filter((c) => practicedConceptIds.has(String(c.concept_id))).length;
    const pRecovered = ledgerRows.filter(
      (l) => pConceptIdSet.has(String(l.concept_id)) && Number(l.recovered_count) > 0,
    ).length;
    return {
      pack_id: p.pack_id,
      title: p.title,
      totalConcepts: pConcepts.length,
      practicedConcepts: pPracticed,
      recoveredPoints: pRecovered,
    };
  });

  return {
    now: clock.now,
    clockOffsetHours: clock.clockOffsetHours,
    isSimulatedClock: clock.isSimulated,
    settings,
    stage: getStageConfig(settings.study_stage),
    allStages: STUDY_STAGES,
    activeScope,
    scopes,
    enabledPackCount: enabledPacks.length,
    onlyDemoPack:
      enabledPacks.length > 0 &&
      enabledPacks.every((p) => p.demo_placeholder === 1),
    lastAttempt: lastAttempt ?? null,
    chapterProgress: {
      totalConcepts,
      practicedConcepts,
      totalEffectivePoints,
      recoveredPoints,
    },
    packBreakdown,
    conceptPackMap,
    backupHealth: (() => {
      const attemptCnt = Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM practice_attempts WHERE user_alias = ?")
            .get(userAlias) as { c: number }
        )?.c ?? 0,
      );
      const noteCnt = Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM user_notes WHERE user_alias = ?")
            .get(userAlias) as { c: number }
        )?.c ?? 0,
      );
      const realRecordCount = attemptCnt + noteCnt;
      const lastBackupAt = settings.last_backup_at ?? null;
      const needsReminder =
        realRecordCount >= 3 &&
        (!lastBackupAt || clock.now - lastBackupAt > 7 * 86_400_000);
      return { lastBackupAt, realRecordCount, needsReminder };
    })(),
    hasUndoSnapshot: Boolean(settings.deload_undo_snapshot),
    queue,
  };
}

type DeloadAction = "pause_new" | "resume_new" | "top_two" | "reschedule" | "undo_reschedule";

export function executeDeloadAction(
  db: Database.Database,
  action: DeloadAction,
  userAlias = DEFAULT_USER_ALIAS,
) {
  return db.transaction(() => applyDeloadAction(db, action, userAlias)).immediate();
}

function applyDeloadAction(
  db: Database.Database,
  action: DeloadAction,
  userAlias: string,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const previousSnapshot = settings.deload_undo_snapshot;

  if (action === "pause_new") {
    const updated = updateAppSettings(db, { pause_new_questions: true });
    return { ok: true, action, message: "已暂停首练新题，仅保留到期复测与复习。", settings: updated };
  }

  if (action === "resume_new") {
    const updated = updateAppSettings(db, {
      pause_new_questions: false,
      deload_max_items: null,
    });
    return { ok: true, action, message: "已恢复常规排程与新题首练。", settings: updated };
  }

  if (action === "top_two") {
    const snapshot: DeloadUndoSnapshot = previousSnapshot ?? {
      created_at: clock.now,
      prev_pause_new_questions: settings.pause_new_questions,
      prev_deload_max_items: settings.deload_max_items,
      schedule_due_dates: [],
    };
    const updated = updateAppSettings(db, {
      deload_max_items: 2,
      deload_undo_snapshot: snapshot,
    });
    return { ok: true, action, message: "今日队列已裁剪为最多 2 项重点任务（支持一键撤销）。", settings: updated };
  }

  if (action === "reschedule") {
    if (previousSnapshot?.rescheduled || previousSnapshot?.schedule_due_dates?.length) {
      return {
        ok: true,
        action,
        rescheduledCount: 0,
        message: "当前重排已生效，仍可撤销。",
        settings,
      };
    }
    const activeSchedules = db
      .prepare(
        `SELECT s.schedule_id, s.due_at, s.sources_json
         FROM retest_schedules s
         JOIN concepts c ON c.concept_id = s.concept_id
         JOIN content_packs p ON p.pack_id = c.pack_id
         WHERE s.user_alias = ? AND s.status IN ('scheduled', 'dispatched')
           AND p.enabled = 1 AND s.due_at <= ?`,
      )
      .all(userAlias, clock.now) as Array<{
      schedule_id: string;
      due_at: number;
      sources_json: string;
    }>;

    const lbInputs = activeSchedules.map((s) => {
      const sources: string[] = JSON.parse(s.sources_json || "[]");
      return {
        schedule_id: s.schedule_id,
        due_at: Number(s.due_at),
        estimated_minutes: 6,
        is_sealed_evidence: sources.includes("evidence_retest"),
      };
    });

    const adjustments = planNonSealedLoadBalance(
      lbInputs,
      clock.now,
      settings.easy_days ?? [],
      settings.daily_budget_minutes,
    );

    const snapshot: DeloadUndoSnapshot = {
      created_at: previousSnapshot?.created_at ?? clock.now,
      rescheduled: true,
      prev_pause_new_questions: previousSnapshot?.prev_pause_new_questions ?? settings.pause_new_questions,
      prev_deload_max_items: previousSnapshot ? previousSnapshot.prev_deload_max_items : settings.deload_max_items,
      schedule_due_dates: adjustments,
    };

    const upd = db.prepare(
      "UPDATE retest_schedules SET due_at = ?, updated_at = ? WHERE schedule_id = ?",
    );
    for (const a of adjustments) {
      upd.run(a.new_due_at, clock.now, a.schedule_id);
    }

    const updated = updateAppSettings(db, {
      pause_new_questions: true,
      deload_max_items: 2,
      deload_undo_snapshot: snapshot,
    });

    return {
      ok: true,
      action,
      rescheduledCount: adjustments.length,
      message:
        adjustments.length > 0
          ? `已将 ${adjustments.length} 项非密封任务顺延至后续学习日，并保护窗口内换题复测（可随时撤销）。`
          : "已暂停新题并将今日上限减至 2 项（窗口内换题复测保持不变，可随时撤销）。",
      settings: updated,
    };
  }

  // undo_reschedule
  const snap = previousSnapshot;
  if (!snap) {
    return { ok: false, action, message: "当前没有可撤销的重排记录。", settings };
  }

  const restoreDueDate = db.prepare(
    `UPDATE retest_schedules SET due_at = ?, updated_at = ?
     WHERE schedule_id = ? AND user_alias = ? AND status IN ('scheduled', 'dispatched')
       AND (? IS NULL OR due_at = ?)
       AND NOT EXISTS (
         SELECT 1 FROM json_each(sources_json) WHERE value = 'evidence_retest'
       )`,
  );
  let restoredCount = 0;
  for (const item of snap.schedule_due_dates ?? []) {
    const newDueAt = item.new_due_at ?? null;
    restoredCount += restoreDueDate.run(
      item.old_due_at, clock.now, item.schedule_id, userAlias, newDueAt, newDueAt,
    ).changes;
  }

  const updated = updateAppSettings(db, {
    pause_new_questions: snap.prev_pause_new_questions,
    deload_max_items: snap.prev_deload_max_items,
    deload_undo_snapshot: null,
  });

  return {
    ok: true,
    action,
    restoredCount,
    message: "已撤销重排，恢复原有任务安排。",
    settings: updated,
  };
}
