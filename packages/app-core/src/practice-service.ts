import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  deleteAttemptDraft,
  getAttemptDraft,
  isQuestionVisibleToUser,
  listPointReminders,
  listVisibleQuestions,
  recordPracticeAttempt,
  saveAttemptDraft,
  upsertPointReminder,
  type AttemptRole,
  type AttemptStatus,
  type ErrorTag,
  type InputMode,
} from "@kaoyan-open/kernel-schema";
import {
  summarizePointJudgments,
  type PointVerdict,
} from "@kaoyan-open/scheduler-engine";
import {
  DEFAULT_USER_ALIAS,
  comparePackChapterOrder,
  getAppSettings,
  getEffectiveNow,
  scheduleNextForMissedPoint,
  syncMasteryLedger,
  updateAppSettings,
} from "./runtime";

export function getPracticeSnapshot(
  db: Database.Database,
  options: { questionId?: string | null; scheduleId?: string | null; userAlias?: string } = {},
) {
  const userAlias = options.userAlias ?? DEFAULT_USER_ALIAS;
  const clock = getEffectiveNow(db);

  const visible = listVisibleQuestions(db, {
    userAlias,
    now: clock.now,
    includeMicroChecks: false,
  });

  let selected = visible.find((q) => q.question_id === options.questionId) ?? visible[0] ?? null;
  let activeSchedule: Record<string, unknown> | null = null;

  if (options.scheduleId) {
    const sched = db
      .prepare("SELECT * FROM retest_schedules WHERE schedule_id = ? AND user_alias = ?")
      .get(options.scheduleId, userAlias) as Record<string, unknown> | undefined;
    if (sched) {
      const unlocked = clock.now >= Number(sched.window_start_at);
      activeSchedule = {
        ...sched,
        unlocked,
        sealed_question_id: unlocked ? sched.sealed_question_id : null,
        exposure_log_json: unlocked ? sched.exposure_log_json : "[]",
      };
      if (sched.sealed_question_id && unlocked) {
        const sealed = visible.find(
          (q) => q.question_id === String(sched.sealed_question_id),
        );
        if (sealed) selected = sealed;
      }
    }
  }

  const rubrics = selected
    ? (
        db
          .prepare(
            "SELECT * FROM rubric_points WHERE question_id = ? ORDER BY order_index ASC",
          )
          .all(selected.question_id) as Array<Record<string, unknown>>
      ).map((r) => ({
        id: String(r.id),
        question_id: String(r.question_id),
        stable_point_id: String(r.stable_point_id),
        rubric_version: String(r.rubric_version),
        title: String(r.title),
        rule_text: String(r.rule_text),
        weight: r.weight === null ? null : Number(r.weight),
        required: Boolean(r.required),
        accept_examples: JSON.parse(String(r.accept_examples_json || "[]")),
        reject_examples: JSON.parse(String(r.reject_examples_json || "[]")),
        evidence_locator: String(r.evidence_locator),
        remediation_text: String(r.remediation_text),
        order_index: Number(r.order_index),
      }))
    : [];

  // Spoiler-free exam framing metadata pinned at top of paper (NEVER leaks answer or boundary text!)
  let scopeBoundary: string | null = null;
  if (selected) {
    const conceptRow = db
      .prepare("SELECT chapter, importance_level FROM concepts WHERE concept_id = ?")
      .get(selected.concept_id) as { chapter: string; importance_level: string } | undefined;
    if (conceptRow) {
      const allWeighted =
        rubrics.length > 0 && rubrics.every((r) => typeof r.weight === "number" && r.weight > 0);
      const totalWeight = allWeighted
        ? rubrics.reduce((sum, r) => sum + Number(r.weight ?? 0), 0)
        : 0;
      const weightHint = allWeighted ? `（参考分值 ${totalWeight} 分）` : "（逐点计数）";
      scopeBoundary = `所属「${conceptRow.chapter}」· 共 ${rubrics.length} 个采分点${weightHint} · 请闭卷按条写出核心观点、成立条件与适用边界，交卷后逐点核对。`;
    }
  }

  const draft = selected
    ? getAttemptDraft(
        db,
        userAlias,
        selected.question_id,
        activeSchedule ? String(activeSchedule.schedule_id) : null,
      )
    : null;

  const allReminders = listPointReminders(db, userAlias);
  const pointReminders: Record<string, string> = {};
  for (const rem of allReminders) {
    pointReminders[rem.stable_point_id] = rem.content;
  }

  // Track which subjective questions the student has already practiced
  const practicedQuestionIds = (
    db
      .prepare("SELECT DISTINCT question_id FROM practice_attempts WHERE user_alias = ?")
      .all(userAlias) as Array<{ question_id: string }>
  ).map((r) => r.question_id);

  // Load ONLY visible objective multiple-choice questions sorted in natural textbook chapter order
  const rawObjRows = db
    .prepare(
      `SELECT q.question_id, q.pack_id, p.title AS pack_title, p.demo_placeholder, q.concept_id, q.stem, q.options_json,
              q.correct_option, q.reference_answer, c.chapter, c.title AS concept_title
       FROM question_items q
       JOIN concepts c ON c.concept_id = q.concept_id
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1 AND q.status = 'active' AND q.question_type = 'objective'
         AND (
           q.role != 'sealed_variant'
           OR EXISTS (
             SELECT 1 FROM retest_schedules rs
             WHERE rs.user_alias = ?
               AND rs.sealed_question_id = q.question_id
               AND rs.status IN ('scheduled', 'dispatched', 'completed')
               AND rs.window_start_at <= ?
           )
         )`,
    )
    .all(userAlias, clock.now) as Array<Record<string, unknown>>;

  const objWrongRows = db
    .prepare(
      `SELECT payload_json FROM stage_events
       WHERE user_alias = ? AND event_source = 'objective_distractor'`,
    )
    .all(userAlias) as Array<{ payload_json: string }>;
  const wrongCountByQ = new Map<string, number>();
  for (const wr of objWrongRows) {
    try {
      const p = JSON.parse(wr.payload_json) as { question_id?: string };
      if (p.question_id) {
        wrongCountByQ.set(p.question_id, (wrongCountByQ.get(p.question_id) ?? 0) + 1);
      }
    } catch {
      // ignore
    }
  }

  const conceptMetaRows = db
    .prepare(
      `SELECT c.concept_id, c.chapter, c.title, c.pack_id, p.title AS pack_title, p.demo_placeholder
       FROM concepts c
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE p.enabled = 1`,
    )
    .all() as Array<{
    concept_id: string;
    chapter: string;
    title: string;
    pack_id: string;
    pack_title: string;
    demo_placeholder: number;
  }>;
  const conceptMetaMap = new Map(
    conceptMetaRows.map((c) => [
      c.concept_id,
      {
        chapter: c.chapter,
        title: c.title,
        pack_id: c.pack_id,
        pack_title: c.pack_title,
        demo_placeholder: Boolean(c.demo_placeholder),
      },
    ]),
  );

  const enabledPackRows = db
    .prepare(
      "SELECT pack_id, title, demo_placeholder FROM content_packs WHERE enabled = 1 ORDER BY demo_placeholder ASC, pack_id ASC",
    )
    .all() as Array<{ pack_id: string; title: string; demo_placeholder: number }>;
  const packTitleMap = new Map(enabledPackRows.map((p) => [p.pack_id, p.title]));

  const latestDraftRow = db
    .prepare(
      `SELECT d.question_id, d.answer_text, d.updated_at, q.stem
       FROM attempt_drafts d
       JOIN question_items q ON q.question_id = d.question_id
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE d.user_alias = ? AND p.enabled = 1 AND LENGTH(TRIM(d.answer_text)) > 0
         AND (
           q.role != 'sealed_variant'
           OR EXISTS (
             SELECT 1 FROM retest_schedules rs
             WHERE rs.user_alias = ?
               AND rs.sealed_question_id = q.question_id
               AND rs.window_start_at <= ?
               AND rs.status IN ('scheduled', 'dispatched', 'completed')
           )
         )
       ORDER BY d.updated_at DESC
       LIMIT 1`,
    )
    .get(userAlias, userAlias, clock.now) as
    | { question_id: string; answer_text: string; updated_at: number; stem: string }
    | undefined;

  const objectiveQuestions = rawObjRows
    .map((r) => ({
      question_id: String(r.question_id),
      pack_id: String(r.pack_id),
      pack_title: String(r.pack_title ?? packTitleMap.get(String(r.pack_id)) ?? r.pack_id),
      demo_placeholder: Boolean(r.demo_placeholder),
      concept_id: String(r.concept_id),
      chapter: String(r.chapter),
      concept_title: String(r.concept_title),
      stem: String(r.stem),
      options: JSON.parse(String(r.options_json || "[]")) as string[],
      correct_option: String(r.correct_option || ""),
      reference_answer: String(r.reference_answer || ""),
      wrong_count: wrongCountByQ.get(String(r.question_id)) ?? 0,
      is_user_generated: String(r.pack_id) === "user-notes-custom",
    }))
    .sort((a, b) =>
      comparePackChapterOrder(
        { pack_id: a.pack_id, chapter: a.chapter, id: a.question_id, demo_placeholder: a.demo_placeholder },
        { pack_id: b.pack_id, chapter: b.chapter, id: b.question_id, demo_placeholder: b.demo_placeholder },
      ),
    )
    .map(({ demo_placeholder: _dp, ...rest }) => rest);

  const formattedQuestions = visible
    .map((q) => {
      const meta = conceptMetaMap.get(q.concept_id);
      return {
        question_id: q.question_id,
        pack_id: q.pack_id,
        pack_title: meta?.pack_title ?? packTitleMap.get(q.pack_id) ?? q.pack_id,
        demo_placeholder: meta?.demo_placeholder ?? false,
        concept_id: q.concept_id,
        chapter: meta?.chapter ?? "综合章节",
        concept_title: meta?.title ?? "",
        is_user_generated: q.pack_id === "user-notes-custom",
        family_id: q.family_id,
        role: q.role,
        question_version: q.question_version,
        rubric_version: q.rubric_version,
        stem: q.stem,
        outline_hints: q.outline_hints,
      };
    })
    .sort((a, b) =>
      comparePackChapterOrder(
        { pack_id: a.pack_id, chapter: a.chapter, id: a.question_id, demo_placeholder: a.demo_placeholder },
        { pack_id: b.pack_id, chapter: b.chapter, id: b.question_id, demo_placeholder: b.demo_placeholder },
      ),
    )
    .map(({ demo_placeholder: _dp, ...rest }) => rest);

  const packs = enabledPackRows.map((p) => ({
    pack_id: p.pack_id,
    title: p.title,
    is_user_generated: p.pack_id === "user-notes-custom",
    subjective_count: formattedQuestions.filter((q) => q.pack_id === p.pack_id).length,
    objective_count: objectiveQuestions.filter((q) => q.pack_id === p.pack_id).length,
  }));

  return {
    now: clock.now,
    packs,
    questions: formattedQuestions,
    practicedQuestionIds,
    latestDraft: latestDraftRow
      ? {
          question_id: latestDraftRow.question_id,
          updated_at: Number(latestDraftRow.updated_at),
          preview: latestDraftRow.stem.slice(0, 48),
          char_count: latestDraftRow.answer_text.trim().length,
        }
      : null,
    objectiveQuestions,
    selected,
    rubrics,
    activeSchedule,
    scopeBoundary,
    draft,
    pointReminders,
  };
}

