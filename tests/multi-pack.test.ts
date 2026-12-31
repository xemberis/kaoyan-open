import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import jsQR from "jsqr";
import {
  applyRestoreBundle,
  computePackChecksum,
  computePackCounts,
  deleteNoteWithTombstone,
  exportUserBundle,
  importContentPack,
  importContentPackFromBundle,
  openDatabase,
  searchVisibleContent,
  upsertPointReminder,
  upsertUserNoteRecord,
  type ContentPackBundle,
} from "@kaoyan-open/kernel-schema";
import {
  getDb,
  buildExportBooklet,
  getHealthSummary,
  getPointHistory,
  getPracticeSnapshot,
  getPrintBundle,
  getReviewSnapshot,
  getStudySnapshot,
  getTodaySnapshot,
  handlePackAction,
  handleRestoreAction,
  resolvePendingJudgment,
  resolveQrPayload,
  resolveRepoRoot,
  saveDraftForQuestion,
  submitObjectiveAnswer,
  submitPracticeAttempt,
  submitPracticeJudgment,
  submitQrPaperSelfCheck,
  updateAppSettings,
} from "@kaoyan-open/app-core";
import {
  decodeMultiPackBatchQrPayload,
  encodeBatchQrPayload,
  encodeMultiPackBatchQrPayload,
  renderQrRgba,
  resolveBatchQrLocally,
} from "@kaoyan-open/print-qr";

process.env.KAOYAN_OPEN_TEST_MODE = "1";

const REPO_ROOT = process.cwd();
const RELIABILITY_PACK_DIR = path.join(REPO_ROOT, "content-packs", "psych-312-reliability");

