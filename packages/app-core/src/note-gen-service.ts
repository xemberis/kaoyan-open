import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  SYLLABUS_TOPIC_PRESETS,
  auditNoteGenerationDraft,
  buildNoteGenerationMessages,
  buildTopicGenerationMessages,
  estimateTokensAndCost,
  evaluateOutboundConsent,
  executeSingleTurnByok,
  extractConceptsFromNoteText,
  generateOfflineLocalDraft,
  generateOfflineTopicDraft,
  loadByokSecret,
  parseNoteGenerationOutput,
  validateByokEndpoint,
  type NoteGenerationDraftResult,
  type TopicDifficulty,
  type TopicFocusMode,
} from "@kaoyan-open/byok-client";
import {
  SUPPORTED_SCHEMA_VERSION,
  rebuildContentFts,
  syncNoteFts,
} from "@kaoyan-open/kernel-schema";
import {
  DEFAULT_USER_ALIAS,
  getAppSettings,
  getEffectiveNow,
  resolveRepoRoot,
} from "./runtime";

export const USER_CUSTOM_PACK_ID = "user-notes-custom";

export interface SavedUserGeneratedSet {
  concept_id: string;
  title: string;
  chapter: string;
  summary_3min: string;
  subjective_questions: Array<{ question_id: string; stem: string }>;
  objective_questions: Array<{ question_id: string; stem: string }>;
}

function ensureUserCustomPack(db: Database.Database, now: number) {
  const existing = db
    .prepare("SELECT pack_id FROM content_packs WHERE pack_id = ?")
    .get(USER_CUSTOM_PACK_ID);
  if (existing) return;

  const counts = {
    exam_scopes: 0,
    concepts: 0,
    question_families: 0,
    initial_questions: 0,
    sealed_variants: 0,
    micro_checks: 0,
    total_questions: 0,
    rubric_points: 0,
  };
  const rights = {
    allow_display: true,
    allow_in_app_forward: true,
    allow_external_processing: true,
    allow_training: false,
  };
  const checksum = createHash("sha256")
    .update(`${USER_CUSTOM_PACK_ID}|${now}`)
    .digest("hex");

  db.prepare(
    `INSERT INTO content_packs (
      pack_id, pack_version, schema_version, subject_group, title,
      optional_flag, demo_placeholder, license, source_note,
      counts_json, rights_json, checksum_sha256, enabled, installed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    USER_CUSTOM_PACK_ID,
    "1.0.0",
    SUPPORTED_SCHEMA_VERSION,
    "psychology",
    "我的笔记自建题库（本机自有）",
    1,
    0,
    "USER-OWNED-LOCAL",
    "由考生本人上传或粘贴的自有笔记在本机生成的标准化笔记与练习题，仅存本机。",
    JSON.stringify(counts),
    JSON.stringify(rights),
    checksum,
    1,
    now,
  );
}

function refreshUserCustomPackCounts(db: Database.Database) {
  const count = (sql: string) =>
    Number((db.prepare(sql).get(USER_CUSTOM_PACK_ID) as { c: number })?.c ?? 0);
  const concepts = count("SELECT COUNT(*) AS c FROM concepts WHERE pack_id = ?");
  const families = count("SELECT COUNT(*) AS c FROM question_families WHERE pack_id = ?");
  const initialQ = count(
    "SELECT COUNT(*) AS c FROM question_items WHERE pack_id = ? AND role = 'initial'",
  );
  const sealedQ = count(
    "SELECT COUNT(*) AS c FROM question_items WHERE pack_id = ? AND role = 'sealed_variant'",
  );
  const microQ = count(
    "SELECT COUNT(*) AS c FROM question_items WHERE pack_id = ? AND role = 'micro_check'",
  );
  const totalQ = count("SELECT COUNT(*) AS c FROM question_items WHERE pack_id = ?");
  const rubrics = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM rubric_points rp
           JOIN question_items q ON q.question_id = rp.question_id
           WHERE q.pack_id = ?`,
        )
        .get(USER_CUSTOM_PACK_ID) as { c: number }
    )?.c ?? 0,
  );

  const counts = {
    exam_scopes: 0,
    concepts,
    question_families: families,
    initial_questions: initialQ,
    sealed_variants: sealedQ,
    micro_checks: microQ,
    total_questions: totalQ,
    rubric_points: rubrics,
  };
  const checksum = createHash("sha256")
    .update(JSON.stringify(counts))
    .digest("hex");

  db.prepare(
    "UPDATE content_packs SET counts_json = ?, checksum_sha256 = ?, enabled = 1 WHERE pack_id = ?",
  ).run(JSON.stringify(counts), checksum, USER_CUSTOM_PACK_ID);
}

