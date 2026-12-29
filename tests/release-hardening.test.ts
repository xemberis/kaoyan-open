import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { validateByokEndpoint } from "@kaoyan-open/byok-client";
import {
  applyRestoreBundle,
  exportUserBundle,
  openDatabase,
  previewRestoreBundle,
  scanAndImportContentPacks,
  stableStringify,
} from "@kaoyan-open/kernel-schema";
import {
  encodeMultiPackBatchQrPayload,
  resolveBatchQrLocally,
} from "@kaoyan-open/print-qr";
import {
  USER_CUSTOM_PACK_ID,
  getPracticeSnapshot,
  getPrintBundle,
  getReviewSnapshot,
  getVocabSnapshot,
  handleNoteGeneration,
  mountOptionalVocabPack,
  resolveQrPayload,
  saveDraftForQuestion,
  submitObjectiveAnswer,
  submitPracticeAttempt,
  submitPracticeJudgment,
  submitVocabReview,
  updateAppSettings,
} from "@kaoyan-open/app-core";
import { parseObjectiveOption } from "../apps/web/src/lib/display";

process.env.KAOYAN_OPEN_TEST_MODE = "1";
const repoRoot = process.cwd();
const packsRoot = path.resolve(repoRoot, "content-packs");

test("P1-01: unexpired sealed variant is blocked across draft, submit, schedule response, wrong-question retest & QR", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const att = submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      answer_text: "只写了同一量表，漏了个体配对",
      submission_id: randomUUID(),
    });
    const judged = submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    assert.ok(judged);
    // API response must NOT leak unexpired sealed_question_id
    assert.equal(judged.scheduled[0].sealedQuestionId, null);

    const schedRow = db
      .prepare("SELECT schedule_id, sealed_question_id FROM retest_schedules LIMIT 1")
      .get() as { schedule_id: string; sealed_question_id: string };
    assert.ok(schedRow.sealed_question_id);

    // Saving a draft for unexpired sealed variant must throw
    assert.throws(
      () =>
        saveDraftForQuestion(db, {
          question_id: schedRow.sealed_question_id,
          input_mode: "full_text",
          answer_text: "尝试偷看密封题",
          hint_used: false,
          seen_before: false,
        }),
      /未解锁|禁止/,
    );

    // Submitting unexpired sealed variant directly must throw
    assert.throws(
      () =>
        submitPracticeAttempt(db, {
          question_id: schedRow.sealed_question_id,
          answer_text: "尝试提前提交密封题",
          submission_id: randomUUID(),
        }),
      /尚未到达开放窗口/,
    );

    // Submitting a different concept's question against this retest schedule must throw and keep schedule uncompleted
    assert.throws(
      () =>
        submitPracticeAttempt(db, {
          question_id: "Q-REL-01",
          attempt_role: "retest",
          schedule_id: schedRow.schedule_id,
          answer_text: "拿别的题冒充复测",
          submission_id: randomUUID(),
        }),
      /不匹配|拒绝结算/,
    );

    const afterStatus = (
      db.prepare("SELECT status FROM retest_schedules WHERE schedule_id = ?").get(schedRow.schedule_id) as {
        status: string;
      }
    ).status;
    assert.equal(afterStatus, "scheduled");

    // Duplicate missed judgment must ALSO keep sealedQuestionId masked before +144h
    const judged2 = submitPracticeJudgment(db, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });
    assert.ok(judged2);
    assert.equal(judged2.scheduled[0].sealedQuestionId, null);

    // Practice snapshot with scheduleId must NOT leak unexpired sealed_question_id
    const snapLocked = getPracticeSnapshot(db, { scheduleId: schedRow.schedule_id });
    assert.equal(snapLocked.activeSchedule?.sealed_question_id ?? null, null);

    // QR resolve must keep unexpired sealed variant locked
    const qrRes = resolveQrPayload(
      db,
      `KYOPEN1|psych-312-reliability|0.1.0|${schedRow.sealed_question_id}|rubric-rel-v1|pt.retest.pairing`,
    );
    assert.equal(qrRes.status, "sealed_locked");

    // Unlock at +168h: draft / skipped retest attempt must NOT mark schedule completed
    updateAppSettings(db, { clock_offset_hours: 168 });
    submitPracticeAttempt(db, {
      question_id: schedRow.sealed_question_id,
      attempt_role: "retest",
      schedule_id: schedRow.schedule_id,
      status: "skipped",
      answer_text: "",
      submission_id: randomUUID(),
    });
    const afterSkipped = (
      db.prepare("SELECT status FROM retest_schedules WHERE schedule_id = ?").get(schedRow.schedule_id) as {
        status: string;
      }
    ).status;
    assert.equal(afterSkipped, "scheduled", "Skipped retest attempt must NOT complete schedule");

    // Past 240h window (+250h): submitting retest against expired window must throw
    updateAppSettings(db, { clock_offset_hours: 250 });
    assert.throws(
      () =>
        submitPracticeAttempt(db, {
          question_id: schedRow.sealed_question_id,
          attempt_role: "retest",
          schedule_id: schedRow.schedule_id,
          status: "submitted",
          answer_text: "超过240小时窗口提交",
          submission_id: randomUUID(),
        }),
      /不匹配|拒绝结算/,
    );
    const afterExpired = (
      db.prepare("SELECT status FROM retest_schedules WHERE schedule_id = ?").get(schedRow.schedule_id) as {
        status: string;
      }
    ).status;
    assert.equal(afterExpired, "scheduled", "Expired >240h retest must NOT complete schedule");
  } finally {
    db.close();
  }
});