function makeSyntheticSecondPack(): ContentPackBundle {
  const bundle: ContentPackBundle = {
    manifest: {
      pack_id: "psych-312-sample-ch2",
      pack_version: "0.1.0",
      schema_version: "1.0.0",
      subject_group: "psychology",
      title: "312 心理测量 · 效度示例专题",
      optional_flag: false,
      demo_placeholder: false,
      license: "CC-BY-SA-4.0",
      source_note: "纯合成单测用第二内容包",
      counts: {
        exam_scopes: 1,
        concepts: 2,
        question_families: 2,
        initial_questions: 2,
        sealed_variants: 1,
        micro_checks: 1,
        total_questions: 4,
        rubric_points: 3,
      },
      rights: {
        allow_display: true,
        allow_in_app_forward: true,
        allow_external_processing: false,
        allow_training: false,
      },
      checksum_sha256: "PENDING",
    },
    examScopes: [
      {
        exam_scope_id: "scope-312-2028-ch2-generic",
        year: 2028,
        school_code: "312",
        school_name: "312 通用（效度示例）",
        major_direction: "心理学统考",
        exam_code: "312",
        syllabus_version: "2028-sample",
        book_designation_status: "explicitly_not_designated",
        textbook_edition: "通用测量教材",
        applicable_chapters: ["第 1 节", "第 2 节"],
        past_exam_provenance: "合成单测样例",
        verified_date: "2026-12-29",
        material_rights: "CC-BY-SA-4.0",
        source_locator: "synthetic-ch2",
        evidence_type: "syllabus_generic",
        route_status: "generic_only",
        change_or_revoke_reason: null,
      },
    ],
    concepts: [
      {
        concept_id: "val.content_validity",
        pack_id: "psych-312-sample-ch2",
        exam_scope_id: "scope-312-2028-ch2-generic",
        chapter: "第 1 节 · 内容效度与表面效度",
        title: "内容效度与双向细目表",
        quick_card: {
          summary_3min: "内容效度衡量测验题目对目标行为领域的取样代表性，常用双向细目表与专家评判检验。",
          formulas: [],
          conditions: ["明确界定内容总体与行为目标"],
          boundaries: ["表面效度不是严格心理测量学效度证据"],
          common_confusions: ["把表面效度等同于内容效度"],
          counter_example: "仅凭外行觉得题目像测智力不能证明具备内容效度。",
          evidence_locator: "synthetic-ch2#sec1",
        },
        stage_tags: ["stage1_reading", "stage3_practice"],
        importance_level: "core",
        importance_weight: 1,
        disputed_or_missing: false,
        family_ids: ["fam-val-01"],
      },
      {
        concept_id: "val.construct_mtmm",
        pack_id: "psych-312-sample-ch2",
        exam_scope_id: "scope-312-2028-ch2-generic",
        chapter: "第 2 节 · 构想效度与多质多法",
        title: "会聚效度与区分效度（MTMM）",
        quick_card: {
          summary_3min: "多质多法矩阵通过同质异法高相关检验会聚效度，通过异质同法低相关检验区分效度。",
          formulas: ["MTMM"],
          conditions: ["至少两种特质与两种测量方法交叉"],
          boundaries: ["异质低相关代表区分效度高而非区分效度低"],
          common_confusions: ["把异质低相关误说成区分效度低"],
          counter_example: "若不同特质用同一量表测出极高相关，说明存在严重方法变异。",
          evidence_locator: "synthetic-ch2#sec2",
        },
        stage_tags: ["stage3_practice"],
        importance_level: "standard",
        importance_weight: 0.6,
        disputed_or_missing: false,
        family_ids: ["fam-val-02"],
      },
    ],
    questions: [
      {
        question_id: "Q-VAL-01",
        pack_id: "psych-312-sample-ch2",
        family_id: "fam-val-01",
        concept_id: "val.content_validity",
        question_version: "q-v1",
        question_type: "subjective",
        role: "initial",
        stem: "请区分内容效度与表面效度，并说明编制成就测验时如何用双向细目表保证内容效度。",
        reference_answer: "内容效度关注题目对目标内容总体的代表性；表面效度仅是外在直觉印象。编制时用双向细目表统筹知识点与认知层次权重。",
        outline_hints: ["取样代表性", "双向细目表", "表面效度区别"],
        rights: {
          allow_display: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-val-v1",
        status: "active",
        errata_version: null,
      },
      {
        question_id: "Q-VAL-01-V1",
        pack_id: "psych-312-sample-ch2",
        family_id: "fam-val-01",
        concept_id: "val.content_validity",
        question_version: "q-v1",
        question_type: "subjective",
        role: "sealed_variant",
        stem: "密封效度专属变式暗号ZZVAL99：某学业测验只考记忆不考应用，请分析其内容效度缺陷。",
        reference_answer: "未按双向细目表覆盖应用层次，导致内容取样有偏。",
        outline_hints: ["双向细目表"],
        rights: {
          allow_display: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-val-v1",
        status: "active",
        errata_version: null,
      },
      {
        question_id: "Q-VAL-02",
        pack_id: "psych-312-sample-ch2",
        family_id: "fam-val-02",
        concept_id: "val.construct_mtmm",
        question_version: "q-v1",
        question_type: "subjective",
        role: "initial",
        stem: "请说明多质多法矩阵（MTMM）中如何分别判断会聚效度与区分效度。",
        reference_answer: "同特质跨方法高相关支持会聚效度好；异特质低相关支持区分效度高。",
        outline_hints: ["同质异法", "异质低相关"],
        rights: {
          allow_display: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-val-v1",
        status: "active",
        errata_version: null,
      },
      {
        question_id: "Q-VAL-MC-01",
        pack_id: "psych-312-sample-ch2",
        family_id: "fam-val-01",
        concept_id: "val.content_validity",
        question_version: "q-v1",
        question_type: "objective",
        role: "micro_check",
        stem: "在多质多法矩阵中，不同特质之间呈现低相关主要支持：",
        options: ["A. 会聚效度高", "B. 区分效度高", "C. 区分效度低", "D. 重测信度高"],
        correct_option: "B",
        reference_answer: "异特质低相关说明测验没有把无关构念混在一起，支持区分效度高。",
        outline_hints: [],
        rights: {
          allow_display: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-val-v1",
        status: "active",
        errata_version: null,
      },
    ],
    rubrics: [
      {
        question_id: "Q-VAL-01",
        stable_point_id: "val.content_vs_face",
        rubric_version: "rubric-val-v1",
        title: "区分内容效度与表面效度",
        rule_text: "明确内容效度看取样代表性，表面效度仅看外在主观印象。",
        weight: 2,
        required: true,
        accept_examples: ["表面效度不是严格测量学效度"],
        reject_examples: ["表面效度越高内容效度一定越高"],
        evidence_locator: "synthetic-ch2#sec1",
        remediation_text: "注意区分题目看起来像不像与是否系统覆盖目标行为领域。",
        order_index: 1,
      },
      {
        question_id: "Q-VAL-01-V1",
        stable_point_id: "val.content_vs_face",
        rubric_version: "rubric-val-v1",
        title: "区分内容效度与表面效度",
        rule_text: "指出未覆盖认知层次导致内容代表性不足。",
        weight: 2,
        required: true,
        accept_examples: ["缺应用层覆盖"],
        reject_examples: ["题量越多越好"],
        evidence_locator: "synthetic-ch2#sec1",
        remediation_text: "用双向细目表检查内容与能力两维权重。",
        order_index: 1,
      },
      {
        question_id: "Q-VAL-02",
        stable_point_id: "val.mtmm_discriminant",
        rubric_version: "rubric-val-v1",
        title: "MTMM 会聚与区分判断",
        rule_text: "同质异法高相关支持会聚效度，异质低相关支持区分效度高。",
        weight: 2,
        required: true,
        accept_examples: ["异质低相关说明区分效度高"],
        reject_examples: ["区分效度越低越好"],
        evidence_locator: "synthetic-ch2#sec2",
        remediation_text: "牢记异特质相关低代表区分效度高，不要把指标方向说反。",
        order_index: 1,
      },
    ],
  };
  bundle.manifest.counts = computePackCounts(bundle);
  bundle.manifest.checksum_sha256 = computePackChecksum(bundle);
  return bundle;
}

function decodeQrMatrixWithJsQr(payload: string): string {
  const { data, width, height } = renderQrRgba(payload, { scale: 4, marginModules: 4 });
  const decoded = jsQR(data, width, height);
  assert.ok(decoded, `jsQR failed to decode payload: ${payload}`);
  return decoded.data;
}

test("same-version pack preview flags changes to existing questions and their marking rules", () => {
  const db = openDatabase(":memory:");
  try {
    const original = makeSyntheticSecondPack();
    importContentPackFromBundle(db, original);
    const changes = (edit: (pack: ContentPackBundle) => void) => {
      const bundle = structuredClone(original);
      edit(bundle);
      const result = handlePackAction(db, { action: "preview_diff", bundle });
      assert.ok(result.diff);
      return result.diff.sameVersionChangedQuestionIds;
    };
    const objective = (bundle: ContentPackBundle) => bundle.questions.find((q) => q.question_id === "Q-VAL-MC-01")!;
    const subjective = (bundle: ContentPackBundle) => bundle.questions.find((q) => q.question_id === "Q-VAL-01")!;
    assert.deepEqual(changes((bundle) => { objective(bundle).correct_option = "A"; }), ["Q-VAL-MC-01"]);
    assert.deepEqual(changes((bundle) => { objective(bundle).options!.reverse(); }), ["Q-VAL-MC-01"]);
    assert.deepEqual(changes((bundle) => { subjective(bundle).stem = "合成替换题面"; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { subjective(bundle).reference_answer = "合成替换参考"; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics[0].rule_text = "合成替换规则"; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics[0].accept_examples = ["合成新例" ]; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics[0].weight = 4; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics[0].required = false; }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics.shift(); }), ["Q-VAL-01"]);
    assert.deepEqual(changes((bundle) => { bundle.rubrics.push({...bundle.rubrics[0], stable_point_id: "synthetic-extra-point"}); }), ["Q-VAL-01"]);

    assert.deepEqual(changes(() => {}), []);
    assert.deepEqual(changes((bundle) => {
      bundle.manifest.title = "合成包的新展示标题";
      bundle.rubrics[0].title = "同一规则的新标签";
    }), []);
    assert.deepEqual(changes((bundle) => {
      bundle.questions.push({...subjective(bundle), question_id: "Q-VAL-ADDED"});
      bundle.rubrics.push({...bundle.rubrics[0], question_id: "Q-VAL-ADDED"});
    }), []);
    for (const version of ["0.0.9", "0.2.0"]) {
      assert.deepEqual(changes((bundle) => {
        bundle.manifest.pack_version = version;
        subjective(bundle).stem = "另一版的合成题面";
      }), []);
    }

    const submission = { question_id: "Q-VAL-01", answer_text: "更换前写的合成原答。", submission_id: randomUUID() };
    const oldAttempt = submitPracticeAttempt(db, submission);
    const replacement = structuredClone(original);
    subjective(replacement).reference_answer = "同版换过的合成参考。";
    const imported = handlePackAction(db, { action: "import", bundle: replacement, autoComputeChecksum: true });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.diff?.sameVersionChangedQuestionIds, ["Q-VAL-01"]);
    assert.equal(submitPracticeAttempt(db, submission).attempt_id, oldAttempt.attempt_id);
    assert.equal(db.prepare("SELECT answer_text FROM practice_attempts WHERE attempt_id=?").pluck().get(oldAttempt.attempt_id), submission.answer_text);
  } finally {
    db.close();
  }
});

test("content pack import checks extended manifest fields after JSON round trip", () => {
  const standard = makeSyntheticSecondPack();
  const manifest = { ...standard.manifest, authoring: { review: "first" } };
  const bundle = { ...standard, manifest };
  const db = openDatabase(":memory:");
  try {
    assert.throws(() => importContentPackFromBundle(db, bundle), /校验失败/);
    assert.equal(handlePackAction(db, { action: "import", bundle, autoComputeChecksum: true }).ok, true);
    const exported = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    assert.equal(importContentPackFromBundle(db, exported).checksum, manifest.checksum_sha256);
    exported.manifest.authoring.review = "changed";
    assert.throws(() => importContentPackFromBundle(db, exported), /校验失败/);
  } finally {
    db.close();
  }
});

test("multi-pack ordering never interleaves 第 1 节 across packs and provides per-pack summaries", () => {
  const db = openDatabase(":memory:");
  try {
    importContentPack(db, RELIABILITY_PACK_DIR, { verifyChecksum: true });
    importContentPackFromBundle(db, makeSyntheticSecondPack(), { verifyChecksum: true });

    const study = getStudySnapshot(db);
    assert.equal(study.enabledPackCount, 2);
    assert.equal(study.packs.length, 2);
    assert.equal(study.concepts.length, 10);

    // Ensure all reliability concepts appear contiguously before ch2 concepts (zero 第 1 节 interleaving!)
    const packSequence = study.concepts.map((c) => c.pack_id);
    const firstCh2 = packSequence.indexOf("psych-312-sample-ch2");
    const lastRel = packSequence.lastIndexOf("psych-312-reliability");
    assert.ok(firstCh2 > lastRel, "Concepts from different packs must not interleave");

    const practice = getPracticeSnapshot(db);
    assert.equal(practice.packs.length, 2);
    assert.ok(practice.questions.some((q) => q.pack_id === "psych-312-sample-ch2" && q.pack_title.includes("效度")));
    assert.ok(practice.objectiveQuestions.some((q) => q.pack_id === "psych-312-sample-ch2"));

    const review = getReviewSnapshot(db);
    assert.equal(review.packs.length, 2);
    assert.equal(review.moduleDistribution.length, 10);
    const revFirstCh2 = review.moduleDistribution.findIndex((m) => m.pack_id === "psych-312-sample-ch2");
    const revLastRel = review.moduleDistribution.map((m) => m.pack_id).lastIndexOf("psych-312-reliability");
    assert.ok(revFirstCh2 > revLastRel, "Review moduleDistribution must stay grouped by pack");

    const today = getTodaySnapshot(db);
    assert.equal(today.packBreakdown.length, 2);
    assert.equal(today.conceptPackMap["val.content_validity"]?.pack_id, "psych-312-sample-ch2");

    // Cross-pack FTS5 search returns pack_title while strictly isolating sealed variants of BOTH packs
    const hit = searchVisibleContent(db, "双向细目表");
    assert.ok(hit.concepts.some((c) => c.concept_id === "val.content_validity" && c.pack_title?.includes("效度")));
    const sealedLeak = searchVisibleContent(db, "ZZVAL99");
    assert.equal(sealedLeak.questions.length, 0, "Sealed variant in 2nd pack must never leak into search");
  } finally {
    db.close();
  }
});

test("imports reject a question family owned by a different pack", () => {
  const db = openDatabase(":memory:");
  try {
    importContentPack(db, RELIABILITY_PACK_DIR);
    const { family_id } = db.prepare("SELECT family_id FROM question_families LIMIT 1").get() as {
      family_id: string;
    };
    const bundle = makeSyntheticSecondPack();
    const originalFamily = bundle.concepts[0].family_ids[0];
    bundle.concepts[0].family_ids[0] = family_id;
    for (const q of bundle.questions) {
      if (q.family_id === originalFamily) q.family_id = family_id;
    }
    bundle.manifest.checksum_sha256 = computePackChecksum(bundle);

    assert.throws(() => handlePackAction(db, { action: "import", bundle }), /题族.*已属于/);
    assert.equal(getStudySnapshot(db).enabledPackCount, 1);
    assert.deepEqual(db.pragma("foreign_key_check"), []);

    const valid = makeSyntheticSecondPack();
    assert.equal(handlePackAction(db, { action: "import", bundle: valid }).ok, true);
    assert.equal(handlePackAction(db, { action: "import", bundle: valid }).ok, true);
    assert.equal(getStudySnapshot(db).enabledPackCount, 2);
  } finally {
    db.close();
  }
});

test("disabling a pack hides its progress and open retests until it is enabled again", () => {
  const db = openDatabase(":memory:");
  try {
    importContentPack(db, RELIABILITY_PACK_DIR);
    const bundle = makeSyntheticSecondPack();
    importContentPackFromBundle(db, bundle);
    const conceptId = bundle.concepts[0].concept_id;
    const scopeId = bundle.examScopes[0].exam_scope_id;
    const pointId = bundle.rubrics[0].stable_point_id;
    const packId = bundle.manifest.pack_id;
    const now = Date.now();
    db.prepare(`INSERT INTO mastery_ledger (
      user_alias, exam_scope_id, concept_id, stable_point_id, knowledge_version,
      effective_n, recovered_count, updated_at
    ) VALUES ('local-learner', ?, ?, ?, '0.1.0', 1, 1, ?)`)
      .run(scopeId, conceptId, pointId, now);
    db.prepare(`INSERT INTO retest_schedules (
      schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id,
      window_start_at, window_end_at, due_at, sources_json, status, created_at, updated_at
    ) VALUES ('test-retest', 'local-learner', ?, ?, ?, ?, ?, ?, '["evidence_retest"]', 'scheduled', ?, ?)`)
      .run(scopeId, conceptId, pointId, now - 60_000, now + 60_000, now - 60_000, now, now);

    const counts = () => {
      const today = getTodaySnapshot(db);
      const { railSummary } = getHealthSummary(db);
      return [today.chapterProgress.recoveredPoints, today.chapterProgress.totalEffectivePoints,
        railSummary.recoveredPoints, railSummary.openRetestCount];
    };
    assert.deepEqual(counts(), [1, 1, 1, 1]);
    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: false });
    assert.deepEqual(counts(), [0, 0, 0, 0]);
    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: true });
    assert.deepEqual(counts(), [1, 1, 1, 1]);
  } finally {
    db.close();
  }
});