/**
 * Submit an objective multiple-choice answer.
 * Strictly records into stage_events + study_sessions_log and NEVER pollutes subjective formal mastery M!
 */
export function submitObjectiveAnswer(
  db: Database.Database,
  input: { question_id: string; picked_option: string },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const q = db
    .prepare(
      `SELECT q.question_id, q.concept_id, q.correct_option, q.reference_answer, p.pack_version, p.subject_group
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE q.question_id = ? AND q.question_type = 'objective'`,
    )
    .get(input.question_id) as
    | {
        question_id: string;
        concept_id: string;
        correct_option: string;
        reference_answer: string;
        pack_version: string;
        subject_group: string;
      }
    | undefined;
  if (!q) return null;
  if (!isQuestionVisibleToUser(db, input.question_id, userAlias, clock.now)) {
    throw new Error("该密封复测题尚未到达开放窗口，禁止提前查看或提交");
  }

  const picked = input.picked_option.trim().toUpperCase().slice(0, 1);
  const correct = picked === q.correct_option.trim().toUpperCase().slice(0, 1);
  const eventSource = correct ? "objective_correct" : "objective_distractor";

  db.prepare(
    `INSERT INTO stage_events (
      event_id, user_alias, exam_scope_id, subject_group, concept_id,
      event_source, payload_json, pack_version, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    `evt-${randomUUID()}`,
    userAlias,
    settings.active_exam_scope_id,
    q.subject_group,
    q.concept_id,
    eventSource,
    JSON.stringify({ question_id: q.question_id, picked, correct }),
    q.pack_version,
    clock.now,
  );

  return {
    ok: true,
    question_id: q.question_id,
    picked_option: picked,
    correct_option: q.correct_option,
    correct,
    explanation: q.reference_answer,
  };
}

export function getDraftForQuestion(
  db: Database.Database,
  questionId: string,
  scheduleId: string | null = null,
  userAlias = DEFAULT_USER_ALIAS,
) {
  return getAttemptDraft(db, userAlias, questionId, scheduleId);
}

export function saveDraftForQuestion(
  db: Database.Database,
  input: {
    question_id: string;
    schedule_id?: string | null;
    input_mode: "full_text" | "outline";
    answer_text: string;
    hint_used: boolean;
    seen_before: boolean;
    highlights?: string[];
    strikethroughs?: string[];
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  if (!isQuestionVisibleToUser(db, input.question_id, userAlias, clock.now)) {
    throw new Error("该密封变式尚未解锁，无法保存草稿");
  }
  return saveAttemptDraft(db, {
    user_alias: userAlias,
    question_id: input.question_id,
    schedule_id: input.schedule_id ?? null,
    input_mode: input.input_mode,
    answer_text: input.answer_text,
    hint_used: input.hint_used,
    seen_before: input.seen_before,
    highlights: input.highlights ?? [],
    strikethroughs: input.strikethroughs ?? [],
    updated_at: clock.now,
  });
}

export function clearDraftForQuestion(
  db: Database.Database,
  questionId: string,
  scheduleId: string | null = null,
  userAlias = DEFAULT_USER_ALIAS,
) {
  deleteAttemptDraft(db, userAlias, questionId, scheduleId);
  return { ok: true };
}

export function submitPracticeAttempt(
  db: Database.Database,
  body: {
    question_id: string;
    attempt_role?: AttemptRole;
    input_mode?: InputMode;
    answer_text: string;
    submission_id: string;
    started_at?: number;
    first_answer_viewed_at?: number | null;
    hint_used?: boolean;
    seen_before?: boolean;
    status?: AttemptStatus;
    schedule_id?: string | null;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const startedAt = body.started_at ?? clock.now - 120_000;

  const result = recordPracticeAttempt(db, {
    user_alias: userAlias,
    exam_scope_id: settings.active_exam_scope_id,
    question_id: body.question_id,
    attempt_role: body.attempt_role ?? "initial",
    input_mode: body.input_mode ?? "full_text",
    answer_text: body.answer_text ?? "",
    submission_id: body.submission_id,
    started_at: startedAt,
    submitted_at: clock.now,
    first_answer_viewed_at: body.first_answer_viewed_at ?? null,
    hint_used: Boolean(body.hint_used),
    seen_before: Boolean(body.seen_before),
    status: body.status ?? "submitted",
    schedule_id: body.schedule_id ?? null,
  });

  if (!result.idempotent && (body.status ?? "submitted") === "submitted") {
    deleteAttemptDraft(db, userAlias, body.question_id, body.schedule_id ?? null);
    const minutes = Math.max(
      1,
      Math.min(60, Math.round((clock.now - startedAt) / 60_000)),
    );
    db.prepare(
      `INSERT INTO study_sessions_log (
        session_id, user_alias, started_at, ended_at,
        effective_study_minutes, organizing_minutes, context_switches, study_stage
      ) VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      `sess-${randomUUID()}`,
      userAlias,
      startedAt,
      clock.now,
      minutes,
      0,
      0,
      settings.study_stage,
    );
    updateAppSettings(db, {
      last_visited_path: "/practice",
      last_question_id: body.question_id,
    });
  }

  return { ok: true, ...result };
}

