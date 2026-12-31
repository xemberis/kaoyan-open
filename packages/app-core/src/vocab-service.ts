import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  localStudyDayFromMs,
  stableStringify,
} from "@kaoyan-open/kernel-schema";
import { DAY_MS } from "@kaoyan-open/scheduler-engine";
import {
  DEFAULT_USER_ALIAS,
  getAppSettings,
  getEffectiveNow,
  resolveRepoRoot,
} from "./runtime";

export interface OptionalVocabWordItem {
  word_id: string;
  word: string;
  phonetic: string;
  part_of_speech: string;
  meaning: string;
  example: string;
  example_status: "cleared_original" | "redacted_unlicensed";
  word_root: string;
  synonyms: string[];
  frequency: number;
  syllabus_covered: boolean;
  tags: string[];
}

export interface OptionalVocabPackManifest {
  pack_id: string;
  pack_version: string;
  schema_version: string;
  subject_group: "english";
  title: string;
  optional_flag: boolean;
  license: string;
  source_note: string;
  counts: {
    total_words: number;
    syllabus_words: number;
    cleared_examples: number;
    redacted_examples: number;
  };
  rights: {
    allow_display: boolean;
    allow_in_app_forward: boolean;
    allow_external_processing: boolean;
    allow_training: boolean;
  };
  checksum_sha256: string;
}

export interface OptionalVocabRightsAudit {
  pack_id: string;
  audit_version: string;
  audited_at: string;
  license: string;
  policy: string;
  totals: {
    total_words: number;
    syllabus_words: number;
    cleared_examples: number;
    redacted_examples: number;
  };
  fields: Record<
    string,
    {
      policy: string;
      breakdown: Record<string, number>;
    }
  >;
  personal_progress_stripped: boolean;
  psychology_ledger_isolated: boolean;
}

export interface OptionalVocabPackSummary {
  pack_id: string;
  pack_version: string;
  title: string;
  license: string;
  source_note: string;
  counts: OptionalVocabPackManifest["counts"];
  installed: boolean;
  enabled: boolean;
  checksum_sha256: string;
}

export type VocabRating = "again" | "hard" | "good" | "easy";

export class VocabProgressConflictError extends Error {
  constructor() {
    super("词条编号已归属其他英语词包，现有学习进度已保留。");
    this.name = "VocabProgressConflictError";
  }
}

export class VocabCardChangedError extends Error {
  constructor() {
    super("词卡已更新，请刷新后重新查看并评分。");
    this.name = "VocabCardChangedError";
  }
}