test("review queues follow enabled packs and retain older schedules for history and reactivation", () => {
  const db = openDatabase(":memory:");
  try {
    importContentPack(db, RELIABILITY_PACK_DIR);
    const packB = makeSyntheticSecondPack();
    importContentPackFromBundle(db, packB);
    const packAId = "psych-312-reliability";
    const packBId = packB.manifest.pack_id;
    const sealedA = db.prepare(`
      SELECT question_id, concept_id FROM question_items
      WHERE pack_id = ? AND role = 'sealed_variant' ORDER BY question_id LIMIT 1
    `).get(packAId) as { question_id: string; concept_id: string };
    const sealedB = packB.questions.find((q) => q.role === "sealed_variant")!;
    const now = Date.now();
    const insertSchedule = db.prepare(`
      INSERT INTO retest_schedules (
        schedule_id, user_alias, exam_scope_id, concept_id, stable_point_id, sealed_question_id,
        window_start_at, window_end_at, due_at, sources_json, status, created_at, updated_at
      ) VALUES (?, 'local-learner', ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)
    `);
    const schedule = (
      id: string, concept: string, question: string | null, source: string,
      start = now - 60_000, end = now + 60_000,
    ) => insertSchedule.run(id, "scope-legacy", concept, id, question,
      start, end, start, JSON.stringify([source]), now, now);
    schedule("a-open", sealedA.concept_id, sealedA.question_id, "evidence_retest");
    schedule("b-open", sealedB.concept_id, sealedB.question_id, "evidence_retest");
    schedule("b-upcoming", sealedB.concept_id, sealedB.question_id, "evidence_retest",
      now + 60_000, now + 120_000);
    schedule("b-self", sealedB.concept_id, null, "self_review");
    schedule("b-expired", sealedB.concept_id, sealedB.question_id, "evidence_retest",
      now - 120_000, now - 60_000);
    schedule("orphan-open", "retired-concept", null, "evidence_retest");

    const before = getReviewSnapshot(db);
    assert.deepEqual(before.evidenceSchedules.map((s) => s.schedule_id),
      ["b-expired", "a-open", "b-open", "b-upcoming"]);
    assert.equal(before.evidenceSchedules.find((s) => s.schedule_id === "b-upcoming")?.sealed_question_id, null);
    assert.deepEqual(before.selfReviewSchedules.map((s) => s.schedule_id), ["b-self"]);

    handlePackAction(db, { action: "toggle", pack_id: packBId, enabled: false });
    const disabled = getReviewSnapshot(db);
    assert.deepEqual(disabled.evidenceSchedules.map((s) => s.schedule_id), ["a-open"]);
    assert.equal(disabled.selfReviewSchedules.length, 0);
    assert.deepEqual(disabled.packs.map((p) => p.pack_id), [packAId]);
    assert.equal(disabled.weeklyReport.absentCount, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS total FROM retest_schedules").get() as { total: number }).total, 6);

    handlePackAction(db, { action: "toggle", pack_id: packBId, enabled: true });
    const after = getReviewSnapshot(db);
    assert.deepEqual(after.evidenceSchedules, before.evidenceSchedules);
    assert.deepEqual(after.selfReviewSchedules, before.selfReviewSchedules);
    const packBConcepts = new Set(after.moduleDistribution
      .filter((module) => module.pack_id === packBId).map((module) => module.concept_id));
    assert.deepEqual(after.evidenceSchedules.filter((s) => packBConcepts.has(s.concept_id))
      .map((s) => s.schedule_id), ["b-expired", "b-open", "b-upcoming"]);
  } finally {
    db.close();
  }
});

test("adding a new disk pack at startup preserves an installed replacement until an explicit scan", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-open-b6-packs-"));
  const previousRoot = process.env.KAOYAN_OPEN_ROOT;
  const previousDb = process.env.KAOYAN_OPEN_DB_PATH;
  let runtimeDb: ReturnType<typeof getDb> | undefined;
  try {
    const shipped = makeSyntheticSecondPack();
    const installed = structuredClone(shipped);
    installed.manifest.pack_version = "0.99.0";
    installed.questions[0].reference_answer = "合成已安装替换版内容";
    installed.manifest.checksum_sha256 = computePackChecksum(installed);
    const emptyBundle = {
      manifest: { ...shipped.manifest, pack_id: "another-new-disk-pack" },
      examScopes: [], concepts: [], questions: [], rubrics: [],
    };
    emptyBundle.manifest.counts = computePackCounts(emptyBundle);
    emptyBundle.manifest.checksum_sha256 = computePackChecksum(emptyBundle);
    for (const pack of [shipped, emptyBundle]) {
      const dir = path.join(temp, "content-packs", pack.manifest.pack_id);
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, data] of Object.entries({
        "manifest.json": pack.manifest, "exam-scopes.json": pack.examScopes,
        "concepts.json": pack.concepts, "questions.json": pack.questions, "rubrics.json": pack.rubrics,
      })) fs.writeFileSync(path.join(dir, name), JSON.stringify(data), "utf8");
    }
    const dbPath = path.join(temp, "test.sqlite");
    const initial = openDatabase(dbPath);
    try { importContentPackFromBundle(initial, installed, { enabled: false }); }
    finally { initial.close(); }
    process.env.KAOYAN_OPEN_ROOT = temp;
    process.env.KAOYAN_OPEN_DB_PATH = dbPath;
    runtimeDb = getDb();
    const mountedPacks = () => runtimeDb!.prepare(
      "SELECT pack_id, pack_version, enabled FROM content_packs ORDER BY pack_id",
    ).all();
    assert.deepEqual(mountedPacks(), [
      { pack_id: "another-new-disk-pack", pack_version: "0.1.0", enabled: 1 },
      { pack_id: shipped.manifest.pack_id, pack_version: "0.99.0", enabled: 0 },
    ]);
    handlePackAction(runtimeDb, { action: "scan" }, temp);
    assert.deepEqual(mountedPacks()[1], {
      pack_id: shipped.manifest.pack_id, pack_version: "0.1.0", enabled: 0,
    });
  } finally {
    runtimeDb?.close();
    if (previousRoot === undefined) delete process.env.KAOYAN_OPEN_ROOT;
    else process.env.KAOYAN_OPEN_ROOT = previousRoot;
    if (previousDb === undefined) delete process.env.KAOYAN_OPEN_DB_PATH;
    else process.env.KAOYAN_OPEN_DB_PATH = previousDb;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("restoring a sealed retest while its pack is disabled keeps the appointment", () => {
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(source, pack);
    importContentPackFromBundle(target, pack, { enabled: false });
    const attempt = submitPracticeAttempt(source, {
      question_id: "Q-VAL-01", submission_id: randomUUID(), answer_text: "合成首次作答",
    });
    submitPracticeJudgment(source, {
      attempt_id: attempt.attempt_id, judge_source: "verified_rubric",
      points: [{ stable_point_id: pack.rubrics[0].stable_point_id, verdict: "missed" }],
    });
    const exported = exportUserBundle(source);
    assert.equal(exported.data.retest_schedules[0].sealed_question_id, null);
    assert.equal(applyRestoreBundle(target, exported).applied, true);
    assert.equal(getReviewSnapshot(target).evidenceSchedules.length, 0);
    assert.equal(exportUserBundle(target).data.retest_schedules[0].sealed_question_id, null);
    handlePackAction(target, { action: "toggle", pack_id: pack.manifest.pack_id, enabled: true });
    const reopened = getReviewSnapshot(target).evidenceSchedules[0];
    assert.equal(reopened.schedule_id, exported.data.retest_schedules[0].schedule_id);
    assert.equal(reopened.status, "scheduled");
    assert.equal(reopened.sealed_question_id, null);
    updateAppSettings(target, { clock_offset_hours: 168 });
    assert.equal(getReviewSnapshot(target).evidenceSchedules[0].sealed_question_id, "Q-VAL-01-V1");
  } finally {
    source.close();
    target.close();
  }
});

