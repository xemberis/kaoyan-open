import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import {
  exportUserBackupJson, getTodaySnapshot, handleRestoreAction,
  submitPracticeAttempt, submitPracticeJudgment, updateAppSettings,
} from "@kaoyan-open/app-core";
import {
  computePackChecksum, computePackCounts, importContentPackFromBundle, openDatabase,
  type ContentPackBundle, type ExportBundle,
} from "@kaoyan-open/kernel-schema";

const packId = "synthetic-retest-pack";
const scopeId = "synthetic-retest-scope";
const conceptId = "synthetic-retest-concept";
const familyId = "synthetic-retest-family";
const questionId = "synthetic-retest-initial";
const variantId = "synthetic-retest-variant";
const pointId = "synthetic-retest-point";
const questionRights = { allow_display: true, allow_external_processing: false, allow_training: false };

function syntheticPack(): ContentPackBundle {
  const payload: Omit<ContentPackBundle, "manifest"> = {
    examScopes: [{
      exam_scope_id: scopeId, year: 2035, school_code: "sample", school_name: "合成学校",
      major_direction: "合成方向", exam_code: "sample", syllabus_version: "1",
      book_designation_status: "explicitly_not_designated", textbook_edition: "合成教材",
      applicable_chapters: ["合成章"], past_exam_provenance: "合成", verified_date: "2034-01-01",
      material_rights: "CC0", source_locator: "synthetic", evidence_type: "syllabus_generic",
      route_status: "generic_only", change_or_revoke_reason: null,
    }],
    concepts: [{
      concept_id: conceptId, pack_id: packId, exam_scope_id: scopeId, chapter: "合成章",
      title: "纸卡分组", quick_card: {
        summary_3min: "按标签分组", formulas: [], conditions: [], boundaries: [],
        common_confusions: [], counter_example: "混用两种标签", evidence_locator: "sample",
      },
      stage_tags: ["stage3_practice"], importance_level: "core", importance_weight: 1,
      disputed_or_missing: false, family_ids: [familyId],
    }],
    questions: [questionId, variantId].map((id) => ({
      question_id: id, pack_id: packId, family_id: familyId, concept_id: conceptId,
      question_version: "1", question_type: "subjective", role: id === questionId ? "initial" : "sealed_variant",
      stem: id === questionId ? "按颜色区分纸卡。" : "按材料区分卡片。",
      reference_answer: id === questionId ? "将蓝纸卡放到一组。" : "将纸卡放到一组。",
      outline_hints: ["检查标签"], rights: questionRights, provenance_type: "original_variant",
      provenance_version: "1", rubric_version: "1", status: "active", errata_version: null,
    })),
    rubrics: [questionId, variantId].map((id) => ({
      question_id: id, stable_point_id: pointId, rubric_version: "1", title: "分组方式",
      rule_text: "按题设标签分组", weight: 1, required: true, accept_examples: ["按标签分组"],
      reject_examples: ["忽略标签"], evidence_locator: "sample", remediation_text: "重新核对标签。",
      order_index: 1,
    })),
  };
  const bundle: ContentPackBundle = {
    ...payload,
    manifest: {
      pack_id: packId, pack_version: "1.0.0", schema_version: "1.0.0", subject_group: "psychology",
      title: "合成复测例", optional_flag: false, license: "CC0", source_note: "仅测试使用",
      counts: computePackCounts(payload), rights: { ...questionRights, allow_in_app_forward: true },
      checksum_sha256: "",
    },
  };
  bundle.manifest.checksum_sha256 = computePackChecksum(bundle);
  return bundle;
}

type Db = ReturnType<typeof openDatabase>;
const restore = (db: Db, bundle: ExportBundle, action: "preview" | "apply") =>
  handleRestoreAction(db, { action, bundle });
const schedule = (db: Db) => db.prepare("SELECT * FROM retest_schedules").get() as Record<string, unknown>;
const inToday = (db: Db, scheduleId: unknown) =>
  getTodaySnapshot(db).queue.tasks.some((task) => task.schedule_id === scheduleId);

