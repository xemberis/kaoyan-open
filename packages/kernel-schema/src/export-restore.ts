import type Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getStoredPackCounts } from "./db";
import { rebuildContentFts, rebuildNotesFts } from "./migrations";
import { stableStringify, SUPPORTED_SCHEMA_VERSION } from "./pack-validator";
import { ALLOWED_SETTING_KEYS, ERROR_TAG_LABELS, type ErrorTag } from "./schemas";
import type {
  DeletionTombstone,
  ExportBundle,
  PointReminderRecord,
  RestorePreviewResult,
  UserNoteRecord,
} from "./types";

function computeBundleChecksum(
  payload: Omit<ExportBundle, "checksum_sha256">,
): string {
  return createHash("sha256")
    .update(stableStringify(payload), "utf8")
    .digest("hex");
}

function computeLegacyBundleChecksum(
  payload: Omit<ExportBundle, "checksum_sha256">,
): string {
  return createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
}

function sanitizeByokEndpointValueJson(valueJson: string): string {
  try {
    const raw = JSON.parse(valueJson);
    if (typeof raw !== "string" || !raw.trim()) return valueJson;
    const u = new URL(raw.trim());
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return JSON.stringify(u.toString().replace(/\/+$/, ""));
  } catch {
    return JSON.stringify("");
  }
}

function deriveSealedEnvelopeKey(userAlias: string, salt: string): Buffer {
  return createHash("sha256")
    .update(`kaoyan-open-sealed-envelope-v1:${userAlias}:${salt}`, "utf8")
    .digest();
}

function sealCustomVariantsEnvelope(
  userAlias: string,
  payload: {
    question_items: Record<string, unknown>[];
    rubric_points: Record<string, unknown>[];
  },
): {
  alg: "aes-256-gcm";
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
} {
  const salt = randomBytes(16).toString("hex");
  const iv = randomBytes(12);
  const key = deriveSealedEnvelopeKey(userAlias, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return {
    alg: "aes-256-gcm",
    salt,
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
    ciphertext: encrypted.toString("base64"),
  };
}

function unsealCustomVariantsEnvelope(
  userAlias: string,
  envelope: {
    alg: "aes-256-gcm";
    salt: string;
    iv: string;
    tag: string;
    ciphertext: string;
  },
): {
  question_items: Record<string, unknown>[];
  rubric_points: Record<string, unknown>[];
} | null {
  if (!envelope || envelope.alg !== "aes-256-gcm") return null;
  try {
    const key = deriveSealedEnvelopeKey(userAlias, envelope.salt);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.iv, "hex"),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(decrypted) as {
      question_items?: Record<string, unknown>[];
      rubric_points?: Record<string, unknown>[];
    };
    return {
      question_items: Array.isArray(parsed.question_items) ? parsed.question_items : [],
      rubric_points: Array.isArray(parsed.rubric_points) ? parsed.rubric_points : [],
    };
  } catch {
    return null;
  }
}

