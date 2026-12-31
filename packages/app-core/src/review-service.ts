import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  auditAiAnalysisOutput,
  evaluateAiAnalysisReadiness,
} from "@kaoyan-open/byok-client";
import {
  isQuestionVisibleToUser,
  localStudyDayFromMs,
  type ErrorTag,
} from "@kaoyan-open/kernel-schema";
import {
  DAY_MS,
  buildPreExamChecklist,
  buildWeeklyReport,
  evaluateWindowState,
  explainMasteryTrail,
  recomputeMasteryFromEvents,
  resolveLatestJudgments,
  type ImportanceLevel,
} from "@kaoyan-open/scheduler-engine";
import {
  DEFAULT_USER_ALIAS,
  comparePackChapterOrder,
  getAppSettings,
  getEffectiveNow,
  loadEvidenceRecords,
  parseExamDateMs,
  scheduleNextForMissedPoint,
  syncMasteryLedger,
} from "./runtime";

/**
 * STRICTLY READ-ONLY review snapshot.
 * NEVER deletes or mutates mastery_ledger on GET!
 * Computes pendingCount strictly from the latest revision-chain judgments.
 */
export function getReviewSnapshot(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const clock = getEffectiveNow(db);

  const schedules = (
    db
      .prepare(
        `SELECT s.*, p.enabled AS pack_enabled
         FROM retest_schedules s
         LEFT JOIN concepts c ON c.concept_id = s.concept_id
         LEFT JOIN content_packs p ON p.pack_id = c.pack_id
         WHERE s.user_alias = ? ORDER BY s.due_at ASC`,
      )
      .all(userAlias) as Array<Record<string, unknown>>
  ).map((s) => {
    const sources: string[] = JSON.parse(String(s.sources_json || "[]"));
    const windowState = evaluateWindowState(
      clock.now,
      Number(s.window_start_at),
      Number(s.window_end_at),
      String(s.status),
    );
    const unlocked = windowState === "open" || windowState === "completed";
    return {
      schedule_id: String(s.schedule_id),
      concept_id: String(s.concept_id),
      stable_point_id: String(s.stable_point_id),
      pack_enabled: s.pack_enabled === 1,
      sources,
      status: String(s.status),
      window_state: windowState,
      window_start_at: Number(s.window_start_at),
      window_end_at: Number(s.window_end_at),
      due_at: Number(s.due_at),
      sealed_question_id: unlocked ? (s.sealed_question_id ? String(s.sealed_question_id) : null) : null,
      unlocked,
    };
  });

  const allEvidenceSchedules = schedules.filter((s) =>
    s.sources.includes("evidence_retest"),
  );
  const evidenceSchedules = allEvidenceSchedules.filter((s) => s.pack_enabled);
  const selfReviewSchedules = schedules.filter(
    (s) => s.pack_enabled && !s.sources.includes("evidence_retest"),
  );

  // Read persisted mastery_ledger directly (pure read-only!)
  let ledgerRows = db
    .prepare(
      `SELECT l.*, c.title AS concept_title, c.importance_level, c.pack_id, p.title AS pack_title
       FROM mastery_ledger l
       LEFT JOIN concepts c ON c.concept_id = l.concept_id
       LEFT JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE l.user_alias = ?
       ORDER BY l.m_score DESC, l.updated_at DESC`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  // Load evidence records once for accurate revision-chain pendingCount & in-memory fallback
  const { attempts, judgments } = loadEvidenceRecords(db, userAlias);
  const latestJudgments = resolveLatestJudgments(judgments);

  // If mastery_ledger has not been materialized yet but judgments exist, compute in-memory without writing DB
  if (ledgerRows.length === 0 && judgments.length > 0) {
    const conceptsMap = new Map<
      string,
      { title: string; importance_level: string; pack_id: string; pack_title: string }
    >();
    for (const c of db
      .prepare(
        `SELECT c.concept_id, c.title, c.importance_level, c.pack_id, p.title AS pack_title
         FROM concepts c LEFT JOIN content_packs p ON p.pack_id = c.pack_id`,
      )
      .all() as Array<{
      concept_id: string;
      title: string;
      importance_level: string;
      pack_id: string;
      pack_title: string;
    }>) {
      conceptsMap.set(c.concept_id, c);
    }
    const states = recomputeMasteryFromEvents(attempts, judgments);
    ledgerRows = states
      .sort((a, b) => b.m_score - a.m_score)
      .map((s) => ({
        ...s,
        weak_signal_count: 0,
        updated_at: clock.now,
        concept_title: conceptsMap.get(s.concept_id)?.title ?? s.concept_id,
        importance_level: conceptsMap.get(s.concept_id)?.importance_level ?? "standard",
        pack_id: conceptsMap.get(s.concept_id)?.pack_id ?? "",
        pack_title: conceptsMap.get(s.concept_id)?.pack_title ?? "",
      }));
  }

  // Accurate pendingCount & pendingItems following revision chains!
  const pendingLatest = [...latestJudgments.values()].filter(
    (j) => j.verdict === "pending",
  );
  const pendingCount = pendingLatest.length;

  const attemptMetaMap = new Map<
    string,
    { compatible_question_id: string | null; concept_id: string; submitted_at: number; answer_text: string }
  >();
  const questionMetaMap = new Map<string, { stem: string; reference_answer: string }>();
  const rubricMetaMap = new Map<
    string,
    {
      rule_text: string;
      accept_examples: string[];
      reject_examples: string[];
      evidence_locator: string;
    }
  >();

  if (pendingLatest.length > 0) {
    const aRows = db
      .prepare(
        `SELECT a.attempt_id, q.question_id AS compatible_question_id, a.concept_id,
                a.submitted_at, a.answer_text
         FROM practice_attempts a
         LEFT JOIN content_packs p ON p.pack_id = a.pack_id AND p.pack_version = a.pack_version
         LEFT JOIN question_items q ON q.question_id = a.question_id AND q.pack_id = p.pack_id
                                   AND q.question_version = a.question_version
         WHERE a.user_alias = ?`,
      )
      .all(userAlias) as Array<{
      attempt_id: string;
      compatible_question_id: string | null;
      concept_id: string;
      submitted_at: number;
      answer_text: string;
    }>;
    for (const r of aRows) attemptMetaMap.set(r.attempt_id, r);

    const qIds = [
      ...new Set(
        pendingLatest
          .map((j) => attemptMetaMap.get(j.attempt_id)?.compatible_question_id)
          .filter((x): x is string => Boolean(x)),
      ),
    ];
    if (qIds.length > 0) {
      const qRows = db
        .prepare(
          `SELECT question_id, stem, reference_answer FROM question_items
           WHERE question_id IN (${qIds.map(() => "?").join(",")})`,
        )
        .all(...qIds) as Array<{ question_id: string; stem: string; reference_answer: string }>;
      for (const qr of qRows) questionMetaMap.set(qr.question_id, qr);

      const rRows = db
        .prepare(
          `SELECT question_id, stable_point_id, rule_text, accept_examples_json, reject_examples_json, evidence_locator
           FROM rubric_points
           WHERE question_id IN (${qIds.map(() => "?").join(",")})`,
        )
        .all(...qIds) as Array<{
        question_id: string;
        stable_point_id: string;
        rule_text: string;
        accept_examples_json: string;
        reject_examples_json: string;
        evidence_locator: string;
      }>;
      for (const rr of rRows) {
        rubricMetaMap.set(`${rr.question_id}::${rr.stable_point_id}`, {
          rule_text: rr.rule_text,
          accept_examples: JSON.parse(rr.accept_examples_json || "[]"),
          reject_examples: JSON.parse(rr.reject_examples_json || "[]"),
          evidence_locator: rr.evidence_locator,
        });
      }
    }
  }

  const pendingItems = pendingLatest.map((j) => {
    const am = attemptMetaMap.get(j.attempt_id);
    const qid = am?.compatible_question_id ?? "";
    const visibleToUser = qid ? isQuestionVisibleToUser(db, qid, userAlias, clock.now) : false;
    const qm = qid && visibleToUser ? questionMetaMap.get(qid) : undefined;
    const rm = qid && visibleToUser ? rubricMetaMap.get(`${qid}::${j.stable_point_id}`) : undefined;
    return {
      judgment_id: j.judgment_id,
      attempt_id: j.attempt_id,
      stable_point_id: j.stable_point_id,
      question_id: visibleToUser ? qid : "",
      concept_id: am?.concept_id ?? "",
      submitted_at: am?.submitted_at ?? j.created_at,
      answer_text: am?.answer_text ?? "",
      answer_preview: (am?.answer_text ?? "").slice(0, 140),
      stem: qm?.stem ?? "",
      reference_answer: qm?.reference_answer ?? "",
      rule_text: rm?.rule_text ?? "",
      accept_examples: rm?.accept_examples ?? [],
      reject_examples: rm?.reject_examples ?? [],
      evidence_locator: rm?.evidence_locator ?? "",
    };
  });

  // Concept -> initial question map so pre-exam checklist items deep-link directly to practice
  const conceptQuestionMap: Record<string, string> = {};
  const initQRows = db
    .prepare(
      `SELECT q.concept_id, q.question_id
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1 AND q.status = 'active' AND q.role = 'initial'
       ORDER BY q.question_id ASC`,
    )
    .all() as Array<{ concept_id: string; question_id: string }>;
  for (const iq of initQRows) {
    if (!conceptQuestionMap[iq.concept_id]) {
      conceptQuestionMap[iq.concept_id] = iq.question_id;
    }
  }

  const checklist = buildPreExamChecklist(
    ledgerRows.map((l) => ({
      concept_id: String(l.concept_id),
      stable_point_id: String(l.stable_point_id),
      title: `${String(l.concept_title || l.concept_id)} · ${String(l.stable_point_id)}`,
      importance_level: String(l.importance_level || "standard") as ImportanceLevel,
      effective_n: Number(l.effective_n),
      effective_m: Number(l.effective_m),
      recovered_count: Number(l.recovered_count),
      evidence_locator: String(l.knowledge_version),
    })),
  );

  const sessionAgg = db
    .prepare(
      `SELECT COALESCE(SUM(effective_study_minutes), 0) AS study_min,
              COALESCE(SUM(organizing_minutes), 0) AS org_min
       FROM study_sessions_log
       WHERE user_alias = ?`,
    )
    .get(userAlias) as { study_min: number; org_min: number };

  const uniqueRecovered = ledgerRows.filter(
    (l) => Number(l.recovered_count) > 0,
  ).length;
  const selfEvalTotal = ledgerRows.reduce(
    (sum, l) => sum + Number(l.self_review_count || 0),
    0,
  );
  // A pack toggle changes the active queues, not the learner's past outcomes.
  const missedDispatchCount = allEvidenceSchedules.filter(
    (s) => s.status === "missed_dispatch",
  ).length;
  const absentCount = allEvidenceSchedules.filter(
    (s) => s.window_state === "absent_expired",
  ).length;

  const weeklyReport = buildWeeklyReport({
    uniqueRecoveredPoints: uniqueRecovered,
    effectiveStudyMinutes: Number(sessionAgg.study_min || 0),
    organizingMinutes: Number(sessionAgg.org_min || 0),
    selfEvalCompletedCount: selfEvalTotal,
    pendingCount,
    missedDispatchCount,
    absentCount,
  });

  // Module mastery distribution sorted pack-first then chapter order (never interleaving 第 1 节)
  const concepts = (
    db
      .prepare(
        `SELECT c.concept_id, c.pack_id, p.title AS pack_title, p.demo_placeholder,
                c.chapter, c.title, c.importance_level
         FROM concepts c
         JOIN content_packs p ON p.pack_id = c.pack_id
         WHERE p.enabled = 1`,
      )
      .all() as Array<{
      concept_id: string;
      pack_id: string;
      pack_title: string;
      demo_placeholder: number;
      chapter: string;
      title: string;
      importance_level: string;
    }>
  ).sort((a, b) =>
    comparePackChapterOrder(
      { pack_id: a.pack_id, chapter: a.chapter, id: a.concept_id, demo_placeholder: Boolean(a.demo_placeholder) },
      { pack_id: b.pack_id, chapter: b.chapter, id: b.concept_id, demo_placeholder: Boolean(b.demo_placeholder) },
    ),
  );

  const conceptPackLookup = new Map<string, { pack_id: string; pack_title: string }>();
  for (const c of concepts) {
    conceptPackLookup.set(c.concept_id, { pack_id: c.pack_id, pack_title: c.pack_title });
  }

  const moduleDistribution = concepts.map((c) => {
    const rows = ledgerRows.filter(
      (l) => String(l.concept_id) === c.concept_id && Number(l.effective_n) > 0,
    );
    const avgM =
      rows.length > 0
        ? Number(
            (
              rows.reduce((sum, r) => sum + Number(r.m_score), 0) / rows.length
            ).toFixed(3),
          )
        : null;
    const recovered = rows.reduce((sum, r) => sum + Number(r.recovered_count), 0);
    return {
      concept_id: c.concept_id,
      pack_id: c.pack_id,
      pack_title: c.pack_title,
      chapter: c.chapter,
      title: c.title,
      importance_level: c.importance_level,
      practicedPoints: rows.length,
      avgM,
      recoveredCount: recovered,
    };
  });

  const enabledPackRows = db
    .prepare(
      "SELECT pack_id, title FROM content_packs WHERE enabled = 1 ORDER BY demo_placeholder ASC, pack_id ASC",
    )
    .all() as Array<{ pack_id: string; title: string }>;

  const packs = enabledPackRows.map((p) => {
    const mods = moduleDistribution.filter((m) => m.pack_id === p.pack_id);
    return {
      pack_id: p.pack_id,
      title: p.title,
      totalConcepts: mods.length,
      practicedConcepts: mods.filter((m) => m.practicedPoints > 0).length,
      recoveredPoints: mods.reduce((sum, m) => sum + m.recoveredCount, 0),
    };
  });

  // 14-day gentle factual rhythm dot matrix (strictly NO punitive streaks!)
  const attemptDayMap = new Map<string, number>();
  for (const a of attempts) {
    attemptDayMap.set(a.local_study_day, (attemptDayMap.get(a.local_study_day) ?? 0) + 1);
  }
  const sessionRows = db
    .prepare(
      "SELECT started_at, effective_study_minutes FROM study_sessions_log WHERE user_alias = ?",
    )
    .all(userAlias) as Array<{ started_at: number; effective_study_minutes: number }>;
  const minDayMap = new Map<string, number>();
  for (const sr of sessionRows) {
    const day = localStudyDayFromMs(Number(sr.started_at));
    minDayMap.set(day, (minDayMap.get(day) ?? 0) + Number(sr.effective_study_minutes));
  }

  const rhythm14Days: Array<{ day: string; attempts: number; minutes: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const day = localStudyDayFromMs(clock.now - i * DAY_MS);
    rhythm14Days.push({
      day,
      attempts: attemptDayMap.get(day) ?? 0,
      minutes: Math.round(minDayMap.get(day) ?? 0),
    });
  }

  // Error tag distribution across latest judgments
  const tagCountMap = new Map<string, number>();
  const rawTagRows = db
    .prepare(
      `SELECT j.judgment_id, j.error_tag
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       WHERE a.user_alias = ? AND j.error_tag IS NOT NULL`,
    )
    .all(userAlias) as Array<{ judgment_id: string; error_tag: string }>;
  const latestIds = new Set([...latestJudgments.values()].map((j) => j.judgment_id));
  for (const row of rawTagRows) {
    if (!latestIds.has(row.judgment_id)) continue;
    tagCountMap.set(row.error_tag, (tagCountMap.get(row.error_tag) ?? 0) + 1);
  }
  const errorTagDistribution = [...tagCountMap.entries()].map(([tag, count]) => ({
    tag,
    count,
  }));

  // Enrich conflicts with both draft versions for side-by-side Diff resolution
  const rawConflicts = db
    .prepare(
      `SELECT c.*, a.answer_text AS existing_answer_text, a.question_id AS existing_question_id,
              a.submitted_at AS existing_submitted_at
       FROM attempt_conflicts c
       LEFT JOIN practice_attempts a ON a.attempt_id = c.existing_attempt_id
       ORDER BY c.created_at DESC LIMIT 20`,
    )
    .all() as Array<Record<string, unknown>>;

  const conflicts = rawConflicts.map((c) => {
    let incomingAnswer = "";
    let incomingSubmittedAt = Number(c.created_at);
    try {
      const parsed = JSON.parse(String(c.incoming_payload_json || "{}")) as Record<string, unknown>;
      incomingAnswer = String(parsed.answer_text ?? "");
      if (parsed.submitted_at) incomingSubmittedAt = Number(parsed.submitted_at);
    } catch {
      incomingAnswer = "";
    }
    return {
      conflict_id: String(c.conflict_id),
      submission_id: String(c.submission_id),
      existing_attempt_id: String(c.existing_attempt_id),
      question_id: String(c.existing_question_id ?? ""),
      existing_answer_text: String(c.existing_answer_text ?? ""),
      existing_submitted_at: Number(c.existing_submitted_at ?? c.created_at),
      incoming_answer_text: incomingAnswer,
      incoming_submitted_at: incomingSubmittedAt,
      created_at: Number(c.created_at),
      resolved_choice: c.resolved_choice ? String(c.resolved_choice) : null,
    };
  });

  // Build desensitized personal review digest for optional manual AI deep analysis
  // Strictly includes ONLY user's own answers, notes, error tags and mastery stats (NEVER protected pack text!)
  const recentAnswers = db
    .prepare(
      `SELECT concept_id, answer_text, submitted_at
       FROM practice_attempts
       WHERE user_alias = ? AND length(trim(answer_text)) > 0
       ORDER BY submitted_at DESC LIMIT 5`,
    )
    .all(userAlias) as Array<{ concept_id: string; answer_text: string; submitted_at: number }>;
  const recentNotes = db
    .prepare(
      "SELECT title, content FROM user_notes WHERE user_alias = ? ORDER BY updated_at DESC LIMIT 5",
    )
    .all(userAlias) as Array<{ title: string; content: string }>;

  const weakPointLines = ledgerRows
    .filter((l) => Number(l.effective_m) > 0)
    .slice(0, 6)
    .map(
      (l) =>
        `- ${String(l.concept_title || l.concept_id)} / ${String(l.stable_point_id)}：遗漏度 M=${Number(l.m_score).toFixed(2)}（独答 ${Number(l.effective_n)} 次，漏 ${Number(l.effective_m)} 次，已补回 ${Number(l.recovered_count)} 次）`,
    );
  const ERROR_TAG_CN: Record<string, string> = {
    E1_CONCEPT_GAP: "概念定义盲区",
    E2_TERM_MIXUP: "专业术语混淆",
    E3_BOUNDARY_FLIP: "成立条件或边界弄反",
    E4_LOGIC_JUMP: "推理过程跳步",
    E5_MISREAD: "审题漏看限定词",
  };
  const tagLines = errorTagDistribution.map(
    (e) => `${ERROR_TAG_CN[e.tag] ?? e.tag} × ${e.count}`,
  );
  const answerLines = recentAnswers.map(
    (a, i) => `原答 ${i + 1}（${a.concept_id}）：${a.answer_text.slice(0, 180)}`,
  );
  const noteLines = recentNotes.map(
    (n) => `笔记「${n.title}」：${n.content.slice(0, 140)}`,
  );
  const aiDigestLines: string[] = [
    "【我的心理学考研复盘自查数据（仅含本人作答与笔记，无版权题面）】",
    `有效学习：${Number(sessionAgg.study_min || 0)} 分钟；独立补回要点：${uniqueRecovered} 个；待核要点：${pendingCount} 个。`,
  ];
  if (weakPointLines.length > 0) {
    aiDigestLines.push("\n【当前薄弱采分点】", ...weakPointLines);
  }
  if (tagLines.length > 0) {
    aiDigestLines.push(`\n【错因标签分布】${tagLines.join("，")}`);
  }
  if (answerLines.length > 0) {
    aiDigestLines.push("\n【我最近的闭卷原答片段】", ...answerLines);
  }
  if (noteLines.length > 0) {
    aiDigestLines.push("\n【我的个人笔记】", ...noteLines);
  }
  if (weakPointLines.length === 0 && answerLines.length === 0) {
    aiDigestLines.push("\n（目前还没有闭卷作答记录，你可以直接在这里补充你最容易混淆的心理测量概念或错题心得。）");
  }

  // Structured wrong-question & error-cause book (latest missed/pending points with reminders & phase)
  const reminderMap = new Map<string, string>();
  for (const r of db
    .prepare("SELECT stable_point_id, content FROM point_reminders WHERE user_alias = ?")
    .all(userAlias) as Array<{ stable_point_id: string; content: string }>) {
    reminderMap.set(r.stable_point_id, r.content);
  }
  const rubricRemMap = new Map<string, { title: string; remediation_text: string }>();
  for (const r of db
    .prepare("SELECT stable_point_id, title, remediation_text FROM rubric_points")
    .all() as Array<{ stable_point_id: string; title: string; remediation_text: string }>) {
    if (!rubricRemMap.has(r.stable_point_id)) rubricRemMap.set(r.stable_point_id, r);
  }
  const ledgerByPt = new Map<string, { m_score: number; recovered_count: number; concept_title: string }>();
  for (const l of ledgerRows) {
    ledgerByPt.set(String(l.stable_point_id), {
      m_score: Number(l.m_score ?? 0.5),
      recovered_count: Number(l.recovered_count ?? 0),
      concept_title: String(l.concept_title ?? l.concept_id ?? ""),
    });
  }
  const openRetestPts = new Set(
    evidenceSchedules
      .filter((s) => s.window_state === "open" || s.window_state === "locked_early")
      .map((s) => `${s.concept_id}::${s.stable_point_id}`),
  );
  const rawWrongRows = db
    .prepare(
      `SELECT j.judgment_id, j.attempt_id, j.stable_point_id, j.verdict, j.error_tag,
              j.answer_excerpt, a.concept_id, a.question_id, a.answer_text, a.submitted_at
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       WHERE a.user_alias = ? AND j.verdict IN ('missed', 'pending')
       ORDER BY a.submitted_at DESC`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  const seenWrongPt = new Set<string>();
  const wrongBookItems: Array<{
    stable_point_id: string;
    title: string;
    concept_id: string;
    concept_title: string;
    pack_id: string;
    pack_title: string;
    question_id: string;
    verdict: string;
    error_tag: string | null;
    answer_excerpt: string;
    remediation_text: string;
    personal_reminder: string;
    m_score: number;
    remediation_phase: "待复测" | "待巩固" | "已补回";
    submitted_at: number;
  }> = [];

  for (const row of rawWrongRows) {
    const jid = String(row.judgment_id);
    if (!latestIds.has(jid)) continue;
    const ptId = String(row.stable_point_id);
    if (seenWrongPt.has(ptId)) continue;
    seenWrongPt.add(ptId);
    const lInfo = ledgerByPt.get(ptId);
    const rInfo = rubricRemMap.get(ptId);
    const cpInfo = conceptPackLookup.get(String(row.concept_id));
    const phase: "待复测" | "待巩固" | "已补回" =
      lInfo && lInfo.recovered_count > 0 && lInfo.m_score < 0.5
        ? "已补回"
        : openRetestPts.has(`${String(row.concept_id)}::${ptId}`)
          ? "待复测"
          : "待巩固";
    wrongBookItems.push({
      stable_point_id: ptId,
      title: rInfo?.title ?? ptId,
      concept_id: String(row.concept_id),
      concept_title: lInfo?.concept_title || String(row.concept_id),
      pack_id: cpInfo?.pack_id ?? "",
      pack_title: cpInfo?.pack_title ?? "",
      question_id: String(row.question_id),
      verdict: String(row.verdict),
      error_tag: row.error_tag ? String(row.error_tag) : null,
      answer_excerpt: String(row.answer_excerpt || row.answer_text || "").slice(0, 180),
      remediation_text: rInfo?.remediation_text ?? "",
      personal_reminder: reminderMap.get(ptId) ?? "",
      m_score: lInfo?.m_score ?? 0.6667,
      remediation_phase: phase,
      submitted_at: Number(row.submitted_at),
    });
  }

  // V2.6 Section 5.3 strictly read-only AI fine analysis readiness & graceful module degradation
  const validSubjectiveAttempts = attempts.filter((a) => a.is_effective_independent).length;
  const distinctConceptCount = moduleDistribution.filter((m) => m.practicedPoints > 0).length;
  const unobservedConceptCount = moduleDistribution.filter((m) => m.practicedPoints === 0).length;
  const mockEventCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stage_events
           WHERE user_alias = ? AND event_source = 'mock_exam'`,
        )
        .get(userAlias) as { c: number }
    )?.c ?? 0,
  );
  const mockAttemptDayCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(DISTINCT local_study_day) AS c FROM practice_attempts
           WHERE user_alias = ? AND attempt_role = 'mock_exam' AND status = 'submitted'`,
        )
        .get(userAlias) as { c: number }
    )?.c ?? 0,
  );
  const completedMockCount = Math.max(mockEventCount, mockAttemptDayCount);
  const scopeRouteRow = db
    .prepare(
      `SELECT es.route_status
       FROM exam_scopes es
       JOIN content_packs p ON p.pack_id = es.pack_id
       WHERE p.enabled = 1
       ORDER BY CASE WHEN es.route_status = 'verified_school' THEN 0 ELSE 1 END
       LIMIT 1`,
    )
    .get() as { route_status?: string } | undefined;
  const hasSchoolBaseline = scopeRouteRow?.route_status === "verified_school";
  const hasTimingLogs = Number(sessionAgg.study_min || 0) >= 15 && validSubjectiveAttempts >= 5;

  const aiReadiness = evaluateAiAnalysisReadiness({
    validSubjectiveAttempts,
    distinctConceptCount,
    unobservedConceptCount,
    completedMockCount,
    hasTimingLogs,
    hasSchoolBaseline,
  });

  return {
    now: clock.now,
    clockOffsetHours: clock.clockOffsetHours,
    packs,
    evidenceSchedules,
    selfReviewSchedules,
    ledger: ledgerRows,
    checklist,
    weeklyReport,
    pendingItems,
    wrongBookItems,
    conceptQuestionMap,
    moduleDistribution,
    rhythm14Days,
    errorTagDistribution,
    conflicts,
    aiDigest: aiDigestLines.join("\n"),
    aiReadiness,
  };
}