function fixture(t: TestContext, sealed = false) {
  const pack = syntheticPack();
  const makeDb = () => {
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    importContentPackFromBundle(db, pack);
    updateAppSettings(db, { active_exam_scope_id: scopeId });
    return db;
  };
  const source = makeDb();
  const { attempt_id } = submitPracticeAttempt(source, {
    question_id: questionId, answer_text: "合成首答", submission_id: randomUUID(),
  });
  submitPracticeJudgment(source, {
    attempt_id, judge_source: sealed ? "verified_rubric" : "self_eval",
    points: [{ stable_point_id: pointId, verdict: "missed" }],
  });
  const pending = schedule(source);
  const oldBackup = exportUserBackupJson(source);
  const offset = Math.ceil((Number(pending.window_start_at) - Date.now()) / 3_600_000) + 1;
  updateAppSettings(source, { clock_offset_hours: offset });
  const completion = submitPracticeAttempt(source, {
    question_id: sealed ? variantId : questionId, attempt_role: "retest",
    schedule_id: String(pending.schedule_id), answer_text: "合成复测作答", submission_id: randomUUID(),
  });
  assert.equal(schedule(source).completed_attempt_id, completion.attempt_id);
  const newBackup = exportUserBackupJson(source);
  const target = () => {
    const db = makeDb();
    assert.equal(restore(db, oldBackup, "apply").ok, true);
    updateAppSettings(db, { clock_offset_hours: offset });
    return db;
  };
  return { source, target, makeDb, pending, completion, oldBackup, newBackup };
}

for (const sealed of [false, true]) {
  test(`same untouched ${sealed ? "sealed retest" : "self-review"} accepts a backed-up completion once`, (t) => {
    const sample = fixture(t, sealed);
    const db = sample.target();
    assert.equal(inToday(db, sample.pending.schedule_id), true);
    const preview = restore(db, sample.newBackup, "preview");
    assert.equal(preview.ok, true);
    assert.equal(schedule(db).status, "scheduled");
    assert.equal(preview.restorableCounts.attempts, 1);
    const result = restore(db, sample.newBackup, "apply");
    assert.equal(result.ok, true);
    assert.equal(result.restorableCounts.schedules, preview.restorableCounts.schedules);
    assert.deepEqual([
      preview.restorableCounts.schedules, schedule(db).status,
      schedule(db).completed_attempt_id, inToday(db, sample.pending.schedule_id),
    ], [1, "completed", sample.completion.attempt_id, false]);
    for (const bundle of [sample.newBackup, sample.oldBackup]) {
      assert.equal(restore(db, bundle, "preview").restorableCounts.schedules, 0);
      assert.equal(restore(db, bundle, "apply").restorableCounts.schedules, 0);
      assert.equal(schedule(db).completed_attempt_id, sample.completion.attempt_id);
      assert.equal(inToday(db, sample.pending.schedule_id), false);
    }
    const backup = exportUserBackupJson(db);
    assert.equal(backup.data.practice_attempts.length, 2);
    assert.equal(backup.data.point_judgments.length, 1);
    assert.equal(backup.data.retest_schedules.length, 1);

    const clean = sample.makeDb();
    assert.equal(restore(clean, sample.newBackup, "preview").restorableCounts.schedules, 1);
    assert.equal(restore(clean, sample.newBackup, "apply").restorableCounts.schedules, 1);
    assert.equal(schedule(clean).completed_attempt_id, sample.completion.attempt_id);
  });
}

test("completion restore leaves rearranged, failed, conflicting, and unsupported appointments unchanged", (t) => {
  const sample = fixture(t);
  const completion = sample.newBackup.data.practice_attempts.find(
    (attempt) => attempt.attempt_id === sample.completion.attempt_id,
  )!;
  const cases: Array<{ arrange(db: Db): void; bundle?: ExportBundle }> = [
    { arrange: (db) => { db.exec("UPDATE retest_schedules SET due_at = due_at + 3600000, updated_at = updated_at + 1"); } },
    { arrange: (db) => { db.exec("UPDATE retest_schedules SET updated_at = updated_at + 1"); } },
    { arrange: (db) => { db.exec("UPDATE retest_schedules SET status = 'missed_dispatch'"); } },
    { arrange: (db) => { db.exec("UPDATE retest_schedules SET stable_point_id = 'another-point'"); } },
    { arrange: (db) => { db.exec("UPDATE practice_attempts SET answer_text = '不同的本机原答'"); } },
    { arrange: (db) => {
      submitPracticeAttempt(db, {
        question_id: questionId, attempt_role: "retest", answer_text: "本机 ID 与备份冲突",
        submission_id: String(completion.submission_id),
      });
    } },
  ];
  sample.source.prepare("DELETE FROM practice_attempts WHERE attempt_id = ?").run(sample.completion.attempt_id);
  cases.push({ arrange: () => {}, bundle: exportUserBackupJson(sample.source) });
  for (const { arrange, bundle = sample.newBackup } of cases) {
    const db = sample.target();
    arrange(db);
    const original = schedule(db);
    assert.equal(restore(db, bundle, "preview").restorableCounts.schedules, 0);
    assert.equal(restore(db, bundle, "apply").restorableCounts.schedules, 0);
    assert.deepEqual(schedule(db), original);
  }
});