test("backup preview and apply honor note exclusions and edits or deletions made between them", () => {
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  const now = Date.now();
  const note = (db: typeof source, note_id: string, content: string, when: number) =>
    upsertUserNoteRecord(db, {
      note_id, user_alias: "local-learner", concept_id: null, exam_scope_id: "synthetic-scope",
      title: note_id, content, now: when,
    });
  try {
    note(source, "shared-edit", "另一台电脑较早修改", now - 3000);
    note(source, "shared-delete", "稍后在本机删除", now - 3000);
    note(source, "excluded", "手动取消勾选", now - 3000);
    note(source, "remote-delete", "另一台电脑稍后删除", now - 3000);
    note(target, "shared-edit", "本机较早原文", now - 5000);
    note(target, "shared-delete", "本机稍后删除", now - 5000);
    note(target, "remote-delete", "本机应保留已存在副本", now - 5000);
    deleteNoteWithTombstone(source, "remote-delete", "local-learner", "user_deleted", now - 2000);

    const { checksum_sha256: _checksum, ...legacy } = exportUserBundle(source, "local-learner", now - 1000);
    const bundle = { ...legacy, checksum_sha256: createHash("sha256").update(JSON.stringify(legacy)).digest("hex") };
    const options = { bundle, excludeNoteIds: ["excluded"] };
    const preview = handleRestoreAction(target, { action: "preview", ...options });
    assert.equal(preview.valid, true);
    note(target, "shared-edit", "预览后本机新版", now);
    deleteNoteWithTombstone(target, "shared-delete", "local-learner", "user_deleted", now);
    const result = handleRestoreAction(target, { action: "apply", ...options });
    assert.deepEqual(target.prepare("SELECT note_id, content FROM user_notes ORDER BY note_id").all(), [
      { note_id: "remote-delete", content: "本机应保留已存在副本" },
      { note_id: "shared-edit", content: "预览后本机新版" },
    ]);
    assert.equal(result.valid, true);
    assert.equal(result.filteredByTombstone[0].entity_id, "shared-delete");
    assert.deepEqual([preview.restorableCounts.notes, result.restorableCounts.notes], [2, 0]);
  } finally {
    source.close();
    target.close();
  }
});

