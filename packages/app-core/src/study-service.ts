import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  deleteNoteWithTombstone,
  listInstalledPacks,
  upsertUserNoteRecord,
} from "@kaoyan-open/kernel-schema";
import {
  DEFAULT_USER_ALIAS,
  comparePackChapterOrder,
  getAppSettings,
  getEffectiveNow,
} from "./runtime";

export function getStudySnapshot(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const settings = getAppSettings(db);
  const packs = listInstalledPacks(db).filter((p) => p.enabled === 1);

  const scopes = (
    db
      .prepare(
        `SELECT e.* FROM exam_scopes e
         JOIN content_packs p ON p.pack_id = e.pack_id
         WHERE p.enabled = 1 ORDER BY e.exam_scope_id ASC`,
      )
      .all() as Array<Record<string, unknown>>
  ).map((s) => ({
    ...s,
    applicable_chapters: JSON.parse(String(s.applicable_chapters_json || "[]")),
  }));

  // Batched queries — ZERO N+1!
  const rawConcepts = db
    .prepare(
      `SELECT c.*, p.title AS pack_title, p.pack_version, p.license, p.demo_placeholder
       FROM concepts c
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE p.enabled = 1
       ORDER BY c.importance_weight DESC, c.concept_id ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  const microByConcept = new Map<string, Record<string, unknown>>();
  const initialByConcept = new Map<string, string>();
  const qRows = db
    .prepare(
      `SELECT q.question_id, q.concept_id, q.role, q.stem, q.options_json,
              q.correct_option, q.reference_answer
       FROM question_items q
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1 AND q.status = 'active' AND q.role IN ('micro_check', 'initial')
       ORDER BY q.question_id ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const q of qRows) {
    const cid = String(q.concept_id);
    if (q.role === "micro_check" && !microByConcept.has(cid)) {
      microByConcept.set(cid, q);
    } else if (q.role === "initial" && !initialByConcept.has(cid)) {
      initialByConcept.set(cid, String(q.question_id));
    }
  }

  const weakByConcept = new Map<string, Array<{ event_source: string; cnt: number }>>();
  const weakRows = db
    .prepare(
      `SELECT concept_id, event_source, COUNT(*) AS cnt
       FROM stage_events
       WHERE user_alias = ?
       GROUP BY concept_id, event_source`,
    )
    .all(userAlias) as Array<{ concept_id: string; event_source: string; cnt: number }>;
  for (const w of weakRows) {
    const list = weakByConcept.get(w.concept_id) ?? [];
    list.push({ event_source: w.event_source, cnt: Number(w.cnt) });
    weakByConcept.set(w.concept_id, list);
  }

  const masteryByConcept = new Map<
    string,
    { practicedPoints: number; avgM: number; recoveredCount: number }
  >();
  const ledgerAgg = db
    .prepare(
      `SELECT concept_id,
              COUNT(*) AS pts,
              AVG(m_score) AS avg_m,
              SUM(recovered_count) AS rec
       FROM mastery_ledger
       WHERE user_alias = ? AND effective_n > 0
       GROUP BY concept_id`,
    )
    .all(userAlias) as Array<{
    concept_id: string;
    pts: number;
    avg_m: number;
    rec: number;
  }>;
  for (const row of ledgerAgg) {
    masteryByConcept.set(row.concept_id, {
      practicedPoints: Number(row.pts),
      avgM: Number(Number(row.avg_m).toFixed(3)),
      recoveredCount: Number(row.rec),
    });
  }

  const concepts = rawConcepts
    .map((c) => {
      const cid = String(c.concept_id);
      const microCheck = microByConcept.get(cid);
      return {
        concept_id: cid,
        pack_id: String(c.pack_id),
        pack_title: String(c.pack_title),
        pack_version: String(c.pack_version),
        license: String(c.license),
        demo_placeholder: Boolean(c.demo_placeholder),
        chapter: String(c.chapter),
        title: String(c.title),
        importance_level: String(c.importance_level),
        importance_weight: Number(c.importance_weight),
        disputed_or_missing: Boolean(c.disputed_or_missing),
        stage_tags: JSON.parse(String(c.stage_tags_json || "[]")),
        quick_card: JSON.parse(String(c.quick_card_json)),
        initial_question_id: initialByConcept.get(cid) ?? null,
        micro_check: microCheck
          ? {
              question_id: String(microCheck.question_id),
              stem: String(microCheck.stem),
              options: JSON.parse(String(microCheck.options_json || "[]")),
              correct_option: String(microCheck.correct_option || ""),
              reference_answer: String(microCheck.reference_answer || ""),
            }
          : null,
        weak_signals: weakByConcept.get(cid) ?? [],
        mastery_summary: masteryByConcept.get(cid) ?? null,
      };
    })
    .sort((a, b) =>
      comparePackChapterOrder(
        { pack_id: a.pack_id, chapter: a.chapter, id: a.concept_id, demo_placeholder: a.demo_placeholder },
        { pack_id: b.pack_id, chapter: b.chapter, id: b.concept_id, demo_placeholder: b.demo_placeholder },
      ),
    );

  const notes = db
    .prepare("SELECT * FROM user_notes WHERE user_alias = ? ORDER BY updated_at DESC")
    .all(userAlias);

  const packSummaries = packs.map((p) => {
    const packConcepts = concepts.filter((c) => c.pack_id === p.pack_id);
    const practicedCount = packConcepts.filter((c) => Boolean(c.mastery_summary)).length;
    return {
      pack_id: p.pack_id,
      title: p.title,
      pack_version: p.pack_version,
      subject_group: p.subject_group,
      demo_placeholder: Boolean(p.demo_placeholder),
      concept_count: packConcepts.length,
      practiced_count: practicedCount,
    };
  });

  return {
    active_exam_scope_id: settings.active_exam_scope_id,
    scopes,
    concepts,
    notes,
    packs: packSummaries,
    enabledPackCount: packs.length,
  };
}