test("P1-02 & P1-03: backup/restore preserves user-notes-custom sets AND re-binds unexpired sealed retest schedules", async () => {
  const db1 = openDatabase(":memory:");
  const db2 = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db1, packsRoot);
    scanAndImportContentPacks(db2, packsRoot);

    // 1) Create & save a user custom no-note topic set
    const gen = (await handleNoteGeneration(db1, {
      action: "generate_offline",
      sourceMode: "topic",
      topicList: ["信号检测论（d' 与似然比 β）"],
      questionCount: 2,
      includeSubjective: true,
      includeObjective: true,
    })) as { ok: boolean; draft: unknown };
    assert.equal(gen.ok, true);
    const saved = (await handleNoteGeneration(db1, {
      action: "save_to_library",
      chapterLabel: "我的自建 SDT 专题",
      draftResult: gen.draft,
    })) as { ok: boolean; savedQuestionIds: string[] };
    assert.equal(saved.ok, true);
    const customSubjId = saved.savedQuestionIds.find((id) => !id.includes("-OBJ-"))!;

    // 2) Create an unexpired sealed retest schedule on psych-312-reliability
    const att = submitPracticeAttempt(db1, {
      question_id: "Q-REL-03",
      answer_text: "漏了个体配对",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db1, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: "pt.retest.pairing", verdict: "missed" }],
    });

    // 3) Export from db1 -> verify sealed_question_id is masked in JSON
    const bundle = exportUserBundle(db1);
    assert.equal(bundle.data.retest_schedules[0].sealed_question_id, null);
    assert.ok(bundle.data.custom_pack && bundle.data.custom_pack.question_items.length >= 2);

    // 4) Restore into fresh db2
    const preview = previewRestoreBundle(db2, bundle);
    assert.equal(preview.valid, true);
    assert.ok((preview.restorableCounts.custom_questions ?? 0) >= 2);
    const applied = applyRestoreBundle(db2, bundle);
    assert.equal(applied.applied, true);

    // Verify custom set survived and is playable + printable
    const snapCustom = getPracticeSnapshot(db2, { questionId: customSubjId });
    assert.equal(snapCustom.selected?.question_id, customSubjId);
    assert.equal(snapCustom.selected?.pack_id, USER_CUSTOM_PACK_ID);
    const customPrint = getPrintBundle(db2, { filter: "custom" });
    assert.ok(customPrint.items.some((it) => it.question_id === customSubjId));

    // Verify unexpired retest schedule was re-bound and unlocks cleanly at +168h
    const restoredSched = db2
      .prepare("SELECT schedule_id, sealed_question_id, status FROM retest_schedules LIMIT 1")
      .get() as { schedule_id: string; sealed_question_id: string | null; status: string };
    assert.ok(restoredSched.sealed_question_id, "Restored pending schedule must re-bind sealed_question_id");
    assert.equal(restoredSched.status, "scheduled");

    updateAppSettings(db2, { clock_offset_hours: 168 });
    const rev168 = getReviewSnapshot(db2);
    assert.equal(rev168.evidenceSchedules[0].unlocked, true);
    assert.equal(rev168.evidenceSchedules[0].sealed_question_id, restoredSched.sealed_question_id);

    // 5) Crafted custom_pack trying to inject rows into formal pack 'psych-312-reliability'
    //    OR attach a custom rubric point onto colliding formal question_id 'Q-REL-03' must be ignored!
    const beforeFormalRubricCount = (
      db2.prepare("SELECT COUNT(*) AS c FROM rubric_points WHERE question_id = 'Q-REL-03'").get() as { c: number }
    ).c;
    const tamperedBundle = structuredClone(bundle);
    tamperedBundle.data.custom_pack!.concepts.push({
      ...(tamperedBundle.data.custom_pack!.concepts[0] ?? {}),
      concept_id: "injected.formal.concept",
      pack_id: "psych-312-reliability",
      title: "Injected Concept",
    });
    tamperedBundle.data.custom_pack!.question_items.push({
      ...(tamperedBundle.data.custom_pack!.question_items[0] ?? {}),
      question_id: "Q-REL-03",
      pack_id: "user-notes-custom",
    });
    tamperedBundle.data.custom_pack!.rubric_points.push({
      ...(tamperedBundle.data.custom_pack!.rubric_points[0] ?? {}),
      id: "rp-injected-formal-qrel03",
      question_id: "Q-REL-03",
      stable_point_id: "pt.injected.formal",
      title: "Injected Rubric",
    });
    const { checksum_sha256: _oldSum, ...restPayload } = tamperedBundle;
    tamperedBundle.checksum_sha256 = createHash("sha256")
      .update(stableStringify(restPayload), "utf8")
      .digest("hex");
    applyRestoreBundle(db2, tamperedBundle);
    const injectedRow = db2
      .prepare("SELECT concept_id FROM concepts WHERE concept_id = 'injected.formal.concept'")
      .get();
    assert.equal(injectedRow, undefined, "Tampered custom_pack must not inject rows into formal pack");
    const afterFormalRubricCount = (
      db2.prepare("SELECT COUNT(*) AS c FROM rubric_points WHERE question_id = 'Q-REL-03'").get() as { c: number }
    ).c;
    assert.equal(
      afterFormalRubricCount,
      beforeFormalRubricCount,
      "Colliding custom question_id must NEVER inject rubric_points onto formal question Q-REL-03",
    );

    // 6) Unexpired sealed_variant inside user-notes-custom must NEVER export in plaintext
    const hasSealedCustom = db1
      .prepare("SELECT question_id FROM question_items WHERE pack_id = ? AND role = 'sealed_variant' LIMIT 1")
      .get(USER_CUSTOM_PACK_ID) as { question_id: string } | undefined;
    if (hasSealedCustom) {
      assert.equal(
        bundle.data.custom_pack!.question_items.some((q) => String(q.question_id) === hasSealedCustom.question_id),
        false,
        "Unexpired custom sealed_variant must NOT be exported in plaintext",
      );
    }
  } finally {
    db1.close();
    db2.close();
  }
});