test("restored wrong-answer regrade replay preserves its receipt and active error tag", (context) => {
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(source, pack);
    importContentPackFromBundle(target, pack);
    const answer = { question_id: "Q-VAL-01", answer_text: "恢复用合成作答", submission_id: randomUUID() };
    const { attempt_id } = submitPracticeAttempt(source, answer);
    assert.equal(submitPracticeAttempt(source, answer).attempt_id, attempt_id);
    const point = pack.rubrics[0].stable_point_id;
    submitPracticeJudgment(source, {
      attempt_id, judge_source: "self_eval",
      points: [{ stable_point_id: point, verdict: "missed", error_tag: "E1_KNOWLEDGE_GAP" }],
    });
    assert.equal(handleRestoreAction(target, { action: "apply", bundle: exportUserBundle(source) }).ok, true);
    const correction = {
      attempt_id, stable_point_id: point, verdict: "missed", judge_source: "regrade_override",
      revision_type: "regrade", reason_note: "核对后修正正式错因", error_tag: "E2_TERM_MAPPING",
    } as const;
    const first = resolvePendingJudgment(target, correction);
    assert.ok(first?.ok && first.scheduled?.scheduleId);
    const scheduleId = first.scheduled.scheduleId;
    target.prepare("UPDATE retest_schedules SET status = 'completed' WHERE schedule_id = ?").run(scheduleId);
    const replay = resolvePendingJudgment(target, correction);

    const foreignPoint = pack.rubrics.find(({ question_id }) => question_id === "Q-VAL-02")!.stable_point_id;
    let foreignRejected = false;
    try {
      foreignRejected = !resolvePendingJudgment(target, {
        ...correction, stable_point_id: foreignPoint, error_tag: "E4_INFERENCE_GAP",
      });
    } catch {
      foreignRejected = true;
    }
    const history = getPointHistory(target, { stablePointId: point }).judgments;
    const byTag = (errorTag: string) => getPrintBundle(target, { filter: "error_tag", errorTag }).items.map((item) => item.question_id);
    const oldPrint = byTag("E1_KNOWLEDGE_GAP");
    const currentPrint = byTag("E2_TERM_MAPPING");
    const schedules = target.prepare("SELECT status FROM retest_schedules").pluck().all();
    context.diagnostic(JSON.stringify({
      sameReceipt: replay?.judgment_id === first.judgment_id, historyLength: history.length,
      schedules, foreignRejected, oldPrint, currentPrint,
    }));

    assert.equal(replay?.judgment_id, first.judgment_id);
    assert.equal(replay?.supersedes_judgment_id, first.supersedes_judgment_id);
    assert.equal(replay?.scheduled?.scheduleId, scheduleId);
    assert.deepEqual(schedules, ["completed"]);
    assert.deepEqual(history.map(({ error_tag }) => error_tag).sort(), ["E1_KNOWLEDGE_GAP", "E2_TERM_MAPPING"]);
    assert.equal(foreignRejected, true);
    assert.deepEqual(getReviewSnapshot(target).errorTagDistribution, [{ tag: "E2_TERM_MAPPING", count: 1 }]);
    assert.deepEqual(oldPrint, []);
    assert.deepEqual(currentPrint, ["Q-VAL-01"]);

    const secondAttempt = submitPracticeAttempt(target, {
      question_id: "Q-VAL-02", answer_text: "另一题的合成练习", submission_id: randomUUID(),
    });
    submitPracticeJudgment(target, {
      attempt_id: secondAttempt.attempt_id, judge_source: "self_eval",
      points: [{ stable_point_id: foreignPoint, verdict: "pending" }],
    });
    const secondReceipt = resolvePendingJudgment(target, {
      ...correction, attempt_id: secondAttempt.attempt_id, stable_point_id: foreignPoint, error_tag: "E4_INFERENCE_GAP",
    });
    assert.ok(secondReceipt?.scheduled?.scheduleId);
    assert.notEqual(secondReceipt.scheduled.scheduleId, scheduleId);
    assert.deepEqual(byTag("E4_INFERENCE_GAP"), ["Q-VAL-02"]);

    const explicitHit = resolvePendingJudgment(target, {
      ...correction, verdict: "hit", reason_note: "二次核对确认命中", error_tag: null,
    });
    assert.ok(explicitHit?.ok);
    assert.equal(explicitHit.supersedes_judgment_id, first.judgment_id);
    assert.equal(getPointHistory(target, { stablePointId: point }).judgments.length, 3);
    assert.deepEqual(byTag("E2_TERM_MAPPING"), []);

    const revised = structuredClone(pack);
    revised.manifest.pack_version = "0.2.0";
    const revisedQuestion = revised.questions.find(({ question_id }) => question_id === "Q-VAL-02")!;
    revisedQuestion.question_version = "0.2.0";
    revisedQuestion.stem = "合成换版，题号保留。";
    revised.manifest.checksum_sha256 = computePackChecksum(revised);
    importContentPackFromBundle(target, revised);
    assert.deepEqual(byTag("E4_INFERENCE_GAP"), []);
    assert.ok(getPointHistory(target, { stablePointId: foreignPoint }).judgments.some(
      ({ error_tag }) => error_tag === "E4_INFERENCE_GAP",
    ));
  } finally {
    source.close();
    target.close();
  }
});

test("wrong-answer history scopes shared point IDs to the requested concept", (context) => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    const stablePointId = pack.rubrics[0].stable_point_id;
    const otherRubric = pack.rubrics.find(({ question_id }) => question_id === "Q-VAL-02")!;
    otherRubric.stable_point_id = stablePointId;
    pack.manifest.checksum_sha256 = computePackChecksum(pack);
    importContentPackFromBundle(db, pack);

    for (const question_id of ["Q-VAL-01", "Q-VAL-02"]) {
      const { attempt_id } = submitPracticeAttempt(db, {
        question_id, answer_text: "共享点编号的合成错题", submission_id: randomUUID(),
      });
      submitPracticeJudgment(db, {
        attempt_id, judge_source: "self_eval",
        points: [{ stable_point_id: stablePointId, verdict: "missed", error_tag: "E1_KNOWLEDGE_GAP" }],
      });
    }
    const conceptId = pack.questions.find(({ question_id }) => question_id === "Q-VAL-01")!.concept_id;
    const scoped = getPointHistory(db, { conceptId, stablePointId }).judgments.map(({ question_id }) => question_id);
    const unscoped = getPointHistory(db, { stablePointId }).judgments.map(({ question_id }) => question_id).sort();
    context.diagnostic(JSON.stringify({ scoped, unscoped }));
    assert.deepEqual(scoped, ["Q-VAL-01"]);
    assert.deepEqual(unscoped, ["Q-VAL-01", "Q-VAL-02"]);
    assert.equal(new Set(db.prepare("SELECT concept_id FROM retest_schedules").pluck().all()).size, 2);
  } finally {
    db.close();
  }
});