test("restore replans if the same appointment is changed after preview", (t) => {
  const sample = fixture(t);
  const db = sample.target();
  assert.equal(restore(db, sample.newBackup, "preview").restorableCounts.schedules, 1);
  db.exec("UPDATE retest_schedules SET due_at = due_at + 3600000, updated_at = updated_at + 1");
  const moved = schedule(db);
  assert.equal(restore(db, sample.newBackup, "apply").restorableCounts.schedules, 0);
  assert.deepEqual(schedule(db), moved);
});

test("restore skips a new completed appointment if its submission is already owned by another answer", (t) => {
  const sample = fixture(t);
  const db = sample.target();
  db.prepare("DELETE FROM retest_schedules WHERE schedule_id = ?").run(sample.pending.schedule_id);
  const completion = sample.newBackup.data.practice_attempts.find(
    (attempt) => attempt.attempt_id === sample.completion.attempt_id,
  )!;
  const other = submitPracticeAttempt(db, {
    question_id: questionId, attempt_role: "retest", answer_text: "不同的本机作答",
    submission_id: String(completion.submission_id),
  });
  const preview = restore(db, sample.newBackup, "preview");
  const applied = restore(db, sample.newBackup, "apply");
  assert.equal(preview.ok, true);
  assert.equal(applied.ok, true);
  assert.deepEqual([
    preview.restorableCounts.schedules, applied.restorableCounts.schedules,
    db.prepare("SELECT status, completed_attempt_id FROM retest_schedules").get(),
  ], [0, 0, undefined]);
  const attempts = exportUserBackupJson(db).data.practice_attempts;
  assert.equal(attempts.find((attempt) => attempt.submission_id === completion.submission_id)?.attempt_id, other.attempt_id);
  assert.ok(!attempts.some(({ attempt_id }) => attempt_id === completion.attempt_id));
});

test("restore supports completed history without a recorded attempt pointer", (t) => {
  const sample = fixture(t);
  sample.source.prepare("DELETE FROM practice_attempts WHERE attempt_id = ?").run(sample.completion.attempt_id);
  const namedButMissing = exportUserBackupJson(sample.source);
  sample.source.exec("UPDATE retest_schedules SET completed_attempt_id = NULL");
  const legacy = exportUserBackupJson(sample.source);
  const db = sample.makeDb();
  assert.equal(restore(db, namedButMissing, "preview").restorableCounts.schedules, 0);
  assert.equal(restore(db, namedButMissing, "apply").restorableCounts.schedules, 0);
  assert.equal(db.prepare("SELECT status FROM retest_schedules").get(), undefined);
  assert.equal(restore(db, legacy, "preview").restorableCounts.schedules, 1);
  assert.equal(restore(db, legacy, "apply").restorableCounts.schedules, 1);
  assert.equal(schedule(db).status, "completed");
  assert.equal(schedule(db).completed_attempt_id, null);

  const withCompletion = sample.makeDb();
  assert.equal(restore(withCompletion, sample.newBackup, "apply").ok, true);
  withCompletion.exec("DELETE FROM retest_schedules");
  assert.equal(restore(withCompletion, namedButMissing, "preview").restorableCounts.schedules, 1);
  assert.equal(restore(withCompletion, namedButMissing, "apply").restorableCounts.schedules, 1);
  assert.equal(schedule(withCompletion).completed_attempt_id, sample.completion.attempt_id);
});
