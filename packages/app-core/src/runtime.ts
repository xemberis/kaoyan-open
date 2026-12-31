import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_SETTING_KEYS,
  listInstalledPacks,
  openDatabase,
  scanAndImportContentPacks,
  type StudyStageId,
} from "@kaoyan-open/kernel-schema";
import {
  DAY_MS,
  DEFAULT_SELF_REVIEW_DAYS,
  planRetestWindow,
  recomputeMasteryFromEvents,
  resolveSealedVariant,
  type EvidenceAttemptRecord,
  type EvidenceJudgmentRecord,
} from "@kaoyan-open/scheduler-engine";

export const DEFAULT_USER_ALIAS = "local-learner";

export interface DeloadUndoSnapshot {
  created_at: number;
  rescheduled?: true;
  prev_pause_new_questions: boolean;
  prev_deload_max_items: number | null;
  schedule_due_dates: Array<{ schedule_id: string; old_due_at: number; new_due_at?: number }>;
}

export interface AppRuntimeSettings {
  study_stage: StudyStageId;
  active_exam_scope_id: string;
  daily_budget_minutes: number;
  pause_new_questions: boolean;
  clock_offset_hours: number;
  last_visited_path: string;
  last_question_id: string | null;
  byok_enabled: boolean;
  byok_offline_mode: boolean;
  byok_provider: string;
  byok_endpoint_url: string;
  byok_model: string;
  exam_date: string | null;
  easy_days: number[];
  onboarding_dismissed: boolean;
  deload_max_items: number | null;
  deload_undo_snapshot: DeloadUndoSnapshot | null;
  last_backup_at: number | null;
  vocab_daily_limit: number;
}

export const DEFAULT_SETTINGS: AppRuntimeSettings = {
  study_stage: "stage3_practice",
  active_exam_scope_id: "scope-312-2028-generic",
  daily_budget_minutes: 30,
  pause_new_questions: false,
  clock_offset_hours: 0,
  last_visited_path: "/",
  last_question_id: null,
  byok_enabled: false,
  byok_offline_mode: true,
  byok_provider: "DeepSeek",
  byok_endpoint_url: "https://api.deepseek.com/v1",
  byok_model: "deepseek-chat",
  exam_date: null,
  easy_days: [],
  onboarding_dismissed: false,
  deload_max_items: null,
  deload_undo_snapshot: null,
  last_backup_at: null,
  vocab_daily_limit: 30,
};