export function recordStudyEvent(
  db: Database.Database,
  input: {
    concept_id: string;
    event_source: string;
    payload?: Record<string, unknown>;
    exam_scope_id?: string;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const eventId = `evt-${randomUUID()}`;

  const packRow = db
    .prepare(
      `SELECT p.pack_version, p.subject_group
       FROM concepts c JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE c.concept_id = ?`,
    )
    .get(input.concept_id) as { pack_version: string; subject_group: string } | undefined;

  db.prepare(
    `INSERT INTO stage_events (
      event_id, user_alias, exam_scope_id, subject_group, concept_id,
      event_source, payload_json, pack_version, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    eventId,
    userAlias,
    input.exam_scope_id ?? settings.active_exam_scope_id,
    packRow?.subject_group ?? "psychology",
    input.concept_id,
    input.event_source,
    JSON.stringify(input.payload ?? {}),
    packRow?.pack_version ?? "0.1.0",
    clock.now,
  );

  return {
    ok: true,
    event_id: eventId,
    note: "已记录弱信号事件（不会改写专业课主观题正式掌握度）。",
  };
}

export function listNotesAndTombstones(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const notes = db
    .prepare("SELECT * FROM user_notes WHERE user_alias = ? ORDER BY updated_at DESC")
    .all(userAlias);
  const tombstones = db
    .prepare("SELECT * FROM deletion_tombstones WHERE user_alias = ? ORDER BY deleted_at DESC")
    .all(userAlias);
  return { notes, tombstones };
}

export function upsertUserNote(
  db: Database.Database,
  input: {
    note_id?: string;
    concept_id?: string | null;
    title: string;
    content: string;
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const clock = getEffectiveNow(db);
  const res = upsertUserNoteRecord(db, {
    note_id: input.note_id,
    user_alias: userAlias,
    exam_scope_id: settings.active_exam_scope_id,
    concept_id: input.concept_id ?? null,
    title: input.title,
    content: input.content,
    now: clock.now,
  });
  return { ok: true, ...res };
}

export function deleteUserNote(
  db: Database.Database,
  noteId: string,
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  return deleteNoteWithTombstone(db, noteId, userAlias, "user_deleted", clock.now);
}