export function auditReviewAiText(text: string) {
  return auditAiAnalysisOutput(text);
}

export function getPointHistory(
  db: Database.Database,
  options: { conceptId?: string | null; stablePointId: string; userAlias?: string },
) {
  const userAlias = options.userAlias ?? DEFAULT_USER_ALIAS;
  const { attempts, judgments } = loadEvidenceRecords(db, userAlias);
  const trail = explainMasteryTrail(attempts, judgments, {
    concept_id: options.conceptId ?? undefined,
    stable_point_id: options.stablePointId,
  });

  const rows = db
    .prepare(
      `SELECT j.judgment_id, j.attempt_id, j.stable_point_id, j.verdict, j.judge_source,
              j.revision_type, j.supersedes_judgment_id, j.answer_excerpt, j.reason_note,
              j.error_tag, j.created_at, j.rubric_version, a.question_id, a.question_version,
              a.pack_version, a.attempt_role, a.answer_text, a.submitted_at, a.is_effective_independent, q.stem
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       LEFT JOIN content_packs p ON p.pack_id = a.pack_id AND p.pack_version = a.pack_version
       LEFT JOIN question_items q ON q.question_id = a.question_id AND q.pack_id = p.pack_id
                                 AND q.question_version = a.question_version
       WHERE a.user_alias = ? AND j.stable_point_id = ?
         AND (? IS NULL OR a.concept_id = ?)
       ORDER BY a.submitted_at DESC, j.created_at DESC`,
    )
    .all(userAlias, options.stablePointId, options.conceptId ?? null, options.conceptId ?? null) as Array<Record<string, unknown>>;

  const reminderRow = db
    .prepare(
      "SELECT content, updated_at FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?",
    )
    .get(userAlias, options.stablePointId) as { content: string; updated_at: number } | undefined;

  return {
    stable_point_id: options.stablePointId,
    concept_id: options.conceptId ?? null,
    personal_reminder: reminderRow?.content ?? "",
    trail,
    judgments: rows,
  };
}