test("backup reminder and wrong-answer preview counts reflect actual merge and replay", () => {
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  const now = Date.now();
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(source, pack);
    importContentPackFromBundle(target, pack);
    const note = (db: typeof source, point: string, content: string, when: number) =>
      upsertPointReminder(db, {
        user_alias: "local-learner", stable_point_id: point, concept_id: null, content, now: when,
      });
    note(source, "point-local-newer", "备份较早", now - 3000);
    note(target, "point-local-newer", "本机较新", now - 1000);
    note(source, "point-backup-newer", "备份较新", now - 1000);
    note(target, "point-backup-newer", "本机较早", now - 3000);
    for (const db of [source, target]) {
      submitObjectiveAnswer(db, { question_id: "Q-VAL-MC-01", picked_option: "A" });
      const attempt = submitPracticeAttempt(db, {
        question_id: "Q-VAL-01", answer_text: "合成错题作答", submission_id: randomUUID(),
      });
      submitPracticeJudgment(db, {
        attempt_id: attempt.attempt_id, judge_source: "self_eval",
        points: [{ stable_point_id: pack.rubrics[0].stable_point_id, verdict: "missed", error_tag: "E1_KNOWLEDGE_GAP" }],
      });
    }
    const bundle = exportUserBundle(source);
    const first = handleRestoreAction(target, { action: "preview", bundle }).restorableCounts;
    assert.equal(handleRestoreAction(target, { action: "apply", bundle }).ok, true);
    assert.equal(handleRestoreAction(target, { action: "apply", bundle }).ok, true);
    const repeated = handleRestoreAction(target, { action: "preview", bundle }).restorableCounts;
    assert.deepEqual(target.prepare("SELECT content FROM point_reminders ORDER BY stable_point_id").pluck().all(),
      ["备份较新", "本机较新"]);
    assert.deepEqual(target.prepare("SELECT error_tag FROM point_judgments").pluck().all(),
      ["E1_KNOWLEDGE_GAP", "E1_KNOWLEDGE_GAP"]);
    assert.deepEqual([first.reminders, first.attempts, first.judgments, first.schedules, first.events],
      [1, 1, 1, 1, 1]);
    assert.deepEqual([repeated.reminders, repeated.attempts, repeated.judgments, repeated.schedules, repeated.events],
      [0, 0, 0, 0, 0]);
  } finally {
    source.close();
    target.close();
  }
});

test("a duplicated backup note is unchanged but the same text in a newer version still restores", () => {
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  const now = Date.now();
  const write = (db: typeof source, note_id: string, content: string, when: number) =>
    upsertUserNoteRecord(db, {
      note_id, content, title: note_id, user_alias: "local-learner",
      concept_id: null, exam_scope_id: "synthetic-scope", now: when,
    });
  try {
    write(source, "excluded", "合成手动排除", now - 4000);
    write(source, "protected", "合成远端旧文本", now - 4000);
    write(source, "restored", "内容相同的笔记", now - 4000);
    write(target, "protected", "合成本机新版文本", now - 1000);
    const restore = (action: "preview" | "apply", bundle = exportUserBundle(source)) =>
      handleRestoreAction(target, { action, bundle, excludeNoteIds: ["excluded"] });
    const original = exportUserBundle(source);
    assert.equal(restore("preview", original).restorableCounts.notes, 1);
    assert.equal(restore("apply", original).restorableCounts.notes, 1);
    const repeatCounts = [
      restore("preview", original).restorableCounts.notes,
      restore("apply", original).restorableCounts.notes,
    ];
    write(source, "restored", "内容相同的笔记", now);
    assert.equal(restore("preview").restorableCounts.notes, 1);
    assert.equal(restore("apply").restorableCounts.notes, 1);
    assert.deepEqual(target.prepare("SELECT note_version, updated_at FROM user_notes WHERE note_id = 'restored'").get(),
      { note_version: 2, updated_at: now });
    assert.deepEqual(repeatCounts, [0, 0]);
  } finally {
    source.close();
    target.close();
  }
});

test("a stale paper checklist cannot write a new answer or judgment after a pack upgrade", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    const packId = pack.manifest.pack_id;
    importContentPackFromBundle(db, pack);
    const item = getPrintBundle(db, { filter: "ids", ids: ["Q-VAL-01"] }).items[0];
    const scan = resolveQrPayload(db, item.qrPayload);
    assert.equal(scan.status, "resolved");
    const submit = {
      question_id: item.question_id, question_version: item.question_version, pack_version: item.pack_version,
      rubric_version: item.rubric_version, submission_id: randomUUID(),
      points: [{ stable_point_id: item.rubrics[0].stable_point_id, verdict: "missed" as const }],
    };
    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: false });
    assert.equal(resolveQrPayload(db, item.qrPayload).status, "pack_not_installed");
    assert.throws(() => submitQrPaperSelfCheck(db, submit), /停用/);
    handlePackAction(db, { action: "toggle", pack_id: packId, enabled: true });
    const newPack = structuredClone(pack);
    newPack.manifest.pack_version = "0.2.0";
    newPack.questions[0].question_version = "synthetic-q-v2";
    newPack.questions[0].rubric_version = "synthetic-rubric-v2";
    for (const rubric of newPack.rubrics.filter((r) => r.question_id === item.question_id)) {
      rubric.rubric_version = "synthetic-rubric-v2";
    }
    newPack.manifest.checksum_sha256 = computePackChecksum(newPack);
    importContentPackFromBundle(db, newPack);
    assert.equal(resolveQrPayload(db, item.qrPayload).status, "version_mismatch");
    assert.throws(() => submitQrPaperSelfCheck(db, submit), /更新/);
    assert.equal(db.prepare("SELECT COUNT(*) FROM practice_attempts").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM point_judgments").pluck().get(), 0);
  } finally {
    db.close();
  }
});

test("unknown or duplicated paper points cannot partly write the attempt or judgment", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(db, pack);
    const known = { stable_point_id: pack.rubrics[0].stable_point_id, verdict: "hit" as const };
    const unknown = { stable_point_id: "unrelated-synthetic-point", verdict: "missed" as const };
    for (const points of [[known, unknown], [known, known]]) {
      assert.throws(() => submitQrPaperSelfCheck(db, { question_id: "Q-VAL-01", points }), /采分点/);
    }
    assert.equal(db.prepare("SELECT COUNT(*) FROM practice_attempts").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM point_judgments").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM study_sessions_log").pluck().get(), 0);
  } finally {
    db.close();
  }
});

test("retrying a paper check preserves one receipt while a new check stays non-independent", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(db, pack);
    const paper = {
      question_id: "Q-VAL-01", submission_id: randomUUID(), answer_summary: "合成纸笔回流",
      points: [{ stable_point_id: pack.rubrics[0].stable_point_id, verdict: "missed" as const }],
    };
    const first = submitQrPaperSelfCheck(db, paper);
    const retry = submitQrPaperSelfCheck(db, structuredClone(paper));
    assert.equal(retry.attempt_id, first.attempt_id);
    assert.throws(() => submitQrPaperSelfCheck(db, {
      ...paper, points: [{ ...paper.points[0], verdict: "hit" }],
    }), /不同/);
    const later = submitQrPaperSelfCheck(db, { ...paper, submission_id: randomUUID() });
    assert.notEqual(later.attempt_id, first.attempt_id);
    assert.equal(later.is_effective_independent, false);
    assert.deepEqual(db.prepare("SELECT input_mode, is_effective_independent FROM practice_attempts").all(), [
      { input_mode: "paper_self_check", is_effective_independent: 0 },
      { input_mode: "paper_self_check", is_effective_independent: 0 },
    ]);
    const review = getReviewSnapshot(db);
    assert.equal(review.selfReviewSchedules.length, 1);
    assert.equal(review.evidenceSchedules.length, 0);
    assert.deepEqual(review.ledger.map((row) => [row.effective_n, row.effective_m, row.self_review_count]),
      [[0, 0, 2]]);
    assert.equal(db.prepare("SELECT COUNT(*) FROM point_judgments").pluck().get(), 2);
  } finally {
    db.close();
  }
});

