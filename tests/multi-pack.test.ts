import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import jsQR from "jsqr";
import {
  computePackChecksum,
  computePackCounts,
  importContentPack,
  importContentPackFromBundle,
  openDatabase,
  searchVisibleContent,
  type ContentPackBundle,
} from "@kaoyan-open/kernel-schema";
import {
  getPracticeSnapshot,
  getPrintBundle,
  getReviewSnapshot,
  getStudySnapshot,
  getTodaySnapshot,
  resolveQrPayload,
  resolveRepoRoot,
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
