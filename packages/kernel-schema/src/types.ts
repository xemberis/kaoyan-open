export type SubjectGroup = "psychology" | "english";

export type RouteStatus = "verified_school" | "generic_only" | "hold";
export type BookDesignationStatus =
  | "designated"
  | "explicitly_not_designated"
  | "not_yet_verified";

export type ImportanceLevel = "core" | "standard" | "extension" | "unclassified";

export type QuestionType = "subjective" | "objective";
export type QuestionRole = "initial" | "sealed_variant" | "micro_check";
export type QuestionStatus = "active" | "frozen" | "retired";

export type EventSource =
  | "reading_flag"
  | "note_diff"
  | "objective_distractor"
  | "objective_correct"
  | "vocab_card_review"
  | "subjective_attempt"
  | "mock_exam"
  | "retest_interview";

export type AttemptRole = "initial" | "retest" | "assisted_append" | "mock_exam";
export type InputMode = "full_text" | "outline" | "paper_self_check";
export type AttemptStatus = "draft" | "submitted" | "skipped";

export type PointVerdict = "hit" | "missed" | "pending";
export type JudgeSource =
  | "self_eval"
  | "verified_rubric"
  | "ocr_fix"
  | "regrade_override"
  | "errata_recalc";
export type RevisionType =
  | "initial"
  | "ocr_fix"
  | "regrade"
  | "dispute_resolved"
  | "errata";

export type RetestSource = "evidence_retest" | "self_review" | "fsrs_daily";
export type RetestStatus =
  | "scheduled"
  | "dispatched"
  | "completed"
  | "missed_dispatch"
  | "absent"
  | "replaced"
  | "paused"
  | "cancelled";

export type StudyStageId =
  | "stage0_school"
  | "stage1_reading"
  | "stage2_notes"
  | "stage3_practice"
  | "stage4_recite"
  | "stage5_sprint"
  | "stage6_retest";

export interface ContentPackRights {
  allow_display: boolean;
  allow_in_app_forward: boolean;
  allow_external_processing: boolean;
  allow_training: boolean;
}

export interface ContentPackCounts {
  exam_scopes: number;
  concepts: number;
  question_families: number;
  initial_questions: number;
  sealed_variants: number;
  micro_checks: number;
  total_questions: number;
  rubric_points: number;
}

export interface ContentPackManifest {
  pack_id: string;
  pack_version: string;
  schema_version: string;
  subject_group: SubjectGroup;
  title: string;
  optional_flag: boolean;
  demo_placeholder?: boolean;
  license: string;
  source_note: string;
  counts: ContentPackCounts;
  rights: ContentPackRights;
  checksum_sha256: string;
}

export interface ExamScopeRecord {
  exam_scope_id: string;
  year: number;
  school_code: string;
  school_name: string;
  major_direction: string;
  exam_code: string;
  syllabus_version: string;
  book_designation_status: BookDesignationStatus;
  textbook_edition: string;
  applicable_chapters: string[];
  past_exam_provenance: string;
  verified_date: string;
  material_rights: string;
  source_locator: string;
  evidence_type: string;
  route_status: RouteStatus;
  change_or_revoke_reason: string | null;
  notes?: string;
}

export interface QuickCard {
  summary_3min: string;
  formulas: string[];
  conditions: string[];
  boundaries: string[];
  common_confusions: string[];
  counter_example: string;
  evidence_locator: string;
}

export interface ConceptRecord {
  concept_id: string;
  pack_id: string;
  exam_scope_id?: string;
  chapter: string;
  title: string;
  importance_level: ImportanceLevel;
  importance_weight: number;
  disputed_or_missing: boolean;
  stage_tags: StudyStageId[];
  family_ids: string[];
  quick_card: QuickCard;
}

export interface QuestionItemRecord {
  question_id: string;
  pack_id: string;
  family_id: string;
  concept_id: string;
  question_version: string;
  question_type: QuestionType;
  role: QuestionRole;
  stem: string;
  options?: string[];
  correct_option?: string;
  reference_answer: string;
  outline_hints: string[];
  rights: {
    allow_display: boolean;
    allow_external_processing: boolean;
    allow_training: boolean;
  };
  provenance_type: "original" | "original_variant" | "textbook_excerpt" | "past_exam" | "recall";
  provenance_version: string;
  rubric_version: string;
  status: QuestionStatus;
  errata_version: string | null;
}

export interface RubricPointRecord {
  id?: string;
  question_id: string;
  stable_point_id: string;
  rubric_version: string;
  title: string;
  rule_text: string;
  weight: number | null;
  required: boolean;
  accept_examples: string[];
  reject_examples: string[];
  evidence_locator: string;
  remediation_text: string;
  order_index: number;
}