test("a single print code with an obsolete rubric falls back to the current local index", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(db, pack);
    const printed = getPrintBundle(db, { filter: "ids", ids: ["Q-VAL-01"] }).items[0];
    const corrected = structuredClone(pack);
    corrected.questions[0].rubric_version = "synthetic-corrected-rubric";
    for (const rubric of corrected.rubrics.filter((r) => r.question_id === printed.question_id)) {
      rubric.rubric_version = "synthetic-corrected-rubric";
    }
    corrected.manifest.checksum_sha256 = computePackChecksum(corrected);
    importContentPackFromBundle(db, corrected);
    const stale = resolveQrPayload(db, printed.qrPayload);
    assert.equal(stale.status, "version_mismatch");
    assert.equal(stale.question, null);
    const current = stale.fallbackQuestions.find((q) => q.question_id === printed.question_id);
    assert.equal(current?.rubric_version, "synthetic-corrected-rubric");
  } finally {
    db.close();
  }
});

test("a one-pack booklet checks its printed first rubric without requiring one rubric for every question", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    const second = pack.questions.find((q) => q.question_id === "Q-VAL-02")!;
    second.rubric_version = "synthetic-rubric-second";
    for (const rubric of pack.rubrics.filter((r) => r.question_id === second.question_id)) {
      rubric.rubric_version = second.rubric_version;
    }
    pack.manifest.checksum_sha256 = computePackChecksum(pack);
    importContentPackFromBundle(db, pack);
    const printOptions = { filter: "ids" as const, ids: ["Q-VAL-01", "Q-VAL-02"] };
    const original = getPrintBundle(db, printOptions);
    assert.ok(original.batchQrPayload?.startsWith("KYOPEN1B|"));
    assert.equal(resolveQrPayload(db, original.batchQrPayload!).status, "resolved");
    assert.equal(original.items[1].rubric_version, second.rubric_version);

    const updated = structuredClone(pack);
    updated.questions[0].rubric_version = "synthetic-rubric-first-corrected";
    for (const rubric of updated.rubrics.filter((r) => r.question_id === "Q-VAL-01")) {
      rubric.rubric_version = updated.questions[0].rubric_version;
    }
    updated.manifest.checksum_sha256 = computePackChecksum(updated);
    importContentPackFromBundle(db, updated);
    const stale = resolveQrPayload(db, original.batchQrPayload!);
    assert.equal(stale.status, "version_mismatch");
    assert.equal(stale.batchItems?.length, 0);
    const current = resolveQrPayload(db, getPrintBundle(db, printOptions).batchQrPayload!);
    assert.equal(current.status, "resolved");
    assert.deepEqual(current.batchItems?.map((item) => item.question.rubric_version),
      ["synthetic-rubric-first-corrected", "synthetic-rubric-second"]);
  } finally {
    db.close();
  }
});

test("a paper check preserves a saved online draft for the same question", () => {
  const db = openDatabase(":memory:");
  try {
    const pack = makeSyntheticSecondPack();
    importContentPackFromBundle(db, pack);
    saveDraftForQuestion(db, {
      question_id: "Q-VAL-01", answer_text: "仍在编辑的合成在线原答",
      input_mode: "full_text", hint_used: false, seen_before: false,
    });
    assert.equal(submitQrPaperSelfCheck(db, {
      question_id: "Q-VAL-01", points: [{ stable_point_id: pack.rubrics[0].stable_point_id, verdict: "hit" }],
    }).ok, true);
    assert.equal(getPracticeSnapshot(db, { questionId: "Q-VAL-01" }).draft?.answer_text, "仍在编辑的合成在线原答");
  } finally {
    db.close();
  }
});

function makeBookletPacks(idPadding = "") {
  return ["a", "b"].map((letter, packIndex) => {
    const pack = makeSyntheticSecondPack();
    const packId = `synthetic-booklet-${letter}`;
    const ids = (packIndex === 0 ? ["A01", "A02-V", "C01", "A03-M"] : ["B01", "B02-V", "D01", "B03-M"]);
    const idsByOriginal = new Map(pack.questions.map((q, i) => [q.question_id, ids[i] + idPadding]));
    pack.manifest.pack_id = packId;
    pack.examScopes[0].exam_scope_id += `-${letter}`;
    for (const concept of pack.concepts) {
      concept.pack_id = packId;
      concept.exam_scope_id = pack.examScopes[0].exam_scope_id;
      concept.concept_id += `.${letter}`;
      concept.family_ids = concept.family_ids.map((id) => `${id}-${letter}`);
    }
    for (const question of pack.questions) {
      question.pack_id = packId;
      question.question_id = idsByOriginal.get(question.question_id)!;
      question.concept_id += `.${letter}`;
      question.family_id += `-${letter}`;
    }
    for (const rubric of pack.rubrics) {
      rubric.question_id = idsByOriginal.get(rubric.question_id)!;
      rubric.stable_point_id += `.${letter}`;
    }
    pack.manifest.checksum_sha256 = computePackChecksum(pack);
    return pack;
  });
}

function readBookletDocxXml(docx: Buffer): string {
  for (let offset = 0; docx.readUInt32LE(offset) === 0x04034b50;) {
    const compressedSize = docx.readUInt32LE(offset + 18);
    const nameStart = offset + 30;
    const nameEnd = nameStart + docx.readUInt16LE(offset + 26);
    const dataStart = nameEnd + docx.readUInt16LE(offset + 28);
    offset = dataStart + compressedSize;
    if (docx.toString("utf8", nameStart, nameEnd) === "word/document.xml") {
      return inflateRawSync(docx.subarray(dataStart, offset)).toString("utf8");
    }
  }
  throw new Error("Expected Word document body");
}

test("synthetic KYOPEN2B booklet keeps paper order with same-title packs and skips stale pack groups", () => {
  const db = openDatabase(":memory:");
  try {
    const [a, b] = makeBookletPacks();
    importContentPackFromBundle(db, a);
    importContentPackFromBundle(db, b);
    const bundle = getPrintBundle(db, { maxMinutes: 24 });
    assert.equal(new Set(bundle.items.map((item) => item.pack_title)).size, 1);
    assert.ok(bundle.batchQrSvg);
    const scanned = decodeQrMatrixWithJsQr(bundle.batchQrPayload!);
    assert.deepEqual(decodeMultiPackBatchQrPayload(scanned)?.groups, [
      { packId: a.manifest.pack_id, packVersion: "0.1.0", questionIds: ["A01", "C01"] },
      { packId: b.manifest.pack_id, packVersion: "0.1.0", questionIds: ["B01"] },
    ]);
    const resolved = resolveQrPayload(db, scanned);
    assert.equal(resolved.status, "resolved");
    assert.deepEqual(resolved.batchItems?.map((item) => item.question.question_id), ["A01", "C01", "B01"]);
    assert.deepEqual(bundle.items.map((item) => item.question_id), ["A01", "C01", "B01"]);
    const html = buildExportBooklet(db, { format: "html", mode: "questions", maxMinutes: 24 }).html!;
    const docx = buildExportBooklet(db, { format: "docx", mode: "questions", maxMinutes: 24 }).buffer!;
    const xml = readBookletDocxXml(docx);
    assert.match(html, /第 1 题 · A01[\s\S]*第 2 题 · C01[\s\S]*第 3 题 · B01/);
    assert.match(xml, /第 1 题 · A01[\s\S]*第 2 题 · C01[\s\S]*第 3 题 · B01/);
    assert.ok(docx.includes("word/media/batch-qr.png"));

    handlePackAction(db, { action: "toggle", pack_id: a.manifest.pack_id, enabled: false });
    const disabled = resolveQrPayload(db, scanned);
    assert.equal(disabled.status, "partial_missing");
    assert.deepEqual(disabled.batchItems?.map((item) => item.question.question_id), ["B01"]);
    assert.ok(getPrintBundle(db).batchQrPayload?.startsWith("KYOPEN1B|"));
    handlePackAction(db, { action: "toggle", pack_id: a.manifest.pack_id, enabled: true });
    assert.equal(resolveQrPayload(db, scanned).status, "resolved");

    b.manifest.pack_version = "0.2.0";
    b.manifest.checksum_sha256 = computePackChecksum(b);
    importContentPackFromBundle(db, b);
    const upgraded = resolveQrPayload(db, scanned);
    assert.equal(upgraded.status, "partial_missing");
    assert.match(upgraded.message, /0\.1\.0.*0\.2\.0/);
    assert.deepEqual(upgraded.batchItems?.map((item) => item.question.question_id), ["A01", "C01"]);
  } finally {
    db.close();
  }
});