test("P1-04: save_to_library hard-blocks G01 in reference_answer and in retest_variant.reference_answer", async () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const badDraft = {
      standardized_notes: [
        {
          concept_title: "常模转换",
          summary_3min: "线性 z 分数与百分等级的对照。",
          formulas: [],
          conditions: [],
          boundaries: [],
          common_confusions: [],
          counter_example: "",
          source_quote: "",
        },
      ],
      subjective_exercises: [
        {
          concept_title: "常模转换",
          stem: "说明百分等级与标准分数的转换条件。",
          reference_answer: "有实测常模可查经验百分等级。",
          outline_hints: [],
          rubric_points: [],
          retest_variant: {
            stem: "换情境问常模转换。",
            reference_answer: "只有在正态分布前提下，百分等级与标准分数才能互相转换。",
          },
        },
      ],
      objective_exercises: [],
      coverage: { covered_concepts: ["常模转换"], uncovered_concepts: [], conflicts_or_gaps: [] },
    };

    const res = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "测试拦截",
      draftResult: badDraft,
    })) as { ok: boolean; blockedByGuard?: boolean; guardAudit?: { findings: Array<{ ruleId: string }> } };

    assert.equal(res.ok, false);
    assert.equal(res.blockedByGuard, true);
    assert.ok(res.guardAudit?.findings.some((f) => f.ruleId === "G01"));

    const customCount = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS c FROM question_items WHERE pack_id = ?")
          .get(USER_CUSTOM_PACK_ID) as { c: number }
      ).c,
    );
    assert.equal(customCount, 0);

    // Also block objective question WITHOUT A./B. prefix when correct option (index 0) contains G01
    const badObjNoPrefix = {
      standardized_notes: [
        {
          concept_title: "常模转换",
          summary_3min: "常模参照解释。",
          formulas: [],
          conditions: [],
          boundaries: [],
          common_confusions: [],
          counter_example: "",
          source_quote: "",
        },
      ],
      subjective_exercises: [],
      objective_exercises: [
        {
          concept_title: "常模转换",
          stem: "关于百分等级与标准分数转换，下列说法正确的是？",
          options: [
            "只有在正态分布前提下，百分等级与标准分数才能互相转换。",
            "有实测常模时可直接查经验百分等级。",
          ],
          correct_option: "A",
          reference_answer: "选 A。",
        },
      ],
      coverage: { covered_concepts: ["常模转换"], uncovered_concepts: [], conflicts_or_gaps: [] },
    };
    const resObj = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "无前缀客观题拦截",
      draftResult: badObjNoPrefix,
    })) as { ok: boolean; blockedByGuard?: boolean; guardAudit?: { findings: Array<{ ruleId: string }> } };
    assert.equal(resObj.ok, false);
    assert.equal(resObj.blockedByGuard, true);
    assert.ok(resObj.guardAudit?.findings.some((f) => f.ruleId === "G01"));

    // Also block G02 even when previous field ends with "不要混淆" (no cross-line negation leak)
    const badCrossLine = {
      standardized_notes: [
        {
          concept_title: "结构效度",
          summary_3min: "请仔细审题，不要混淆",
          formulas: [],
          conditions: [],
          boundaries: [],
          common_confusions: [],
          counter_example: "",
          source_quote: "",
        },
      ],
      subjective_exercises: [
        {
          concept_title: "结构效度",
          stem: "简述多质多法矩阵。",
          reference_answer: "区分效度低代表测验达标。",
          outline_hints: [],
          rubric_points: [],
        },
      ],
      objective_exercises: [],
      coverage: { covered_concepts: ["结构效度"], uncovered_concepts: [], conflicts_or_gaps: [] },
    };
    const resCross = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "跨行豁免拦截",
      draftResult: badCrossLine,
    })) as { ok: boolean; blockedByGuard?: boolean; guardAudit?: { findings: Array<{ ruleId: string }> } };
    assert.equal(resCross.ok, false);
    assert.equal(resCross.blockedByGuard, true);
    assert.ok(resCross.guardAudit?.findings.some((f) => f.ruleId === "G02"));
  } finally {
    db.close();
  }
});

