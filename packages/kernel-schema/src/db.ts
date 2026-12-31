import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  rebuildContentFts,
  removeNoteFts,
  runVersionedMigrations,
  syncNoteFts,
} from "./migrations";
import {
  loadPackBundleFromDir,
  PackValidationError,
  validateContentPack,
} from "./pack-validator";
import type {
  AttemptDraftRecord,
  ContentPackBundle,
  ContentPackCounts,
  DeletionTombstone,
  InstalledPackRow,
  PackUpgradeDiffPreview,
  PointReminderRecord,
  PracticeAttemptInput,
  QuestionItemRecord,
} from "./types";

export const DEFAULT_LOCAL_DB_REL = path.join("data-local", "kaoyan-open.sqlite");
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class IsolatedDbRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IsolatedDbRequiredError";
  }
}

export class PracticeContentChangedError extends Error {
  constructor(message = "题目所在内容包已停用或更新，请刷新练习页后重试。") {
    super(message);
    this.name = "PracticeContentChangedError";
  }
}

export class ConflictError extends Error {
  public readonly statusCode = 409;
  constructor(
    message: string,
    public readonly conflictId: string,
    public readonly existingAttemptId: string,
  ) {
    super(message);
    this.name = "ConflictError";
  }
}

export function getDefaultDbPath(repoRoot = process.cwd()): string {
  return path.resolve(repoRoot, DEFAULT_LOCAL_DB_REL);
}

