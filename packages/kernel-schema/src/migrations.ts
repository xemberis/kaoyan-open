import type Database from "better-sqlite3";

export const LATEST_DB_USER_VERSION = 3;

const V1_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS content_packs (
    pack_id TEXT PRIMARY KEY,
    pack_version TEXT NOT NULL,
    schema_version TEXT NOT NULL,
    subject_group TEXT NOT NULL,
    title TEXT NOT NULL,
    optional_flag INTEGER NOT NULL DEFAULT 0,
    demo_placeholder INTEGER NOT NULL DEFAULT 0,
    license TEXT NOT NULL,
    source_note TEXT NOT NULL,
    counts_json TEXT NOT NULL,
    rights_json TEXT NOT NULL,
    checksum_sha256 TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    installed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exam_scopes (
    exam_scope_id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES content_packs(pack_id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    school_code TEXT NOT NULL,
    school_name TEXT NOT NULL,
    major_direction TEXT NOT NULL,
    exam_code TEXT NOT NULL,
    syllabus_version TEXT NOT NULL,
    book_designation_status TEXT NOT NULL,
    textbook_edition TEXT NOT NULL,
    applicable_chapters_json TEXT NOT NULL,
    past_exam_provenance TEXT NOT NULL,
    verified_date TEXT NOT NULL,
    material_rights TEXT NOT NULL,
    source_locator TEXT NOT NULL,
    evidence_type TEXT NOT NULL,
    route_status TEXT NOT NULL,
    change_or_revoke_reason TEXT,
    snapshot_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS concepts (
    concept_id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES content_packs(pack_id) ON DELETE CASCADE,
    exam_scope_id TEXT,
    chapter TEXT NOT NULL,
    title TEXT NOT NULL,
    quick_card_json TEXT NOT NULL,
    stage_tags_json TEXT NOT NULL,
    importance_level TEXT NOT NULL,
    importance_weight REAL NOT NULL,
    disputed_or_missing INTEGER NOT NULL DEFAULT 0,
    family_ids_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS question_families (
    family_id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES content_packs(pack_id) ON DELETE CASCADE,
    concept_id TEXT NOT NULL REFERENCES concepts(concept_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    compatible_types_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS question_items (
    question_id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES content_packs(pack_id) ON DELETE CASCADE,
    family_id TEXT NOT NULL REFERENCES question_families(family_id) ON DELETE CASCADE,
    concept_id TEXT NOT NULL REFERENCES concepts(concept_id) ON DELETE CASCADE,
    question_version TEXT NOT NULL,
    question_type TEXT NOT NULL,
    role TEXT NOT NULL,
    stem TEXT NOT NULL,
    options_json TEXT,
    correct_option TEXT,
    reference_answer TEXT NOT NULL,
    outline_hints_json TEXT NOT NULL,
    rights_json TEXT NOT NULL,
    provenance_type TEXT NOT NULL,
    provenance_version TEXT NOT NULL,
    rubric_version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    errata_version TEXT
  );

  CREATE TABLE IF NOT EXISTS rubric_points (
    id TEXT PRIMARY KEY,
    question_id TEXT NOT NULL REFERENCES question_items(question_id) ON DELETE CASCADE,
    stable_point_id TEXT NOT NULL,
    rubric_version TEXT NOT NULL,
    title TEXT NOT NULL,
    rule_text TEXT NOT NULL,
    weight REAL,
    required INTEGER NOT NULL DEFAULT 1,
    accept_examples_json TEXT NOT NULL,
    reject_examples_json TEXT NOT NULL,
    evidence_locator TEXT NOT NULL,
    remediation_text TEXT NOT NULL,
    order_index INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS stage_events (
    event_id TEXT PRIMARY KEY,
    user_alias TEXT NOT NULL,
    exam_scope_id TEXT NOT NULL,
    subject_group TEXT NOT NULL,
    concept_id TEXT NOT NULL,
    event_source TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    pack_version TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS practice_attempts (
    attempt_id TEXT PRIMARY KEY,
    user_alias TEXT NOT NULL,
    exam_scope_id TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    pack_version TEXT NOT NULL,
    question_id TEXT NOT NULL,
    question_version TEXT NOT NULL,
    family_id TEXT NOT NULL,
    concept_id TEXT NOT NULL,
    attempt_role TEXT NOT NULL,
    input_mode TEXT NOT NULL,
    answer_text TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    submission_id TEXT UNIQUE NOT NULL,
    local_study_day TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    submitted_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    first_answer_viewed_at INTEGER,
    hint_used INTEGER NOT NULL DEFAULT 0,
    seen_before INTEGER NOT NULL DEFAULT 0,
    parent_attempt_id TEXT,
    is_effective_independent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attempt_conflicts (
    conflict_id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    existing_attempt_id TEXT NOT NULL,
    incoming_payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_choice TEXT
  );

  CREATE TABLE IF NOT EXISTS point_judgments (
    judgment_id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES practice_attempts(attempt_id) ON DELETE CASCADE,
    stable_point_id TEXT NOT NULL,
    rubric_version TEXT NOT NULL,
    answer_excerpt TEXT NOT NULL,
    evidence_locator TEXT NOT NULL,
    verdict TEXT NOT NULL,
    judge_source TEXT NOT NULL,
    revision_type TEXT NOT NULL,
    supersedes_judgment_id TEXT,
    reason_note TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mastery_ledger (
    user_alias TEXT NOT NULL,
    exam_scope_id TEXT NOT NULL,
    concept_id TEXT NOT NULL,
    stable_point_id TEXT NOT NULL,
    knowledge_version TEXT NOT NULL,
    effective_n INTEGER NOT NULL DEFAULT 0,
    effective_m INTEGER NOT NULL DEFAULT 0,
    m_score REAL NOT NULL DEFAULT 0.5,
    fsrs_stability REAL NOT NULL DEFAULT 1.0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    fsrs_due_at INTEGER,
    last_evidence_at INTEGER,
    weak_signal_count INTEGER NOT NULL DEFAULT 0,
    self_review_count INTEGER NOT NULL DEFAULT 0,
    recovered_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version)
  );

  CREATE TABLE IF NOT EXISTS retest_schedules (
    schedule_id TEXT PRIMARY KEY,
    user_alias TEXT NOT NULL,
    exam_scope_id TEXT NOT NULL,
    concept_id TEXT NOT NULL,
    stable_point_id TEXT NOT NULL,
    source_attempt_id TEXT,
    sealed_question_id TEXT,
    window_start_at INTEGER NOT NULL,
    window_end_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    sources_json TEXT NOT NULL,
    status TEXT NOT NULL,
    exposure_log_json TEXT NOT NULL DEFAULT '[]',
    completed_attempt_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deletion_tombstones (
    tombstone_id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    user_alias TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_notes (
    note_id TEXT PRIMARY KEY,
    user_alias TEXT NOT NULL,
    exam_scope_id TEXT NOT NULL,
    concept_id TEXT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    note_version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS study_sessions_log (
    session_id TEXT PRIMARY KEY,
    user_alias TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    effective_study_minutes REAL NOT NULL DEFAULT 0,
    organizing_minutes REAL NOT NULL DEFAULT 0,
    context_switches INTEGER NOT NULL DEFAULT 0,
    study_stage TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_attempts_dedup
    ON practice_attempts(user_alias, exam_scope_id, family_id, local_study_day);
  CREATE INDEX IF NOT EXISTS idx_judgments_attempt
    ON point_judgments(attempt_id, stable_point_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_schedules_user_status
    ON retest_schedules(user_alias, status, due_at);
  CREATE INDEX IF NOT EXISTS idx_tombstones_entity
    ON deletion_tombstones(entity_type, entity_id);
`;

export function rebuildContentFts(db: Database.Database): void {
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM content_fts").run();
    const ins = db.prepare(
      `INSERT INTO content_fts (entity_type, entity_id, pack_id, role, title, body)
       VALUES (?,?,?,?,?,?)`,
    );

    const concepts = db
      .prepare(
        `SELECT c.concept_id, c.pack_id, c.chapter, c.title, c.quick_card_json
         FROM concepts c
         JOIN content_packs p ON p.pack_id = c.pack_id
         WHERE p.enabled = 1`,
      )
      .all() as Array<{
      concept_id: string;
      pack_id: string;
      chapter: string;
      title: string;
      quick_card_json: string;
    }>;

    for (const c of concepts) {
      let body = c.chapter;
      try {
        const qc = JSON.parse(c.quick_card_json) as Record<string, unknown>;
        body = [
          c.chapter,
          qc.summary_3min ?? "",
          Array.isArray(qc.formulas) ? qc.formulas.join(" ") : "",
          Array.isArray(qc.conditions) ? qc.conditions.join(" ") : "",
          Array.isArray(qc.boundaries) ? qc.boundaries.join(" ") : "",
          Array.isArray(qc.common_confusions) ? qc.common_confusions.join(" ") : "",
          qc.counter_example ?? "",
        ].join(" ");
      } catch {
        body = `${c.chapter} ${c.quick_card_json}`;
      }
      ins.run("concept", c.concept_id, c.pack_id, "concept", c.title, body);
    }

    // STRICT SEALED ISOLATION: NEVER index role = 'sealed_variant' into content_fts!
    const questions = db
      .prepare(
        `SELECT q.question_id, q.pack_id, q.role, q.stem, q.outline_hints_json
         FROM question_items q
         JOIN content_packs p ON p.pack_id = q.pack_id
         WHERE p.enabled = 1
           AND q.status = 'active'
           AND q.role IN ('initial', 'micro_check')`,
      )
      .all() as Array<{
      question_id: string;
      pack_id: string;
      role: string;
      stem: string;
      outline_hints_json: string;
    }>;

    for (const q of questions) {
      ins.run(
        "question",
        q.question_id,
        q.pack_id,
        q.role,
        q.stem.slice(0, 80),
        `${q.stem} ${q.outline_hints_json}`,
      );
    }
  });
  tx();
}

export function rebuildNotesFts(db: Database.Database): void {
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM notes_fts").run();
    const notes = db
      .prepare("SELECT note_id, user_alias, concept_id, title, content FROM user_notes")
      .all() as Array<{
      note_id: string;
      user_alias: string;
      concept_id: string | null;
      title: string;
      content: string;
    }>;
    const ins = db.prepare(
      `INSERT INTO notes_fts (note_id, user_alias, concept_id, title, content)
       VALUES (?,?,?,?,?)`,
    );
    for (const n of notes) {
      ins.run(n.note_id, n.user_alias, n.concept_id ?? "", n.title, n.content);
    }
  });
  tx();
}

export function syncNoteFts(
  db: Database.Database,
  note: {
    note_id: string;
    user_alias: string;
    concept_id: string | null;
    title: string;
    content: string;
  },
): void {
  db.prepare("DELETE FROM notes_fts WHERE note_id = ?").run(note.note_id);
  db.prepare(
    `INSERT INTO notes_fts (note_id, user_alias, concept_id, title, content)
     VALUES (?,?,?,?,?)`,
  ).run(note.note_id, note.user_alias, note.concept_id ?? "", note.title, note.content);
}

export function removeNoteFts(db: Database.Database, noteId: string): void {
  db.prepare("DELETE FROM notes_fts WHERE note_id = ?").run(noteId);
}

export function runVersionedMigrations(db: Database.Database): {
  fromVersion: number;
  toVersion: number;
  applied: number[];
} {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const fromVersion = Number(db.pragma("user_version", { simple: true }) || 0);
  let current = fromVersion;
  const applied: number[] = [];

  if (current < 1) {
    const tx1 = db.transaction(() => {
      db.exec(V1_SCHEMA_SQL);
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (1, 'v1_baseline_16_tables', ?)`,
      ).run(Date.now());
      db.pragma("user_version = 1");
    });
    tx1();
    current = 1;
    applied.push(1);
  }

  if (current < 2) {
    const tx2 = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS attempt_drafts (
          draft_key TEXT PRIMARY KEY,
          user_alias TEXT NOT NULL,
          question_id TEXT NOT NULL,
          schedule_id TEXT,
          input_mode TEXT NOT NULL DEFAULT 'full_text',
          answer_text TEXT NOT NULL DEFAULT '',
          hint_used INTEGER NOT NULL DEFAULT 0,
          seen_before INTEGER NOT NULL DEFAULT 0,
          highlights_json TEXT NOT NULL DEFAULT '[]',
          strikethroughs_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS point_reminders (
          reminder_id TEXT PRIMARY KEY,
          user_alias TEXT NOT NULL,
          stable_point_id TEXT NOT NULL,
          concept_id TEXT,
          content TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(user_alias, stable_point_id)
        );

        CREATE INDEX IF NOT EXISTS idx_attempts_user_submitted
          ON practice_attempts(user_alias, submitted_at DESC);
        CREATE INDEX IF NOT EXISTS idx_attempts_user_concept
          ON practice_attempts(user_alias, concept_id);
        CREATE INDEX IF NOT EXISTS idx_judgments_point_created
          ON point_judgments(stable_point_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_stage_events_user_concept
          ON stage_events(user_alias, concept_id, event_source);
        CREATE INDEX IF NOT EXISTS idx_rubrics_question_order
          ON rubric_points(question_id, order_index);
        CREATE INDEX IF NOT EXISTS idx_questions_pack_role
          ON question_items(pack_id, role, status);
        CREATE INDEX IF NOT EXISTS idx_schedules_active_dedup
          ON retest_schedules(user_alias, exam_scope_id, concept_id, stable_point_id, status);
        CREATE INDEX IF NOT EXISTS idx_drafts_user_question
          ON attempt_drafts(user_alias, question_id);
      `);

      const pjCols = db.pragma("table_info(point_judgments)") as Array<{ name: string }>;
      if (!pjCols.some((c) => c.name === "error_tag")) {
        db.exec("ALTER TABLE point_judgments ADD COLUMN error_tag TEXT;");
      }

      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(
          entity_type UNINDEXED,
          entity_id UNINDEXED,
          pack_id UNINDEXED,
          role UNINDEXED,
          title,
          body,
          tokenize='trigram'
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
          note_id UNINDEXED,
          user_alias UNINDEXED,
          concept_id UNINDEXED,
          title,
          content,
          tokenize='trigram'
        );
      `);

      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (2, 'v2_drafts_reminders_error_tag_fts5_indexes', ?)`,
      ).run(Date.now());
      db.pragma("user_version = 2");
    });
    tx2();
    rebuildContentFts(db);
    rebuildNotesFts(db);
    current = 2;
    applied.push(2);
  }

  if (current < 3) {
    const tx3 = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS vocab_packs (
          pack_id TEXT PRIMARY KEY,
          pack_version TEXT NOT NULL,
          schema_version TEXT NOT NULL,
          title TEXT NOT NULL,
          license TEXT NOT NULL,
          counts_json TEXT NOT NULL,
          rights_json TEXT NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          installed_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS vocab_words (
          word_id TEXT PRIMARY KEY,
          pack_id TEXT NOT NULL REFERENCES vocab_packs(pack_id) ON DELETE CASCADE,
          word TEXT NOT NULL,
          phonetic TEXT NOT NULL DEFAULT '',
          part_of_speech TEXT NOT NULL DEFAULT '',
          meaning TEXT NOT NULL,
          example TEXT NOT NULL DEFAULT '',
          example_status TEXT NOT NULL DEFAULT 'redacted_unlicensed',
          word_root TEXT NOT NULL DEFAULT '',
          synonyms_json TEXT NOT NULL DEFAULT '[]',
          frequency INTEGER NOT NULL DEFAULT 0,
          syllabus_covered INTEGER NOT NULL DEFAULT 0,
          tags_json TEXT NOT NULL DEFAULT '[]',
          order_index INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS vocab_progress (
          user_alias TEXT NOT NULL,
          word_id TEXT NOT NULL,
          pack_id TEXT NOT NULL,
          stability REAL NOT NULL DEFAULT 0,
          difficulty REAL NOT NULL DEFAULT 5.0,
          due_at INTEGER NOT NULL,
          reps INTEGER NOT NULL DEFAULT 0,
          lapses INTEGER NOT NULL DEFAULT 0,
          last_rating TEXT NOT NULL DEFAULT '',
          last_reviewed_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_alias, word_id)
        );

        CREATE INDEX IF NOT EXISTS idx_vocab_words_pack_freq
          ON vocab_words(pack_id, syllabus_covered DESC, frequency DESC, order_index ASC);
        CREATE INDEX IF NOT EXISTS idx_vocab_words_word
          ON vocab_words(pack_id, word);
        CREATE INDEX IF NOT EXISTS idx_vocab_progress_due
          ON vocab_progress(user_alias, pack_id, due_at);
      `);

      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (3, 'v3_optional_vocab_tables', ?)`,
      ).run(Date.now());
      db.pragma("user_version = 3");
    });
    tx3();
    current = 3;
    applied.push(3);
  }

  return { fromVersion, toVersion: current, applied };
}