export interface ContentPackBundle {
  manifest: ContentPackManifest;
  examScopes: ExamScopeRecord[];
  concepts: ConceptRecord[];
  questions: QuestionItemRecord[];
  rubrics: RubricPointRecord[];
}

export interface InstalledPackRow {
  pack_id: string;
  pack_version: string;
  schema_version: string;
  subject_group: SubjectGroup;
  title: string;
  optional_flag: number;
  demo_placeholder: number;
  license: string;
  source_note: string;
  counts_json: string;
  rights_json: string;
  checksum_sha256: string;
  enabled: number;
  installed_at: number;
}

export interface DeletionTombstone {
  tombstone_id: string;
  entity_type: string;
  entity_id: string;
  deleted_at: number;
  reason: string;
  user_alias: string;
}

export interface UserNoteRecord {
  note_id: string;
  user_alias: string;
  exam_scope_id: string;
  concept_id: string | null;
  title: string;
  content: string;
  note_version: number;
  created_at: number;
  updated_at: number;
}

export interface PracticeAttemptInput {
  user_alias: string;
  exam_scope_id: string;
  question_id: string;
  question_version?: string;
  pack_version?: string;
  rubric_version?: string;
  attempt_role: AttemptRole;
  input_mode: InputMode;
  answer_text: string;
  submission_id: string;
  started_at: number;
  submitted_at: number;
  first_answer_viewed_at: number | null;
  hint_used: boolean;
  seen_before: boolean;
  status: AttemptStatus;
  schedule_id?: string | null;
}

export interface AttemptDraftRecord {
  draft_key: string;
  user_alias: string;
  question_id: string;
  schedule_id: string | null;
  input_mode: "full_text" | "outline";
  answer_text: string;
  hint_used: boolean;
  seen_before: boolean;
  highlights: string[];
  strikethroughs: string[];
  updated_at: number;
}

export interface PointReminderRecord {
  reminder_id: string;
  user_alias: string;
  stable_point_id: string;
  concept_id: string | null;
  content: string;
  updated_at: number;
}

export interface PackUpgradeDiffPreview {
  pack_id: string;
  isUpgrade: boolean;
  oldVersion: string | null;
  newVersion: string;
  addedConcepts: string[];
  updatedConcepts: string[];
  removedConcepts: string[];
  addedQuestions: string[];
  updatedQuestions: string[];
  removedQuestions: string[];
  updatedRubrics: number;
  sameVersionChangedQuestionIds: string[];
  protectedUserCounts: {
    notes: number;
    reminders: number;
    attempts: number;
    judgments: number;
    tombstones: number;
  };
}

export interface ExportBundle {
  format: "kaoyan-open-backup-v1";
  schema_version: string;
  exported_at: number;
  user_alias: string;
  installed_packs: Array<{
    pack_id: string;
    pack_version: string;
    checksum_sha256: string;
    enabled: boolean;
  }>;
  data: {
    stage_events: Record<string, unknown>[];
    practice_attempts: Record<string, unknown>[];
    attempt_conflicts: Record<string, unknown>[];
    point_judgments: Record<string, unknown>[];
    mastery_ledger: Record<string, unknown>[];
    retest_schedules: Record<string, unknown>[];
    deletion_tombstones: DeletionTombstone[];
    user_notes: UserNoteRecord[];
    point_reminders?: PointReminderRecord[];
    study_sessions_log: Record<string, unknown>[];
    app_settings: Record<string, unknown>[];
    vocab_progress?: Record<string, unknown>[];
    custom_pack?: {
      pack: Record<string, unknown> | null;
      concepts: Record<string, unknown>[];
      question_families: Record<string, unknown>[];
      question_items: Record<string, unknown>[];
      rubric_points: Record<string, unknown>[];
      sealed_variants_envelope?: {
        alg: "aes-256-gcm";
        salt: string;
        iv: string;
        tag: string;
        ciphertext: string;
      };
    };
  };
  checksum_sha256: string;
}

export interface RestorePreviewResult {
  valid: boolean;
  errors: string[];
  legacyChecksumCompat?: boolean;
  staleBackupWarning: boolean;
  staleReason: string | null;
  tombstoneCountMerged: number;
  filteredByTombstone: Array<{ entity_type: string; entity_id: string; title?: string }>;
  newerLocalProtectedCount?: number;
  restorableCounts: {
    notes: number;
    attempts: number;
    judgments: number;
    schedules: number;
    events: number;
    ledger: number;
    conflicts?: number;
    reminders?: number;
    settings?: number;
    vocab_progress?: number;
    custom_questions?: number;
  };
  notesPreview: Array<{
    note_id: string;
    title: string;
    updated_at: number;
    blockedByTombstone: boolean;
    alreadyPresent?: boolean;
    newerLocalExists?: boolean;
    localUpdatedAt?: number | null;
  }>;
}