test("P1-05 & P2-3 & P2-2: 18-rubric-point question prints cleanly, empty rewrite returns 0, partial batch QR flags missing IDs", async () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);

    // P2-3: Empty ledger rewrite filter MUST return 0 items (not all 8!)
    const emptyRewrite = getPrintBundle(db, { filter: "rewrite" });
    assert.equal(emptyRewrite.count, 0);
    assert.equal(emptyRewrite.items.length, 0);

    // P1-05: 18 rubric points on a subjective question must NOT throw on getPrintBundle
    const longRubrics = Array.from({ length: 18 }, (_, i) => ({
      title: `采分点 ${i + 1}`,
      rule_text: `说明第 ${i + 1} 条心理学要点`,
      weight: 1,
      accept_examples: [],
      reject_examples: [],
      remediation_text: `补习第 ${i + 1} 点`,
    }));
    const saved = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "超长量规测试",
      draftResult: {
        standardized_notes: [
          {
            concept_title: "长量规专题",
            summary_3min: "包含 18 条细目点的综合题。",
            formulas: [],
            conditions: [],
            boundaries: [],
            common_confusions: [],
            counter_example: "",
            source_quote: "",
          },
        ],
        subjective_exercises: [
          {
            concept_title: "长量规专题",
            stem: "请分 18 条简述综合测验编制流程。",
            reference_answer: "依次完成目标界定、编题、试测与常模建立。",
            outline_hints: [],
            rubric_points: longRubrics,
            retest_variant: null,
          },
        ],
        objective_exercises: [],
        coverage: { covered_concepts: ["长量规专题"], uncovered_concepts: [], conflicts_or_gaps: [] },
      },
    })) as { ok: boolean; savedQuestionIds: string[] };
    assert.equal(saved.ok, true);

    const bundle = getPrintBundle(db, { filter: "custom" });
    assert.equal(bundle.count, 1);
    assert.equal(bundle.items[0].rubrics.length, 18);
    assert.ok(bundle.items[0].qrSvg.includes("<svg"), "Compact fallback QR SVG should render cleanly");

    // P2-2: Multi-pack batch QR with 1 missing question reports partial_missing
    const payload = encodeMultiPackBatchQrPayload({
      v: 2,
      groups: [
        { packId: "psych-312-reliability", packVersion: "0.1.0", questionIds: ["Q-REL-01"] },
        { packId: USER_CUSTOM_PACK_ID, packVersion: "1.0.0", questionIds: ["Q-DELETED-999"] },
      ],
    });
    const res = resolveBatchQrLocally(
      payload,
      [
        { pack_id: "psych-312-reliability", pack_version: "0.1.0", enabled: true },
        { pack_id: USER_CUSTOM_PACK_ID, pack_version: "1.0.0", enabled: true },
      ],
      [
        {
          pack_id: "psych-312-reliability",
          pack_version: "0.1.0",
          question_id: "Q-REL-01",
          rubric_version: "rubric-rel-v1",
          role: "initial",
          stem: "stem",
          reference_answer: "ans",
          unlocked: true,
        },
      ],
    );
    assert.equal(res.status, "partial_missing");
    assert.deepEqual(res.missingQuestionIds, ["Q-DELETED-999"]);
    assert.ok(res.message.includes("未在本地找到"));
  } finally {
    db.close();
  }
});

