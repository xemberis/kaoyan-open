import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  listInstalledPacks,
  listVisibleQuestions,
  type ErrorTag,
} from "@kaoyan-open/kernel-schema";
import {
  buildBookletDocxBuffer,
  buildBookletPrintHtml,
  decodeBatchQrPayload,
  decodeMultiPackBatchQrPayload,
  encodeBatchQrPayload,
  encodeMultiPackBatchQrPayload,
  encodeQuestionQrPayload,
  renderQrSvg,
  resolveBatchQrLocally,
  resolveQrLocally,
  type LocalQuestionIndexItem,
} from "@kaoyan-open/print-qr";
import type { PointVerdict } from "@kaoyan-open/scheduler-engine";
import {
  DEFAULT_USER_ALIAS,
  getEffectiveNow,
} from "./runtime";
import { submitPracticeAttempt, submitPracticeJudgment } from "./practice-service";

export function getPrintBundle(
  db: Database.Database,
  options: {
    userAlias?: string;
    filter?: "all" | "rewrite" | "error_tag" | "ids" | "custom";
    packId?: string | null;
    errorTag?: string | null;
    ids?: string[];
    maxMinutes?: number | null;
  } = {},
) {
  const userAlias = options.userAlias ?? DEFAULT_USER_ALIAS;
  const clock = getEffectiveNow(db);

  // ONLY visible (non-sealed or already-unlocked) questions
  const allVisible = listVisibleQuestions(db, {
    userAlias,
    now: clock.now,
    includeMicroChecks: false,
  });

  const enabledPacks = listInstalledPacks(db).filter((p) => p.enabled === 1);
  const packTitleById = new Map(enabledPacks.map((p) => [p.pack_id, p.title]));
  const availablePacks = enabledPacks.map((p) => ({
    pack_id: p.pack_id,
    title: p.title,
    visible_count: allVisible.filter((q) => q.pack_id === p.pack_id).length,
  }));

  let visible = allVisible;
  if (options.packId && options.packId !== "all") {
    visible = visible.filter((q) => q.pack_id === options.packId);
  }

  if (options.filter === "custom") {
    visible = visible.filter((q) => q.pack_id === "user-notes-custom");
  } else if (options.filter === "ids" && options.ids && options.ids.length > 0) {
    const idSet = new Set(options.ids);
    visible = visible.filter((q) => idSet.has(q.question_id));
  } else if (options.filter === "rewrite") {
    const unrecoveredConceptIds = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT l.concept_id
             FROM mastery_ledger l
             JOIN concepts c ON c.concept_id = l.concept_id
             WHERE l.user_alias = ?
               AND c.importance_level IN ('core', 'standard')
               AND l.effective_m > 0
               AND l.recovered_count = 0`,
          )
          .all(userAlias) as Array<{ concept_id: string }>
      ).map((r) => r.concept_id),
    );
    visible = visible.filter((q) => unrecoveredConceptIds.has(q.concept_id));
  } else if (options.filter === "error_tag" && options.errorTag) {
    const taggedQuestionIds = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT a.question_id
             FROM point_judgments j
             JOIN practice_attempts a ON a.attempt_id = j.attempt_id
             WHERE a.user_alias = ? AND j.error_tag = ?`,
          )
          .all(userAlias, options.errorTag) as Array<{ question_id: string }>
      ).map((r) => r.question_id),
    );
    visible = visible.filter((q) => taggedQuestionIds.has(q.question_id));
  }

  if (options.maxMinutes && options.maxMinutes > 0) {
    const maxCount = Math.max(1, Math.floor(options.maxMinutes / 8));
    visible = visible.slice(0, maxCount);
  }

  const packVersions = new Map<string, string>();
  for (const p of db
    .prepare("SELECT pack_id, pack_version FROM content_packs")
    .all() as Array<{ pack_id: string; pack_version: string }>) {
    packVersions.set(p.pack_id, p.pack_version);
  }

  // Batched rubric fetch — zero N+1!
  const rubricsByQuestion = new Map<string, Array<Record<string, unknown>>>();
  if (visible.length > 0) {
    const qIds = visible.map((q) => q.question_id);
    const allRubrics = db
      .prepare(
        `SELECT * FROM rubric_points
         WHERE question_id IN (${qIds.map(() => "?").join(",")})
         ORDER BY order_index ASC`,
      )
      .all(...qIds) as Array<Record<string, unknown>>;
    for (const r of allRubrics) {
      const qid = String(r.question_id);
      const list = rubricsByQuestion.get(qid) ?? [];
      list.push(r);
      rubricsByQuestion.set(qid, list);
    }
  }

  const conceptChapterById = new Map<string, string>();
  for (const c of db
    .prepare("SELECT concept_id, chapter FROM concepts")
    .all() as Array<{ concept_id: string; chapter: string }>) {
    conceptChapterById.set(c.concept_id, c.chapter);
  }

  const items = visible.map((q) => {
    const rubrics = (rubricsByQuestion.get(q.question_id) ?? []).map((r) => ({
      stable_point_id: String(r.stable_point_id),
      title: String(r.title),
      rule_text: String(r.rule_text),
      weight: r.weight === null ? null : Number(r.weight),
      accept_examples: JSON.parse(String(r.accept_examples_json || "[]")),
      reject_examples: JSON.parse(String(r.reject_examples_json || "[]")),
      evidence_locator: String(r.evidence_locator),
    }));

    const packVersion = packVersions.get(q.pack_id) ?? "0.1.0";
    let qrPayload = encodeQuestionQrPayload({
      v: 1,
      packId: q.pack_id,
      packVersion,
      questionId: q.question_id,
      rubricVersion: q.rubric_version,
      pointIds: rubrics.map((r) => r.stable_point_id),
    });
    let qrSvg = "";
    try {
      qrSvg = renderQrSvg(qrPayload, {
        sizePx: 112,
        marginModules: 4,
        ariaLabel: `题目 ${q.question_id} 离线定位码`,
      });
    } catch {
      // Long rubric fallback: omit pointIds list (local /qr loads full rubrics by question_id)
      qrPayload = encodeQuestionQrPayload({
        v: 1,
        packId: q.pack_id,
        packVersion,
        questionId: q.question_id,
        rubricVersion: q.rubric_version,
        pointIds: [],
      });
      try {
        qrSvg = renderQrSvg(qrPayload, {
          sizePx: 112,
          marginModules: 4,
          ariaLabel: `题目 ${q.question_id} 精简离线定位码`,
        });
      } catch {
        // Ultra-long fallback: allow normal printing with manual question-id check
        qrSvg = "";
      }
    }

    return {
      question_id: q.question_id,
      pack_id: q.pack_id,
      pack_title: packTitleById.get(q.pack_id) ?? q.pack_id,
      chapter: conceptChapterById.get(q.concept_id) ?? "",
      pack_version: packVersion,
      question_version: q.question_version,
      rubric_version: q.rubric_version,
      role: q.role,
      stem: q.stem,
      reference_answer: q.reference_answer,
      rubrics,
      qrPayload,
      qrSvg,
    };
  });

  // Single unified Batch QR code for the entire booklet:
  // v1 KYOPEN1B for single-pack booklets, v2 KYOPEN2B for multi-pack booklets!
  let batchQrPayload: string | null = null;
  let batchQrSvg: string | null = null;
  let batchQrMultiPack = false;
  if (items.length > 0) {
    const grouped = new Map<string, { packId: string; packVersion: string; questionIds: string[] }>();
    for (const it of items) {
      const existing = grouped.get(it.pack_id);
      if (existing) {
        existing.questionIds.push(it.question_id);
      } else {
        grouped.set(it.pack_id, {
          packId: it.pack_id,
          packVersion: it.pack_version,
          questionIds: [it.question_id],
        });
      }
    }
    if (grouped.size === 1) {
      const first = items[0];
      batchQrPayload = encodeBatchQrPayload({
        v: 1,
        packId: first.pack_id,
        packVersion: first.pack_version,
        rubricVersion: first.rubric_version,
        questionIds: items.map((it) => it.question_id),
      });
    } else {
      batchQrMultiPack = true;
      batchQrPayload = encodeMultiPackBatchQrPayload({
        v: 2,
        groups: [...grouped.values()],
      });
    }
    try {
      batchQrSvg = renderQrSvg(batchQrPayload, {
        sizePx: 112,
        marginModules: 4,
        ariaLabel: batchQrMultiPack
          ? `本卷跨 ${grouped.size} 个内容包共 ${items.length} 题统一离线核对码`
          : `本卷全部 ${items.length} 题统一离线核对码`,
      });
    } catch {
      // Gracefully omit header batch QR if an ultra-large cross-pack booklet exceeds QR V15 byte capacity
      batchQrSvg = null;
    }
  }

  return {
    generated_at: clock.now,
    count: items.length,
    estimated_minutes: items.length * 8,
    batchQrPayload,
    batchQrSvg,
    batchQrMultiPack,
    availablePacks,
    items,
  };
}