export function submitPracticeJudgment(
  db: Database.Database,
  body: {
    attempt_id: string;
    judge_source: "self_eval" | "verified_rubric" | "ocr_fix" | "regrade_override";
    revision_type?: "initial" | "ocr_fix" | "regrade" | "dispute_resolved" | "errata";
    force_counts_only?: boolean;
    points: Array<{
      stable_point_id: string;
      verdict: PointVerdict;
      answer_excerpt?: string;
      reason_note?: string;
      error_tag?: ErrorTag | null;
      personal_reminder?: string;
    }>;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  const attempt = db
    .prepare("SELECT * FROM practice_attempts WHERE attempt_id = ?")
    .get(body.attempt_id) as Record<string, unknown> | undefined;

  if (!attempt) {
    return null;
  }

  const rubricRows = db
    .prepare(
      "SELECT * FROM rubric_points WHERE question_id = ? ORDER BY order_index ASC",
    )
    .all(String(attempt.question_id)) as Array<Record<string, unknown>>;

  const rubricByPoint = new Map<string, Record<string, unknown>>();
  for (const r of rubricRows) rubricByPoint.set(String(r.stable_point_id), r);

  const judgeSource = body.judge_source || "self_eval";
  const revisionType = body.revision_type || "initial";
  const scheduledList: Array<Record<string, unknown>> = [];

  const tx = db.transaction(() => {
    const insertJudge = db.prepare(
      `INSERT INTO point_judgments (
        judgment_id, attempt_id, stable_point_id, rubric_version,
        answer_excerpt, evidence_locator, verdict, judge_source,
        revision_type, supersedes_judgment_id, reason_note, created_at, error_tag
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );

    for (const p of body.points) {
      const rubric = rubricByPoint.get(p.stable_point_id);
      if (!rubric) continue;

      const prev = db
        .prepare(
          `SELECT judgment_id FROM point_judgments
           WHERE attempt_id = ? AND stable_point_id = ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(body.attempt_id, p.stable_point_id) as { judgment_id: string } | undefined;

      insertJudge.run(
        `jdg-${randomUUID()}`,
        body.attempt_id,
        p.stable_point_id,
        String(rubric.rubric_version),
        p.answer_excerpt ?? "",
        String(rubric.evidence_locator),
        p.verdict,
        judgeSource,
        revisionType,
        prev?.judgment_id ?? null,
        p.reason_note ?? "",
        clock.now,
        p.error_tag ?? null,
      );

      if (p.personal_reminder !== undefined) {
        upsertPointReminder(db, {
          user_alias: userAlias,
          stable_point_id: p.stable_point_id,
          concept_id: String(attempt.concept_id),
          content: p.personal_reminder,
          now: clock.now,
        });
      }

      if (
        p.verdict === "missed" &&
        (judgeSource === "self_eval" || judgeSource === "verified_rubric")
      ) {
        const effectiveMode =
          judgeSource === "verified_rubric" &&
          Boolean(attempt.is_effective_independent)
            ? "verified_rubric"
            : "self_eval";

        const sched = scheduleNextForMissedPoint(db, {
          userAlias,
          examScopeId: String(attempt.exam_scope_id),
          conceptId: String(attempt.concept_id),
          familyId: String(attempt.family_id),
          stablePointId: p.stable_point_id,
          sourceAttemptId: body.attempt_id,
          originalSubmittedAt: Number(attempt.submitted_at),
          judgeSource: effectiveMode,
          now: clock.now,
        });
        scheduledList.push({
          stable_point_id: p.stable_point_id,
          title: String(rubric.title),
          ...sched,
        });
      }
    }
  });
  tx();

  const ledgerStates = syncMasteryLedger(db, userAlias, clock.now);

  const summary = summarizePointJudgments(
    body.points.map((p) => {
      const r = rubricByPoint.get(p.stable_point_id);
      return {
        stable_point_id: p.stable_point_id,
        weight: r && r.weight !== null ? Number(r.weight) : null,
        verdict: p.verdict,
      };
    }),
    { forceCountsOnly: Boolean(body.force_counts_only) },
  );

  const remediations = body.points
    .filter((p) => p.verdict === "missed" || p.verdict === "pending")
    .map((p) => {
      const r = rubricByPoint.get(p.stable_point_id);
      return {
        stable_point_id: p.stable_point_id,
        title: String(r?.title ?? p.stable_point_id),
        verdict: p.verdict,
        evidence_locator: String(r?.evidence_locator ?? ""),
        remediation_text: String(r?.remediation_text ?? ""),
      };
    });

  return {
    ok: true,
    judge_source: judgeSource,
    attempt_is_effective_independent: Boolean(attempt.is_effective_independent),
    summary,
    remediations,
    scheduled: scheduledList,
    ledgerCount: ledgerStates.length,
  };
}