test("P2-1 & P2-4: vocab daily limit is enforced in DB transaction and BYOK endpoint rejects/strips query params", () => {
  // P2-4: reject query params & hash in validateByokEndpoint
  const badEp = validateByokEndpoint("https://api.example.com/v1?api_key=sk-leak123");
  assert.equal(badEp.valid, false);
  assert.ok(badEp.reason?.includes("查询参数"));

  const db = openDatabase(":memory:");
  try {
    // Legacy dirty URL in app_settings gets sanitized on exportUserBundle
    db.prepare(
      "INSERT OR REPLACE INTO app_settings (key, value_json, updated_at) VALUES ('byok_endpoint_url', ?, ?)",
    ).run(JSON.stringify("https://api.example.com/v1?token=secret123#frag"), Date.now());
    const exported = exportUserBundle(db);
    const epSetting = exported.data.app_settings.find((s) => s.key === "byok_endpoint_url");
    assert.equal(epSetting?.value_json, JSON.stringify("https://api.example.com/v1"));

    // P2-1: Vocab daily limit 5 -> 6th submit throws inside transaction
    mountOptionalVocabPack(db, "english-vocab-5544", repoRoot);
    updateAppSettings(db, { vocab_daily_limit: 5 });
    for (let i = 0; i < 5; i++) {
      const card = getVocabSnapshot(db, { repoRoot }).queue[0];
      assert.ok(card);
      submitVocabReview(db, { word_id: card.word_id, rating: "good" });
    }
    const anyWord = (
      db.prepare("SELECT word_id FROM vocab_words LIMIT 1").get() as { word_id: string }
    ).word_id;
    assert.throws(
      () => submitVocabReview(db, { word_id: anyWord, rating: "good" }),
      /已达每日上限/,
    );
  } finally {
    db.close();
  }
});