export function buildExportBooklet(
  db: Database.Database,
  options: {
    format: "docx" | "html";
    mode: "questions" | "answers";
    filter?: "all" | "rewrite" | "error_tag" | "ids" | "custom";
    packId?: string | null;
    errorTag?: string | null;
    ids?: string[];
    maxMinutes?: number | null;
    lineSpace?: "compact" | "standard" | "wide";
    customTitle?: string | null;
    userAlias?: string;
  },
) {
  const bundle = getPrintBundle(db, {
    userAlias: options.userAlias,
    filter: options.filter,
    packId: options.packId,
    errorTag: options.errorTag,
    ids: options.ids,
    maxMinutes: options.maxMinutes,
  });
  const cleanedCustom = options.customTitle?.trim().slice(0, 60) || "";
  const title =
    cleanedCustom ||
    (options.mode === "questions"
      ? options.filter === "rewrite"
        ? "考前止血闭卷默写题册"
        : "闭卷默写题册"
      : "参考答案与逐点量规");
  const subtitle = `心理学考研开源版 · 共 ${bundle.count} 题（约 ${bundle.estimated_minutes} 分钟）· 离线可核`;
  const input = {
    mode: options.mode,
    title,
    subtitle,
    lineSpace: options.lineSpace ?? "standard",
    batchQrPayload: bundle.batchQrPayload,
    batchQrSvg: bundle.batchQrSvg,
    items: bundle.items,
  };
  if (options.format === "docx") {
    return {
      filename: options.mode === "questions" ? "kaoyan-questions.docx" : "kaoyan-answers.docx",
      buffer: buildBookletDocxBuffer(input),
      count: bundle.count,
    };
  }
  return {
    filename: options.mode === "questions" ? "kaoyan-questions.pdf" : "kaoyan-answers.pdf",
    html: buildBookletPrintHtml(input),
    count: bundle.count,
  };
}