export function listUserGeneratedSets(db: Database.Database): SavedUserGeneratedSet[] {
  const concepts = db
    .prepare(
      `SELECT concept_id, title, chapter, quick_card_json
       FROM concepts
       WHERE pack_id = ?
       ORDER BY concept_id DESC`,
    )
    .all(USER_CUSTOM_PACK_ID) as Array<{
    concept_id: string;
    title: string;
    chapter: string;
    quick_card_json: string;
  }>;

  if (concepts.length === 0) return [];

  const qRows = db
    .prepare(
      `SELECT question_id, concept_id, question_type, role, stem
       FROM question_items
       WHERE pack_id = ? AND status = 'active' AND role != 'sealed_variant'
       ORDER BY question_id ASC`,
    )
    .all(USER_CUSTOM_PACK_ID) as Array<{
    question_id: string;
    concept_id: string;
    question_type: string;
    role: string;
    stem: string;
  }>;

  const byConcept = new Map<
    string,
    {
      subjective: Array<{ question_id: string; stem: string }>;
      objective: Array<{ question_id: string; stem: string }>;
    }
  >();
  for (const q of qRows) {
    const bucket = byConcept.get(q.concept_id) ?? { subjective: [], objective: [] };
    if (q.question_type === "objective") {
      bucket.objective.push({ question_id: q.question_id, stem: q.stem });
    } else {
      bucket.subjective.push({ question_id: q.question_id, stem: q.stem });
    }
    byConcept.set(q.concept_id, bucket);
  }

  return concepts.map((c) => {
    let summary = "";
    try {
      const qc = JSON.parse(c.quick_card_json) as { summary_3min?: string };
      summary = qc.summary_3min ?? "";
    } catch {
      summary = "";
    }
    const qs = byConcept.get(c.concept_id) ?? { subjective: [], objective: [] };
    return {
      concept_id: c.concept_id,
      title: c.title,
      chapter: c.chapter,
      summary_3min: summary,
      subjective_questions: qs.subjective,
      objective_questions: qs.objective,
    };
  });
}

export function deleteUserGeneratedSet(
  db: Database.Database,
  conceptId: string,
): { ok: boolean; deletedConceptId: string } {
  const row = db
    .prepare("SELECT concept_id FROM concepts WHERE concept_id = ? AND pack_id = ?")
    .get(conceptId, USER_CUSTOM_PACK_ID);
  if (!row) {
    throw new Error("未找到对应的自建笔记题组");
  }
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM concepts WHERE concept_id = ? AND pack_id = ?").run(
      conceptId,
      USER_CUSTOM_PACK_ID,
    );
    refreshUserCustomPackCounts(db);
    rebuildContentFts(db);
  });
  tx();
  return { ok: true, deletedConceptId: conceptId };
}