test("synthetic KYOPEN2B over-capacity booklet exports whole HTML and Word with manual lookup", () => {
  const db = openDatabase(":memory:");
  try {
    const packs = makeBookletPacks("X".repeat(105));
    for (const pack of packs) importContentPackFromBundle(db, pack);
    const bundle = getPrintBundle(db);
    assert.equal(bundle.count, 4);
    assert.equal(bundle.batchQrSvg, null);
    assert.deepEqual(new Set(decodeMultiPackBatchQrPayload(bundle.batchQrPayload!)?.groups.flatMap((g) => g.questionIds)),
      new Set(bundle.items.map((item) => item.question_id)));
    const html = buildExportBooklet(db, { format: "html", mode: "questions" }).html!;
    const docx = buildExportBooklet(db, { format: "docx", mode: "questions" }).buffer!;
    const xml = readBookletDocxXml(docx);
    assert.match(html, /按卷面题号逐题核对/);
    assert.match(xml, /按卷面题号逐题核对/);
    assert.equal(docx.includes("word/media/batch-qr.png"), false);
    const fallback = resolveQrPayload(db, "").fallbackQuestions;
    for (const item of bundle.items) {
      assert.ok(html.includes(item.question_id));
      assert.ok(xml.includes(item.question_id));
      assert.ok(fallback.some((question) => question.question_id === item.question_id));
    }
  } finally {
    db.close();
  }
});

test("multi-pack KYOPEN2B batch QR encodes, decodes via jsQR, isolates sealed variants, and filters print bundles by packId", () => {
  const db = openDatabase(":memory:");
  try {
    importContentPack(db, RELIABILITY_PACK_DIR, { verifyChecksum: true });
    importContentPackFromBundle(db, makeSyntheticSecondPack(), { verifyChecksum: true });

    // 1. Cross-pack print bundle emits KYOPEN2B
    const allBundle = getPrintBundle(db, { filter: "all" });
    assert.equal(allBundle.availablePacks.length, 2);
    assert.equal(allBundle.batchQrMultiPack, true);
    assert.ok(allBundle.batchQrPayload?.startsWith("KYOPEN2B|"));

    // Real jsQR round-trip decoding
    const decodedText = decodeQrMatrixWithJsQr(allBundle.batchQrPayload!);
    assert.equal(decodedText, allBundle.batchQrPayload);
    const parsed = decodeMultiPackBatchQrPayload(decodedText);
    assert.ok(parsed && parsed.groups.length === 2);

    // Resolving KYOPEN2B via app-core returns visible questions from BOTH packs
    const resolvedAll = resolveQrPayload(db, decodedText);
    assert.equal(resolvedAll.mode, "batch");
    assert.equal(resolvedAll.status, "resolved");
    const resolvedPacks = new Set(resolvedAll.batchItems.map((b) => b.question.pack_id));
    assert.equal(resolvedPacks.size, 2);

    // 2. Single-pack filtered print bundle emits backwards-compatible KYOPEN1B
    const ch2Bundle = getPrintBundle(db, { filter: "all", packId: "psych-312-sample-ch2" });
    assert.equal(ch2Bundle.batchQrMultiPack, false);
    assert.ok(ch2Bundle.batchQrPayload?.startsWith("KYOPEN1B|psych-312-sample-ch2|"));
    assert.equal(ch2Bundle.items.length, 2);

    // 3. Direct resolveBatchQrLocally tests: sealed blocking + partial missing pack warning
    const mixedPayload = encodeMultiPackBatchQrPayload({
      v: 2,
      groups: [
        { packId: "psych-312-reliability", packVersion: "0.1.0", questionIds: ["Q-REL-01"] },
        { packId: "psych-312-sample-ch2", packVersion: "0.1.0", questionIds: ["Q-VAL-01", "Q-VAL-01-V1"] },
        { packId: "missing-pack", packVersion: "0.1.0", questionIds: ["Q-X"] },
      ],
    });
    const resMixed = resolveBatchQrLocally(
      mixedPayload,
      [
        { pack_id: "psych-312-reliability", pack_version: "0.1.0", enabled: true },
        { pack_id: "psych-312-sample-ch2", pack_version: "0.1.0", enabled: true },
      ],
      [
        {
          pack_id: "psych-312-reliability",
          pack_version: "0.1.0",
          question_id: "Q-REL-01",
          rubric_version: "r1",
          role: "initial",
          stem: "s1",
          reference_answer: "a1",
          unlocked: true,
        },
        {
          pack_id: "psych-312-sample-ch2",
          pack_version: "0.1.0",
          question_id: "Q-VAL-01",
          rubric_version: "r2",
          role: "initial",
          stem: "s2",
          reference_answer: "a2",
          unlocked: true,
        },
        {
          pack_id: "psych-312-sample-ch2",
          pack_version: "0.1.0",
          question_id: "Q-VAL-01-V1",
          rubric_version: "r2",
          role: "sealed_variant",
          stem: "secret",
          reference_answer: "secret",
          unlocked: false,
        },
      ],
    );
    assert.equal(resMixed.status, "partial_sealed");
    assert.equal(resMixed.questions.length, 2);
    assert.equal(resMixed.blockedSealedCount, 1);
    assert.ok((resMixed.warnings ?? []).some((w) => w.includes("missing-pack")));

    // Single-pack KYOPEN1B remains 100% compatible
    const v1 = encodeBatchQrPayload({
      v: 1,
      packId: "psych-312-reliability",
      packVersion: "0.1.0",
      rubricVersion: "r1",
      questionIds: ["Q-REL-01"],
    });
    assert.ok(v1.startsWith("KYOPEN1B|"));
  } finally {
    db.close();
  }
});

test("resolveRepoRoot honors KAOYAN_OPEN_ROOT and PORTABLE_MANIFEST.json", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-portable-root-"));
  const prevRoot = process.env.KAOYAN_OPEN_ROOT;
  try {
    fs.mkdirSync(path.join(tmpDir, "content-packs"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "PORTABLE_MANIFEST.json"), '{"portable":true}', "utf8");

    process.env.KAOYAN_OPEN_ROOT = `${tmpDir}${path.sep}`;
    assert.equal(resolveRepoRoot(), path.resolve(tmpDir));
  } finally {
    if (prevRoot === undefined) delete process.env.KAOYAN_OPEN_ROOT;
    else process.env.KAOYAN_OPEN_ROOT = prevRoot;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
