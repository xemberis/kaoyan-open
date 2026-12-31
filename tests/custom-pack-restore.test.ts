import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_USER_ALIAS,
  USER_CUSTOM_PACK_ID,
  exportUserBackupJson,
  handleNoteGeneration,
  handleRestoreAction,
  listPacksFormatted,
  saveDraftForQuestion,
  submitPracticeAttempt,
} from "@kaoyan-open/app-core";
import {
  computePackChecksum,
  computePackCounts,
  getAttemptDraft,
  importContentPackFromBundle,
  openDatabase,
  upsertUserNoteRecord,
  type ContentPackBundle,
  type ExportBundle,
} from "@kaoyan-open/kernel-schema";

type Db = ReturnType<typeof openDatabase>;
const title = "合成分类记录";

async function saveCustomSet(db: Db, repoRoot: string, label: string) {
  const result = await handleNoteGeneration(db, {
    action: "save_to_library",
    chapterLabel: "合成自建专题",
    draftResult: {
      standardized_notes: [{
        concept_title: title, summary_3min: `合成条目 ${label}`,
        formulas: [], conditions: [], boundaries: [], common_confusions: [],
        counter_example: "", source_quote: `虚构摘录 ${label}`,
      }],
      subjective_exercises: [{
        concept_title: title, stem: `简述虚构卡片 ${label} 的分组方式。`,
        reference_answer: `写出标签 ${label} 并按颜色分组。`, outline_hints: [],
        rubric_points: [{
          title: "记录标签", rule_text: "说明合成标签", weight: 1,
          accept_examples: [], reject_examples: [], remediation_text: "回读题面。",
        }],
      }],
      objective_exercises: [{
        concept_title: title, stem: `哪个是虚构卡片 ${label} 的标签？`,
        options: ["A. 纸卡", "B. 布片", "C. 线团", "D. 木块"],
        correct_option: "A", reference_answer: "A. 纸卡",
      }],
      coverage: { covered_concepts: [title], uncovered_concepts: [], conflicts_or_gaps: [] },
      degraded_plain_text: false,
      source_label: "合成资料",
    },
  }, { repoRoot });
  assert.ok(result.ok && result.savedConceptIds && result.savedNoteIds && result.savedQuestionIds);
  return {
    conceptId: result.savedConceptIds[0],
    noteId: result.savedNoteIds[0],
    questionId: result.savedQuestionIds[0],
    microId: result.savedQuestionIds[1],
  };
}

function createOrdinaryPack(db: Db, packId: string) {
  const payload = { examScopes: [], concepts: [], questions: [], rubrics: [] };
  const bundle: ContentPackBundle = {
    ...payload,
    manifest: {
      pack_id: packId, pack_version: "1.0.0", schema_version: "1.0.0", subject_group: "psychology",
      title: "合成普通题包", optional_flag: false, source_note: "仅用于合成测试", license: "CC0",
      counts: computePackCounts(payload),
      rights: { allow_display: true, allow_in_app_forward: true, allow_external_processing: false, allow_training: false },
      checksum_sha256: "",
    },
  };
  bundle.manifest.checksum_sha256 = computePackChecksum(bundle);
  importContentPackFromBundle(db, bundle);
}

const preview = (db: Db, bundle: ExportBundle) => handleRestoreAction(db, { action: "preview", bundle });
const apply = (db: Db, bundle: ExportBundle) => handleRestoreAction(db, { action: "apply", bundle });

