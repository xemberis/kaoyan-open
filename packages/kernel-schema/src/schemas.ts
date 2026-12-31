import { z } from "zod";

export const ERROR_TAGS = [
  "E1_KNOWLEDGE_GAP",
  "E2_TERM_MAPPING",
  "E3_BOUNDARY_FLIP",
  "E4_INFERENCE_GAP",
  "E5_UNFORCED_SLIP",
] as const;

export type ErrorTag = (typeof ERROR_TAGS)[number];

export const ERROR_TAG_LABELS: Record<ErrorTag, { short: string; label: string; hint: string }> = {
  E1_KNOWLEDGE_GAP: {
    short: "E1 盲区",
    label: "知识/目录盲区",
    hint: "未想起该条核心定义或要点",
  },
  E2_TERM_MAPPING: {
    short: "E2 术语",
    label: "术语映射缺口",
    hint: "意思接近但漏了标准学术术语",
  },
  E3_BOUNDARY_FLIP: {
    short: "E3 边界",
    label: "概念边界写反",
    hint: "成立条件、适用范围或因果方向写反",
  },
  E4_INFERENCE_GAP: {
    short: "E4 推断",
    label: "最后一公里断层",
    hint: "写出概念但未落到题干情境的推演",
  },
  E5_UNFORCED_SLIP: {
    short: "E5 审题",
    label: "审题与手滑损耗",
    hint: "漏看限定词、否定词或笔误",
  },
};

export const STUDY_STAGE_IDS = [
  "stage0_school",
  "stage1_reading",
  "stage2_notes",
  "stage3_practice",
  "stage4_recite",
  "stage5_sprint",
  "stage6_retest",
] as const;

export const ALLOWED_SETTING_KEYS = new Set<string>([
  "study_stage",
  "active_exam_scope_id",
  "daily_budget_minutes",
  "pause_new_questions",
  "clock_offset_hours",
  "last_visited_path",
  "last_question_id",
  "byok_enabled",
  "byok_offline_mode",
  "byok_provider",
  "byok_endpoint_url",
  "byok_model",
  "exam_date",
  "easy_days",
  "onboarding_dismissed",
  "deload_max_items",
  "deload_undo_snapshot",
  "last_backup_at",
  "vocab_daily_limit",
]);

export const SettingsPatchSchema = z
  .object({
    study_stage: z.enum(STUDY_STAGE_IDS).optional(),
    active_exam_scope_id: z.string().min(1).max(120).optional(),
    daily_budget_minutes: z.number().int().min(5).max(360).optional(),
    pause_new_questions: z.boolean().optional(),
    clock_offset_hours: z.number().min(-720).max(2400).optional(),
    last_visited_path: z.string().min(1).max(200).optional(),
    last_question_id: z.string().max(120).nullable().optional(),
    byok_enabled: z.boolean().optional(),
    byok_offline_mode: z.boolean().optional(),
    byok_provider: z.string().min(1).max(80).optional(),
    byok_endpoint_url: z.string().min(1).max(500).optional(),
    byok_model: z.string().min(1).max(120).optional(),
    exam_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "考期格式需为 YYYY-MM-DD")
      .nullable()
      .optional(),
    easy_days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    onboarding_dismissed: z.boolean().optional(),
    deload_max_items: z.number().int().min(1).max(10).nullable().optional(),
    deload_undo_snapshot: z.unknown().nullable().optional(),
    last_backup_at: z.number().int().nonnegative().nullable().optional(),
    vocab_daily_limit: z.number().int().min(5).max(200).optional(),
  })
  .strict();