export function exportUserBundle(
  db: Database.Database,
  userAlias = "local-learner",
  now = Date.now(),
): ExportBundle {
  const packs = (
    db
      .prepare(
        "SELECT pack_id, pack_version, checksum_sha256, enabled FROM content_packs ORDER BY pack_id ASC",
      )
      .all() as Array<{
      pack_id: string;
      pack_version: string;
      checksum_sha256: string;
      enabled: number;
    }>
  ).map((p) => ({
    pack_id: p.pack_id,
    pack_version: p.pack_version,
    checksum_sha256: p.checksum_sha256,
    enabled: Boolean(p.enabled),
  }));

  // Build attempt_id -> family_id lookup so locked schedules preserve non-sensitive re-binding key
  const attemptFamilyMap = new Map<string, string>();
  for (const ar of db
    .prepare("SELECT attempt_id, family_id FROM practice_attempts WHERE user_alias = ?")
    .all(userAlias) as Array<{ attempt_id: string; family_id: string }>) {
    attemptFamilyMap.set(ar.attempt_id, ar.family_id);
  }

  // Explicitly exclude any premature sealed variant stems/answers and NEVER include BYOK secrets.
  const schedules = (
    db
      .prepare("SELECT * FROM retest_schedules WHERE user_alias = ? ORDER BY created_at ASC")
      .all(userAlias) as Array<Record<string, unknown>>
  ).map((row) => {
    const windowStart = Number(row.window_start_at);
    const isUnlocked = now >= windowStart;
    const sourceAttemptId = row.source_attempt_id ? String(row.source_attempt_id) : "";
    const targetFamilyId = sourceAttemptId ? attemptFamilyMap.get(sourceAttemptId) ?? null : null;
    return {
      ...row,
      sealed_question_id: isUnlocked ? row.sealed_question_id : null,
      sealed_locked: !isUnlocked,
      target_family_id: targetFamilyId,
    };
  });

  const rawSettings = db
    .prepare("SELECT * FROM app_settings ORDER BY key ASC")
    .all() as Array<{ key: string; value_json: string; updated_at: number }>;

  const safeSettings = rawSettings
    .filter(
      (s) =>
        ALLOWED_SETTING_KEYS.has(s.key) &&
        !s.key.toLowerCase().includes("secret") &&
        !s.key.toLowerCase().includes("api_key") &&
        !s.key.toLowerCase().includes("token"),
    )
    .map((s) =>
      s.key === "byok_endpoint_url"
        ? { ...s, value_json: sanitizeByokEndpointValueJson(s.value_json) }
        : s,
    );

  // Export user-owned custom pack ('user-notes-custom') so self-authored sets survive backup/restore
  const customPackRow =
    (db
      .prepare("SELECT * FROM content_packs WHERE pack_id = 'user-notes-custom'")
      .get() as Record<string, unknown> | undefined) ?? null;
  const customConcepts = db
    .prepare("SELECT * FROM concepts WHERE pack_id = 'user-notes-custom' ORDER BY concept_id ASC")
    .all() as Record<string, unknown>[];
  const customFamilies = db
    .prepare("SELECT * FROM question_families WHERE pack_id = 'user-notes-custom' ORDER BY family_id ASC")
    .all() as Record<string, unknown>[];
  // Export ONLY visible custom questions in plaintext; seal any locked custom sealed_variant
  // inside an AES-256-GCM envelope so backups contain zero spoiler text while preserving cross-PC restore!
  const allCustomQuestions = db
    .prepare("SELECT * FROM question_items WHERE pack_id = 'user-notes-custom' ORDER BY question_id ASC")
    .all() as Record<string, unknown>[];
  const unlockedCustomSealedIds = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT sealed_question_id
           FROM retest_schedules
           WHERE user_alias = ?
             AND sealed_question_id IS NOT NULL
             AND status IN ('scheduled', 'dispatched', 'completed')
             AND window_start_at <= ?`,
        )
        .all(userAlias, now) as Array<{ sealed_question_id: string }>
    ).map((r) => r.sealed_question_id),
  );
  const customQuestions: Record<string, unknown>[] = [];
  const lockedCustomQuestions: Record<string, unknown>[] = [];
  for (const q of allCustomQuestions) {
    const qid = String(q.question_id);
    if (String(q.role) === "sealed_variant" && !unlockedCustomSealedIds.has(qid)) {
      lockedCustomQuestions.push(q);
    } else {
      customQuestions.push(q);
    }
  }
  const exportedCustomQids = new Set(customQuestions.map((q) => String(q.question_id)));
  const lockedCustomQids = new Set(lockedCustomQuestions.map((q) => String(q.question_id)));
  const allCustomRubrics = db
    .prepare(
      `SELECT rp.* FROM rubric_points rp
       JOIN question_items q ON q.question_id = rp.question_id
       WHERE q.pack_id = 'user-notes-custom'
       ORDER BY rp.question_id ASC, rp.order_index ASC`,
    )
    .all() as Record<string, unknown>[];
  const customRubrics = allCustomRubrics.filter((rp) =>
    exportedCustomQids.has(String(rp.question_id)),
  );
  const lockedCustomRubrics = allCustomRubrics.filter((rp) =>
    lockedCustomQids.has(String(rp.question_id)),
  );
  const sealedVariantsEnvelope =
    lockedCustomQuestions.length > 0
      ? sealCustomVariantsEnvelope(userAlias, {
          question_items: lockedCustomQuestions,
          rubric_points: lockedCustomRubrics,
        })
      : undefined;

  const payload: Omit<ExportBundle, "checksum_sha256"> = {
    format: "kaoyan-open-backup-v1",
    schema_version: SUPPORTED_SCHEMA_VERSION,
    exported_at: now,
    user_alias: userAlias,
    installed_packs: packs,
    data: {
      stage_events: db
        .prepare("SELECT * FROM stage_events WHERE user_alias = ? ORDER BY created_at ASC")
        .all(userAlias) as Record<string, unknown>[],
      practice_attempts: db
        .prepare("SELECT * FROM practice_attempts WHERE user_alias = ? ORDER BY submitted_at ASC")
        .all(userAlias) as Record<string, unknown>[],
      attempt_conflicts: db
        .prepare("SELECT * FROM attempt_conflicts ORDER BY created_at ASC")
        .all() as Record<string, unknown>[],
      point_judgments: db
        .prepare(
          `SELECT pj.* FROM point_judgments pj
           JOIN practice_attempts pa ON pa.attempt_id = pj.attempt_id
           WHERE pa.user_alias = ?
           ORDER BY pj.created_at ASC`,
        )
        .all(userAlias) as Record<string, unknown>[],
      mastery_ledger: db
        .prepare("SELECT * FROM mastery_ledger WHERE user_alias = ?")
        .all(userAlias) as Record<string, unknown>[],
      retest_schedules: schedules,
      deletion_tombstones: db
        .prepare("SELECT * FROM deletion_tombstones WHERE user_alias = ? ORDER BY deleted_at ASC")
        .all(userAlias) as DeletionTombstone[],
      user_notes: db
        .prepare("SELECT * FROM user_notes WHERE user_alias = ? ORDER BY created_at ASC")
        .all(userAlias) as UserNoteRecord[],
      point_reminders: db
        .prepare("SELECT * FROM point_reminders WHERE user_alias = ? ORDER BY updated_at ASC")
        .all(userAlias) as PointReminderRecord[],
      study_sessions_log: db
        .prepare("SELECT * FROM study_sessions_log WHERE user_alias = ? ORDER BY started_at ASC")
        .all(userAlias) as Record<string, unknown>[],
      app_settings: safeSettings,
      vocab_progress: db
        .prepare("SELECT * FROM vocab_progress WHERE user_alias = ? ORDER BY updated_at ASC")
        .all(userAlias) as Record<string, unknown>[],
      ...(customPackRow
        ? {
            custom_pack: {
              pack: customPackRow,
              concepts: customConcepts,
              question_families: customFamilies,
              question_items: customQuestions,
              rubric_points: customRubrics,
              ...(sealedVariantsEnvelope
                ? { sealed_variants_envelope: sealedVariantsEnvelope }
                : {}),
            },
          }
        : {}),
    },
  };

  return {
    ...payload,
    checksum_sha256: computeBundleChecksum(payload),
  };
}

interface RestoreNoteSelection {
  excludeNoteIds?: string[];
  overwriteNewerNoteIds?: string[];
}

function selectRestorableNotes(
  notes: RestorePreviewResult["notesPreview"],
  options: RestoreNoteSelection,
) {
  const excluded = new Set(options.excludeNoteIds ?? []);
  const forced = new Set(options.overwriteNewerNoteIds ?? []);
  return notes.filter((note) => !note.blockedByTombstone && !note.alreadyPresent && !excluded.has(note.note_id) &&
    (!note.newerLocalExists || forced.has(note.note_id)));
}

function selectRestorableReminders(db: Database.Database, bundle: ExportBundle) {
  const findLocal = db.prepare(
    "SELECT * FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?",
  );
  return (bundle.data.point_reminders ?? []).filter((reminder) => {
    const local = findLocal.get(reminder.user_alias, reminder.stable_point_id) as
      | PointReminderRecord
      | undefined;
    if (!local) return true;
    if (local.updated_at !== reminder.updated_at) return local.updated_at < reminder.updated_at;
    return local.reminder_id !== reminder.reminder_id || local.content !== reminder.content ||
      local.concept_id !== (reminder.concept_id ?? null);
  });
}

function countNewCustomQuestions(db: Database.Database, customPack: ExportBundle["data"]["custom_pack"]) {
  const packId = "user-notes-custom";
  if (customPack?.pack?.pack_id !== packId) return 0;

  const conceptOwner = db.prepare("SELECT pack_id FROM concepts WHERE concept_id = ?").pluck();
  const familyOwner = db.prepare("SELECT pack_id FROM question_families WHERE family_id = ?").pluck();
  const questionOwner = db.prepare("SELECT pack_id FROM question_items WHERE question_id = ?").pluck();

  const proposedConcepts = new Set((customPack.concepts ?? [])
    .filter((concept) => concept.pack_id === packId && conceptOwner.get(String(concept.concept_id)) === undefined)
    .map((concept) => String(concept.concept_id)));
  const conceptIsAvailable = (id: string) => proposedConcepts.has(id) || conceptOwner.get(id) === packId;
  const proposedFamilies = new Set((customPack.question_families ?? [])
    .filter((family) => family.pack_id === packId && conceptIsAvailable(String(family.concept_id)) &&
      familyOwner.get(String(family.family_id)) === undefined)
    .map((family) => String(family.family_id)));

  const newQuestionIds = new Set<string>();
  for (const question of customPack.question_items ?? []) {
    const id = String(question.question_id);
    const familyId = String(question.family_id);
    if (question.pack_id === packId && questionOwner.get(id) === undefined &&
      conceptIsAvailable(String(question.concept_id)) &&
      (proposedFamilies.has(familyId) || familyOwner.get(familyId) === packId)) {
      newQuestionIds.add(id);
    }
  }
  return newQuestionIds.size;
}

function hasVocabProgressConflict(db: Database.Database, progress: NonNullable<ExportBundle["data"]["vocab_progress"]>) {
  if (progress.length === 0) return false;
  const claims = new Map<string, string | null>();
  const stored = db.prepare("SELECT DISTINCT word_id, pack_id FROM vocab_progress").all() as
    Array<{ word_id: string; pack_id: string }>;
  for (const { word_id, pack_id } of stored) {
    const prior = claims.get(word_id);
    claims.set(word_id, prior === undefined || prior === pack_id ? pack_id : null);
  }
  const findInstalledOwner = db.prepare("SELECT pack_id FROM vocab_words WHERE word_id = ?").pluck();
  for (const { word_id, pack_id } of progress) {
    const wordId = String(word_id);
    const packId = String(pack_id);
    const installed = findInstalledOwner.get(wordId);
    const saved = claims.get(wordId);
    if ((installed !== undefined && installed !== packId) || (saved !== undefined && saved !== packId)) {
      return true;
    }
    claims.set(wordId, packId);
  }
  return false;
}

type BackupRow = Record<string, unknown>;

interface RetestCompletion {
  scheduleId: string;
  completedAt: number;
  attempt: BackupRow;
}

interface RetestRestorePlan {
  count: number;
  completions: RetestCompletion[];
  newCompletionAttempts: Map<unknown, BackupRow>;
  skippedNewSchedules: Set<unknown>;
}

const RETEST_APPOINTMENT_FIELDS = [
  "user_alias", "exam_scope_id", "concept_id", "stable_point_id", "source_attempt_id",
  "sealed_question_id", "window_start_at", "window_end_at", "due_at", "sources_json",
  "exposure_log_json", "created_at",
];

function sameStoredAttempt(stored: BackupRow | undefined, backup: BackupRow): boolean {
  return stored !== undefined && Object.entries(stored).every(([key, value]) => backup[key] === value);
}

function planRetestRestore(
  db: Database.Database, bundle: ExportBundle, userAlias: string,
): RetestRestorePlan {
  const attempts = bundle.data.practice_attempts ?? [];
  const byId = new Map(attempts.map((attempt) => [attempt.attempt_id, attempt]));
  const bySubmission = new Map(attempts.map((attempt) => [attempt.submission_id, attempt]));
  const schedules = bundle.data.retest_schedules ?? [];
  const completionClaims = new Map<string, number>();
  for (const { completed_attempt_id } of schedules) {
    if (typeof completed_attempt_id === "string") {
      completionClaims.set(completed_attempt_id, (completionClaims.get(completed_attempt_id) ?? 0) + 1);
    }
  }
  const findSchedule = db.prepare("SELECT * FROM retest_schedules WHERE schedule_id = ?");
  const findAttempt = db.prepare("SELECT * FROM practice_attempts WHERE attempt_id = ?");
  const findSubmission = db.prepare("SELECT * FROM practice_attempts WHERE submission_id = ?");
  const findClaimedCompletion = db.prepare("SELECT 1 FROM retest_schedules WHERE completed_attempt_id = ?");
  const completions: RetestCompletion[] = [];
  const newCompletionAttempts = new Map<unknown, BackupRow>();
  const skippedNewSchedules = new Set<unknown>();
  const canRestoreAttempt = (attempt: BackupRow) => {
    const existingById = findAttempt.get(attempt.attempt_id) as BackupRow | undefined;
    const existingBySubmission = findSubmission.get(attempt.submission_id) as BackupRow | undefined;
    return bySubmission.get(attempt.submission_id) === attempt &&
      (!existingById || sameStoredAttempt(existingById, attempt)) &&
      (!existingBySubmission || sameStoredAttempt(existingBySubmission, attempt));
  };
  let count = 0;

  for (const incoming of schedules) {
    const local = findSchedule.get(incoming.schedule_id) as BackupRow | undefined;
    if (!local) {
      const completionId = incoming.completed_attempt_id;
      if (incoming.status === "completed" && completionId != null) {
        const backupAttempt = byId.get(completionId);
        const knownAttempt = typeof completionId === "string"
          ? findAttempt.get(completionId) as BackupRow | undefined : undefined;
        const attempt = backupAttempt ?? knownAttempt;
        if (
          !attempt || typeof attempt.submission_id !== "string" ||
          attempt.user_alias !== incoming.user_alias || (backupAttempt && !canRestoreAttempt(backupAttempt))
        ) {
          skippedNewSchedules.add(incoming.schedule_id);
          continue;
        }
        newCompletionAttempts.set(incoming.schedule_id, attempt);
      }
      count += 1;
      continue;
    }
    // 没有可用的改期基线。只接收完全匹配且创建后未更新的本机预约。
    if (
      incoming.status !== "completed" || incoming.user_alias !== userAlias ||
      typeof incoming.schedule_id !== "string" || typeof incoming.updated_at !== "number" ||
      (local.status !== "scheduled" && local.status !== "dispatched") ||
      local.completed_attempt_id !== null || local.updated_at !== local.created_at ||
      typeof local.updated_at !== "number" || incoming.updated_at <= local.updated_at ||
      !RETEST_APPOINTMENT_FIELDS.every((key) => local[key] === incoming[key])
    ) continue;

    const original = byId.get(incoming.source_attempt_id);
    const attempt = byId.get(incoming.completed_attempt_id);
    if (
      !original || !attempt || typeof original.attempt_id !== "string" ||
      typeof attempt.attempt_id !== "string" || typeof attempt.submission_id !== "string" ||
      original.attempt_id === attempt.attempt_id ||
      completionClaims.get(attempt.attempt_id) !== 1 || findClaimedCompletion.get(attempt.attempt_id)
    ) continue;
    if (
      original.user_alias !== userAlias || attempt.user_alias !== userAlias ||
      original.exam_scope_id !== incoming.exam_scope_id || attempt.exam_scope_id !== incoming.exam_scope_id ||
      original.concept_id !== incoming.concept_id || attempt.concept_id !== incoming.concept_id ||
      original.pack_id !== attempt.pack_id || attempt.status !== "submitted" || attempt.attempt_role !== "retest" ||
      attempt.submitted_at !== incoming.updated_at || attempt.submitted_at < Number(local.window_start_at) ||
      attempt.submitted_at >= Number(local.window_end_at) ||
      (local.sealed_question_id !== null && attempt.question_id !== local.sealed_question_id)
    ) continue;

    if (
      !sameStoredAttempt(findAttempt.get(original.attempt_id) as BackupRow | undefined, original) ||
      !canRestoreAttempt(attempt)
    ) continue;

    completions.push({ scheduleId: incoming.schedule_id, completedAt: incoming.updated_at, attempt });
    count += 1;
  }
  return { count, completions, newCompletionAttempts, skippedNewSchedules };
}

export function previewRestoreBundle(
  db: Database.Database,
  bundle: ExportBundle,
  userAlias = "local-learner",
  options: RestoreNoteSelection = {},
): RestorePreviewResult {
  const { retestPlan, ...preview } = buildRestorePlan(db, bundle, userAlias, options);
  return preview;
}

function buildRestorePlan(
  db: Database.Database,
  bundle: ExportBundle,
  userAlias: string,
  options: RestoreNoteSelection,
): RestorePreviewResult & { retestPlan: RetestRestorePlan | null } {
  const errors: string[] = [];
  let legacyChecksumCompat = false;
  if (!bundle || bundle.format !== "kaoyan-open-backup-v1") {
    errors.push("备份文件格式标识无效");
  }
  if (bundle?.schema_version !== SUPPORTED_SCHEMA_VERSION) {
    errors.push(
      `Schema 版本不兼容：期望 ${SUPPORTED_SCHEMA_VERSION}，实际 ${String(bundle?.schema_version)}`,
    );
  }
  if (bundle && errors.length === 0) {
    const { checksum_sha256, ...rest } = bundle;
    const expectedStable = computeBundleChecksum(rest);
    if (checksum_sha256 !== expectedStable) {
      const expectedLegacy = computeLegacyBundleChecksum(rest);
      if (checksum_sha256 === expectedLegacy) {
        legacyChecksumCompat = true;
      } else {
        errors.push("备份文件 SHA-256 校验失败，文件可能已损坏或被篡改");
      }
    }
  }
  if (errors.length === 0 && hasVocabProgressConflict(db, bundle.data.vocab_progress ?? [])) {
    errors.push("备份中的英语词条编号已归属其他词包，已停止恢复以保留现有进度。");
  }
  if (errors.length > 0) {
    return {
      retestPlan: null,
      valid: false,
      errors,
      legacyChecksumCompat: false,
      staleBackupWarning: false,
      staleReason: null,
      tombstoneCountMerged: 0,
      filteredByTombstone: [],
      newerLocalProtectedCount: 0,
      restorableCounts: {
        notes: 0,
        attempts: 0,
        judgments: 0,
        schedules: 0,
        events: 0,
        ledger: 0,
        conflicts: 0,
        reminders: 0,
        settings: 0,
        vocab_progress: 0,
      },
      notesPreview: [],
    };
  }

  const currentTombstones = db
    .prepare("SELECT * FROM deletion_tombstones WHERE user_alias = ?")
    .all(userAlias) as DeletionTombstone[];
  const backupTombstones = bundle.data.deletion_tombstones ?? [];

  const mergedTombstoneMap = new Map<string, DeletionTombstone>();
  for (const t of [...currentTombstones, ...backupTombstones]) {
    const key = `${t.entity_type}::${t.entity_id}`;
    const prev = mergedTombstoneMap.get(key);
    if (!prev || t.deleted_at > prev.deleted_at) {
      mergedTombstoneMap.set(key, t);
    }
  }

  const backupTombstoneKeys = new Set(
    backupTombstones.map((t) => `${t.entity_type}::${t.entity_id}`),
  );
  const newerLocalTombstones = currentTombstones.filter(
    (t) =>
      t.deleted_at > bundle.exported_at ||
      !backupTombstoneKeys.has(`${t.entity_type}::${t.entity_id}`),
  );

  const localNotesMap = new Map<string, { updated_at: number; note_version: number }>();
  for (const ln of db
    .prepare("SELECT note_id, updated_at, note_version FROM user_notes WHERE user_alias = ?")
    .all(userAlias) as Array<{ note_id: string; updated_at: number; note_version: number }>) {
    localNotesMap.set(ln.note_id, ln);
  }

  const filteredByTombstone: Array<{
    entity_type: string;
    entity_id: string;
    title?: string;
  }> = [];

  let newerLocalProtectedCount = 0;
  const findIdenticalNote = db.prepare(
    `SELECT 1 FROM user_notes
     WHERE user_alias = ? AND note_id = ? AND exam_scope_id = ? AND concept_id IS ?
       AND title = ? AND content = ? AND note_version = ? AND created_at = ? AND updated_at = ?`,
  );

  const notesPreview = (bundle.data.user_notes ?? []).map((n) => {
    const tomb = mergedTombstoneMap.get(`user_note::${n.note_id}`);
    const blocked = Boolean(tomb);
    if (blocked) {
      filteredByTombstone.push({
        entity_type: "user_note",
        entity_id: n.note_id,
        title: n.title,
      });
    }
    const localNote = localNotesMap.get(n.note_id);
    const newerLocalExists =
      !blocked &&
      Boolean(
        localNote &&
          (localNote.updated_at > n.updated_at || localNote.note_version > n.note_version),
      );
    if (newerLocalExists) newerLocalProtectedCount += 1;
    const alreadyPresent = !blocked && localNote !== undefined && localNote.updated_at === n.updated_at &&
      localNote.note_version === n.note_version &&
      Boolean(findIdenticalNote.get(n.user_alias, n.note_id, n.exam_scope_id, n.concept_id ?? null,
        n.title, n.content, n.note_version, n.created_at, n.updated_at));

    return {
      note_id: n.note_id,
      title: n.title,
      updated_at: n.updated_at,
      blockedByTombstone: blocked,
      alreadyPresent,
      newerLocalExists,
      localUpdatedAt: localNote?.updated_at ?? null,
    };
  });

  const staleBackupWarning =
    newerLocalTombstones.length > 0 ||
    newerLocalProtectedCount > 0 ||
    (currentTombstones.length === 0 &&
      backupTombstones.length === 0 &&
      Date.now() - bundle.exported_at > 7 * 86400_000);

  const reasons: string[] = [];
  if (newerLocalTombstones.length > 0) {
    reasons.push(
      `检测到当前库存在 ${newerLocalTombstones.length} 条较新的删除墓碑（旧备份无从得知这些删除记录），已默认拦截 ${filteredByTombstone.length} 条已删笔记防止复活。`,
    );
  }
  if (newerLocalProtectedCount > 0) {
    reasons.push(
      `本机存在 ${newerLocalProtectedCount} 条更新版本的笔记，默认保留本机较新版本不被旧备份静默覆盖。`,
    );
  }
  if (reasons.length === 0 && staleBackupWarning) {
    reasons.push("该离线备份导出时间超过 7 天且不含最新删除墓碑，请先确认预览范围后再恢复。");
  }

  const safeSettingsCount = (bundle.data.app_settings ?? []).filter((s) =>
    ALLOWED_SETTING_KEYS.has(String(s.key ?? "")),
  ).length;
  const findExistingAttempt = db.prepare(
    "SELECT 1 FROM practice_attempts WHERE attempt_id = ? OR submission_id = ?",
  );
  const findExistingJudgment = db.prepare("SELECT 1 FROM point_judgments WHERE judgment_id = ?");
  const retestPlan = planRetestRestore(db, bundle, userAlias);
  const findExistingEvent = db.prepare("SELECT 1 FROM stage_events WHERE event_id = ?");

  return {
    retestPlan,
    valid: true,
    errors: [],
    legacyChecksumCompat,
    staleBackupWarning,
    staleReason: reasons.length > 0 ? reasons.join(" ") : null,
    tombstoneCountMerged: mergedTombstoneMap.size,
    filteredByTombstone,
    newerLocalProtectedCount,
    restorableCounts: {
      notes: selectRestorableNotes(notesPreview, options).length,
      attempts: (bundle.data.practice_attempts ?? []).filter(
        (a) => !findExistingAttempt.get(a.attempt_id, a.submission_id),
      ).length,
      judgments: (bundle.data.point_judgments ?? []).filter(
        (j) => !findExistingJudgment.get(j.judgment_id),
      ).length,
      schedules: retestPlan.count,
      events: (bundle.data.stage_events ?? []).filter(
        (event) => !findExistingEvent.get(event.event_id),
      ).length,
      ledger: (bundle.data.mastery_ledger ?? []).length,
      conflicts: (bundle.data.attempt_conflicts ?? []).length,
      reminders: selectRestorableReminders(db, bundle).length,
      settings: safeSettingsCount,
      vocab_progress: (bundle.data.vocab_progress ?? []).length,
      custom_questions: countNewCustomQuestions(db, bundle.data.custom_pack),
    },
    notesPreview,
  };
}

export function applyRestoreBundle(
  db: Database.Database,
  bundle: ExportBundle,
  options: RestoreNoteSelection & { userAlias?: string } = {},
): RestorePreviewResult & { applied: boolean } {
  return db.transaction(() => restoreInTransaction(db, bundle, options)).immediate();
}

function restoreInTransaction(
  db: Database.Database,
  bundle: ExportBundle,
  options: RestoreNoteSelection & { userAlias?: string },
): RestorePreviewResult & { applied: boolean } {
  const userAlias = options.userAlias ?? bundle.user_alias ?? "local-learner";
  const { retestPlan, ...preview } = buildRestorePlan(db, bundle, userAlias, options);
  if (!retestPlan) {
    return { ...preview, applied: false };
  }

  const allowedNoteIds = new Set(
    selectRestorableNotes(preview.notesPreview, options).map((note) => note.note_id),
  );

  let addedCustomQuestions = 0;
  const tx = db.transaction(() => {
    // 0. Restore user-owned custom pack ('user-notes-custom') in strict FK order before notes/attempts
    const cp = bundle.data.custom_pack;
    if (cp && cp.pack && String(cp.pack.pack_id) === "user-notes-custom") {
      const p = cp.pack;
      db.prepare(
        `INSERT OR IGNORE INTO content_packs (
          pack_id, pack_version, schema_version, subject_group, title,
          optional_flag, demo_placeholder, license, source_note,
          counts_json, rights_json, checksum_sha256, enabled, installed_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        "user-notes-custom",
        p.pack_version,
        p.schema_version,
        p.subject_group,
        p.title,
        p.optional_flag,
        p.demo_placeholder,
        p.license,
        p.source_note,
        p.counts_json,
        p.rights_json,
        p.checksum_sha256,
        p.enabled,
        p.installed_at,
      );

      const insConcept = db.prepare(
        `INSERT OR IGNORE INTO concepts (
          concept_id, pack_id, exam_scope_id, chapter, title,
          quick_card_json, stage_tags_json, importance_level,
          importance_weight, disputed_or_missing, family_ids_json
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const c of cp.concepts ?? []) {
        if (String(c.pack_id) !== "user-notes-custom") continue;
        insConcept.run(
          c.concept_id,
          "user-notes-custom",
          c.exam_scope_id,
          c.chapter,
          c.title,
          c.quick_card_json,
          c.stage_tags_json,
          c.importance_level,
          c.importance_weight,
          c.disputed_or_missing,
          c.family_ids_json,
        );
      }

      const validCustomConceptIds = new Set(
        (
          db
            .prepare("SELECT concept_id FROM concepts WHERE pack_id = 'user-notes-custom'")
            .all() as Array<{ concept_id: string }>
        ).map((r) => r.concept_id),
      );

      const insFamily = db.prepare(
        `INSERT OR IGNORE INTO question_families (
          family_id, pack_id, concept_id, title, compatible_types_json
        ) VALUES (?,?,?,?,?)`,
      );
      for (const f of cp.question_families ?? []) {
        if (String(f.pack_id) !== "user-notes-custom") continue;
        if (!validCustomConceptIds.has(String(f.concept_id))) continue;
        insFamily.run(
          f.family_id,
          "user-notes-custom",
          f.concept_id,
          f.title,
          f.compatible_types_json,
        );
      }

      const validCustomFamilyIds = new Set(
        (
          db
            .prepare("SELECT family_id FROM question_families WHERE pack_id = 'user-notes-custom'")
            .all() as Array<{ family_id: string }>
        ).map((r) => r.family_id),
      );

      const insQ = db.prepare(
        `INSERT OR IGNORE INTO question_items (
          question_id, pack_id, family_id, concept_id, question_version,
          question_type, role, stem, options_json, correct_option,
          reference_answer, outline_hints_json, rights_json,
          provenance_type, provenance_version, rubric_version, status, errata_version
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const q of cp.question_items ?? []) {
        if (String(q.pack_id) !== "user-notes-custom") continue;
        if (!validCustomConceptIds.has(String(q.concept_id))) continue;
        if (!validCustomFamilyIds.has(String(q.family_id))) continue;
        addedCustomQuestions += insQ.run(
          q.question_id,
          "user-notes-custom",
          q.family_id,
          q.concept_id,
          q.question_version,
          q.question_type,
          q.role,
          q.stem,
          q.options_json ?? null,
          q.correct_option ?? null,
          q.reference_answer,
          q.outline_hints_json,
          q.rights_json,
          q.provenance_type,
          q.provenance_version,
          q.rubric_version,
          q.status,
          q.errata_version ?? null,
        ).changes;
      }

      // Also restore any sealed custom retest variants from the AES-256-GCM envelope
      let unsealedRubrics: Record<string, unknown>[] = [];
      if (cp.sealed_variants_envelope) {
        const unsealed =
          unsealCustomVariantsEnvelope(bundle.user_alias || userAlias, cp.sealed_variants_envelope) ??
          unsealCustomVariantsEnvelope(userAlias, cp.sealed_variants_envelope);
        if (unsealed) {
          for (const sq of unsealed.question_items) {
            if (String(sq.pack_id) !== "user-notes-custom") continue;
            if (String(sq.role) !== "sealed_variant") continue;
            if (!validCustomConceptIds.has(String(sq.concept_id))) continue;
            if (!validCustomFamilyIds.has(String(sq.family_id))) continue;
            insQ.run(
              sq.question_id,
              "user-notes-custom",
              sq.family_id,
              sq.concept_id,
              sq.question_version,
              sq.question_type,
              "sealed_variant",
              sq.stem,
              sq.options_json ?? null,
              sq.correct_option ?? null,
              sq.reference_answer,
              sq.outline_hints_json,
              sq.rights_json,
              sq.provenance_type,
              sq.provenance_version,
              sq.rubric_version,
              sq.status,
              sq.errata_version ?? null,
            );
          }
          unsealedRubrics = unsealed.rubric_points;
        }
      }

      // Query SQLite AFTER insQ so colliding formal question_ids (e.g. Q-REL-03) are NEVER trusted
      const validCustomQuestionIds = new Set(
        (
          db
            .prepare("SELECT question_id FROM question_items WHERE pack_id = 'user-notes-custom'")
            .all() as Array<{ question_id: string }>
        ).map((r) => r.question_id),
      );

      const insRp = db.prepare(
        `INSERT OR IGNORE INTO rubric_points (
          id, question_id, stable_point_id, rubric_version, title,
          rule_text, weight, required, accept_examples_json,
          reject_examples_json, evidence_locator, remediation_text, order_index
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const r of [...(cp.rubric_points ?? []), ...unsealedRubrics]) {
        if (!validCustomQuestionIds.has(String(r.question_id))) continue;
        insRp.run(
          r.id,
          r.question_id,
          r.stable_point_id,
          r.rubric_version,
          r.title,
          r.rule_text,
          r.weight ?? null,
          r.required,
          r.accept_examples_json,
          r.reject_examples_json,
          r.evidence_locator,
          r.remediation_text,
          r.order_index,
        );
      }

      db.prepare("UPDATE content_packs SET counts_json = ? WHERE pack_id = 'user-notes-custom'").run(
        JSON.stringify(getStoredPackCounts(db, "user-notes-custom")),
      );
    }

    const insertTomb = db.prepare(
      `INSERT OR IGNORE INTO deletion_tombstones (
        tombstone_id, entity_type, entity_id, deleted_at, reason, user_alias
      ) VALUES (?,?,?,?,?,?)`,
    );
    for (const t of bundle.data.deletion_tombstones ?? []) {
      insertTomb.run(
        t.tombstone_id,
        t.entity_type,
        t.entity_id,
        t.deleted_at,
        t.reason,
        t.user_alias,
      );
    }

    const insertNote = db.prepare(
      `INSERT OR REPLACE INTO user_notes (
        note_id, user_alias, exam_scope_id, concept_id, title, content,
        note_version, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    for (const n of bundle.data.user_notes ?? []) {
      if (!allowedNoteIds.has(n.note_id)) continue;
      insertNote.run(
        n.note_id,
        n.user_alias,
        n.exam_scope_id,
        n.concept_id ?? null,
        n.title,
        n.content,
        n.note_version,
        n.created_at,
        n.updated_at,
      );
    }

    // Restore point_reminders (newer wins)
    const insertReminder = db.prepare(
      `INSERT OR REPLACE INTO point_reminders (
        reminder_id, user_alias, stable_point_id, concept_id, content, updated_at
      ) VALUES (?,?,?,?,?,?)`,
    );
    for (const rem of selectRestorableReminders(db, bundle)) {
      insertReminder.run(
        rem.reminder_id,
        rem.user_alias,
        rem.stable_point_id,
        rem.concept_id ?? null,
        rem.content,
        rem.updated_at,
      );
    }

    const insertEvent = db.prepare(
      `INSERT OR IGNORE INTO stage_events (
        event_id, user_alias, exam_scope_id, subject_group, concept_id,
        event_source, payload_json, pack_version, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    for (const e of bundle.data.stage_events ?? []) {
      insertEvent.run(
        e.event_id,
        e.user_alias,
        e.exam_scope_id,
        e.subject_group,
        e.concept_id,
        e.event_source,
        e.payload_json,
        e.pack_version,
        e.created_at,
      );
    }

    const insertAttempt = db.prepare(
      `INSERT OR IGNORE INTO practice_attempts (
        attempt_id, user_alias, exam_scope_id, pack_id, pack_version,
        question_id, question_version, family_id, concept_id,
        attempt_role, input_mode, answer_text, content_sha256,
        submission_id, local_study_day, started_at, submitted_at,
        duration_ms, first_answer_viewed_at, hint_used, seen_before,
        parent_attempt_id, is_effective_independent, status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const a of bundle.data.practice_attempts ?? []) {
      insertAttempt.run(
        a.attempt_id,
        a.user_alias,
        a.exam_scope_id,
        a.pack_id,
        a.pack_version,
        a.question_id,
        a.question_version,
        a.family_id,
        a.concept_id,
        a.attempt_role,
        a.input_mode,
        a.answer_text,
        a.content_sha256,
        a.submission_id,
        a.local_study_day,
        a.started_at,
        a.submitted_at,
        a.duration_ms,
        a.first_answer_viewed_at ?? null,
        a.hint_used,
        a.seen_before,
        a.parent_attempt_id ?? null,
        a.is_effective_independent,
        a.status,
      );
    }

    // Restore attempt_conflicts (previously omitted!)
    const insertConflict = db.prepare(
      `INSERT OR IGNORE INTO attempt_conflicts (
        conflict_id, submission_id, existing_attempt_id,
        incoming_payload_json, created_at, resolved_choice
      ) VALUES (?,?,?,?,?,?)`,
    );
    for (const c of bundle.data.attempt_conflicts ?? []) {
      insertConflict.run(
        c.conflict_id,
        c.submission_id,
        c.existing_attempt_id,
        c.incoming_payload_json,
        c.created_at,
        c.resolved_choice ?? null,
      );
    }

    const insertJudgment = db.prepare(
      `INSERT OR IGNORE INTO point_judgments (
        judgment_id, attempt_id, stable_point_id, rubric_version,
        answer_excerpt, evidence_locator, verdict, judge_source,
        revision_type, supersedes_judgment_id, reason_note, created_at, error_tag
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const j of bundle.data.point_judgments ?? []) {
      insertJudgment.run(
        j.judgment_id,
        j.attempt_id,
        j.stable_point_id,
        j.rubric_version,
        j.answer_excerpt,
        j.evidence_locator,
        j.verdict,
        j.judge_source,
        j.revision_type,
        j.supersedes_judgment_id ?? null,
        j.reason_note,
        j.created_at,
        j.error_tag ?? null,
      );
    }

    const insertLedger = db.prepare(
      `INSERT OR REPLACE INTO mastery_ledger (
        user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version,
        effective_n, effective_m, m_score, fsrs_stability, fsrs_difficulty,
        fsrs_due_at, last_evidence_at, weak_signal_count, self_review_count,
        recovered_count, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const l of bundle.data.mastery_ledger ?? []) {
      insertLedger.run(
        l.user_alias,
        l.exam_scope_id,
        l.concept_id,
        l.stable_point_id,
        l.knowledge_version,
        l.effective_n,
        l.effective_m,
        l.m_score,
        l.fsrs_stability,
        l.fsrs_difficulty,
        l.fsrs_due_at ?? null,
        l.last_evidence_at ?? null,
        l.weak_signal_count,
        l.self_review_count,
        l.recovered_count,
        l.updated_at,
      );
    }

    const findRestoredAttempt = db.prepare("SELECT * FROM practice_attempts WHERE attempt_id = ?");
    const requireRestoredAttempt = (attempt: BackupRow) => {
      const restored = findRestoredAttempt.get(attempt.attempt_id) as BackupRow | undefined;
      if (!sameStoredAttempt(restored, attempt)) {
        throw new Error("复测作答未能完整恢复，未应用本次备份。");
      }
    };
    const insertSched = db.prepare(
      `INSERT OR IGNORE INTO retest_schedules (
        schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
        source_attempt_id, sealed_question_id, window_start_at, window_end_at,
        due_at, sources_json, status, exposure_log_json, completed_attempt_id,
        created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const s of bundle.data.retest_schedules ?? []) {
      if (retestPlan.skippedNewSchedules.has(s.schedule_id)) continue;
      const completionAttempt = retestPlan.newCompletionAttempts.get(s.schedule_id);
      if (completionAttempt) requireRestoredAttempt(completionAttempt);
      let sealedQid: unknown = s.sealed_question_id ?? null;
      let schedStatus = String(s.status ?? "scheduled");
      const sourcesStr = String(s.sources_json ?? "[]");
      const isPendingEvidence =
        (schedStatus === "scheduled" || schedStatus === "dispatched") &&
        sourcesStr.includes("evidence_retest");

      // Re-bind an eligible unseen sealed_variant when restoring a locked unexpired schedule
      if (!sealedQid && isPendingEvidence) {
        let familyId: string | null = s.target_family_id ? String(s.target_family_id) : null;
        if (!familyId && s.source_attempt_id) {
          const attRow = db
            .prepare("SELECT family_id FROM practice_attempts WHERE attempt_id = ? LIMIT 1")
            .get(String(s.source_attempt_id)) as { family_id?: string } | undefined;
          familyId = attRow?.family_id ?? null;
        }
        if (!familyId && s.concept_id) {
          const famRow = db
            .prepare("SELECT family_id FROM question_families WHERE concept_id = ? ORDER BY family_id ASC LIMIT 1")
            .get(String(s.concept_id)) as { family_id?: string } | undefined;
          familyId = famRow?.family_id ?? null;
        }
        if (familyId) {
          const usedIds = new Set(
            (
              db
                .prepare(
                  `SELECT question_id FROM practice_attempts WHERE user_alias = ?
                   UNION
                   SELECT sealed_question_id AS question_id FROM retest_schedules
                   WHERE user_alias = ? AND sealed_question_id IS NOT NULL`,
                )
                .all(String(s.user_alias), String(s.user_alias)) as Array<{ question_id: string }>
            ).map((r) => r.question_id),
          );
          const candidate = (
            db
              .prepare(
                `SELECT q.question_id
                 FROM question_items q
                 WHERE q.family_id = ? AND q.concept_id = ?
                   AND q.role = 'sealed_variant' AND q.status = 'active'
                 ORDER BY q.question_id ASC`,
              )
              .all(familyId, String(s.concept_id)) as Array<{ question_id: string }>
          ).find((c) => !usedIds.has(c.question_id));
          if (candidate) {
            sealedQid = candidate.question_id;
          } else {
            schedStatus = "missed_dispatch";
          }
        }
      }

      insertSched.run(
        s.schedule_id,
        s.user_alias,
        s.exam_scope_id,
        s.concept_id,
        s.stable_point_id,
        s.source_attempt_id ?? null,
        sealedQid,
        s.window_start_at,
        s.window_end_at,
        s.due_at,
        sourcesStr,
        schedStatus,
        s.exposure_log_json ?? "[]",
        s.completed_attempt_id ?? null,
        s.created_at,
        s.updated_at,
      );
    }

    if (retestPlan.completions.length > 0) {
      const markCompleted = db.prepare(
        `UPDATE retest_schedules
         SET status = 'completed', completed_attempt_id = ?, updated_at = ?
         WHERE schedule_id = ?`,
      );
      for (const { attempt, completedAt, scheduleId } of retestPlan.completions) {
        requireRestoredAttempt(attempt);
        markCompleted.run(attempt.attempt_id, completedAt, scheduleId);
      }
    }

    const insertSession = db.prepare(
      `INSERT OR IGNORE INTO study_sessions_log (
        session_id, user_alias, started_at, ended_at,
        effective_study_minutes, organizing_minutes, context_switches, study_stage
      ) VALUES (?,?,?,?,?,?,?,?)`,
    );
    for (const s of bundle.data.study_sessions_log ?? []) {
      insertSession.run(
        s.session_id,
        s.user_alias,
        s.started_at,
        s.ended_at,
        s.effective_study_minutes,
        s.organizing_minutes,
        s.context_switches,
        s.study_stage,
      );
    }

    // Restore optional English vocab progress (newer updated_at wins; backwards-compatible with v1/v2 backups)
    const getVocabProg = db.prepare(
      "SELECT updated_at FROM vocab_progress WHERE user_alias = ? AND word_id = ?",
    );
    const insertVocabProg = db.prepare(
      `INSERT OR REPLACE INTO vocab_progress (
        user_alias, word_id, pack_id, stability, difficulty,
        due_at, reps, lapses, last_rating, last_reviewed_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const vp of bundle.data.vocab_progress ?? []) {
      const local = getVocabProg.get(vp.user_alias, vp.word_id) as
        | { updated_at: number }
        | undefined;
      if (local && local.updated_at > Number(vp.updated_at || 0)) continue;
      insertVocabProg.run(
        vp.user_alias,
        vp.word_id,
        vp.pack_id,
        Number(vp.stability || 0),
        Number(vp.difficulty || 5),
        Number(vp.due_at || Date.now()),
        Number(vp.reps || 0),
        Number(vp.lapses || 0),
        String(vp.last_rating || ""),
        vp.last_reviewed_at ?? null,
        Number(vp.updated_at || Date.now()),
      );
    }

    // Restore whitelisted app_settings (never secrets)
    const insertSetting = db.prepare(
      `INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
       VALUES (?,?,?)`,
    );
    for (const s of bundle.data.app_settings ?? []) {
      const k = String(s.key ?? "");
      if (!ALLOWED_SETTING_KEYS.has(k)) continue;
      if (
        k.toLowerCase().includes("secret") ||
        k.toLowerCase().includes("api_key") ||
        k.toLowerCase().includes("token")
      ) {
        continue;
      }
      insertSetting.run(k, String(s.value_json ?? "null"), Number(s.updated_at ?? Date.now()));
    }
  });

  tx();
  rebuildNotesFts(db);
  rebuildContentFts(db);
  return {
    ...preview,
    applied: true,
    restorableCounts: { ...preview.restorableCounts, custom_questions: addedCustomQuestions },
  };
}

/**
 * Export human-readable Markdown (notes + pre-exam bleeding-stop checklist + personal reminders).
 * Strictly NEVER includes sealed variants or BYOK secrets.
 */
export function exportUserMarkdown(
  db: Database.Database,
  userAlias = "local-learner",
  now = Date.now(),
): string {
  const iso = new Date(now).toISOString().slice(0, 19).replace("T", " ");
  const lines: string[] = [
    "# 心理学考研个人学习笔记与考前止血清单",
    "",
    `- 导出时间：${iso}`,
    `- 用户标识：${userAlias}`,
    `- 数据边界：仅含个人笔记、采分点提醒与考前止血清单，不含未到期密封变式与任何密钥。`,
    "",
    "---",
    "",
    "## 一、考前止血清单",
    "",
  ];

  const ledgerRows = db
    .prepare(
      `SELECT l.*, c.title AS concept_title, c.importance_level,
              (SELECT rp.title FROM rubric_points rp WHERE rp.stable_point_id = l.stable_point_id LIMIT 1) AS point_title,
              (SELECT rp.evidence_locator FROM rubric_points rp WHERE rp.stable_point_id = l.stable_point_id LIMIT 1) AS evidence_locator
       FROM mastery_ledger l
       LEFT JOIN concepts c ON c.concept_id = l.concept_id
       WHERE l.user_alias = ?
       ORDER BY l.m_score DESC, l.updated_at DESC`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  const remindersMap = new Map<string, string>();
  for (const r of db
    .prepare("SELECT stable_point_id, content FROM point_reminders WHERE user_alias = ?")
    .all(userAlias) as Array<{ stable_point_id: string; content: string }>) {
    remindersMap.set(r.stable_point_id, r.content);
  }

  const rewrite: Array<Record<string, unknown>> = [];
  const glance: Array<Record<string, unknown>> = [];
  const defer: Array<Record<string, unknown>> = [];

  for (const l of ledgerRows) {
    const imp = String(l.importance_level || "standard");
    const high = imp === "core" || imp === "standard";
    const unrecovered = Number(l.effective_m) > 0 && Number(l.recovered_count) === 0;
    if (high && unrecovered) rewrite.push(l);
    else if (high) glance.push(l);
    else defer.push(l);
  }

  const renderGroup = (heading: string, rows: Array<Record<string, unknown>>) => {
    lines.push(`### ${heading}（${rows.length} 项）`, "");
    if (rows.length === 0) {
      lines.push("- 暂无", "");
      return;
    }
    for (const r of rows) {
      const pt = String(r.point_title || r.stable_point_id);
      const ct = String(r.concept_title || r.concept_id);
      const m = Number(r.m_score).toFixed(2);
      const loc = r.evidence_locator ? ` · 依据：${String(r.evidence_locator)}` : "";
      lines.push(`- **${ct} · ${pt}**（遗漏度 M=${m}，有效独答 ${Number(r.effective_n)} 次 / 遗漏 ${Number(r.effective_m)} 次${loc}）`);
      const rem = remindersMap.get(String(r.stable_point_id));
      if (rem) {
        lines.push(`  - 个人提醒：${rem}`);
      }
    }
    lines.push("");
  };

  renderGroup("1. 再写一次（高重要度且尚未补回）", rewrite);
  renderGroup("2. 扫一眼（高重要度已补回）", glance);
  renderGroup("3. 可暂缓（拓展要点）", defer);

  // Error tag distribution
  const tagRows = db
    .prepare(
      `SELECT j.error_tag, COUNT(*) AS cnt
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       WHERE a.user_alias = ? AND j.error_tag IS NOT NULL
       GROUP BY j.error_tag
       ORDER BY cnt DESC`,
    )
    .all(userAlias) as Array<{ error_tag: string; cnt: number }>;

  if (tagRows.length > 0) {
    lines.push("## 二、失因标签汇总（E1–E5）", "");
    for (const t of tagRows) {
      const meta = ERROR_TAG_LABELS[t.error_tag as ErrorTag];
      lines.push(`- **${meta ? `${meta.short}（${meta.label}）` : t.error_tag}**：${t.cnt} 次`);
    }
    lines.push("");
  }

  // Personal notes
  const notes = db
    .prepare(
      `SELECT n.*, c.title AS concept_title, c.chapter AS concept_chapter
       FROM user_notes n
       LEFT JOIN concepts c ON c.concept_id = n.concept_id
       WHERE n.user_alias = ?
       ORDER BY COALESCE(c.chapter, '通用笔记') ASC, n.updated_at DESC`,
    )
    .all(userAlias) as Array<Record<string, unknown>>;

  lines.push(`## 三、个人笔记（共 ${notes.length} 条）`, "");
  if (notes.length === 0) {
    lines.push("暂无个人笔记。", "");
  } else {
    for (const n of notes) {
      const group = n.concept_title
        ? `${String(n.concept_chapter ?? "")} · ${String(n.concept_title)}`
        : "通用笔记";
      lines.push(`### ${String(n.title)}`, "");
      lines.push(`> 关联考点：${group} ｜ 版本 v${Number(n.note_version)}`, "");
      lines.push(String(n.content), "");
    }
  }

  return lines.join("\n");
}