test("custom note packs merge across devices and repeated restore reports no new questions", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-b19-empty-"));
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  try {
    createOrdinaryPack(source, "fixture-normal-source");
    createOrdinaryPack(target, "fixture-normal-target");
    const shared = await saveCustomSet(source, root, "shared");
    assert.equal(apply(target, exportUserBackupJson(source)).ok, true);

    const newerNote = upsertUserNoteRecord(target, {
      note_id: shared.noteId, user_alias: DEFAULT_USER_ALIAS,
      exam_scope_id: "scope-312-2028-generic", concept_id: shared.conceptId,
      title: "目标机编辑", content: "目标机保留的自写内容", now: Date.now() + 60_000,
    });
    assert.equal(newerNote.note_version, 2);
    saveDraftForQuestion(target, {
      question_id: shared.questionId, input_mode: "outline", answer_text: "目标机本地草稿",
      hint_used: false, seen_before: false,
    });

    const targetOnly = await saveCustomSet(target, root, "target");
    const sourceOnly = await saveCustomSet(source, root, "source");
    saveDraftForQuestion(source, {
      question_id: sourceOnly.microId, input_mode: "outline", answer_text: "仅源机草稿",
      hint_used: false, seen_before: false,
    });
    const submitted = submitPracticeAttempt(source, {
      question_id: sourceOnly.questionId, answer_text: "源机提交的合成答案",
      submission_id: "8523a387-16c0-4bfa-86ef-33d112af2f1e",
    });
    assert.equal(submitted.ok, true);
    const bundle = JSON.parse(JSON.stringify(exportUserBackupJson(source))) as ExportBundle;

    const firstPreview = preview(target, bundle);
    const firstApply = apply(target, bundle);
    const secondPreview = preview(target, bundle);
    const secondApply = apply(target, bundle);
    assert.equal(firstPreview.ok && firstApply.ok && secondPreview.ok && secondApply.ok, true);
    const history = target.prepare("SELECT question_id, concept_id, pack_id, answer_text FROM practice_attempts").all();
    const questionCount = target.prepare("SELECT COUNT(*) FROM question_items WHERE pack_id = ?")
      .pluck().get(USER_CUSTOM_PACK_ID);
    const displayCounts = listPacksFormatted(target).find(({ pack_id }) => pack_id === USER_CUSTOM_PACK_ID)?.counts;
    const customQuestions = [firstPreview, firstApply, secondPreview, secondApply]
      .map((response) => response.restorableCounts.custom_questions);
    context.diagnostic(JSON.stringify({ customQuestions, questionCount, displayCounts }));

    assert.equal(firstPreview.newerLocalProtectedCount, 1);
    const readNote = target.prepare("SELECT concept_id, content, note_version FROM user_notes WHERE note_id = ?");
    assert.deepEqual(readNote.get(shared.noteId), {
      concept_id: shared.conceptId, content: "目标机保留的自写内容", note_version: 2,
    });
    for (const item of [sourceOnly, targetOnly]) {
      assert.equal((readNote.get(item.noteId) as { concept_id: string }).concept_id, item.conceptId);
      const questionConcept = target.prepare("SELECT concept_id FROM question_items WHERE question_id = ?").pluck();
      assert.equal(questionConcept.get(item.questionId), item.conceptId);
      assert.equal(questionConcept.get(item.microId), item.conceptId);
    }
    assert.deepEqual(history, [{
      question_id: sourceOnly.questionId, concept_id: sourceOnly.conceptId,
      pack_id: USER_CUSTOM_PACK_ID, answer_text: "源机提交的合成答案",
    }]);
    assert.equal(getAttemptDraft(target, DEFAULT_USER_ALIAS, shared.questionId)?.answer_text, "目标机本地草稿");
    assert.equal(getAttemptDraft(target, DEFAULT_USER_ALIAS, sourceOnly.microId), null);
    assert.deepEqual(listPacksFormatted(target).map(({ pack_id }) => pack_id).sort(), [
      "fixture-normal-target", USER_CUSTOM_PACK_ID,
    ]);
    assert.equal(questionCount, 6);
    assert.deepEqual(customQuestions, [2, 2, 0, 0]);
    assert.deepEqual(displayCounts, {
      exam_scopes: 0, concepts: 3, question_families: 3, initial_questions: 3,
      sealed_variants: 0, micro_checks: 3, total_questions: 6, rubric_points: 3,
    });
  } finally {
    source.close();
    target.close();
    fs.rmdirSync(root);
  }
});