export function getNoteStudioSnapshot(
  db: Database.Database,
  repoRoot = resolveRepoRoot(),
) {
  const settings = getAppSettings(db);
  const secret = loadByokSecret(repoRoot);
  const ep = validateByokEndpoint(settings.byok_endpoint_url);
  const scopeRow = db
    .prepare(
      `SELECT exam_scope_id, school_name, textbook_edition, year, exam_code
       FROM exam_scopes
       WHERE exam_scope_id = ? LIMIT 1`,
    )
    .get(settings.active_exam_scope_id) as
    | {
        exam_scope_id: string;
        school_name: string;
        textbook_edition: string;
        year: number;
        exam_code: string;
      }
    | undefined;

  const aiReady =
    settings.byok_enabled &&
    ep.valid &&
    (!settings.byok_offline_mode || ep.isLocalLoopback) &&
    (Boolean(secret?.apiKey) || ep.isLocalLoopback);

  const userNotes = db
    .prepare(
      `SELECT note_id, title, content, updated_at
       FROM user_notes
       WHERE user_alias = ?
       ORDER BY updated_at DESC
       LIMIT 30`,
    )
    .all(DEFAULT_USER_ALIAS) as Array<{
    note_id: string;
    title: string;
    content: string;
    updated_at: number;
  }>;

  const installedConceptTopics = db
    .prepare(
      `SELECT c.concept_id, c.title, c.chapter
       FROM concepts c
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE p.enabled = 1 AND c.pack_id != ?
       ORDER BY p.demo_placeholder ASC, c.concept_id ASC
       LIMIT 40`,
    )
    .all(USER_CUSTOM_PACK_ID) as Array<{
    concept_id: string;
    title: string;
    chapter: string;
  }>;

  const weakTopics = db
    .prepare(
      `SELECT l.concept_id, COALESCE(c.title, l.concept_id) AS title, MAX(l.m_score) AS m_score
       FROM mastery_ledger l
       LEFT JOIN concepts c ON c.concept_id = l.concept_id
       WHERE l.user_alias = ? AND l.effective_m > 0
       GROUP BY l.concept_id
       ORDER BY m_score DESC
       LIMIT 8`,
    )
    .all(DEFAULT_USER_ALIAS) as Array<{
    concept_id: string;
    title: string;
    m_score: number;
  }>;

  return {
    scopeLabel: scopeRow
      ? `${scopeRow.year} · ${scopeRow.school_name}`
      : "2028 · 全国统考 312 通用范围",
    defaultBookEdition:
      scopeRow?.textbook_edition ?? "学科通用心理测量与心理学核心教材",
    byokEnabled: settings.byok_enabled,
    aiReady,
    provider: settings.byok_provider,
    model: settings.byok_model,
    isLocalLoopback: ep.isLocalLoopback,
    savedSets: listUserGeneratedSets(db),
    userNotes,
    topicPresets: SYLLABUS_TOPIC_PRESETS.map((p) => ({
      id: p.id,
      discipline: p.discipline,
      title: p.title,
      summary_seed: p.summary_seed,
    })),
    installedConceptTopics,
    weakTopics,
  };
}