export const PracticeAttemptInputSchema = z.object({
  question_id: z.string().min(1).max(120),
  question_version: z.string().min(1).max(120).optional(),
  pack_version: z.string().min(1).max(120).optional(),
  rubric_version: z.string().min(1).max(120).optional(),
  attempt_role: z.enum(["initial", "retest", "assisted_append", "mock_exam"]).optional(),
  input_mode: z.enum(["full_text", "outline", "paper_self_check"]).optional(),
  answer_text: z.string().max(20000),
  submission_id: z.string().uuid("submission_id 必须为合法 UUID v4"),
  started_at: z.number().int().optional(),
  first_answer_viewed_at: z.number().int().nullable().optional(),
  hint_used: z.boolean().optional(),
  seen_before: z.boolean().optional(),
  status: z.enum(["draft", "submitted", "skipped"]).optional(),
  schedule_id: z.string().max(120).nullable().optional(),
});

export const PracticeDraftInputSchema = z.object({
  question_id: z.string().min(1).max(120),
  schedule_id: z.string().max(120).nullable().optional(),
  input_mode: z.enum(["full_text", "outline"]).default("full_text"),
  answer_text: z.string().max(20000).default(""),
  hint_used: z.boolean().default(false),
  seen_before: z.boolean().default(false),
  highlights: z.array(z.string().max(200)).max(30).default([]),
  strikethroughs: z.array(z.string().max(200)).max(30).default([]),
});

export const PracticeJudgeInputSchema = z.object({
  attempt_id: z.string().min(1).max(120),
  judge_source: z.enum(["self_eval", "verified_rubric", "ocr_fix", "regrade_override"]),
  revision_type: z
    .enum(["initial", "ocr_fix", "regrade", "dispute_resolved", "errata"])
    .optional(),
  force_counts_only: z.boolean().optional(),
  points: z
    .array(
      z.object({
        stable_point_id: z.string().min(1).max(160),
        verdict: z.enum(["hit", "missed", "pending"]),
        answer_excerpt: z.string().max(2000).optional(),
        reason_note: z.string().max(1000).optional(),
        error_tag: z.enum(ERROR_TAGS).nullable().optional(),
        personal_reminder: z.string().max(500).optional(),
      }),
    )
    .min(1),
});

export const ResolvePendingInputSchema = z.object({
  attempt_id: z.string().min(1).max(120),
  stable_point_id: z.string().min(1).max(160),
  verdict: z.enum(["hit", "missed"]),
  judge_source: z
    .enum(["regrade_override", "ocr_fix", "verified_rubric"])
    .default("regrade_override"),
  revision_type: z
    .enum(["regrade", "dispute_resolved", "ocr_fix", "errata"])
    .default("regrade"),
  reason_note: z.string().max(1000).default("复盘页就地核定"),
  answer_excerpt: z.string().max(2000).optional(),
  error_tag: z.enum(ERROR_TAGS).nullable().optional(),
});

export const ResolveConflictInputSchema = z.object({
  conflict_id: z.string().min(1).max(120),
  choice: z.enum(["keep_existing", "adopt_incoming", "keep_both"]),
});

export const NoteUpsertInputSchema = z.object({
  note_id: z.string().min(1).max(120).optional(),
  concept_id: z.string().max(120).nullable().optional(),
  title: z.string().trim().min(1, "笔记标题不能为空").max(200),
  content: z.string().trim().min(1, "笔记正文不能为空").max(20000),
});

export const StudyEventInputSchema = z.object({
  concept_id: z.string().min(1).max(120),
  event_source: z.enum([
    "reading_flag",
    "note_diff",
    "objective_distractor",
    "objective_correct",
    "vocab_card_review",
    "retest_interview",
  ]),
  payload: z.record(z.string(), z.unknown()).optional(),
  exam_scope_id: z.string().max(120).optional(),
});

export const QrResolveInputSchema = z.object({
  payload: z.string().max(4000),
});