export function resolvePendingJudgment(
  db: Database.Database,
  input: {
    attempt_id: string;
    stable_point_id: string;
    verdict: "hit" | "missed";
    judge_source: "regrade_override" | "ocr_fix" | "verified_rubric";
    revision_type: "regrade" | "dispute_resolved" | "ocr_fix" | "errata";
    reason_note: string;
    answer_excerpt?: string;
    error_tag?: ErrorTag | null;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  return db.transaction(() => {
    const clock = getEffectiveNow(db);
    const attempt = db
      .prepare("SELECT * FROM practice_attempts WHERE attempt_id = ? AND user_alias = ?")
      .get(input.attempt_id, userAlias) as Record<string, unknown> | undefined;
    if (!attempt) return null;

    const previous = db
      .prepare(
        `SELECT * FROM point_judgments
         WHERE attempt_id = ? AND stable_point_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(input.attempt_id, input.stable_point_id) as Record<string, unknown> | undefined;
    const rubric = db
      .prepare(
        `SELECT r.rubric_version, r.evidence_locator
         FROM rubric_points r JOIN question_items q ON q.question_id = r.question_id
         JOIN content_packs p ON p.pack_id = q.pack_id
         WHERE r.question_id = ? AND r.stable_point_id = ?
           AND q.pack_id = ? AND q.question_version = ? AND p.pack_version = ? LIMIT 1`,
      )
      .get(attempt.question_id, input.stable_point_id, attempt.pack_id, attempt.question_version, attempt.pack_version) as
      | { rubric_version: string; evidence_locator: string }
      | undefined;
    if (!previous && !rubric) throw new Error("该采分点与原作答不匹配。");

    const excerpt = input.answer_excerpt ?? String(previous?.answer_excerpt ?? "");
    const errorTag = input.error_tag ?? null;
    const replay = previous &&
      previous.verdict === input.verdict && previous.judge_source === input.judge_source &&
      previous.revision_type === input.revision_type && previous.reason_note === input.reason_note &&
      previous.answer_excerpt === excerpt && previous.error_tag === errorTag;
    const judgmentId = replay ? String(previous.judgment_id) : `jdg-${randomUUID()}`;
    const supersedes = replay ? previous.supersedes_judgment_id : previous?.judgment_id;

    let scheduled: Record<string, unknown> | null = null;
    if (replay) {
      if (input.verdict === "missed") {
        const schedule = db.prepare(
          `SELECT schedule_id, status, window_start_at, window_end_at, due_at, sources_json, sealed_question_id
           FROM retest_schedules WHERE user_alias = ? AND source_attempt_id = ? AND stable_point_id = ?
             AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        ).get(userAlias, input.attempt_id, input.stable_point_id, previous.created_at) as Record<string, unknown> | undefined;
        if (schedule) {
          const sources: string[] = JSON.parse(String(schedule.sources_json ?? "[]"));
          const windowStartAt = Number(schedule.window_start_at);
          scheduled = {
            scheduleId: String(schedule.schedule_id),
            source: sources.includes("evidence_retest") ? "evidence_retest" : "self_review",
            status: String(schedule.status),
            windowStartAt,
            windowEndAt: Number(schedule.window_end_at),
            dueAt: Number(schedule.due_at),
            sealedQuestionId: clock.now >= windowStartAt ? schedule.sealed_question_id : null,
            deduplicated: true,
          };
        }
      }
    } else {
      db.prepare(
        `INSERT INTO point_judgments (
          judgment_id, attempt_id, stable_point_id, rubric_version,
          answer_excerpt, evidence_locator, verdict, judge_source,
          revision_type, supersedes_judgment_id, reason_note, created_at, error_tag
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        judgmentId, input.attempt_id, input.stable_point_id,
        String(previous?.rubric_version ?? rubric?.rubric_version ?? "rubric-v1"),
        excerpt, String(previous?.evidence_locator ?? rubric?.evidence_locator ?? ""),
        input.verdict, input.judge_source, input.revision_type, supersedes ?? null,
        input.reason_note, clock.now, errorTag,
      );
      if (input.verdict === "missed") {
        scheduled = scheduleNextForMissedPoint(db, {
          userAlias,
          examScopeId: String(attempt.exam_scope_id),
          conceptId: String(attempt.concept_id),
          familyId: String(attempt.family_id),
          stablePointId: input.stable_point_id,
          sourceAttemptId: input.attempt_id,
          originalSubmittedAt: Number(attempt.submitted_at),
          judgeSource: Boolean(attempt.is_effective_independent) ? "verified_rubric" : "self_eval",
          now: clock.now,
        });
      }
    }

    let states;
    if (replay) {
      const { attempts, judgments } = loadEvidenceRecords(db, userAlias);
      states = recomputeMasteryFromEvents(attempts, judgments, {
        examDateMs: parseExamDateMs(getAppSettings(db).exam_date), now: clock.now,
      });
    } else {
      states = syncMasteryLedger(db, userAlias, clock.now);
    }
    const updatedState = states.find((s) =>
      s.concept_id === String(attempt.concept_id) && s.stable_point_id === input.stable_point_id) ?? null;
    return {
      ok: true,
      judgment_id: judgmentId,
      supersedes_judgment_id: supersedes ? String(supersedes) : null,
      scheduled,
      updatedState,
    };
  }).immediate();
}

export function resolveAttemptConflict(
  db: Database.Database,
  input: {
    conflict_id: string;
    choice: "keep_existing" | "adopt_incoming" | "keep_both";
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  const conflict = db
    .prepare("SELECT * FROM attempt_conflicts WHERE conflict_id = ?")
    .get(input.conflict_id) as Record<string, unknown> | undefined;
  if (!conflict) return null;

  const existingAttempt = db
    .prepare("SELECT * FROM practice_attempts WHERE attempt_id = ? AND user_alias = ?")
    .get(String(conflict.existing_attempt_id), userAlias) as Record<string, unknown> | undefined;
  if (!existingAttempt) return null;

  const incoming = JSON.parse(String(conflict.incoming_payload_json || "{}")) as Record<
    string,
    unknown
  >;

  const tx = db.transaction(() => {
    db.prepare(
      "UPDATE attempt_conflicts SET resolved_choice = ? WHERE conflict_id = ?",
    ).run(input.choice, input.conflict_id);

    if (input.choice === "adopt_incoming" && typeof incoming.answer_text === "string") {
      // Preserve existing attempt text in audit trail (conflict row still holds original reference)
      // and update answer text on the attempt without creating a second effective independent attempt
      db.prepare(
        "UPDATE practice_attempts SET answer_text = ? WHERE attempt_id = ?",
      ).run(incoming.answer_text, String(existingAttempt.attempt_id));
    }
  });
  tx();

  syncMasteryLedger(db, userAlias, clock.now);
  return {
    ok: true,
    conflict_id: input.conflict_id,
    resolved_choice: input.choice,
  };
}

export function savePointReminder(
  db: Database.Database,
  stablePointId: string,
  content: string,
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  const trimmed = content.trim().slice(0, 400);
  if (!trimmed) {
    db.prepare("DELETE FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?").run(
      userAlias,
      stablePointId,
    );
    return { ok: true, stable_point_id: stablePointId, content: "" };
  }
  db.prepare(
    `INSERT INTO point_reminders (user_alias, stable_point_id, content, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_alias, stable_point_id) DO UPDATE SET
       content = excluded.content,
       updated_at = excluded.updated_at`,
  ).run(userAlias, stablePointId, trimmed, clock.now);
  return { ok: true, stable_point_id: stablePointId, content: trimmed };
}