test("Phase I: custom sealed_variant survives backup/restore sealed-envelope without plaintext leak AND unlocks at +168h", async () => {
  const db1 = openDatabase(":memory:");
  const db2 = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db1, packsRoot);
    scanAndImportContentPacks(db2, packsRoot);

    const secretStem = "【绝密自定义换题复测题干-XYZ987】请用新情境说明信号检测论 d' 与 β 的分离。";
    const secretRef = "【绝密自定义换题参考答案-XYZ987】d' 衡量感受性，β 衡量反应偏向。";
    const customDraft = {
      standardized_notes: [
        {
          concept_title: "信号检测论分离",
          summary_3min: "区分感受性与反应偏向。",
          formulas: [],
          conditions: [],
          boundaries: [],
          common_confusions: [],
          counter_example: "",
          source_quote: "",
        },
      ],
      subjective_exercises: [
        {
          concept_title: "信号检测论分离",
          stem: "首练题：说明 SDT 中感受性与反应偏向的区别。",
          reference_answer: "感受性由分布距离决定，反应偏向由判断标准决定。",
          outline_hints: ["感受性", "反应偏向"],
          rubric_points: [
            {
              title: "区分 d' 与 β",
              rule_text: "明确指出 d' 反映感受性、β 反映反应偏向",
              weight: 1,
              accept_examples: ["d' 为感受性，β 为反应偏向"],
              remediation_text: "复习 SDT 基本参数含义",
            },
          ],
          retest_variant: {
            stem: secretStem,
            reference_answer: secretRef,
          },
        },
      ],
      objective_exercises: [],
      coverage: { covered_concepts: ["信号检测论分离"], uncovered_concepts: [], conflicts_or_gaps: [] },
    };

    const saved = (await handleNoteGeneration(db1, {
      action: "save_to_library",
      chapterLabel: "自建 SDT 复测",
      draftResult: customDraft,
    })) as { ok: boolean; savedQuestionIds: string[] };
    assert.equal(saved.ok, true);
    const initialQid = saved.savedQuestionIds[0];

    const pointId = (
      db1
        .prepare("SELECT stable_point_id FROM rubric_points WHERE question_id = ? LIMIT 1")
        .get(initialQid) as { stable_point_id: string }
    ).stable_point_id;

    // Submit initial & mark missed -> schedules custom sealed_variant retest
    const att = submitPracticeAttempt(db1, {
      question_id: initialQid,
      answer_text: "只写了感受性，漏了反应偏向",
      submission_id: randomUUID(),
    });
    submitPracticeJudgment(db1, {
      attempt_id: att.attempt_id,
      judge_source: "verified_rubric",
      points: [{ stable_point_id: pointId, verdict: "missed" }],
    });

    // Export backup from db1 -> ZERO plaintext secretStem or secretRef in JSON!
    const bundle = exportUserBundle(db1);
    const serialized = JSON.stringify(bundle);
    assert.equal(serialized.includes("XYZ987"), false, "Unexpired custom sealed_variant must NEVER appear in plaintext JSON");
    assert.ok(bundle.data.custom_pack?.sealed_variants_envelope?.ciphertext, "Locked custom sealed_variant must be sealed in AES-256-GCM envelope");

    // Restore into fresh db2 -> schedule re-binds cleanly (NOT missed_dispatch) & stays hidden before +144h
    const applied = applyRestoreBundle(db2, bundle);
    assert.equal(applied.applied, true);

    const restoredSched = db2
      .prepare("SELECT schedule_id, sealed_question_id, status FROM retest_schedules LIMIT 1")
      .get() as { schedule_id: string; sealed_question_id: string | null; status: string };
    assert.ok(restoredSched.sealed_question_id, "Restored custom retest schedule must re-bind to restored custom sealed_variant");
    assert.equal(restoredSched.status, "scheduled", "Restored custom retest schedule must NOT degrade to missed_dispatch");

    // Still hidden before +144h
    const snapLocked = getPracticeSnapshot(db2, { scheduleId: restoredSched.schedule_id });
    assert.equal(snapLocked.activeSchedule?.sealed_question_id ?? null, null);
    assert.equal(
      snapLocked.questions.some((q) => q.question_id === restoredSched.sealed_question_id),
      false,
    );

    // Unlocks cleanly at +168h on db2 and allows full retest submission!
    updateAppSettings(db2, { clock_offset_hours: 168 });
    const rev168 = getReviewSnapshot(db2);
    assert.equal(rev168.evidenceSchedules[0].unlocked, true);
    assert.equal(rev168.evidenceSchedules[0].sealed_question_id, restoredSched.sealed_question_id);

    const snap168 = getPracticeSnapshot(db2, { scheduleId: restoredSched.schedule_id });
    assert.equal(snap168.selected?.question_id, restoredSched.sealed_question_id);
    assert.equal(snap168.selected?.stem, secretStem);
  } finally {
    db1.close();
    db2.close();
  }
});