export const QrSelfCheckInputSchema = z.object({
  question_id: z.string().min(1).max(120),
  question_version: z.string().min(1).max(120).optional(),
  pack_version: z.string().min(1).max(120).optional(),
  rubric_version: z.string().min(1).max(120).optional(),
  submission_id: z.string().uuid().optional(),
  answer_summary: z.string().max(4000).optional(),
  points: z
    .array(
      z.object({
        stable_point_id: z.string().min(1).max(160),
        verdict: z.enum(["hit", "missed", "pending"]),
        error_tag: z.enum(ERROR_TAGS).nullable().optional(),
      }),
    )
    .min(1),
});

export const DeloadActionInputSchema = z.object({
  action: z.enum(["pause_new", "resume_new", "top_two", "reschedule", "undo_reschedule"]),
});

export const ByokActionInputSchema = z.object({
  action: z.enum(["config", "save_key", "clear_key", "test_connection", "preview", "run"]),
  enabled: z.boolean().optional(),
  offlineMode: z.boolean().optional(),
  provider: z.string().max(80).optional(),
  endpointUrl: z.string().max(500).optional(),
  model: z.string().max(120).optional(),
  apiKey: z.string().max(500).optional(),
  sourceType: z.enum(["content_pack", "user_note"]).optional(),
  packId: z.string().max(120).optional(),
  conceptIds: z.array(z.string().max(120)).max(20).optional(),
  noteIds: z.array(z.string().max(120)).max(20).optional(),
  fields: z.array(z.string().max(80)).max(20).optional(),
  payloadText: z.string().max(30000).optional(),
  userConfirmed: z.boolean().optional(),
});

export const PackActionInputSchema = z.object({
  action: z.enum(["scan", "toggle", "preview_diff", "import"]),
  pack_id: z.string().max(120).optional(),
  enabled: z.boolean().optional(),
  bundle: z.unknown().optional(),
  autoComputeChecksum: z.boolean().optional(),
});

export const RestoreActionInputSchema = z.object({
  action: z.enum(["preview", "apply"]),
  bundle: z.unknown(),
  excludeNoteIds: z.array(z.string().max(120)).optional(),
  overwriteNewerNoteIds: z.array(z.string().max(120)).optional(),
});

export const DiagnosticsActionInputSchema = z.object({
  action: z.enum(["verify_packs", "clean_caches", "rebuild_fts"]),
});

export const NoteGenerateInputSchema = z.object({
  action: z.enum([
    "extract",
    "preview",
    "generate_byok",
    "import_ai_result",
    "generate_offline",
    "save_to_library",
    "delete_set",
  ]),
  sourceMode: z.enum(["note", "topic"]).optional(),
  topicList: z.array(z.string().min(1).max(120)).max(12).optional(),
  topicFocus: z
    .enum(["balanced", "boundary_compare", "experiment_design", "stats_method", "application"])
    .optional(),
  difficulty: z.enum(["foundation", "exam_standard", "challenge"]).optional(),
  rawText: z.string().max(40000).optional(),
  fileName: z.string().max(160).optional(),
  bookEdition: z.string().max(160).optional(),
  chapterLabel: z.string().max(120).optional(),
  selectedConcepts: z.array(z.string().max(120)).max(20).optional(),
  questionCount: z.number().int().min(1).max(10).optional(),
  includeSubjective: z.boolean().optional(),
  includeObjective: z.boolean().optional(),
  userConfirmed: z.boolean().optional(),
  aiRawOutput: z.string().max(80000).optional(),
  draftResult: z.unknown().optional(),
  conceptId: z.string().max(160).optional(),
});

export const VocabReviewInputSchema = z.object({
  word_id: z.string().min(1).max(80),
  rating: z.enum(["again", "hard", "good", "easy"]),
  pack_id: z.string().min(1).max(120).optional(),
  pack_version: z.string().min(1).max(80).optional(),
  pack_checksum: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

export const VocabPackActionInputSchema = z.object({
  action: z.enum(["mount", "toggle"]),
  pack_id: z.string().min(1).max(120),
  enabled: z.boolean().optional(),
});

export const ReviewAiAuditInputSchema = z.object({
  text: z.string().min(1).max(30000),
});