export function resolveRepoRoot(): string {
  const envRoot = process.env.KAOYAN_OPEN_ROOT?.trim();
  if (envRoot) {
    const cleaned = envRoot.replace(/[\\/]+$/, "");
    const resolved = path.resolve(cleaned || envRoot);
    if (fs.existsSync(resolved)) return resolved;
  }
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const hasPacks = fs.existsSync(path.join(dir, "content-packs"));
    const hasPackages = fs.existsSync(path.join(dir, "packages"));
    const hasPortableManifest = fs.existsSync(path.join(dir, "PORTABLE_MANIFEST.json"));
    if (hasPacks && (hasPackages || hasPortableManifest)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function packSortRank(packId: string, demoPlaceholder?: boolean): number {
  if (demoPlaceholder) return 3;
  if (packId === "user-notes-custom") return 2;
  if (packId === "psych-312-reliability") return 0;
  return 1;
}

function chapterSortNumber(chapter: string): number {
  const m = chapter.match(/第\s*(\d+)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function comparePackChapterOrder(
  a: { pack_id: string; chapter: string; id: string; demo_placeholder?: boolean },
  b: { pack_id: string; chapter: string; id: string; demo_placeholder?: boolean },
): number {
  const ra = packSortRank(a.pack_id, a.demo_placeholder);
  const rb = packSortRank(b.pack_id, b.demo_placeholder);
  if (ra !== rb) return ra - rb;
  if (a.pack_id !== b.pack_id) return a.pack_id.localeCompare(b.pack_id);
  const ka = chapterSortNumber(a.chapter);
  const kb = chapterSortNumber(b.chapter);
  if (ka !== kb) return ka - kb;
  const cmp = a.chapter.localeCompare(b.chapter, "zh-CN");
  if (cmp !== 0) return cmp;
  return a.id.localeCompare(b.id);
}

const globalForDb = globalThis as unknown as {
  __kaoyanOpenDb?: Database.Database;
  __kaoyanOpenDbPath?: string;
};

export function getDb(): Database.Database {
  const repoRoot = resolveRepoRoot();
  const desiredPath = process.env.KAOYAN_OPEN_DB_PATH || undefined;
  const cacheKey = desiredPath ?? "__default__";

  if (globalForDb.__kaoyanOpenDb && globalForDb.__kaoyanOpenDbPath === cacheKey) {
    return globalForDb.__kaoyanOpenDb;
  }

  const db = openDatabase(desiredPath, { repoRoot });
  const packsDir = path.join(repoRoot, "content-packs");
  const existingPacks = listInstalledPacks(db);
  const existingIds = new Set(existingPacks.map((p) => p.pack_id));

  // Detect any newly shipped pack directory on disk not yet registered in DB
  // (Never re-enables a pack the user explicitly disabled, because its pack_id is already in existingIds)
  let hasNewDiskPack = existingPacks.length === 0;
  const diskPackIds = new Set<string>();
  if (fs.existsSync(packsDir)) {
    for (const entry of fs.readdirSync(packsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(packsDir, entry.name, "manifest.json");
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const mf = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { pack_id?: string };
        if (mf.pack_id) {
          diskPackIds.add(mf.pack_id);
          if (!existingIds.has(mf.pack_id)) {
            hasNewDiskPack = true;
          }
        }
      } catch {
        // ignore unreadable manifest
      }
    }
  }

  if (hasNewDiskPack && fs.existsSync(packsDir)) {
    const imported = scanAndImportContentPacks(db, packsDir, { onlyNew: true });
    const importedOfficial = imported.imported.some((p) => !p.packId.startsWith("demo-"));
    const hadOnlyObsoleteDemo =
      existingPacks.length > 0 &&
      existingPacks.every(
        (p) => p.demo_placeholder === 1 && !diskPackIds.has(p.pack_id),
      );
    if (importedOfficial && hadOnlyObsoleteDemo) {
      db.prepare(
        "UPDATE content_packs SET enabled = 0 WHERE demo_placeholder = 1 AND pack_id = 'demo-reliability-stub'",
      ).run();
      const curSettings = getAppSettings(db);
      if (curSettings.active_exam_scope_id.startsWith("scope-demo-")) {
        updateAppSettings(db, { active_exam_scope_id: "scope-312-2028-generic" });
      }
    }
  }

  globalForDb.__kaoyanOpenDb = db;
  globalForDb.__kaoyanOpenDbPath = cacheKey;
  return db;
}

export function getAppSettings(db: Database.Database): AppRuntimeSettings {
  const rows = db
    .prepare("SELECT key, value_json FROM app_settings")
    .all() as Array<{ key: string; value_json: string }>;
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (!ALLOWED_SETTING_KEYS.has(r.key)) continue;
    try {
      merged[r.key] = JSON.parse(r.value_json);
    } catch {
      // ignore malformed
    }
  }
  return merged as unknown as AppRuntimeSettings;
}

export function updateAppSettings(
  db: Database.Database,
  patch: Partial<AppRuntimeSettings>,
): AppRuntimeSettings {
  const now = Date.now();
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO app_settings (key, value_json, updated_at) VALUES (?,?,?)",
  );
  const tx = db.transaction(() => {
    for (const [key, val] of Object.entries(patch)) {
      if (val === undefined) continue;
      if (!ALLOWED_SETTING_KEYS.has(key)) {
        throw new Error(`不允许写入非白名单设置键: ${key}`);
      }
      stmt.run(key, JSON.stringify(val), now);
    }
  });
  tx();
  return getAppSettings(db);
}

export function parseExamDateMs(examDate: string | null | undefined): number | null {
  if (!examDate) return null;
  const ts = Date.parse(`${examDate}T08:30:00+08:00`);
  return Number.isFinite(ts) ? ts : null;
}

export function getEffectiveNow(db: Database.Database): {
  now: number;
  realNow: number;
  clockOffsetHours: number;
  isSimulated: boolean;
} {
  const settings = getAppSettings(db);
  const realNow = Date.now();
  const offsetHours = Number(settings.clock_offset_hours || 0);
  const now = realNow + offsetHours * 3_600_000;
  return {
    now,
    realNow,
    clockOffsetHours: offsetHours,
    isSimulated: offsetHours !== 0,
  };
}

export function loadEvidenceRecords(
  db: Database.Database,
  userAlias = DEFAULT_USER_ALIAS,
): {
  attempts: EvidenceAttemptRecord[];
  judgments: EvidenceJudgmentRecord[];
} {
  const attemptsRows = db
    .prepare(
      `SELECT a.attempt_id, a.user_alias, a.exam_scope_id, a.family_id, a.concept_id,
              a.pack_version AS knowledge_version, a.local_study_day, a.submitted_at,
              a.is_effective_independent, a.attempt_role,
              COALESCE(q.status, 'active') AS question_status
       FROM practice_attempts a
       LEFT JOIN question_items q ON q.question_id = a.question_id
       WHERE a.user_alias = ?`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  const attempts: EvidenceAttemptRecord[] = attemptsRows.map((r) => ({
    attempt_id: String(r.attempt_id),
    user_alias: String(r.user_alias),
    exam_scope_id: String(r.exam_scope_id),
    family_id: String(r.family_id),
    concept_id: String(r.concept_id),
    knowledge_version: String(r.knowledge_version),
    local_study_day: String(r.local_study_day),
    submitted_at: Number(r.submitted_at),
    is_effective_independent: Boolean(r.is_effective_independent),
    question_status: String(r.question_status) as EvidenceAttemptRecord["question_status"],
    attempt_role: String(r.attempt_role) as EvidenceAttemptRecord["attempt_role"],
  }));

  const judgmentRows = db
    .prepare(
      `SELECT j.judgment_id, j.attempt_id, j.stable_point_id, j.verdict,
              j.judge_source, j.supersedes_judgment_id, j.created_at, j.revision_type
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       WHERE a.user_alias = ?`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  const judgments: EvidenceJudgmentRecord[] = judgmentRows.map((r) => ({
    judgment_id: String(r.judgment_id),
    attempt_id: String(r.attempt_id),
    stable_point_id: String(r.stable_point_id),
    verdict: String(r.verdict) as EvidenceJudgmentRecord["verdict"],
    judge_source: String(r.judge_source) as EvidenceJudgmentRecord["judge_source"],
    supersedes_judgment_id: r.supersedes_judgment_id
      ? String(r.supersedes_judgment_id)
      : null,
    created_at: Number(r.created_at),
    revision_type: r.revision_type ? String(r.revision_type) : "initial",
  }));

  return { attempts, judgments };
}

export function syncMasteryLedger(
  db: Database.Database,
  userAlias = DEFAULT_USER_ALIAS,
  now = Date.now(),
) {
  const settings = getAppSettings(db);
  const examDateMs = parseExamDateMs(settings.exam_date);
  const { attempts, judgments } = loadEvidenceRecords(db, userAlias);
  const states = recomputeMasteryFromEvents(attempts, judgments, {
    examDateMs,
    now,
  });

  const weakCountRows = db
    .prepare(
      `SELECT exam_scope_id, concept_id, COUNT(*) AS cnt
       FROM stage_events
       WHERE user_alias = ?
         AND event_source IN ('reading_flag', 'note_diff', 'objective_distractor', 'vocab_card_review')
       GROUP BY exam_scope_id, concept_id`,
    )
    .all(userAlias) as Array<{
    exam_scope_id: string;
    concept_id: string;
    cnt: number;
  }>;
  const weakCountMap = new Map<string, number>();
  for (const w of weakCountRows) {
    weakCountMap.set(`${w.exam_scope_id}::${w.concept_id}`, w.cnt);
  }

  const tx = db.transaction(() => {
    db.prepare("DELETE FROM mastery_ledger WHERE user_alias = ?").run(userAlias);
    const ins = db.prepare(
      `INSERT INTO mastery_ledger (
        user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version,
        effective_n, effective_m, m_score, fsrs_stability, fsrs_difficulty,
        fsrs_due_at, last_evidence_at, weak_signal_count, self_review_count,
        recovered_count, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const s of states) {
      ins.run(
        s.user_alias,
        s.exam_scope_id,
        s.concept_id,
        s.stable_point_id,
        s.knowledge_version,
        s.effective_n,
        s.effective_m,
        s.m_score,
        s.fsrs_stability,
        s.fsrs_difficulty,
        s.fsrs_due_at,
        s.last_evidence_at,
        weakCountMap.get(`${s.exam_scope_id}::${s.concept_id}`) ?? 0,
        s.self_review_count,
        s.recovered_count,
        now,
      );
    }
  });
  tx();

  return states;
}

/**
 * Deduplicated retest scheduler:
 * - Checks if an active ('scheduled' | 'dispatched') schedule already exists for
 *   (user_alias, exam_scope_id, concept_id, stable_point_id).
 * - If found: merges sources into sources_json (and upgrades self_review -> evidence_retest if needed)
 *   instead of inserting duplicate schedules.
 */
export function scheduleNextForMissedPoint(
  db: Database.Database,
  params: {
    userAlias: string;
    examScopeId: string;
    conceptId: string;
    familyId: string;
    stablePointId: string;
    sourceAttemptId: string;
    originalSubmittedAt: number;
    judgeSource: "self_eval" | "verified_rubric";
    now: number;
  },
): {
  scheduleId: string;
  source: "self_review" | "evidence_retest";
  status: string;
  windowStartAt: number;
  windowEndAt: number;
  dueAt: number;
  sealedQuestionId: string | null;
  deduplicated: boolean;
} {
  const existing = db
    .prepare(
      `SELECT * FROM retest_schedules
       WHERE user_alias = ? AND exam_scope_id = ? AND concept_id = ?
         AND stable_point_id = ? AND status IN ('scheduled', 'dispatched')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(
      params.userAlias,
      params.examScopeId,
      params.conceptId,
      params.stablePointId,
    ) as Record<string, unknown> | undefined;

  const targetSource: "self_review" | "evidence_retest" =
    params.judgeSource === "self_eval" ? "self_review" : "evidence_retest";

  if (existing) {
    const sources: string[] = JSON.parse(String(existing.sources_json || "[]"));
    const alreadyHasEvidence = sources.includes("evidence_retest");
    if (!sources.includes(targetSource)) {
      sources.push(targetSource);
    }

    // Upgrade existing self_review to evidence_retest if newly verified
    if (targetSource === "evidence_retest" && !alreadyHasEvidence) {
      const win = planRetestWindow(params.originalSubmittedAt);
      const selection = selectUnseenVariant(db, params.userAlias, params.familyId, params.now);
      db.prepare(
        `UPDATE retest_schedules
         SET source_attempt_id = ?, sealed_question_id = ?, window_start_at = ?,
             window_end_at = ?, due_at = ?, sources_json = ?, status = ?,
             exposure_log_json = ?, updated_at = ?
         WHERE schedule_id = ?`,
      ).run(
        params.sourceAttemptId,
        selection.sealed_question_id,
        win.windowStartAt,
        win.windowEndAt,
        win.dueAt,
        JSON.stringify(sources),
        selection.status,
        JSON.stringify(selection.exposure_log),
        params.now,
        String(existing.schedule_id),
      );
      return {
        scheduleId: String(existing.schedule_id),
        source: "evidence_retest",
        status: selection.status,
        windowStartAt: win.windowStartAt,
        windowEndAt: win.windowEndAt,
        dueAt: win.dueAt,
        sealedQuestionId:
          params.now >= win.windowStartAt ? selection.sealed_question_id : null,
        deduplicated: true,
      };
    }

    // Otherwise merge sources and keep existing active schedule without creating a duplicate
    db.prepare(
      `UPDATE retest_schedules SET sources_json = ?, updated_at = ? WHERE schedule_id = ?`,
    ).run(JSON.stringify(sources), params.now, String(existing.schedule_id));

    return {
      scheduleId: String(existing.schedule_id),
      source: alreadyHasEvidence ? "evidence_retest" : targetSource,
      status: String(existing.status),
      windowStartAt: Number(existing.window_start_at),
      windowEndAt: Number(existing.window_end_at),
      dueAt: Number(existing.due_at),
      sealedQuestionId:
        params.now >= Number(existing.window_start_at) && existing.sealed_question_id
          ? String(existing.sealed_question_id)
          : null,
      deduplicated: true,
    };
  }

  if (params.judgeSource === "self_eval") {
    const dueAt = params.originalSubmittedAt + DEFAULT_SELF_REVIEW_DAYS * DAY_MS;
    const scheduleId = `sched-${randomUUID()}`;
    db.prepare(
      `INSERT INTO retest_schedules (
        schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
        source_attempt_id, sealed_question_id, window_start_at, window_end_at,
        due_at, sources_json, status, exposure_log_json, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      scheduleId,
      params.userAlias,
      params.examScopeId,
      params.conceptId,
      params.stablePointId,
      params.sourceAttemptId,
      null,
      dueAt,
      dueAt + 3 * DAY_MS,
      dueAt,
      JSON.stringify(["self_review"]),
      "scheduled",
      "[]",
      params.now,
      params.now,
    );
    return {
      scheduleId,
      source: "self_review",
      status: "scheduled",
      windowStartAt: dueAt,
      windowEndAt: dueAt + 3 * DAY_MS,
      dueAt,
      sealedQuestionId: null,
      deduplicated: false,
    };
  }

  const win = planRetestWindow(params.originalSubmittedAt);
  const selection = selectUnseenVariant(db, params.userAlias, params.familyId, params.now);
  const scheduleId = `sched-${randomUUID()}`;
  db.prepare(
    `INSERT INTO retest_schedules (
      schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
      source_attempt_id, sealed_question_id, window_start_at, window_end_at,
      due_at, sources_json, status, exposure_log_json, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    scheduleId,
    params.userAlias,
    params.examScopeId,
    params.conceptId,
    params.stablePointId,
    params.sourceAttemptId,
    selection.sealed_question_id,
    win.windowStartAt,
    win.windowEndAt,
    win.dueAt,
    JSON.stringify(["evidence_retest"]),
    selection.status,
    JSON.stringify(selection.exposure_log),
    params.now,
    params.now,
  );

  return {
    scheduleId,
    source: "evidence_retest",
    status: selection.status,
    windowStartAt: win.windowStartAt,
    windowEndAt: win.windowEndAt,
    dueAt: win.dueAt,
    // Never expose unexpired sealed_question_id in API/service response before window opens
    sealedQuestionId: win.windowStartAt <= params.now ? selection.sealed_question_id : null,
    deduplicated: false,
  };
}

function selectUnseenVariant(
  db: Database.Database,
  userAlias: string,
  familyId: string,
  now: number,
) {
  const usedIds = new Set(
    (
      db
        .prepare(
          `SELECT question_id FROM practice_attempts WHERE user_alias = ?
           UNION
           SELECT sealed_question_id AS question_id FROM retest_schedules
           WHERE user_alias = ? AND sealed_question_id IS NOT NULL`,
        )
        .all(userAlias, userAlias) as Array<{ question_id: string }>
    ).map((r) => r.question_id),
  );

  const variantRows = db
    .prepare(
      `SELECT q.question_id, q.status
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1 AND q.family_id = ? AND q.role = 'sealed_variant'
       ORDER BY q.question_id ASC`,
    )
    .all(familyId) as Array<{
    question_id: string;
    status: "active" | "frozen" | "retired";
  }>;

  return resolveSealedVariant(
    variantRows.map((v) => ({
      question_id: v.question_id,
      status: v.status,
      seen_or_exposed: usedIds.has(v.question_id),
    })),
    now,
  );
}