export function validateOptionalVocabPackDir(packDir: string): {
  manifest: OptionalVocabPackManifest;
  rightsAudit: OptionalVocabRightsAudit;
  words: OptionalVocabWordItem[];
  checksum: string;
} {
  const mPath = path.join(packDir, "manifest.json");
  const aPath = path.join(packDir, "rights-audit.json");
  const wPath = path.join(packDir, "words.json");
  if (!fs.existsSync(mPath) || !fs.existsSync(aPath) || !fs.existsSync(wPath)) {
    throw new Error(`可选英语词卡包缺少必要文件: ${packDir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(mPath, "utf8")) as OptionalVocabPackManifest;
  const rightsAudit = JSON.parse(fs.readFileSync(aPath, "utf8")) as OptionalVocabRightsAudit;
  const words = JSON.parse(fs.readFileSync(wPath, "utf8")) as OptionalVocabWordItem[];

  if (!manifest.pack_id || !manifest.license || !Array.isArray(words) || words.length === 0) {
    throw new Error("可选英语词卡包清单或词条数据无效");
  }

  for (const w of words) {
    if (w.example_status === "redacted_unlicensed" && w.example.trim() !== "") {
      throw new Error(`词条 ${w.word_id} (${w.word}) 标记为受限例句但未清空，已拒绝挂载`);
    }
  }

  const { checksum_sha256: expectedHash, ...manifestNoHash } = manifest;
  const computed = createHash("sha256")
    .update(stableStringify({ manifest: manifestNoHash, rightsAudit, words }), "utf8")
    .digest("hex");

  if (expectedHash && expectedHash !== computed) {
    throw new Error(
      `可选英语词卡包 ${manifest.pack_id} 校验和不匹配（期望 ${expectedHash.slice(0, 12)}，实算 ${computed.slice(0, 12)}）`,
    );
  }

  return { manifest, rightsAudit, words, checksum: computed };
}

export function listOptionalVocabPacks(
  db: Database.Database,
  repoRoot = resolveRepoRoot(),
): OptionalVocabPackSummary[] {
  const dbRows = db
    .prepare("SELECT * FROM vocab_packs ORDER BY pack_id ASC")
    .all() as Array<Record<string, unknown>>;
  const dbMap = new Map(dbRows.map((r) => [String(r.pack_id), r]));

  const out: OptionalVocabPackSummary[] = [];
  const seen = new Set<string>();
  const optDir = path.join(repoRoot, "optional-packs");

  if (fs.existsSync(optDir)) {
    for (const ent of fs.readdirSync(optDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const mPath = path.join(optDir, ent.name, "manifest.json");
      if (!fs.existsSync(mPath)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(mPath, "utf8")) as OptionalVocabPackManifest;
        const dbRow = dbMap.get(m.pack_id);
        seen.add(m.pack_id);
        out.push({
          pack_id: m.pack_id,
          pack_version: m.pack_version,
          title: m.title,
          license: m.license,
          source_note: m.source_note,
          counts: m.counts,
          installed: Boolean(dbRow),
          enabled: Boolean(dbRow && Number(dbRow.enabled) === 1),
          checksum_sha256: m.checksum_sha256,
        });
      } catch {
        // skip unreadable manifest
      }
    }
  }

  for (const r of dbRows) {
    const pid = String(r.pack_id);
    if (seen.has(pid)) continue;
    out.push({
      pack_id: pid,
      pack_version: String(r.pack_version),
      title: String(r.title),
      license: String(r.license),
      source_note: "",
      counts: JSON.parse(String(r.counts_json || "{}")),
      installed: true,
      enabled: Number(r.enabled) === 1,
      checksum_sha256: String(r.checksum_sha256),
    });
  }

  return out;
}

export function mountOptionalVocabPack(
  db: Database.Database,
  packId: string,
  repoRoot = resolveRepoRoot(),
): { ok: true; pack_id: string; wordCount: number; checksum: string } {
  const packDir = path.join(repoRoot, "optional-packs", packId);
  if (!fs.existsSync(packDir)) {
    throw new Error(`未在 optional-packs/ 找到可选扩展包: ${packId}`);
  }
  const { manifest, words, checksum } = validateOptionalVocabPackDir(packDir);
  const now = Date.now();

  const tx = db.transaction(() => {
    const incomingIds = new Set(words.map((word) => word.word_id));
    const occupied = db.prepare(
      `SELECT word_id FROM vocab_words WHERE pack_id <> ?
       UNION SELECT word_id FROM vocab_progress WHERE pack_id <> ?`,
    ).pluck().all(manifest.pack_id, manifest.pack_id) as string[];
    if (occupied.some((wordId) => incomingIds.has(wordId))) {
      throw new VocabProgressConflictError();
    }
    db.prepare(
      `INSERT OR REPLACE INTO vocab_packs (
        pack_id, pack_version, schema_version, title, license,
        counts_json, rights_json, checksum_sha256, enabled, installed_at
      ) VALUES (?,?,?,?,?,?,?,?,1,?)`,
    ).run(
      manifest.pack_id,
      manifest.pack_version,
      manifest.schema_version,
      manifest.title,
      manifest.license,
      JSON.stringify(manifest.counts),
      JSON.stringify(manifest.rights),
      checksum,
      now,
    );

    db.prepare("DELETE FROM vocab_words WHERE pack_id = ?").run(manifest.pack_id);
    const ins = db.prepare(
      `INSERT INTO vocab_words (
        word_id, pack_id, word, phonetic, part_of_speech, meaning,
        example, example_status, word_root, synonyms_json,
        frequency, syllabus_covered, tags_json, order_index
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    words.forEach((w, idx) => {
      ins.run(
        w.word_id,
        manifest.pack_id,
        w.word,
        w.phonetic || "",
        w.part_of_speech || "",
        w.meaning,
        w.example_status === "redacted_unlicensed" ? "" : w.example || "",
        w.example_status,
        w.word_root || "",
        JSON.stringify(w.synonyms ?? []),
        Number(w.frequency || 0),
        w.syllabus_covered ? 1 : 0,
        JSON.stringify(w.tags ?? []),
        idx + 1,
      );
    });
  });
  tx.immediate();

  return {
    ok: true,
    pack_id: manifest.pack_id,
    wordCount: words.length,
    checksum,
  };
}

export function toggleOptionalVocabPack(
  db: Database.Database,
  packId: string,
  enabled: boolean,
): { ok: boolean; pack_id: string; enabled: boolean } {
  const res = db
    .prepare("UPDATE vocab_packs SET enabled = ? WHERE pack_id = ?")
    .run(enabled ? 1 : 0, packId);
  return { ok: res.changes > 0, pack_id: packId, enabled };
}

function formatWordRow(r: Record<string, unknown>) {
  return {
    word_id: String(r.word_id),
    pack_id: String(r.pack_id),
    word: String(r.word),
    phonetic: String(r.phonetic || ""),
    part_of_speech: String(r.part_of_speech || ""),
    meaning: String(r.meaning),
    example: String(r.example || ""),
    example_status: String(r.example_status) as "cleared_original" | "redacted_unlicensed",
    word_root: String(r.word_root || ""),
    synonyms: JSON.parse(String(r.synonyms_json || "[]")) as string[],
    frequency: Number(r.frequency || 0),
    syllabus_covered: Boolean(r.syllabus_covered),
    tags: JSON.parse(String(r.tags_json || "[]")) as string[],
    reps: Number(r.reps ?? 0),
    lapses: Number(r.lapses ?? 0),
    stability: Number(r.stability ?? 0),
    due_at: r.due_at ? Number(r.due_at) : null,
    last_rating: r.last_rating ? String(r.last_rating) : null,
  };
}

export function getVocabSnapshot(
  db: Database.Database,
  options: {
    userAlias?: string;
    query?: string;
    filter?: "all" | "syllabus" | "cleared_example" | "redacted_example" | "mastered";
    limit?: number;
    repoRoot?: string;
  } = {},
) {
  const userAlias = options.userAlias ?? DEFAULT_USER_ALIAS;
  const repoRoot = options.repoRoot ?? resolveRepoRoot();
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const dailyLimit = Math.max(5, Math.min(200, Number(settings.vocab_daily_limit || 30)));

  const optionalPacks = listOptionalVocabPacks(db, repoRoot);
  const enabledPacks = optionalPacks.filter((p) => p.enabled);
  const activePack = enabledPacks[0] ?? null;

  let rightsAudit: OptionalVocabRightsAudit | null = null;
  const auditPackId = activePack?.pack_id ?? optionalPacks[0]?.pack_id;
  if (auditPackId) {
    const aPath = path.join(repoRoot, "optional-packs", auditPackId, "rights-audit.json");
    if (fs.existsSync(aPath)) {
      try {
        rightsAudit = JSON.parse(fs.readFileSync(aPath, "utf8")) as OptionalVocabRightsAudit;
      } catch {
        rightsAudit = null;
      }
    }
  }

  if (!activePack) {
    return {
      mounted: false,
      dailyLimit,
      reviewedToday: 0,
      remainingToday: dailyLimit,
      stats: {
        totalWords: 0,
        studiedWords: 0,
        masteredWords: 0,
        dueWords: 0,
      },
      optionalPacks,
      activePack: null,
      rightsAudit,
      queue: [],
      browseItems: [],
      browseTotal: 0,
    };
  }

  // Independent daily review count (strictly from English vocab_card_review events today)
  const todayStr = localStudyDayFromMs(clock.now);
  const recentVocabEvents = db
    .prepare(
      `SELECT created_at FROM stage_events
       WHERE user_alias = ? AND event_source = 'vocab_card_review' AND subject_group = 'english'
       ORDER BY created_at DESC LIMIT 500`,
    )
    .all(userAlias) as Array<{ created_at: number }>;
  const reviewedToday = recentVocabEvents.filter(
    (e) => localStudyDayFromMs(Number(e.created_at)) === todayStr,
  ).length;
  const remainingToday = Math.max(0, dailyLimit - reviewedToday);

  const totalWords = Number(
    (
      db
        .prepare("SELECT COUNT(*) AS c FROM vocab_words WHERE pack_id = ?")
        .get(activePack.pack_id) as { c: number }
    )?.c ?? 0,
  );
  const { studiedWords, masteredWords, dueWords } = db.prepare(
    `SELECT COUNT(*) AS studiedWords,
            COUNT(CASE WHEN p.stability >= 7 AND p.reps >= 2 THEN 1 END) AS masteredWords,
            COUNT(CASE WHEN p.due_at <= ? THEN 1 END) AS dueWords
     FROM vocab_progress p JOIN vocab_words w ON w.word_id = p.word_id AND w.pack_id = p.pack_id
     WHERE p.user_alias = ? AND p.pack_id = ?`,
  ).get(clock.now, userAlias, activePack.pack_id) as { studiedWords: number; masteredWords: number; dueWords: number };

  // Build independent daily flashcard queue capped strictly at remainingToday
  const queueRows: Array<Record<string, unknown>> = [];
  if (remainingToday > 0) {
    const dueRows = db
      .prepare(
        `SELECT w.*, v.pack_version, v.checksum_sha256 AS pack_checksum,
                p.reps, p.lapses, p.stability, p.due_at, p.last_rating
         FROM vocab_words w
         JOIN vocab_packs v ON v.pack_id = w.pack_id
         JOIN vocab_progress p ON p.word_id = w.word_id AND p.pack_id = w.pack_id AND p.user_alias = ?
         WHERE w.pack_id = ? AND p.due_at <= ?
         ORDER BY p.due_at ASC
         LIMIT ?`,
      )
      .all(userAlias, activePack.pack_id, clock.now, remainingToday) as Array<Record<string, unknown>>;
    queueRows.push(...dueRows);

    const newSlots = remainingToday - queueRows.length;
    if (newSlots > 0) {
      const newRows = db
        .prepare(
          `SELECT w.*, v.pack_version, v.checksum_sha256 AS pack_checksum,
                  0 AS reps, 0 AS lapses, 0 AS stability, NULL AS due_at, NULL AS last_rating
           FROM vocab_words w
           JOIN vocab_packs v ON v.pack_id = w.pack_id
           LEFT JOIN vocab_progress p ON p.word_id = w.word_id AND p.pack_id = w.pack_id AND p.user_alias = ?
           WHERE w.pack_id = ? AND p.word_id IS NULL
           ORDER BY w.syllabus_covered DESC, w.frequency DESC, w.order_index ASC
           LIMIT ?`,
        )
        .all(userAlias, activePack.pack_id, newSlots) as Array<Record<string, unknown>>;
      queueRows.push(...newRows);
    }
  }

  // Offline browse & search across all 5,544 words
  const q = (options.query ?? "").trim().toLowerCase();
  const filter = options.filter ?? "all";
  const limit = Math.max(10, Math.min(100, Number(options.limit || 40)));

  const whereClauses: string[] = ["w.pack_id = ?"];
  const params: unknown[] = [activePack.pack_id];
  if (filter === "syllabus") {
    whereClauses.push("w.syllabus_covered = 1");
  } else if (filter === "cleared_example") {
    whereClauses.push("w.example_status = 'cleared_original'");
  } else if (filter === "redacted_example") {
    whereClauses.push("w.example_status = 'redacted_unlicensed'");
  } else if (filter === "mastered") {
    whereClauses.push("p.stability >= 7 AND p.reps >= 2");
  }
  if (q) {
    whereClauses.push(
      "(lower(w.word) LIKE ? OR lower(w.meaning) LIKE ? OR lower(w.word_root) LIKE ?)",
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const whereSql = whereClauses.join(" AND ");
  const browseTotal = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM vocab_words w
           LEFT JOIN vocab_progress p ON p.word_id = w.word_id AND p.pack_id = w.pack_id AND p.user_alias = ?
           WHERE ${whereSql}`,
        )
        .get(userAlias, ...params) as { c: number }
    )?.c ?? 0,
  );

  const browseRows = db
    .prepare(
      `SELECT w.*, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses,
              COALESCE(p.stability, 0) AS stability, p.due_at, p.last_rating
       FROM vocab_words w
       LEFT JOIN vocab_progress p ON p.word_id = w.word_id AND p.pack_id = w.pack_id AND p.user_alias = ?
       WHERE ${whereSql}
       ORDER BY w.syllabus_covered DESC, w.frequency DESC, w.order_index ASC
       LIMIT ?`,
    )
    .all(userAlias, ...params, limit) as Array<Record<string, unknown>>;

  return {
    mounted: true,
    dailyLimit,
    reviewedToday,
    remainingToday,
    stats: {
      totalWords,
      studiedWords,
      masteredWords,
      dueWords,
    },
    optionalPacks,
    activePack,
    rightsAudit,
    queue: queueRows.map((row) => ({
      ...formatWordRow(row),
      pack_version: String(row.pack_version),
      pack_checksum: String(row.pack_checksum),
    })),
    browseItems: browseRows.map(formatWordRow),
    browseTotal,
  };
}

/**
 * Submit one English vocabulary flashcard review.
 * STRICT ISOLATION: updates ONLY vocab_progress and logs a weak stage_event ('vocab_card_review').
 * NEVER touches practice_attempts, point_judgments, mastery_ledger, or retest_schedules!
 * Trusted internal callers may omit the displayed-card identity. HTTP callers must supply it.
 */
export function submitVocabReview(
  db: Database.Database,
  input: { word_id: string; rating: VocabRating; pack_id?: string; pack_version?: string; pack_checksum?: string },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const hasCardIdentity = input.pack_id !== undefined || input.pack_version !== undefined || input.pack_checksum !== undefined;

  const wordRow = db
    .prepare(
      `SELECT w.word_id, w.pack_id, w.word, p.pack_version, p.checksum_sha256 AS pack_checksum
       FROM vocab_words w
       JOIN vocab_packs p ON p.pack_id = w.pack_id
       WHERE w.word_id = ? AND p.enabled = 1`,
    )
    .get(input.word_id) as
    | { word_id: string; pack_id: string; word: string; pack_version: string; pack_checksum: string }
    | undefined;

  if (hasCardIdentity && (!wordRow || input.pack_id !== wordRow.pack_id ||
      input.pack_version !== wordRow.pack_version || input.pack_checksum !== wordRow.pack_checksum)) {
    throw new VocabCardChangedError();
  }
  if (!wordRow) {
    return null;
  }

  const prev = db
    .prepare("SELECT * FROM vocab_progress WHERE user_alias = ? AND word_id = ? AND pack_id = ?")
    .get(userAlias, input.word_id, wordRow.pack_id) as
    | {
        stability: number;
        difficulty: number;
        reps: number;
        lapses: number;
      }
    | undefined;

  const prevStability = prev ? Number(prev.stability) : 0;
  const prevDifficulty = prev ? Number(prev.difficulty) : 5.0;
  let nextStability = prevStability;
  let nextDifficulty = prevDifficulty;
  let nextReps = prev ? Number(prev.reps) : 0;
  let nextLapses = prev ? Number(prev.lapses) : 0;
  let nextDueAt = clock.now;

  if (input.rating === "again") {
    nextStability = Math.max(0.25, prevStability > 0 ? prevStability * 0.4 : 0.25);
    nextDifficulty = Math.min(10, prevDifficulty + 0.8);
    nextLapses += 1;
    nextDueAt = clock.now + 10 * 60_000; // 10 minutes
  } else if (input.rating === "hard") {
    nextStability = Math.max(1, prevStability > 0 ? prevStability * 1.2 : 1);
    nextDifficulty = Math.min(10, prevDifficulty + 0.25);
    nextReps += 1;
    nextDueAt = clock.now + Math.round(nextStability * DAY_MS);
  } else if (input.rating === "good") {
    nextStability = prevStability > 0 ? Math.min(180, prevStability * 2.2) : 3;
    nextDifficulty = Math.max(1, prevDifficulty - 0.15);
    nextReps += 1;
    nextDueAt = clock.now + Math.round(nextStability * DAY_MS);
  } else {
    // easy
    nextStability = prevStability > 0 ? Math.min(240, prevStability * 3.0) : 7;
    nextDifficulty = Math.max(1, prevDifficulty - 0.4);
    nextReps += 1;
    nextDueAt = clock.now + Math.round(nextStability * DAY_MS);
  }

  const dailyLimit = Math.max(5, Math.min(200, Number(settings.vocab_daily_limit || 30)));
  const todayStr = localStudyDayFromMs(clock.now);

  const tx = db.transaction(() => {
    const stillCurrent = db.prepare(
      `SELECT 1 FROM vocab_words w JOIN vocab_packs p ON p.pack_id = w.pack_id
       WHERE w.word_id = ? AND w.pack_id = ? AND p.pack_version = ? AND p.checksum_sha256 = ? AND p.enabled = 1`,
    ).get(wordRow.word_id, wordRow.pack_id, wordRow.pack_version, wordRow.pack_checksum);
    if (!stillCurrent) {
      if (hasCardIdentity) throw new VocabCardChangedError();
      return false;
    }
    const otherPackProgress = db.prepare(
      "SELECT 1 FROM vocab_progress WHERE word_id = ? AND pack_id <> ? LIMIT 1",
    ).get(wordRow.word_id, wordRow.pack_id);
    if (otherPackProgress) throw new VocabProgressConflictError();

    const recentToday = db
      .prepare(
        `SELECT created_at FROM stage_events
         WHERE user_alias = ? AND event_source = 'vocab_card_review' AND subject_group = 'english'
         ORDER BY created_at DESC LIMIT 500`,
      )
      .all(userAlias) as Array<{ created_at: number }>;
    const reviewedToday = recentToday.filter(
      (e) => localStudyDayFromMs(Number(e.created_at)) === todayStr,
    ).length;
    if (reviewedToday >= dailyLimit) {
      throw new Error(`今日英语词卡已达每日上限（${dailyLimit} 词），请明天继续或在上方调高每日上限。`);
    }

    db.prepare(
      `INSERT OR REPLACE INTO vocab_progress (
        user_alias, word_id, pack_id, stability, difficulty,
        due_at, reps, lapses, last_rating, last_reviewed_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      userAlias,
      wordRow.word_id,
      wordRow.pack_id,
      Number(nextStability.toFixed(3)),
      Number(nextDifficulty.toFixed(3)),
      nextDueAt,
      nextReps,
      nextLapses,
      input.rating,
      clock.now,
      clock.now,
    );

    db.prepare(
      `INSERT INTO stage_events (
        event_id, user_alias, exam_scope_id, subject_group, concept_id,
        event_source, payload_json, pack_version, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      `evt-${randomUUID()}`,
      userAlias,
      settings.active_exam_scope_id,
      "english",
      wordRow.word_id,
      "vocab_card_review",
      JSON.stringify({ word: wordRow.word, rating: input.rating }),
      wordRow.pack_version,
      clock.now,
    );
    return true;
  });
  if (!tx.immediate()) return null;

  return {
    ok: true,
    word_id: wordRow.word_id,
    rating: input.rating,
    stability: Number(nextStability.toFixed(3)),
    due_at: nextDueAt,
    reps: nextReps,
    lapses: nextLapses,
  };
}