test("Phase I: sealed objective question is hidden in getPracticeSnapshot before unlock AND unprefixed objective options grade accurately", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);

    // 1) Insert an active objective question with role = 'sealed_variant'
    const firstConcept = db
      .prepare("SELECT concept_id, family_id FROM question_families WHERE pack_id = 'psych-312-reliability' LIMIT 1")
      .get() as { concept_id: string; family_id: string };
    const sealedObjId = "Q-OBJ-SEALED-TEST";
    db.prepare(
      `INSERT INTO question_items (
        question_id, pack_id, family_id, concept_id, question_version,
        question_type, role, stem, options_json, correct_option,
        reference_answer, outline_hints_json, rights_json,
        provenance_type, provenance_version, rubric_version, status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      sealedObjId,
      "psych-312-reliability",
      firstConcept.family_id,
      firstConcept.concept_id,
      "v1",
      "objective",
      "sealed_variant",
      "密封客观题：未解锁前不可见",
      JSON.stringify(["选项一", "选项二"]),
      "B",
      "密封解析不可提前曝光",
      "[]",
      JSON.stringify({ allow_external_processing: false }),
      "original_open_pack",
      "v1",
      "rubric-v1",
      "active",
    );

    // Before unlock: MUST NOT appear in getPracticeSnapshot().objectiveQuestions, and submit must throw
    const snapBefore = getPracticeSnapshot(db);
    assert.equal(
      snapBefore.objectiveQuestions.some((q) => q.question_id === sealedObjId),
      false,
      "Unexpired sealed objective question must NEVER appear in objectiveQuestions",
    );
    assert.throws(
      () => submitObjectiveAnswer(db, { question_id: sealedObjId, picked_option: "B" }),
      /尚未到达开放窗口/,
    );

    // 2) Unprefixed objective options parsing + grading
    const unprefixed = ["仅在正态分布下可换算", "有实测常模时可直接查经验百分等级", "Alpha 系数高于 0.8"];
    const p0 = parseObjectiveOption(unprefixed[0], 0);
    const p1 = parseObjectiveOption(unprefixed[1], 1);
    const p2 = parseObjectiveOption(unprefixed[2], 2);
    assert.deepEqual(p0, { letter: "A", body: "仅在正态分布下可换算" });
    assert.deepEqual(p1, { letter: "B", body: "有实测常模时可直接查经验百分等级" });
    assert.deepEqual(p2, { letter: "C", body: "Alpha 系数高于 0.8" });

    // Prefixed options still work identically
    assert.deepEqual(parseObjectiveOption("B、正确解析项", 1), { letter: "B", body: "正确解析项" });

    // Insert an unlocked initial unprefixed objective question and submit parsed letter p1.letter ("B")
    const openObjId = "Q-OBJ-UNPREFIXED-TEST";
    db.prepare(
      `INSERT INTO question_items (
        question_id, pack_id, family_id, concept_id, question_version,
        question_type, role, stem, options_json, correct_option,
        reference_answer, outline_hints_json, rights_json,
        provenance_type, provenance_version, rubric_version, status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      openObjId,
      "psych-312-reliability",
      firstConcept.family_id,
      firstConcept.concept_id,
      "v1",
      "objective",
      "initial",
      "无字母前缀客观题测试",
      JSON.stringify(unprefixed),
      "B",
      "选 B",
      "[]",
      JSON.stringify({ allow_external_processing: false }),
      "original_open_pack",
      "v1",
      "rubric-v1",
      "active",
    );
    const graded = submitObjectiveAnswer(db, { question_id: openObjId, picked_option: p1.letter });
    assert.ok(graded);
    assert.equal(graded.correct, true, "Selecting second unprefixed option must submit 'B' and grade correct=true");
  } finally {
    db.close();
  }
});
