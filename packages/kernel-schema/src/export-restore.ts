import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { rebuildNotesFts } from "./migrations";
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

  // Explicitly exclude any premature sealed variant stems/answers and NEVER include BYOK secrets.
  const schedules = (
    db
      .prepare("SELECT * FROM retest_schedules WHERE user_alias = ? ORDER BY created_at ASC")
      .all(userAlias) as Array<Record<string, unknown>>
  ).map((row) => {
    const windowStart = Number(row.window_start_at);
    const isUnlocked = now >= windowStart || row.status === "completed";
    return {
      ...row,
      sealed_question_id: isUnlocked ? row.sealed_question_id : null,
      sealed_locked: !isUnlocked,
    };
  });

  const rawSettings = db
    .prepare("SELECT * FROM app_settings ORDER BY key ASC")
    .all() as Array<{ key: string; value_json: string; updated_at: number }>;

  const safeSettings = rawSettings.filter(
    (s) =>
      ALLOWED_SETTING_KEYS.has(s.key) &&
      !s.key.toLowerCase().includes("secret") &&
      !s.key.toLowerCase().includes("api_key") &&
      !s.key.toLowerCase().includes("token"),
  );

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
    },
  };

  return {
    ...payload,
    checksum_sha256: computeBundleChecksum(payload),
  };
}

export function previewRestoreBundle(
  db: Database.Database,
  bundle: ExportBundle,
  userAlias = "local-learner",
): RestorePreviewResult {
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
  if (errors.length > 0) {
    return {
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

    return {
      note_id: n.note_id,
      title: n.title,
      updated_at: n.updated_at,
      blockedByTombstone: blocked,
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

  return {
    valid: true,
    errors: [],
    legacyChecksumCompat,
    staleBackupWarning,
    staleReason: reasons.length > 0 ? reasons.join(" ") : null,
    tombstoneCountMerged: mergedTombstoneMap.size,
    filteredByTombstone,
    newerLocalProtectedCount,
    restorableCounts: {
      notes: notesPreview.filter((n) => !n.blockedByTombstone && !n.newerLocalExists).length,
      attempts: (bundle.data.practice_attempts ?? []).length,
      judgments: (bundle.data.point_judgments ?? []).length,
      schedules: (bundle.data.retest_schedules ?? []).length,
      events: (bundle.data.stage_events ?? []).length,
      ledger: (bundle.data.mastery_ledger ?? []).length,
      conflicts: (bundle.data.attempt_conflicts ?? []).length,
      reminders: (bundle.data.point_reminders ?? []).length,
      settings: safeSettingsCount,
    },
    notesPreview,
  };
}

export function applyRestoreBundle(
  db: Database.Database,
  bundle: ExportBundle,
  options: {
    userAlias?: string;
    excludeNoteIds?: string[];
    overwriteNewerNoteIds?: string[];
  } = {},
): RestorePreviewResult & { applied: boolean } {
  const userAlias = options.userAlias ?? bundle.user_alias ?? "local-learner";
  const preview = previewRestoreBundle(db, bundle, userAlias);
  if (!preview.valid) {
    return { ...preview, applied: false };
  }

  const excluded = new Set(options.excludeNoteIds ?? []);
  const forceOverwrite = new Set(options.overwriteNewerNoteIds ?? []);
  const skipNoteIds = new Set(
    preview.notesPreview
      .filter(
        (n) =>
          n.blockedByTombstone ||
          excluded.has(n.note_id) ||
          (n.newerLocalExists && !forceOverwrite.has(n.note_id)),
      )
      .map((n) => n.note_id),
  );

  const tx = db.transaction(() => {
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
      if (skipNoteIds.has(n.note_id)) continue;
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
    const getReminder = db.prepare(
      "SELECT updated_at FROM point_reminders WHERE user_alias = ? AND stable_point_id = ?",
    );
    const insertReminder = db.prepare(
      `INSERT OR REPLACE INTO point_reminders (
        reminder_id, user_alias, stable_point_id, concept_id, content, updated_at
      ) VALUES (?,?,?,?,?,?)`,
    );
    for (const rem of bundle.data.point_reminders ?? []) {
      const local = getReminder.get(rem.user_alias, rem.stable_point_id) as
        | { updated_at: number }
        | undefined;
      if (local && local.updated_at > rem.updated_at) continue;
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

    const insertSched = db.prepare(
      `INSERT OR IGNORE INTO retest_schedules (
        schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
        source_attempt_id, sealed_question_id, window_start_at, window_end_at,
        due_at, sources_json, status, exposure_log_json, completed_attempt_id,
        created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const s of bundle.data.retest_schedules ?? []) {
      insertSched.run(
        s.schedule_id,
        s.user_alias,
        s.exam_scope_id,
        s.concept_id,
        s.stable_point_id,
        s.source_attempt_id ?? null,
        s.sealed_question_id ?? null,
        s.window_start_at,
        s.window_end_at,
        s.due_at,
        s.sources_json,
        s.status,
        s.exposure_log_json ?? "[]",
        s.completed_attempt_id ?? null,
        s.created_at,
        s.updated_at,
      );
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
  return { ...preview, applied: true };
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
