import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase, scanAndImportContentPacks } from "@kaoyan-open/kernel-schema";
import {
  SYLLABUS_TOPIC_PRESETS,
  auditAiAnalysisOutput,
  extractConceptsFromNoteText,
  parseNoteGenerationOutput,
} from "@kaoyan-open/byok-client";
import {
  getPracticeSnapshot,
  handleNoteGeneration,
  submitPracticeAttempt,
  submitPracticeJudgment,
  USER_CUSTOM_PACK_ID,
} from "@kaoyan-open/app-core";

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-note-gen-"));
  const dbPath = path.join(dir, "test.sqlite");
  const db = openDatabase(dbPath);
  scanAndImportContentPacks(db, path.resolve(process.cwd(), "content-packs"));
  return { db, dir };
}

test("Note pipeline extracts concepts offline, parses AI JSON & Markdown fallback, and saves playable exercises", async () => {
  const { db, dir } = createTestDb();
  try {
    const sampleNote = `
# 效度与信度的关系
信度是效度的必要非充分条件。高信度不保证高效度（存在系统误差时信度高但效度低），但高效度必然要求高信度。

# 内容效度
内容效度指测验题目对所要测量内容范围的代表性程度。主要通过双向细目表和专家评定法检验，不适用于智力测验等构想测验。
`;

    // 1. Offline concept extraction
    const extracted = extractConceptsFromNoteText(sampleNote, "效度笔记.md");
    assert.equal(extracted.length, 2);
    assert.equal(extracted[0].title, "效度与信度的关系");
    assert.equal(extracted[1].title, "内容效度");

    // 2. Offline local structuring
    const offlineRes = (await handleNoteGeneration(db, {
      action: "generate_offline",
      rawText: sampleNote,
      fileName: "效度笔记.md",
      selectedConcepts: ["效度与信度的关系", "内容效度"],
      questionCount: 4,
      includeSubjective: true,
      includeObjective: true,
    })) as { ok: boolean; draft: { standardized_notes: unknown[]; subjective_exercises: unknown[]; coverage: { covered_concepts: string[] } } };
    assert.equal(offlineRes.ok, true);
    assert.equal(offlineRes.draft.standardized_notes.length, 2);
    assert.equal(offlineRes.draft.subjective_exercises.length, 2);
    assert.equal(offlineRes.draft.coverage.covered_concepts.length, 2);

    // 3. Parse pasted AI JSON output (both subjective + objective + retest variant)
    const aiJson = JSON.stringify({
      standardized_notes: [
        {
          concept_title: "效度与信度的关系",
          summary_3min: "信度是效度的必要非充分条件，受随机误差与系统误差共同制约。",
          formulas: ["r_xy <= sqrt(r_xx)"],
          conditions: ["效度系数上界不超过信度系数的平方根"],
          boundaries: ["系统误差不降信度但破坏效度"],
          common_confusions: ["把高信度等同于高效度"],
          counter_example: "一直多记 5 秒的秒表信度极高但效度极低。",
          source_quote: "信度是效度的必要非充分条件",
        },
      ],
      subjective_exercises: [
        {
          concept_title: "效度与信度的关系",
          stem: "请结合随机误差与系统误差说明为什么信度是效度的必要非充分条件。",
          reference_answer: "随机误差同时降低信度与效度；系统误差不降低信度但损害效度，故高信度未必高效度。",
          outline_hints: ["必要非充分", "系统误差", "效度上界"],
          rubric_points: [
            {
              title: "必要非充分关系",
              rule_text: "明确指出高信度不保证高效度，高效度必须高信度",
              weight: 3,
              accept_examples: ["必要条件而非充分条件"],
              reject_examples: ["信度高效度一定高"],
              remediation_text: "记住多记 5 秒的秒表反例。",
            },
            {
              title: "误差机制区分",
              rule_text: "区分随机误差与系统误差对信效度的不同影响",
              weight: 3,
              accept_examples: ["系统误差只伤效度"],
              reject_examples: ["系统误差降低信度"],
              remediation_text: "系统误差混入真分数，不影响一致性。",
            },
          ],
          retest_variant: {
            stem: "某体重秤每次稳定多称 2 公斤，请判断其信度与效度并说明理由。",
            reference_answer: "信度高但效度低，因为恒定偏差属于系统误差。",
          },
        },
      ],
      objective_exercises: [
        {
          concept_title: "效度与信度的关系",
          stem: "以下关于信度与效度关系的说法正确的是？",
          options: [
            "A. 高信度必然带来高效度",
            "B. 信度是效度的必要非充分条件",
            "C. 效度高时信度可以很低",
            "D. 系统误差同时降低信度与效度",
          ],
          correct_option: "B",
          reference_answer: "选 B。高信度是高效度的必要条件，但系统误差可使高信度测验效度很低。",
        },
      ],
      coverage: {
        covered_concepts: ["效度与信度的关系"],
        uncovered_concepts: ["内容效度"],
        conflicts_or_gaps: [],
      },
    });

    const parsed = parseNoteGenerationOutput("```json\n" + aiJson + "\n```", extracted);
    assert.equal(parsed.degraded_plain_text, false);
    assert.equal(parsed.subjective_exercises.length, 1);
    assert.equal(parsed.objective_exercises.length, 1);
    assert.deepEqual(parsed.coverage.uncovered_concepts, ["内容效度"]);

    // Also verify Markdown degradation never crashes
    const degraded = parseNoteGenerationOutput("这是一段没有 JSON 的纯文本回答，说明效度与信度。", extracted);
    assert.equal(degraded.degraded_plain_text, true);
    assert.equal(degraded.subjective_exercises.length, 1);

    // 4. Save to library -> verify playable in getPracticeSnapshot & judgePracticeAttempt
    const saved = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "我的效度笔记",
      draftResult: parsed,
    })) as { ok: boolean; savedConceptIds: string[]; savedQuestionIds: string[]; savedNoteIds: string[] };
    assert.equal(saved.ok, true);
    assert.equal(saved.savedNoteIds.length, 1);
    assert.equal(saved.savedQuestionIds.length, 2); // 1 subjective + 1 objective

    const subjQid = saved.savedQuestionIds.find((id) => !id.includes("-OBJ-"))!;
    const snap = getPracticeSnapshot(db, { questionId: subjQid });
    assert.equal(snap.selected?.question_id, subjQid);
    assert.equal(snap.selected?.pack_id, USER_CUSTOM_PACK_ID);
    assert.equal(snap.rubrics.length, 2);
    assert.ok(snap.objectiveQuestions.some((oq) => oq.pack_id === USER_CUSTOM_PACK_ID));

    // Official psych-312-reliability pack remains untouched (still 8 initial + 11 sealed + 8 micro = 27)
    const officialCount = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS c FROM question_items WHERE pack_id = 'psych-312-reliability'")
          .get() as { c: number }
      ).c,
    );
    assert.equal(officialCount, 27);

    // Practice attempt + judge works seamlessly on the generated question
    const attemptRes = submitPracticeAttempt(db, {
      question_id: subjQid,
      answer_text: "信度是效度的必要非充分条件，系统误差不降信度但伤效度。",
      submission_id: "11111111-1111-4111-8111-111111111111",
    });
    assert.ok(attemptRes.attempt_id);
    const judgeRes = submitPracticeJudgment(db, {
      attempt_id: attemptRes.attempt_id,
      judge_source: "verified_rubric",
      points: snap.rubrics.map((r) => ({
        stable_point_id: r.stable_point_id,
        verdict: "hit",
      })),
    });
    assert.ok(judgeRes);
    assert.equal(judgeRes.summary.counts.hit, 2);

    // 5. Delete generated set cleans up cleanly
    const delRes = (await handleNoteGeneration(db, {
      action: "delete_set",
      conceptId: saved.savedConceptIds[0],
    })) as { ok: boolean; savedSets: unknown[] };
    assert.equal(delRes.ok, true);
    assert.equal(delRes.savedSets.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("No-note topic generation works offline and with AI paste-back across all 16 syllabus presets with zero hallucinations", async () => {
  // 1. All 16 syllabus presets span 4 disciplines and pass 14-rule anti-hallucination audit cleanly
  assert.equal(SYLLABUS_TOPIC_PRESETS.length, 16);
  const disciplines = new Set(SYLLABUS_TOPIC_PRESETS.map((p) => p.discipline));
  assert.equal(disciplines.size, 4);
  for (const preset of SYLLABUS_TOPIC_PRESETS) {
    const joined = [
      preset.title,
      preset.summary_seed,
      ...preset.conditions,
      ...preset.boundaries,
      ...preset.common_confusions,
      preset.counter_example,
      ...preset.rubric_seeds.flatMap((r) => [r.title, r.rule_text, r.remediation_text]),
      preset.objective_seed.stem,
      preset.objective_seed.reference_answer,
    ].join("\n");
    const audit = auditAiAnalysisOutput(joined);
    assert.equal(
      audit.passed,
      true,
      `Preset ${preset.id} (${preset.title}) triggered guard: ${JSON.stringify(audit.findings)}`,
    );
  }

  const { db, dir } = createTestDb();
  try {
    // 2. Extract prompt without ANY rawText
    const ext = (await handleNoteGeneration(db, {
      action: "extract",
      sourceMode: "topic",
      topicList: ["信号检测论（d' 与 β）", "记忆的三级加工模型"],
      topicFocus: "boundary_compare",
      difficulty: "exam_standard",
      questionCount: 4,
      includeSubjective: true,
      includeObjective: true,
    })) as { ok: boolean; promptText: string };
    assert.equal(ext.ok, true);
    assert.ok(ext.promptText.includes("免笔记按主题/考点原创出题"));
    assert.ok(ext.promptText.includes("信号检测论"));

    // 3. Offline topic generation without ANY rawText
    const gen = (await handleNoteGeneration(db, {
      action: "generate_offline",
      sourceMode: "topic",
      topicList: ["信号检测论（d' 与 β）", "记忆的三级加工模型"],
      topicFocus: "boundary_compare",
      difficulty: "exam_standard",
      questionCount: 4,
      includeSubjective: true,
      includeObjective: true,
    })) as {
      ok: boolean;
      mode: string;
      guardAudit: { passed: boolean; findings: unknown[] };
      draft: {
        standardized_notes: unknown[];
        subjective_exercises: Array<{ retest_variant: unknown; rubric_points: unknown[] }>;
        objective_exercises: unknown[];
      };
    };
    assert.equal(gen.ok, true);
    assert.equal(gen.mode, "offline_topic");
    assert.equal(gen.guardAudit.passed, true);
    assert.equal(gen.draft.standardized_notes.length, 2);
    assert.equal(gen.draft.subjective_exercises.length, 2);
    assert.ok(gen.draft.subjective_exercises[0].rubric_points.length >= 2);
    assert.ok(gen.draft.subjective_exercises[0].retest_variant);
    assert.equal(gen.draft.objective_exercises.length, 1);

    // 4. Save to library -> playable immediately in /practice
    const saved = (await handleNoteGeneration(db, {
      action: "save_to_library",
      chapterLabel: "免笔记专题测试",
      draftResult: gen.draft,
    })) as { ok: boolean; savedQuestionIds: string[] };
    assert.equal(saved.ok, true);
    assert.ok(saved.savedQuestionIds.length >= 3);

    const subjQid = saved.savedQuestionIds.find((id) => !id.includes("-OBJ-"))!;
    const snap = getPracticeSnapshot(db, { questionId: subjQid });
    assert.equal(snap.selected?.question_id, subjQid);
    assert.equal(snap.selected?.pack_id, USER_CUSTOM_PACK_ID);

    // 5. Web AI paste-back import also works with rawText="" in topic mode
    const imported = (await handleNoteGeneration(db, {
      action: "import_ai_result",
      sourceMode: "topic",
      topicList: ["记忆的三级加工模型"],
      aiRawOutput: "感觉记忆保持时间极短，短时记忆容量约 7±2 组块，经复述编码进入长时记忆。",
    })) as { ok: boolean; mode: string; guardAudit: { passed: boolean } };
    assert.equal(imported.ok, true);
    assert.equal(imported.mode, "imported_ai_topic");
    assert.equal(imported.guardAudit.passed, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