export function openDatabase(
  explicitPath?: string,
  options: { repoRoot?: string } = {},
): Database.Database {
  const repoRoot = options.repoRoot ?? process.cwd();
  const isTestEnv =
    process.env.NODE_ENV === "test" ||
    process.env.KAOYAN_OPEN_TEST_MODE === "1";

  const defaultProdPath = getDefaultDbPath(repoRoot);
  const resolvedInput = explicitPath ?? process.env.KAOYAN_OPEN_DB_PATH;

  if (isTestEnv) {
    if (!resolvedInput || resolvedInput.trim() === "") {
      throw new IsolatedDbRequiredError(
        "测试模式必须显式提供隔离数据库路径 (explicitPath 或 KAOYAN_OPEN_DB_PATH)，禁止回退至正式库。",
      );
    }
    if (resolvedInput !== ":memory:") {
      const targetResolved = path.resolve(resolvedInput);
      if (targetResolved.toLowerCase() === defaultProdPath.toLowerCase()) {
        throw new IsolatedDbRequiredError(
          "测试模式禁止指向默认正式数据库路径，请提供独立隔离库路径。",
        );
      }
      if (fs.existsSync(targetResolved)) {
        const realTarget = fs.realpathSync(targetResolved);
        if (realTarget.toLowerCase() === defaultProdPath.toLowerCase()) {
          throw new IsolatedDbRequiredError(
            "检测到符号链接指向正式数据库，测试已拒绝执行。",
          );
        }
      }
    }
  }

  const finalPath = resolvedInput || defaultProdPath;
  if (finalPath !== ":memory:") {
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  }

  const db = new Database(finalPath);
  if (finalPath !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("cache_size = -16000");
  runMigrations(db);
  return db;
}

export function runMigrations(db: Database.Database): void {
  runVersionedMigrations(db);
}

export function previewPackUpgradeDiff(
  db: Database.Database,
  bundle: ContentPackBundle,
): PackUpgradeDiffPreview {
  const packId = bundle.manifest.pack_id;
  const existingPack = db
    .prepare("SELECT pack_version FROM content_packs WHERE pack_id = ?")
    .get(packId) as { pack_version: string } | undefined;
  const sameVersion = existingPack?.pack_version === bundle.manifest.pack_version;
  const sameVersionChanges = new Set<string>();

  const existingConcepts = new Map<string, string>();
  for (const r of db
    .prepare("SELECT concept_id, title || '|' || quick_card_json AS sig FROM concepts WHERE pack_id = ?")
    .all(packId) as Array<{ concept_id: string; sig: string }>) {
    existingConcepts.set(r.concept_id, r.sig);
  }

  const incomingConceptIds = new Set<string>();
  const addedConcepts: string[] = [];
  const updatedConcepts: string[] = [];
  for (const c of bundle.concepts) {
    incomingConceptIds.add(c.concept_id);
    const sig = `${c.title}|${JSON.stringify(c.quick_card)}`;
    if (!existingConcepts.has(c.concept_id)) addedConcepts.push(c.concept_id);
    else if (existingConcepts.get(c.concept_id) !== sig) updatedConcepts.push(c.concept_id);
  }
  const removedConcepts = [...existingConcepts.keys()].filter((id) => !incomingConceptIds.has(id));

  const questionContent = (stem: string, reference: string, options: string[], answer: string | null) =>
    JSON.stringify([stem, reference, options, answer]);
  const existingQuestions = new Map<string, { version: string; content: string }>();
  for (const r of db
    .prepare(`SELECT question_id, question_version, stem, reference_answer, options_json, correct_option
              FROM question_items WHERE pack_id = ?`)
    .all(packId) as Array<{ question_id: string; question_version: string; stem: string; reference_answer: string;
      options_json: string | null; correct_option: string | null }>) {
    existingQuestions.set(r.question_id, {
      version: r.question_version,
      content: questionContent(r.stem, r.reference_answer, JSON.parse(r.options_json ?? "[]"), r.correct_option),
    });
  }

  const incomingQuestionIds = new Set<string>();
  const addedQuestions: string[] = [];
  const updatedQuestions: string[] = [];
  for (const q of bundle.questions) {
    incomingQuestionIds.add(q.question_id);
    const old = existingQuestions.get(q.question_id);
    if (!old) {
      addedQuestions.push(q.question_id);
      continue;
    }
    const changed = old.content !== questionContent(q.stem, q.reference_answer, q.options ?? [], q.correct_option ?? null);
    if (changed || old.version !== q.question_version) updatedQuestions.push(q.question_id);
    if (sameVersion && changed) sameVersionChanges.add(q.question_id);
  }
  const removedQuestions = [...existingQuestions.keys()].filter((id) => !incomingQuestionIds.has(id));

  const rubricContent = (rule: string, weight: number | null, required: boolean, accepts: string[], rejects: string[]) =>
    JSON.stringify([rule, weight, required, accepts, rejects]);
  const rubricKey = (questionId: string, pointId: string) => JSON.stringify([questionId, pointId]);
  const existingRubrics = new Map<string, { questionId: string; version: string; content: string }>();
  for (const r of db
    .prepare(
      `SELECT rp.question_id, rp.stable_point_id, rp.rubric_version, rp.rule_text, rp.weight,
              rp.required, rp.accept_examples_json, rp.reject_examples_json
       FROM rubric_points rp
       JOIN question_items q ON q.question_id = rp.question_id
       WHERE q.pack_id = ?`,
    )
    .all(packId) as Array<{ question_id: string; stable_point_id: string; rubric_version: string; rule_text: string;
      weight: number | null; required: number; accept_examples_json: string; reject_examples_json: string }>) {
    existingRubrics.set(rubricKey(r.question_id, r.stable_point_id), {
      questionId: r.question_id,
      version: r.rubric_version,
      content: rubricContent(r.rule_text, r.weight, r.required === 1,
        JSON.parse(r.accept_examples_json), JSON.parse(r.reject_examples_json)),
    });
  }
  const removedRubrics = new Set(existingRubrics.keys());
  let updatedRubrics = 0;
  for (const r of bundle.rubrics) {
    const key = rubricKey(r.question_id, r.stable_point_id);
    const old = existingRubrics.get(key);
    const changed = !old || old.content !== rubricContent(r.rule_text, r.weight, r.required, r.accept_examples, r.reject_examples);
    removedRubrics.delete(key);
    if (changed || old?.version !== r.rubric_version) updatedRubrics += 1;
    if (sameVersion && changed && existingQuestions.has(r.question_id)) sameVersionChanges.add(r.question_id);
  }
  if (sameVersion) {
    for (const key of removedRubrics) {
      const questionId = existingRubrics.get(key)!.questionId;
      if (incomingQuestionIds.has(questionId)) sameVersionChanges.add(questionId);
    }
  }

  const count = (sql: string) =>
    Number((db.prepare(sql).get() as { c: number } | undefined)?.c ?? 0);

  return {
    pack_id: packId,
    isUpgrade: Boolean(existingPack),
    oldVersion: existingPack?.pack_version ?? null,
    newVersion: bundle.manifest.pack_version,
    addedConcepts,
    updatedConcepts,
    removedConcepts,
    addedQuestions,
    updatedQuestions,
    removedQuestions,
    updatedRubrics,
    sameVersionChangedQuestionIds: [...sameVersionChanges],
    protectedUserCounts: {
      notes: count("SELECT COUNT(*) AS c FROM user_notes"),
      reminders: count("SELECT COUNT(*) AS c FROM point_reminders"),
      attempts: count("SELECT COUNT(*) AS c FROM practice_attempts"),
      judgments: count("SELECT COUNT(*) AS c FROM point_judgments"),
      tombstones: count("SELECT COUNT(*) AS c FROM deletion_tombstones"),
    },
  };
}

export function importContentPackFromBundle(
  db: Database.Database,
  bundle: ContentPackBundle,
  options: { verifyChecksum?: boolean; enabled?: boolean } = {},
): { packId: string; packVersion: string; checksum: string } {
  const { checksum } = validateContentPack(bundle, {
    verifyChecksum: options.verifyChecksum,
  });
  const now = Date.now();
  const m = bundle.manifest;

  const existing = db
    .prepare("SELECT enabled FROM content_packs WHERE pack_id = ?")
    .get(m.pack_id) as { enabled: number } | undefined;
  const enabledVal =
    options.enabled !== undefined
      ? options.enabled
        ? 1
        : 0
      : existing
        ? existing.enabled
        : 1;

  const tx = db.transaction(() => {
    const familyIds = new Set<string>();
    for (const c of bundle.concepts) {
      for (const familyId of c.family_ids) familyIds.add(familyId);
    }
    for (const q of bundle.questions) familyIds.add(q.family_id);
    const getOtherPack = db.prepare(
      "SELECT pack_id FROM question_families WHERE family_id = ? AND pack_id <> ?",
    );
    for (const familyId of familyIds) {
      const owner = getOtherPack.get(familyId, m.pack_id) as { pack_id: string } | undefined;
      if (owner) {
        throw new PackValidationError(`题族 ${familyId} 已属于内容包 ${owner.pack_id}，请更换题族标识后再导入`);
      }
    }

    db.prepare(
      `INSERT OR REPLACE INTO content_packs (
        pack_id, pack_version, schema_version, subject_group, title,
        optional_flag, demo_placeholder, license, source_note,
        counts_json, rights_json, checksum_sha256, enabled, installed_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      m.pack_id,
      m.pack_version,
      m.schema_version,
      m.subject_group,
      m.title,
      m.optional_flag ? 1 : 0,
      m.demo_placeholder ? 1 : 0,
      m.license,
      m.source_note,
      JSON.stringify(m.counts),
      JSON.stringify(m.rights),
      checksum,
      enabledVal,
      now,
    );

    // Replace pack-scoped definitions cleanly within the transaction
    db.prepare("DELETE FROM exam_scopes WHERE pack_id = ?").run(m.pack_id);
    db.prepare("DELETE FROM concepts WHERE pack_id = ?").run(m.pack_id);

    const insertScope = db.prepare(
      `INSERT INTO exam_scopes (
        exam_scope_id, pack_id, year, school_code, school_name, major_direction,
        exam_code, syllabus_version, book_designation_status, textbook_edition,
        applicable_chapters_json, past_exam_provenance, verified_date,
        material_rights, source_locator, evidence_type, route_status,
        change_or_revoke_reason, snapshot_json
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const s of bundle.examScopes) {
      insertScope.run(
        s.exam_scope_id,
        m.pack_id,
        s.year,
        s.school_code,
        s.school_name,
        s.major_direction,
        s.exam_code,
        s.syllabus_version,
        s.book_designation_status,
        s.textbook_edition,
        JSON.stringify(s.applicable_chapters),
        s.past_exam_provenance,
        s.verified_date,
        s.material_rights,
        s.source_locator,
        s.evidence_type,
        s.route_status,
        s.change_or_revoke_reason,
        JSON.stringify(s),
      );
    }

    const insertConcept = db.prepare(
      `INSERT INTO concepts (
        concept_id, pack_id, exam_scope_id, chapter, title, quick_card_json,
        stage_tags_json, importance_level, importance_weight, disputed_or_missing,
        family_ids_json
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insertFamily = db.prepare(
      `INSERT OR IGNORE INTO question_families (
        family_id, pack_id, concept_id, title, compatible_types_json
      ) VALUES (?,?,?,?,?)`,
    );
    for (const c of bundle.concepts) {
      insertConcept.run(
        c.concept_id,
        m.pack_id,
        c.exam_scope_id ?? null,
        c.chapter,
        c.title,
        JSON.stringify(c.quick_card),
        JSON.stringify(c.stage_tags),
        c.importance_level,
        c.importance_weight,
        c.disputed_or_missing ? 1 : 0,
        JSON.stringify(c.family_ids),
      );
      for (const famId of c.family_ids) {
        insertFamily.run(
          famId,
          m.pack_id,
          c.concept_id,
          `${c.title} 题族`,
          JSON.stringify(["subjective", "objective"]),
        );
      }
    }

    const insertQuestion = db.prepare(
      `INSERT INTO question_items (
        question_id, pack_id, family_id, concept_id, question_version,
        question_type, role, stem, options_json, correct_option,
        reference_answer, outline_hints_json, rights_json,
        provenance_type, provenance_version, rubric_version, status, errata_version
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const q of bundle.questions) {
      insertFamily.run(
        q.family_id,
        m.pack_id,
        q.concept_id,
        `${q.family_id}`,
        JSON.stringify(["subjective", "objective"]),
      );
      insertQuestion.run(
        q.question_id,
        m.pack_id,
        q.family_id,
        q.concept_id,
        q.question_version,
        q.question_type,
        q.role,
        q.stem,
        q.options ? JSON.stringify(q.options) : null,
        q.correct_option ?? null,
        q.reference_answer,
        JSON.stringify(q.outline_hints ?? []),
        JSON.stringify(q.rights),
        q.provenance_type,
        q.provenance_version,
        q.rubric_version,
        q.status,
        q.errata_version,
      );
    }

    const insertRubric = db.prepare(
      `INSERT INTO rubric_points (
        id, question_id, stable_point_id, rubric_version, title, rule_text,
        weight, required, accept_examples_json, reject_examples_json,
        evidence_locator, remediation_text, order_index
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of bundle.rubrics) {
      const id = r.id ?? `${r.question_id}::${r.stable_point_id}`;
      insertRubric.run(
        id,
        r.question_id,
        r.stable_point_id,
        r.rubric_version,
        r.title,
        r.rule_text,
        r.weight,
        r.required ? 1 : 0,
        JSON.stringify(r.accept_examples),
        JSON.stringify(r.reject_examples),
        r.evidence_locator,
        r.remediation_text,
        r.order_index,
      );
    }
  });

  tx();
  rebuildContentFts(db);
  return { packId: m.pack_id, packVersion: m.pack_version, checksum };
}

export function importContentPack(
  db: Database.Database,
  packDir: string,
  options: { verifyChecksum?: boolean; enabled?: boolean } = {},
): { packId: string; packVersion: string; checksum: string } {
  const bundle = loadPackBundleFromDir(packDir);
  return importContentPackFromBundle(db, bundle, options);
}

export function scanAndImportContentPacks(
  db: Database.Database,
  packsRootDir: string,
  options: { onlyNew?: boolean } = {},
): {
  imported: Array<{ packId: string; packVersion: string }>;
  failed: Array<{ dir: string; error: string }>;
} {
  const imported: Array<{ packId: string; packVersion: string }> = [];
  const failed: Array<{ dir: string; error: string }> = [];
  if (!fs.existsSync(packsRootDir)) return { imported, failed };

  const findInstalled = options.onlyNew
    ? db.prepare("SELECT 1 FROM content_packs WHERE pack_id = ?")
    : null;
  const entries = fs.readdirSync(packsRootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(packsRootDir, entry.name);
    if (!fs.existsSync(path.join(dirPath, "manifest.json"))) continue;
    try {
      const bundle = loadPackBundleFromDir(dirPath);
      if (findInstalled?.get(bundle.manifest.pack_id)) continue;
      const res = importContentPackFromBundle(db, bundle, { verifyChecksum: true });
      imported.push({ packId: res.packId, packVersion: res.packVersion });
    } catch (err) {
      failed.push({
        dir: entry.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { imported, failed };
}

export function setContentPackEnabled(
  db: Database.Database,
  packId: string,
  enabled: boolean,
): boolean {
  const res = db
    .prepare("UPDATE content_packs SET enabled = ? WHERE pack_id = ?")
    .run(enabled ? 1 : 0, packId);
  if (res.changes > 0) {
    rebuildContentFts(db);
  }
  return res.changes > 0;
}

export function listInstalledPacks(db: Database.Database): InstalledPackRow[] {
  return db
    .prepare("SELECT * FROM content_packs ORDER BY demo_placeholder ASC, pack_id ASC")
    .all() as InstalledPackRow[];
}

export function getStoredPackCounts(db: Database.Database, packId: string): ContentPackCounts {
  return db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM exam_scopes WHERE pack_id = @packId) AS exam_scopes,
       (SELECT COUNT(*) FROM concepts WHERE pack_id = @packId) AS concepts,
       (SELECT COUNT(*) FROM question_families WHERE pack_id = @packId) AS question_families,
       COUNT(CASE WHEN role = 'initial' THEN 1 END) AS initial_questions,
       COUNT(CASE WHEN role = 'sealed_variant' THEN 1 END) AS sealed_variants,
       COUNT(CASE WHEN role = 'micro_check' THEN 1 END) AS micro_checks,
       COUNT(*) AS total_questions,
       (SELECT COUNT(*) FROM rubric_points rp
        JOIN question_items q ON q.question_id = rp.question_id
        WHERE q.pack_id = @packId) AS rubric_points
     FROM question_items WHERE pack_id = @packId`,
  ).get({ packId }) as ContentPackCounts;
}

export function localStudyDayFromMs(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function isQuestionVisibleToUser(
  db: Database.Database,
  questionId: string,
  userAlias = "local-learner",
  now = Date.now(),
): boolean {
  const row = db
    .prepare(
      `SELECT q.role
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE q.question_id = ? AND p.enabled = 1 AND q.status = 'active'`,
    )
    .get(questionId) as { role: string } | undefined;
  if (!row) return false;
  if (row.role !== "sealed_variant") return true;

  const unlocked = db
    .prepare(
      `SELECT 1 FROM retest_schedules
       WHERE user_alias = ?
         AND sealed_question_id = ?
         AND status IN ('scheduled', 'dispatched', 'completed')
         AND window_start_at <= ?
       LIMIT 1`,
    )
    .get(userAlias, questionId, now);
  return Boolean(unlocked);
}

export function recordPracticeAttempt(
  db: Database.Database,
  input: PracticeAttemptInput,
): {
  attempt_id: string;
  idempotent: boolean;
  is_effective_independent: boolean;
  attempt_role: string;
  parent_attempt_id: string | null;
} {
  if (!UUID_V4_RE.test(input.submission_id)) {
    throw new Error("submission_id 必须为合法 UUID v4");
  }

  const normalizedPayload = JSON.stringify({
    question_id: input.question_id,
    attempt_role: input.attempt_role,
    input_mode: input.input_mode,
    answer_text: input.answer_text,
    hint_used: input.hint_used,
    seen_before: input.seen_before,
    status: input.status,
  });
  const contentHash = sha256Text(normalizedPayload);

  const tx = db.transaction(() => {
    const existing = db
      .prepare("SELECT * FROM practice_attempts WHERE submission_id = ?")
      .get(input.submission_id) as
      | {
          attempt_id: string;
          content_sha256: string;
          is_effective_independent: number;
          attempt_role: string;
          parent_attempt_id: string | null;
        }
      | undefined;

    if (existing?.content_sha256 === contentHash) {
      return {
        attempt_id: existing.attempt_id,
        idempotent: true,
        is_effective_independent: Boolean(existing.is_effective_independent),
        attempt_role: existing.attempt_role,
        parent_attempt_id: existing.parent_attempt_id,
      };
    }

    const question = db.prepare(
      `SELECT q.pack_id, q.family_id, q.concept_id, q.question_version, q.rubric_version,
              q.status, p.pack_version, p.enabled
       FROM question_items q JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE q.question_id = ?`,
    ).get(input.question_id) as {
      pack_id: string;
      family_id: string;
      concept_id: string;
      question_version: string;
      rubric_version: string;
      status: string;
      pack_version: string;
      enabled: number;
    } | undefined;
    if (!question) {
      if (input.question_version !== undefined || input.pack_version !== undefined) {
        throw new PracticeContentChangedError();
      }
      throw new Error(`未找到题目: ${input.question_id}`);
    }
    if (
      question.enabled !== 1 || question.status !== "active" ||
      (input.question_version !== undefined && input.question_version !== question.question_version) ||
      (input.pack_version !== undefined && input.pack_version !== question.pack_version) ||
      (input.rubric_version !== undefined && input.rubric_version !== question.rubric_version)
    ) {
      throw new PracticeContentChangedError();
    }
    if (!isQuestionVisibleToUser(db, input.question_id, input.user_alias, input.submitted_at)) {
      throw new Error("该密封复测题尚未到达开放窗口，禁止提前查看或提交");
    }

    if (existing) {
      const conflictId = `conf-${randomUUID()}`;
      db.prepare(
        `INSERT INTO attempt_conflicts (
          conflict_id, submission_id, existing_attempt_id, incoming_payload_json, created_at
        ) VALUES (?,?,?,?,?)`,
      ).run(
        conflictId,
        input.submission_id,
        existing.attempt_id,
        JSON.stringify({
          ...input,
          content_sha256: contentHash,
        }),
        input.submitted_at,
      );
      return {
        conflictError: new ConflictError(
          "同一 submission_id 提交了不同草稿（409 冲突），已保留双版供核对选择。",
          conflictId,
          existing.attempt_id,
        ),
      };
    }

    const studyDay = localStudyDayFromMs(input.submitted_at);
    const viewedBeforeSubmit =
      input.first_answer_viewed_at !== null &&
      input.first_answer_viewed_at <= input.submitted_at;

    const priorSameDay = db
      .prepare(
        `SELECT attempt_id FROM practice_attempts
         WHERE user_alias = ? AND exam_scope_id = ? AND family_id = ? AND local_study_day = ?
           AND is_effective_independent = 1
         ORDER BY submitted_at ASC LIMIT 1`,
      )
      .get(
        input.user_alias,
        input.exam_scope_id,
        question.family_id,
        studyDay,
      ) as { attempt_id: string } | undefined;

    const effectiveRole =
      viewedBeforeSubmit || input.attempt_role === "assisted_append"
        ? "assisted_append"
        : input.attempt_role;

    const isEffectiveIndependent =
      input.status === "submitted" &&
      input.input_mode !== "paper_self_check" &&
      !input.hint_used &&
      !input.seen_before &&
      !viewedBeforeSubmit &&
      effectiveRole !== "assisted_append" &&
      !priorSameDay;

    const parentAttemptId = priorSameDay?.attempt_id ?? null;
    const attemptId = `att-${randomUUID()}`;
    const durationMs = Math.max(0, input.submitted_at - input.started_at);

    db.prepare(
      `INSERT INTO practice_attempts (
        attempt_id, user_alias, exam_scope_id, pack_id, pack_version,
        question_id, question_version, family_id, concept_id,
        attempt_role, input_mode, answer_text, content_sha256,
        submission_id, local_study_day, started_at, submitted_at,
        duration_ms, first_answer_viewed_at, hint_used, seen_before,
        parent_attempt_id, is_effective_independent, status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      attemptId,
      input.user_alias,
      input.exam_scope_id,
      question.pack_id,
      question.pack_version,
      input.question_id,
      question.question_version,
      question.family_id,
      question.concept_id,
      effectiveRole,
      input.input_mode,
      input.answer_text,
      contentHash,
      input.submission_id,
      studyDay,
      input.started_at,
      input.submitted_at,
      durationMs,
      input.first_answer_viewed_at,
      input.hint_used ? 1 : 0,
      input.seen_before ? 1 : 0,
      parentAttemptId,
      isEffectiveIndependent ? 1 : 0,
      input.status,
    );

    if (input.schedule_id && effectiveRole === "retest" && input.status === "submitted") {
      const sched = db
        .prepare(
          `SELECT schedule_id, user_alias, concept_id, sealed_question_id, window_start_at, window_end_at, status
           FROM retest_schedules
           WHERE schedule_id = ?`,
        )
        .get(input.schedule_id) as
        | {
            schedule_id: string;
            user_alias: string;
            concept_id: string;
            sealed_question_id: string | null;
            window_start_at: number;
            window_end_at: number;
            status: string;
          }
        | undefined;
      if (
        !sched ||
        sched.user_alias !== input.user_alias ||
        (sched.status !== "scheduled" && sched.status !== "dispatched") ||
        Number(sched.window_start_at) > input.submitted_at ||
        Number(sched.window_end_at) <= input.submitted_at ||
        sched.concept_id !== question.concept_id ||
        (sched.sealed_question_id && sched.sealed_question_id !== input.question_id)
      ) {
        throw new Error("复测任务与提交题目、用户或开放窗口不匹配，已拒绝结算");
      }
      db.prepare(
        `UPDATE retest_schedules
         SET status = 'completed', completed_attempt_id = ?, updated_at = ?
         WHERE schedule_id = ? AND user_alias = ?`,
      ).run(attemptId, input.submitted_at, input.schedule_id, input.user_alias);
    }

    return {
      attempt_id: attemptId,
      idempotent: false,
      is_effective_independent: isEffectiveIndependent,
      attempt_role: effectiveRole,
      parent_attempt_id: parentAttemptId,
    };
  });

  const outcome = tx.immediate();
  if ("conflictError" in outcome && outcome.conflictError) {
    throw outcome.conflictError;
  }
  return outcome;
}

export function listVisibleQuestions(
  db: Database.Database,
  options: {
    userAlias?: string;
    now?: number;
    includeMicroChecks?: boolean;
  } = {},
): QuestionItemRecord[] {
  const userAlias = options.userAlias ?? "local-learner";
  const now = options.now ?? Date.now();
  const roles = options.includeMicroChecks
    ? ["initial", "micro_check"]
    : ["initial"];

  const rows = db
    .prepare(
      `SELECT q.*
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1
         AND q.status = 'active'
         AND (
           q.role IN (${roles.map(() => "?").join(",")})
           OR (
             q.role = 'sealed_variant'
             AND EXISTS (
               SELECT 1 FROM retest_schedules rs
               WHERE rs.user_alias = ?
                 AND rs.sealed_question_id = q.question_id
                 AND rs.status IN ('scheduled', 'dispatched', 'completed')
                 AND rs.window_start_at <= ?
             )
           )
         )
       ORDER BY q.question_id ASC`,
    )
    .all(...roles, userAlias, now) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    question_id: String(r.question_id),
    pack_id: String(r.pack_id),
    family_id: String(r.family_id),
    concept_id: String(r.concept_id),
    question_version: String(r.question_version),
    question_type: r.question_type as QuestionItemRecord["question_type"],
    role: r.role as QuestionItemRecord["role"],
    stem: String(r.stem),
    options: r.options_json ? JSON.parse(String(r.options_json)) : undefined,
    correct_option: r.correct_option ? String(r.correct_option) : undefined,
    reference_answer: String(r.reference_answer),
    outline_hints: JSON.parse(String(r.outline_hints_json || "[]")),
    rights: JSON.parse(String(r.rights_json)),
    provenance_type: r.provenance_type as QuestionItemRecord["provenance_type"],
    provenance_version: String(r.provenance_version),
    rubric_version: String(r.rubric_version),
    status: r.status as QuestionItemRecord["status"],
    errata_version: r.errata_version ? String(r.errata_version) : null,
  }));
}

export function searchVisibleContent(
  db: Database.Database,
  query: string,
  options: { userAlias?: string; now?: number; limit?: number } = {},
): {
  concepts: Array<{
    concept_id: string;
    title: string;
    chapter: string;
    pack_id?: string;
    pack_title?: string;
  }>;
  notes: Array<{ note_id: string; concept_id: string | null; title: string; snippet: string }>;
  questions: Array<{
    question_id: string;
    stem: string;
    role: string;
    pack_id?: string;
    pack_title?: string;
  }>;
} {
  const userAlias = options.userAlias ?? "local-learner";
  const now = options.now ?? Date.now();
  const limit = options.limit ?? 12;
  const q = query.trim();
  const qLower = q.toLowerCase();

  const escapedFts = q.replace(/"/g, '""');
  const useFts = q.length >= 3;

  // 1. Concepts from content_fts (enabled packs only)
  let concepts: Array<{
    concept_id: string;
    title: string;
    chapter: string;
    pack_id?: string;
    pack_title?: string;
  }> = [];
  if (!q) {
    concepts = (
      db
        .prepare(
          `SELECT c.concept_id, c.title, c.chapter, c.pack_id, p.title AS pack_title
           FROM concepts c
           JOIN content_packs p ON p.pack_id = c.pack_id
           WHERE p.enabled = 1
           ORDER BY c.importance_weight DESC, c.concept_id ASC
           LIMIT ?`,
        )
        .all(limit) as Array<{
        concept_id: string;
        title: string;
        chapter: string;
        pack_id: string;
        pack_title: string;
      }>
    );
  } else {
    const matchedIds = new Set<string>();
    if (useFts) {
      try {
        const ftsRows = db
          .prepare(
            `SELECT entity_id FROM content_fts
             WHERE entity_type = 'concept' AND content_fts MATCH ?
             LIMIT ?`,
          )
          .all(`"${escapedFts}"`, limit) as Array<{ entity_id: string }>;
        for (const r of ftsRows) matchedIds.add(r.entity_id);
      } catch {
        // fallback to LIKE below
      }
    }
    if (matchedIds.size === 0) {
      const likeRows = db
        .prepare(
          `SELECT entity_id FROM content_fts
           WHERE entity_type = 'concept' AND (lower(title) LIKE ? OR lower(body) LIKE ?)
           LIMIT ?`,
        )
        .all(`%${qLower}%`, `%${qLower}%`, limit) as Array<{ entity_id: string }>;
      for (const r of likeRows) matchedIds.add(r.entity_id);
    }
    if (matchedIds.size > 0) {
      const ids = [...matchedIds];
      concepts = db
        .prepare(
          `SELECT c.concept_id, c.title, c.chapter, c.pack_id, p.title AS pack_title
           FROM concepts c
           JOIN content_packs p ON p.pack_id = c.pack_id
           WHERE p.enabled = 1 AND c.concept_id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(...ids) as Array<{
        concept_id: string;
        title: string;
        chapter: string;
        pack_id: string;
        pack_title: string;
      }>;
    }
  }

  // 2. Notes from notes_fts
  let notes: Array<{ note_id: string; concept_id: string | null; title: string; snippet: string }> = [];
  if (q) {
    const noteIds = new Set<string>();
    if (useFts) {
      try {
        const ftsNotes = db
          .prepare(
            `SELECT note_id FROM notes_fts
             WHERE user_alias = ? AND notes_fts MATCH ?
             LIMIT ?`,
          )
          .all(userAlias, `"${escapedFts}"`, limit) as Array<{ note_id: string }>;
        for (const r of ftsNotes) noteIds.add(r.note_id);
      } catch {
        // fallback
      }
    }
    if (noteIds.size === 0) {
      const likeNotes = db
        .prepare(
          `SELECT note_id FROM notes_fts
           WHERE user_alias = ? AND (lower(title) LIKE ? OR lower(content) LIKE ?)
           LIMIT ?`,
        )
        .all(userAlias, `%${qLower}%`, `%${qLower}%`, limit) as Array<{ note_id: string }>;
      for (const r of likeNotes) noteIds.add(r.note_id);
    }
    if (noteIds.size > 0) {
      const ids = [...noteIds];
      notes = (
        db
          .prepare(
            `SELECT note_id, concept_id, title, content
             FROM user_notes
             WHERE user_alias = ? AND note_id IN (${ids.map(() => "?").join(",")})
             ORDER BY updated_at DESC`,
          )
          .all(userAlias, ...ids) as Array<{
          note_id: string;
          concept_id: string | null;
          title: string;
          content: string;
        }>
      ).map((n) => ({
        note_id: n.note_id,
        concept_id: n.concept_id,
        title: n.title,
        snippet: n.content.slice(0, 80),
      }));
    }
  }

  // 3. Questions: non-sealed from content_fts + ONLY unlocked sealed_variant from retest_schedules
  const packTitleById = new Map<string, string>();
  for (const pr of db
    .prepare("SELECT pack_id, title FROM content_packs WHERE enabled = 1")
    .all() as Array<{ pack_id: string; title: string }>) {
    packTitleById.set(pr.pack_id, pr.title);
  }

  const matchedQuestionIds = new Set<string>();
  if (!q) {
    const visible = listVisibleQuestions(db, {
      userAlias,
      now,
      includeMicroChecks: true,
    });
    return {
      concepts,
      notes,
      questions: visible.slice(0, limit).map(({ question_id, stem, role, pack_id }) => ({
        question_id,
        stem,
        role,
        pack_id,
        pack_title: packTitleById.get(pack_id) ?? pack_id,
      })),
    };
  }

  if (useFts) {
    try {
      const ftsQ = db
        .prepare(
          `SELECT entity_id FROM content_fts
           WHERE entity_type = 'question' AND content_fts MATCH ?
           LIMIT ?`,
        )
        .all(`"${escapedFts}"`, limit) as Array<{ entity_id: string }>;
      for (const r of ftsQ) matchedQuestionIds.add(r.entity_id);
    } catch {
      // fallback
    }
  }
  if (matchedQuestionIds.size === 0) {
    const likeQ = db
      .prepare(
        `SELECT entity_id FROM content_fts
         WHERE entity_type = 'question' AND (lower(title) LIKE ? OR lower(body) LIKE ?)
         LIMIT ?`,
      )
      .all(`%${qLower}%`, `%${qLower}%`, limit) as Array<{ entity_id: string }>;
    for (const r of likeQ) matchedQuestionIds.add(r.entity_id);
  }

  // Explicitly append ONLY unlocked sealed variants matching the query (never premature!)
  const unlockedSealed = db
    .prepare(
      `SELECT q.question_id, q.stem, q.role, q.pack_id, p.title AS pack_title
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1
         AND q.status = 'active'
         AND q.role = 'sealed_variant'
         AND EXISTS (
           SELECT 1 FROM retest_schedules rs
           WHERE rs.user_alias = ?
             AND rs.sealed_question_id = q.question_id
             AND rs.status IN ('scheduled', 'dispatched', 'completed')
             AND rs.window_start_at <= ?
         )
         AND (lower(q.stem) LIKE ? OR lower(q.outline_hints_json) LIKE ?)
       LIMIT ?`,
    )
    .all(userAlias, now, `%${qLower}%`, `%${qLower}%`, limit) as Array<{
    question_id: string;
    stem: string;
    role: string;
    pack_id: string;
    pack_title: string;
  }>;

  let questions: Array<{
    question_id: string;
    stem: string;
    role: string;
    pack_id?: string;
    pack_title?: string;
  }> = [];
  if (matchedQuestionIds.size > 0) {
    const ids = [...matchedQuestionIds];
    questions = db
      .prepare(
        `SELECT q.question_id, q.stem, q.role, q.pack_id, p.title AS pack_title
         FROM question_items q
         JOIN content_packs p ON p.pack_id = q.pack_id
         WHERE p.enabled = 1
           AND q.question_id IN (${ids.map(() => "?").join(",")})
           AND q.role IN ('initial', 'micro_check')
           AND q.status = 'active'`,
      )
      .all(...ids) as Array<{
      question_id: string;
      stem: string;
      role: string;
      pack_id: string;
      pack_title: string;
    }>;
  }
  for (const s of unlockedSealed) {
    if (!questions.some((x) => x.question_id === s.question_id)) {
      questions.push(s);
    }
  }

  return { concepts, notes, questions: questions.slice(0, limit) };
}

export function deleteNoteWithTombstone(
  db: Database.Database,
  noteId: string,
  userAlias = "local-learner",
  reason = "user_deleted",
  now = Date.now(),
): DeletionTombstone | null {
  const tx = db.transaction(() => {
    const existing = db
      .prepare("SELECT note_id FROM user_notes WHERE note_id = ? AND user_alias = ?")
      .get(noteId, userAlias) as { note_id: string } | undefined;
    if (!existing) return null;

    db.prepare("DELETE FROM user_notes WHERE note_id = ?").run(noteId);
    removeNoteFts(db, noteId);
    const tombstone: DeletionTombstone = {
      tombstone_id: `tomb-${randomUUID()}`,
      entity_type: "user_note",
      entity_id: noteId,
      deleted_at: now,
      reason,
      user_alias: userAlias,
    };
    db.prepare(
      `INSERT INTO deletion_tombstones (
        tombstone_id, entity_type, entity_id, deleted_at, reason, user_alias
      ) VALUES (?,?,?,?,?,?)`,
    ).run(
      tombstone.tombstone_id,
      tombstone.entity_type,
      tombstone.entity_id,
      tombstone.deleted_at,
      tombstone.reason,
      tombstone.user_alias,
    );
    return tombstone;
  });
  return tx();
}

export function upsertUserNoteRecord(
  db: Database.Database,
  input: {
    note_id?: string;
    user_alias: string;
    exam_scope_id: string;
    concept_id: string | null;
    title: string;
    content: string;
    now: number;
  },
): { note_id: string; note_version: number } {
  const noteId = input.note_id || `note-${randomUUID()}`;
  const existing = db
    .prepare("SELECT note_version, created_at FROM user_notes WHERE note_id = ?")
    .get(noteId) as { note_version: number; created_at: number } | undefined;
  const version = existing ? existing.note_version + 1 : 1;
  const createdAt = existing ? existing.created_at : input.now;

  db.prepare(
    `INSERT OR REPLACE INTO user_notes (
      note_id, user_alias, exam_scope_id, concept_id, title, content,
      note_version, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    noteId,
    input.user_alias,
    input.exam_scope_id,
    input.concept_id,
    input.title.trim(),
    input.content.trim(),
    version,
    createdAt,
    input.now,
  );

  syncNoteFts(db, {
    note_id: noteId,
    user_alias: input.user_alias,
    concept_id: input.concept_id,
    title: input.title.trim(),
    content: input.content.trim(),
  });

  return { note_id: noteId, note_version: version };
}

export function getAttemptDraft(
  db: Database.Database,
  userAlias: string,
  questionId: string,
  scheduleId: string | null = null,
): AttemptDraftRecord | null {
  const draftKey = `${userAlias}::${questionId}::${scheduleId ?? "none"}`;
  const row = db
    .prepare("SELECT * FROM attempt_drafts WHERE draft_key = ?")
    .get(draftKey) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    draft_key: String(row.draft_key),
    user_alias: String(row.user_alias),
    question_id: String(row.question_id),
    schedule_id: row.schedule_id ? String(row.schedule_id) : null,
    input_mode: (row.input_mode === "outline" ? "outline" : "full_text"),
    answer_text: String(row.answer_text ?? ""),
    hint_used: Boolean(row.hint_used),
    seen_before: Boolean(row.seen_before),
    highlights: JSON.parse(String(row.highlights_json || "[]")),
    strikethroughs: JSON.parse(String(row.strikethroughs_json || "[]")),
    updated_at: Number(row.updated_at),
  };
}

export function saveAttemptDraft(
  db: Database.Database,
  input: Omit<AttemptDraftRecord, "draft_key">,
): AttemptDraftRecord {
  const draftKey = `${input.user_alias}::${input.question_id}::${input.schedule_id ?? "none"}`;
  db.prepare(
    `INSERT OR REPLACE INTO attempt_drafts (
      draft_key, user_alias, question_id, schedule_id, input_mode,
      answer_text, hint_used, seen_before, highlights_json, strikethroughs_json, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    draftKey,
    input.user_alias,
    input.question_id,
    input.schedule_id,
    input.input_mode,
    input.answer_text,
    input.hint_used ? 1 : 0,
    input.seen_before ? 1 : 0,
    JSON.stringify(input.highlights ?? []),
    JSON.stringify(input.strikethroughs ?? []),
    input.updated_at,
  );
  return { draft_key: draftKey, ...input };
}

export function deleteAttemptDraft(
  db: Database.Database,
  userAlias: string,
  questionId: string,
  scheduleId: string | null = null,
): void {
  const draftKey = `${userAlias}::${questionId}::${scheduleId ?? "none"}`;
  db.prepare("DELETE FROM attempt_drafts WHERE draft_key = ?").run(draftKey);
}

export function upsertPointReminder(
  db: Database.Database,
  input: {
    user_alias: string;
    stable_point_id: string;
    concept_id: string | null;
    content: string;
    now: number;
  },
): PointReminderRecord | null {
  const trimmed = input.content.trim();
  if (!trimmed) {
    db.prepare(
      "DELETE FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?",
    ).run(input.user_alias, input.stable_point_id);
    return null;
  }
  const existing = db
    .prepare(
      "SELECT reminder_id FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?",
    )
    .get(input.user_alias, input.stable_point_id) as { reminder_id: string } | undefined;
  const reminderId = existing?.reminder_id ?? `rem-${randomUUID()}`;
  db.prepare(
    `INSERT OR REPLACE INTO point_reminders (
      reminder_id, user_alias, stable_point_id, concept_id, content, updated_at
    ) VALUES (?,?,?,?,?,?)`,
  ).run(
    reminderId,
    input.user_alias,
    input.stable_point_id,
    input.concept_id,
    trimmed,
    input.now,
  );
  return {
    reminder_id: reminderId,
    user_alias: input.user_alias,
    stable_point_id: input.stable_point_id,
    concept_id: input.concept_id,
    content: trimmed,
    updated_at: input.now,
  };
}

export function listPointReminders(
  db: Database.Database,
  userAlias = "local-learner",
): PointReminderRecord[] {
  return db
    .prepare(
      "SELECT * FROM point_reminders WHERE user_alias = ? ORDER BY updated_at DESC",
    )
    .all(userAlias) as PointReminderRecord[];
}