export function resolveQrPayload(
  db: Database.Database,
  payload: string,
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  const packs = listInstalledPacks(db).map((p) => ({
    pack_id: p.pack_id,
    pack_version: p.pack_version,
    enabled: p.enabled === 1,
  }));

  const unlockedIds = new Set(
    (
      db
        .prepare(
          `SELECT sealed_question_id FROM retest_schedules
           WHERE user_alias = ? AND sealed_question_id IS NOT NULL
             AND window_start_at <= ?
             AND status IN ('scheduled', 'dispatched', 'completed')`,
        )
        .all(userAlias, clock.now) as Array<{ sealed_question_id: string }>
    ).map((r) => r.sealed_question_id),
  );

  const rawQuestions = db
    .prepare(
      `SELECT q.pack_id, p.pack_version, q.question_id, q.rubric_version,
              q.role, q.stem, q.reference_answer
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1`,
    )
    .all() as Array<Record<string, unknown>>;

  const index: LocalQuestionIndexItem[] = rawQuestions.map((r) => ({
    pack_id: String(r.pack_id),
    pack_version: String(r.pack_version),
    question_id: String(r.question_id),
    rubric_version: String(r.rubric_version),
    role: String(r.role) as LocalQuestionIndexItem["role"],
    stem: String(r.stem),
    reference_answer: String(r.reference_answer),
    unlocked: r.role !== "sealed_variant" || unlockedIds.has(String(r.question_id)),
  }));

  const fallbackQuestions = index
    .filter((q) => q.role !== "sealed_variant" || q.unlocked)
    .map((q) => ({
      pack_id: q.pack_id,
      pack_version: q.pack_version,
      question_id: q.question_id,
      stem_preview: q.stem.slice(0, 60),
    }));

  // Support unified Batch QR (KYOPEN1B|... & KYOPEN2B|...) alongside single-question QR (KYOPEN1|...)
  if (decodeBatchQrPayload(payload ?? "") || decodeMultiPackBatchQrPayload(payload ?? "")) {
    const batchRes = resolveBatchQrLocally(payload ?? "", packs, index);
    const batchItems = batchRes.questions.map((q) => ({
      question: q,
      rubrics: db
        .prepare(
          "SELECT stable_point_id, title, rule_text, evidence_locator FROM rubric_points WHERE question_id = ? ORDER BY order_index ASC",
        )
        .all(q.question_id),
    }));
    return {
      mode: "batch" as const,
      status: batchRes.status,
      message: batchRes.message,
      fallbackRequired: batchRes.fallbackRequired,
      blockedSealedCount: batchRes.blockedSealedCount,
      question: batchItems[0]?.question ?? null,
      rubrics: batchItems[0]?.rubrics ?? [],
      batchItems,
      fallbackQuestions,
    };
  }

  const result = resolveQrLocally(payload ?? "", packs, index);

  const rubrics =
    result.status === "resolved" && result.question
      ? db
          .prepare(
            "SELECT stable_point_id, title, rule_text, evidence_locator FROM rubric_points WHERE question_id = ? ORDER BY order_index ASC",
          )
          .all(result.question.question_id)
      : [];

  return {
    mode: "single" as const,
    ...result,
    rubrics,
    batchItems:
      result.status === "resolved" && result.question
        ? [{ question: result.question, rubrics }]
        : [],
    fallbackQuestions,
  };
}

export function submitQrPaperSelfCheck(
  db: Database.Database,
  input: {
    question_id: string;
    answer_summary?: string;
    points: Array<{
      stable_point_id: string;
      verdict: PointVerdict;
      error_tag?: ErrorTag | null;
    }>;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const attempt = submitPracticeAttempt(
    db,
    {
      question_id: input.question_id,
      attempt_role: "initial",
      input_mode: "paper_self_check",
      answer_text: input.answer_summary?.trim() || "纸笔默写扫码自核记录",
      submission_id: randomUUID(),
      status: "submitted",
    },
    userAlias,
  );

  const judgment = submitPracticeJudgment(
    db,
    {
      attempt_id: attempt.attempt_id,
      judge_source: "self_eval",
      force_counts_only: true,
      points: input.points.map((p) => ({
        stable_point_id: p.stable_point_id,
        verdict: p.verdict,
        error_tag: p.error_tag ?? null,
        reason_note: "纸笔扫码自核",
      })),
    },
    userAlias,
  );

  return {
    ok: true,
    attempt_id: attempt.attempt_id,
    is_effective_independent: attempt.is_effective_independent,
    judgment,
  };
}