export async function handleNoteGeneration(
  db: Database.Database,
  body: {
    action:
      | "extract"
      | "preview"
      | "generate_byok"
      | "import_ai_result"
      | "generate_offline"
      | "save_to_library"
      | "delete_set";
    sourceMode?: "note" | "topic";
    topicList?: string[];
    topicFocus?: TopicFocusMode;
    difficulty?: TopicDifficulty;
    rawText?: string;
    fileName?: string;
    bookEdition?: string;
    chapterLabel?: string;
    selectedConcepts?: string[];
    questionCount?: number;
    includeSubjective?: boolean;
    includeObjective?: boolean;
    userConfirmed?: boolean;
    aiRawOutput?: string;
    draftResult?: unknown;
    conceptId?: string;
  },
  options: {
    repoRoot?: string;
    userAlias?: string;
    fetchImpl?: typeof fetch;
  } = {},
) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot();
  const userAlias = options.userAlias ?? DEFAULT_USER_ALIAS;
  const settings = getAppSettings(db);
  const studio = getNoteStudioSnapshot(db, repoRoot);

  if (body.action === "delete_set") {
    if (!body.conceptId) throw new Error("缺少要删除的题组 ID");
    const res = deleteUserGeneratedSet(db, body.conceptId);
    return { ...res, savedSets: listUserGeneratedSets(db) };
  }

  if (body.action === "save_to_library") {
    const draft = body.draftResult as NoteGenerationDraftResult | undefined;
    if (
      !draft ||
      !Array.isArray(draft.standardized_notes) ||
      (draft.standardized_notes.length === 0 &&
        (draft.subjective_exercises?.length ?? 0) === 0 &&
        (draft.objective_exercises?.length ?? 0) === 0)
    ) {
      throw new Error("没有可保存的标准化笔记或习题，请先生成预览。");
    }

    // Server-side hard anti-hallucination gate before persisting into user library
    const guardAudit = auditNoteGenerationDraft(draft);
    if (!guardAudit.passed) {
      return {
        ok: false,
        blockedByGuard: true,
        guardAudit,
        error: `入库前防幻觉核查未通过（命中 ${guardAudit.findings.map((f) => f.ruleId).join("、")}），请先修正高危心理学口误后再保存。`,
      };
    }

    const clock = getEffectiveNow(db);
    const chapter = (body.chapterLabel || "").trim() || "我的笔记自建专题";
    const savedNoteIds: string[] = [];
    const savedQuestionIds: string[] = [];
    const savedConceptIds: string[] = [];

    const tx = db.transaction(() => {
      ensureUserCustomPack(db, clock.now);
      const conceptIdByTitle = new Map<string, string>();

      const notesList =
        draft.standardized_notes.length > 0
          ? draft.standardized_notes
          : [
              {
                concept_title: chapter,
                summary_3min: "由个人笔记生成的专题练习。",
                formulas: [],
                conditions: [],
                boundaries: [],
                common_confusions: [],
                counter_example: "",
                source_quote: "",
              },
            ];

      for (const note of notesList) {
        const suffix = randomUUID().slice(0, 8);
        const conceptId = `user.note.${suffix}`;
        const familyId = `fam.user.${suffix}`;
        conceptIdByTitle.set(note.concept_title, conceptId);
        savedConceptIds.push(conceptId);

        const quickCard = {
          summary_3min: note.summary_3min,
          formulas: note.formulas ?? [],
          conditions: note.conditions ?? [],
          boundaries: note.boundaries ?? [],
          common_confusions: note.common_confusions ?? [],
          counter_example: note.counter_example || "",
          evidence_locator: note.source_quote
            ? `我的笔记原文：${note.source_quote.slice(0, 80)}`
            : draft.source_label || "用户自有笔记",
        };

        db.prepare(
          `INSERT INTO concepts (
            concept_id, pack_id, exam_scope_id, chapter, title,
            quick_card_json, stage_tags_json, importance_level,
            importance_weight, disputed_or_missing, family_ids_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          conceptId,
          USER_CUSTOM_PACK_ID,
          settings.active_exam_scope_id,
          chapter,
          note.concept_title,
          JSON.stringify(quickCard),
          JSON.stringify(["stage2_notes", "stage3_practice"]),
          "core",
          1.0,
          0,
          JSON.stringify([familyId]),
        );

        db.prepare(
          `INSERT INTO question_families (
            family_id, pack_id, concept_id, title, compatible_types_json
          ) VALUES (?, ?, ?, ?, ?)`,
        ).run(
          familyId,
          USER_CUSTOM_PACK_ID,
          conceptId,
          note.concept_title,
          JSON.stringify(["subjective", "objective"]),
        );

        // Also persist a readable note in user_notes so it appears in personal notes & Markdown export!
        const noteId = `note-std-${suffix}`;
        const noteContent = [
          `【3 分钟速查】${note.summary_3min}`,
          note.formulas.length > 0 ? `【核心公式】${note.formulas.join("；")}` : "",
          note.conditions.length > 0 ? `【成立条件】${note.conditions.join("；")}` : "",
          note.boundaries.length > 0 ? `【边界与易混点】${note.boundaries.join("；")}` : "",
          note.counter_example ? `【典型反例】${note.counter_example}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        db.prepare(
          `INSERT INTO user_notes (
            note_id, user_alias, exam_scope_id, concept_id,
            title, content, note_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(
          noteId,
          userAlias,
          settings.active_exam_scope_id,
          conceptId,
          `[标准化笔记] ${note.concept_title}`,
          noteContent,
          clock.now,
          clock.now,
        );
        syncNoteFts(db, {
          note_id: noteId,
          user_alias: userAlias,
          concept_id: conceptId,
          title: `[标准化笔记] ${note.concept_title}`,
          content: noteContent,
        });
        savedNoteIds.push(noteId);
      }

      const fallbackConceptId = savedConceptIds[0];
      const findConceptAndFamily = (title: string) => {
        const cid = conceptIdByTitle.get(title) ?? fallbackConceptId;
        const fam = db
          .prepare("SELECT family_id FROM question_families WHERE concept_id = ? LIMIT 1")
          .get(cid) as { family_id: string };
        return { conceptId: cid, familyId: fam.family_id };
      };

      const itemRights = JSON.stringify({
        allow_display: true,
        allow_external_processing: true,
        allow_training: false,
      });

      // Save subjective exercises + rubric points + optional sealed retest variant
      for (const q of draft.subjective_exercises ?? []) {
        const { conceptId, familyId } = findConceptAndFamily(q.concept_title);
        const qSuffix = randomUUID().slice(0, 8).toUpperCase();
        const qId = `Q-NOTE-${qSuffix}`;
        savedQuestionIds.push(qId);

        db.prepare(
          `INSERT INTO question_items (
            question_id, pack_id, family_id, concept_id, question_version,
            question_type, role, stem, options_json, correct_option,
            reference_answer, outline_hints_json, rights_json,
            provenance_type, provenance_version, rubric_version, status, errata_version
          ) VALUES (?, ?, ?, ?, '1.0.0', 'subjective', 'initial', ?, NULL, NULL, ?, ?, ?, 'original', 'note-v1', 'rubric-note-v1', 'active', NULL)`,
        ).run(
          qId,
          USER_CUSTOM_PACK_ID,
          familyId,
          conceptId,
          q.stem,
          q.reference_answer || "请对照你的标准化笔记核对要点。",
          JSON.stringify(q.outline_hints ?? []),
          itemRights,
        );

        const rubrics = q.rubric_points ?? [];
        rubrics.forEach((rp, idx) => {
          const spId = `pt.note.${qSuffix.toLowerCase()}.${idx + 1}`;
          db.prepare(
            `INSERT INTO rubric_points (
              id, question_id, stable_point_id, rubric_version, title,
              rule_text, weight, required, accept_examples_json,
              reject_examples_json, evidence_locator, remediation_text, order_index
            ) VALUES (?, ?, ?, 'rubric-note-v1', ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
          ).run(
            `rp-${qSuffix}-${idx + 1}`,
            qId,
            spId,
            rp.title,
            rp.rule_text,
            rp.weight,
            JSON.stringify(rp.accept_examples ?? []),
            JSON.stringify(rp.reject_examples ?? []),
            draft.source_label || "用户自有笔记",
            rp.remediation_text || "回看标准化笔记补齐该要点。",
            idx + 1,
          );
        });

        // Optional sealed retest variant
        if (q.retest_variant?.stem) {
          const vId = `${qId}-V1`;
          db.prepare(
            `INSERT INTO question_items (
              question_id, pack_id, family_id, concept_id, question_version,
              question_type, role, stem, options_json, correct_option,
              reference_answer, outline_hints_json, rights_json,
              provenance_type, provenance_version, rubric_version, status, errata_version
            ) VALUES (?, ?, ?, ?, '1.0.0', 'subjective', 'sealed_variant', ?, NULL, NULL, ?, ?, ?, 'original_variant', 'note-v1', 'rubric-note-v1', 'active', NULL)`,
          ).run(
            vId,
            USER_CUSTOM_PACK_ID,
            familyId,
            conceptId,
            q.retest_variant.stem,
            q.retest_variant.reference_answer || q.reference_answer,
            JSON.stringify(q.outline_hints ?? []),
            itemRights,
          );
          rubrics.forEach((rp, idx) => {
            const spId = `pt.note.${qSuffix.toLowerCase()}.${idx + 1}`;
            db.prepare(
              `INSERT INTO rubric_points (
                id, question_id, stable_point_id, rubric_version, title,
                rule_text, weight, required, accept_examples_json,
                reject_examples_json, evidence_locator, remediation_text, order_index
              ) VALUES (?, ?, ?, 'rubric-note-v1', ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
            ).run(
              `rp-${qSuffix}-v1-${idx + 1}`,
              vId,
              spId,
              rp.title,
              rp.rule_text,
              rp.weight,
              JSON.stringify(rp.accept_examples ?? []),
              JSON.stringify(rp.reject_examples ?? []),
              draft.source_label || "用户自有笔记",
              rp.remediation_text || "回看标准化笔记补齐该要点。",
              idx + 1,
            );
          });
        }
      }

      // Save objective multiple-choice exercises
      for (const oq of draft.objective_exercises ?? []) {
        const { conceptId, familyId } = findConceptAndFamily(oq.concept_title);
        const oqSuffix = randomUUID().slice(0, 8).toUpperCase();
        const oqId = `Q-NOTE-OBJ-${oqSuffix}`;
        savedQuestionIds.push(oqId);

        db.prepare(
          `INSERT INTO question_items (
            question_id, pack_id, family_id, concept_id, question_version,
            question_type, role, stem, options_json, correct_option,
            reference_answer, outline_hints_json, rights_json,
            provenance_type, provenance_version, rubric_version, status, errata_version
          ) VALUES (?, ?, ?, ?, '1.0.0', 'objective', 'micro_check', ?, ?, ?, ?, '[]', ?, 'original', 'note-v1', 'rubric-note-v1', 'active', NULL)`,
        ).run(
          oqId,
          USER_CUSTOM_PACK_ID,
          familyId,
          conceptId,
          oq.stem,
          JSON.stringify(oq.options),
          oq.correct_option,
          oq.reference_answer || "对照标准化笔记复核本题解析。",
          itemRights,
        );
      }

      refreshUserCustomPackCounts(db);
      rebuildContentFts(db);
    });

    tx();

    return {
      ok: true,
      savedConceptIds,
      savedNoteIds,
      savedQuestionIds,
      savedSets: listUserGeneratedSets(db),
    };
  }

  const sourceMode = body.sourceMode === "topic" ? "topic" : "note";
  const rawText = (body.rawText ?? "").trim();
  const topicList = Array.from(
    new Set((body.topicList ?? []).map((t) => String(t).trim()).filter(Boolean)),
  ).slice(0, 12);
  const topicFocus: TopicFocusMode = body.topicFocus ?? "balanced";
  const difficulty: TopicDifficulty = body.difficulty ?? "exam_standard";

  const extracted =
    sourceMode === "topic"
      ? topicList.map((title, idx) => ({
          id: `topic-${idx + 1}`,
          title,
          excerpt: title,
          charCount: title.length,
          hasFormula: false,
          formulas: [],
          suggestedSelected: true,
        }))
      : extractConceptsFromNoteText(rawText, body.fileName);

  const selectedConcepts =
    sourceMode === "topic"
      ? topicList
      : body.selectedConcepts && body.selectedConcepts.length > 0
        ? body.selectedConcepts
        : extracted.filter((c) => c.suggestedSelected).map((c) => c.title);
  const questionCount = body.questionCount ?? 4;
  const includeSubjective = body.includeSubjective ?? true;
  const includeObjective = body.includeObjective ?? true;
  const bookEdition = (body.bookEdition || "").trim() || studio.defaultBookEdition;

  const messages =
    sourceMode === "topic"
      ? buildTopicGenerationMessages({
          topicList: selectedConcepts,
          bookEdition,
          scopeLabel: studio.scopeLabel,
          topicFocus,
          difficulty,
          questionCount,
          includeSubjective,
          includeObjective,
        })
      : buildNoteGenerationMessages({
          rawText,
          selectedConcepts,
          bookEdition,
          scopeLabel: studio.scopeLabel,
          questionCount,
          includeSubjective,
          includeObjective,
        });

  if (body.action === "extract") {
    if (sourceMode === "topic" && selectedConcepts.length === 0) {
      throw new Error("请先勾选或输入至少 1 个心理学考点/主题");
    }
    const promptCombined = `${messages[0].content}\n\n${messages[1].content}`;
    const estimate = estimateTokensAndCost(
      sourceMode === "topic" ? promptCombined : rawText,
      settings.byok_endpoint_url,
      settings.byok_provider,
    );
    return {
      ok: true,
      sourceMode,
      extracted,
      charCount: sourceMode === "topic" ? promptCombined.length : rawText.length,
      scopeLabel: studio.scopeLabel,
      bookEdition,
      estimate,
      promptText: promptCombined,
    };
  }

  if (body.action === "preview") {
    const secret = loadByokSecret(repoRoot);
    const decision = evaluateOutboundConsent({
      byokEnabled: settings.byok_enabled,
      offlineMode: settings.byok_offline_mode,
      hasConfiguredKey: Boolean(secret?.apiKey),
      userConfirmed: Boolean(body.userConfirmed),
      contentPackAllowExternal: true, // Strictly user's own notes or user-picked topic titles (never protected pack text)
      sourceLabel:
        sourceMode === "topic"
          ? "按主题/考点出题（免笔记，仅发主题标题）"
          : body.fileName
            ? `用户上传笔记：${body.fileName}`
            : "用户粘贴笔记",
      conceptIds: selectedConcepts,
      selectedScope: settings.active_exam_scope_id,
      fields:
        sourceMode === "topic"
          ? ["selected_topic_titles", "exam_scope", "book_edition", "topic_focus", "difficulty"]
          : ["user_uploaded_notes", "selected_concept_titles", "book_edition"],
      payloadText: sourceMode === "topic" ? messages[1].content : rawText,
      provider: settings.byok_provider,
      endpointUrl: settings.byok_endpoint_url,
      model: settings.byok_model,
    });
    return {
      ok: true,
      ...decision,
      questionCount,
      promptText: `${messages[0].content}\n\n${messages[1].content}`,
    };
  }

  if (body.action === "generate_offline") {
    if (sourceMode === "topic") {
      if (selectedConcepts.length === 0) {
        throw new Error("请先勾选或输入至少 1 个心理学考点/主题");
      }
      const draft = generateOfflineTopicDraft({
        topicList: selectedConcepts,
        bookEdition,
        topicFocus,
        difficulty,
        questionCount,
        includeSubjective,
        includeObjective,
      });
      return {
        ok: true,
        mode: "offline_topic",
        draft,
        guardAudit: auditNoteGenerationDraft(draft),
        promptText: `${messages[0].content}\n\n${messages[1].content}`,
      };
    }
    if (!rawText) throw new Error("请先上传笔记文件或粘贴笔记内容");
    const draft = generateOfflineLocalDraft({
      rawText,
      selectedConcepts,
      allExtracted: extracted,
      questionCount,
      includeSubjective,
      includeObjective,
      bookEdition,
    });
    return {
      ok: true,
      mode: "offline",
      draft,
      guardAudit: auditNoteGenerationDraft(draft),
      promptText: `${messages[0].content}\n\n${messages[1].content}`,
    };
  }

  if (body.action === "import_ai_result") {
    const aiOut = (body.aiRawOutput ?? "").trim();
    if (!aiOut) throw new Error("请粘贴 AI 返回的生成结果");
    const draft = parseNoteGenerationOutput(
      aiOut,
      extracted,
      sourceMode === "topic"
        ? "免笔记按主题出题（外部 AI）"
        : body.fileName
          ? `用户笔记（${body.fileName}）`
          : "用户自有笔记",
    );
    return {
      ok: true,
      mode: sourceMode === "topic" ? "imported_ai_topic" : "imported_ai",
      draft,
      guardAudit: auditNoteGenerationDraft(draft),
    };
  }

  if (body.action === "generate_byok") {
    if (sourceMode === "topic" && selectedConcepts.length === 0) {
      throw new Error("请先勾选或输入至少 1 个心理学考点/主题");
    }
    if (sourceMode === "note" && !rawText) {
      throw new Error("请先上传笔记文件或粘贴笔记内容");
    }
    const runRes = await executeSingleTurnByok(
      {
        byokEnabled: settings.byok_enabled,
        offlineMode: settings.byok_offline_mode,
        userConfirmed: Boolean(body.userConfirmed),
        contentPackAllowExternal: true, // Strictly user's own notes or topic titles only
        sourceLabel:
          sourceMode === "topic"
            ? "免笔记按主题出题（仅发主题标题）"
            : body.fileName
              ? `用户笔记：${body.fileName}`
              : "用户自有笔记",
        conceptIds: selectedConcepts,
        selectedScope: settings.active_exam_scope_id,
        fields:
          sourceMode === "topic"
            ? ["selected_topic_titles", "exam_scope", "book_edition", "topic_focus", "difficulty"]
            : ["user_uploaded_notes", "selected_concept_titles", "book_edition"],
        payloadText: sourceMode === "topic" ? messages[1].content : rawText,
        provider: settings.byok_provider,
        endpointUrl: settings.byok_endpoint_url,
        model: settings.byok_model,
      },
      {
        repoRoot,
        fetchImpl: options.fetchImpl,
        customMessages: messages,
      },
    );

    if (!runRes.executed || !runRes.outputText) {
      return {
        ok: false,
        executed: false,
        fallbackToLocal: true,
        reasons: runRes.reasons,
        error: runRes.error,
        disclosure: runRes.disclosure,
      };
    }

    const draft = parseNoteGenerationOutput(
      runRes.outputText,
      extracted,
      sourceMode === "topic"
        ? "免笔记按主题出题（BYOK）"
        : body.fileName
          ? `用户笔记（${body.fileName}）`
          : "用户自有笔记",
    );
    return {
      ok: true,
      executed: true,
      mode: sourceMode === "topic" ? "byok_topic" : "byok",
      draft,
      guardAudit: auditNoteGenerationDraft(draft),
      disclosure: runRes.disclosure,
    };
  }

  throw new Error("未知的笔记生成操作");
}
