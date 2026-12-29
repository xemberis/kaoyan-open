import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import {
  PSYCH_HALLUCINATION_GUARDS,
  auditAiAnalysisOutput,
  auditNoteGenerationDraft,
  buildGuardedAnalysisPrompt,
  evaluateAiAnalysisReadiness,
} from "@kaoyan-open/byok-client";
import { openDatabase, scanAndImportContentPacks } from "@kaoyan-open/kernel-schema";
import {
  auditReviewAiText,
  getReviewSnapshot,
  handleNoteGeneration,
  submitPracticeAttempt,
} from "@kaoyan-open/app-core";

process.env.KAOYAN_OPEN_TEST_MODE = "1";
const packsRoot = path.resolve(process.cwd(), "content-packs");

test("all 12 psychology anti-hallucination rules (G01-G12) detect misconceptions with zero false positives", () => {
  assert.equal(PSYCH_HALLUCINATION_GUARDS.length, 12);

  const cases: Array<{ ruleId: string; bad: string; good: string }> = [
    {
      ruleId: "G01",
      bad: "只有在正态分布前提下，百分等级与标准分数才能互相转换。",
      good: "有实际常模数据时，线性 z 分数可直接查经验百分等级；仅查标准正态表推算时才需要正态假设。",
    },
    {
      ruleId: "G02",
      bad: "结构效度取证口诀：会聚效度高、区分效度低。",
      good: "同特质测量间相关高（会聚效度好），异特质测量间相关低支持区分效度高，绝非区分效度低。",
    },
    {
      ruleId: "G03",
      bad: "默认反应倾向（一味赞同）会严重破坏测验的信度。",
      good: "默认反应倾向引入系统偏差，主要破坏测验效度，全选赞同甚至可能虚假抬高内部一致性。",
    },
    {
      ruleId: "G04",
      bad: "单特征视觉搜索的干扰项必须不含目标的全部特征。",
      good: "单特征搜索只要求目标在某一单一属性上具有唯一性，干扰项仍可共享非目标属性。",
    },
    {
      ruleId: "G05",
      bad: "把每组被试随机均分到先 A 后 B、先 B 后 A，叫做 ABBA 法。",
      good: "单个被试内依次完成 A-B-B-A 属于 ABBA 法；不同被试随机分配顺序属于组间序列平衡，不属于 ABBA 法。",
    },
    {
      ruleId: "G06",
      bad: "信号检测论中似然比 β = 击中率 / 虚报率，用来衡量速度—准确率权衡。",
      good: "似然比 β 是概率密度纵坐标之比 O_SN / O_N，不是击中率除以虚报率；SDT 分离 d' 与 β，并非速度—准确率权衡。",
    },
    {
      ruleId: "G07",
      bad: "自由度就是可自由变动的样本量，计算样本均值时自由度为 n-1。",
      good: "自由度是可自由变动的数值个数，并非样本量；计算样本均值本身有 n 个自由数据，估算样本方差时自由度为 n-1。",
    },
    {
      ruleId: "G08",
      bad: "Y = X² 关于纵轴对称，因此两变量积差相关必为零。",
      good: "Y = X² 只有在 X 的取值分布关于 0 对称时积差相关才为零，若 X∈{0,1} 则 r=1。",
    },
    {
      ruleId: "G09",
      bad: "方差分析中组间均方 MS_b = 系统误差 + 随机误差，三次两两比较精确族错误率为 1-(1-α)^3。",
      good: "组间均方包含处理造成的系统变异加随机误差；共享组别的两两比较不独立，只能说至少一次误报风险上升。",
    },
    {
      ruleId: "G10",
      bad: "增大样本量必然同时降低一类错误 α 与二类错误 β。",
      good: "在常规固定显著性水平 α 下，增大样本量主要降低 β 并提高检验力 1-β；仅在固定原始判定界限时二者同降。",
    },
    {
      ruleId: "G11",
      bad: "斯皮尔曼二因素理论中，计算推理归 G 因素，音乐表现归 S 因素。",
      good: "斯皮尔曼认为每一项智力活动都同时包含一般因素 G 与特殊因素 S，不可机械二分。",
    },
    {
      ruleId: "G12",
      bad: "问题表面相似则心理定势起促进作用；坎农—巴德批评詹姆斯—兰格过于重视中枢神经。",
      good: "心理定势正负作用取决于深层结构是否适用；詹姆斯—兰格是外周情绪理论，坎农—巴德批评其忽视中枢神经。",
    },
  ];

  for (const c of cases) {
    const badRes = auditAiAnalysisOutput(c.bad);
    assert.equal(badRes.passed, false, `Expected ${c.ruleId} to fail on: ${c.bad}`);
    assert.ok(
      badRes.findings.some((f) => f.ruleId === c.ruleId),
      `Expected finding ${c.ruleId}, got ${JSON.stringify(badRes.findings.map((f) => f.ruleId))}`,
    );

    const goodRes = auditAiAnalysisOutput(c.good);
    assert.equal(
      goodRes.passed,
      true,
      `Expected ZERO false positive for ${c.ruleId} on textbook-accurate text, got: ${JSON.stringify(goodRes.findings)}`,
    );
  }
});

test("CI01 pseudo-95%-CI and ANX01 anti-anxiety guards block violations while allowing guard declarations", () => {
  const ciBad = auditReviewAiText("根据你这 2 次练习，预测正式考试 95% 置信区间为 242-258 分。");
  assert.equal(ciBad.passed, false);
  assert.ok(ciBad.findings.some((f) => f.ruleId === "CI01"));

  const anxBad = auditReviewAiText("按这份计划背完稳过，押题命中率超高，没有任何知识盲区。");
  assert.equal(anxBad.passed, false);
  assert.ok(anxBad.findings.some((f) => f.ruleId === "ANX01"));

  const safeDeclaration = auditReviewAiText(
    "小样本禁止输出正式考试 95% 置信区间，严禁使用保过、稳过或押题命中率等焦虑表述。",
  );
  assert.equal(safeDeclaration.passed, true);
});

test("evaluateAiAnalysisReadiness enforces T0/T1/T2 tiers, disabledModules, and read-only ReviewService integration", () => {
  const t0 = evaluateAiAnalysisReadiness({
    validSubjectiveAttempts: 3,
    distinctConceptCount: 1,
    unobservedConceptCount: 7,
    hasTimingLogs: false,
    hasSchoolBaseline: false,
  });
  assert.equal(t0.readOnlyMode, true);
  assert.equal(t0.ledgerWriteAllowed, false);
  assert.equal(t0.officialExamCiBlocked, true);
  assert.equal(t0.degradationTier, "T0");
  assert.equal(t0.evidenceThresholdMet, false);
  assert.equal(t0.disabledModules.length, 2);

  const t1 = evaluateAiAnalysisReadiness({
    validSubjectiveAttempts: 12,
    distinctConceptCount: 3,
    unobservedConceptCount: 5,
    hasTimingLogs: false,
    hasSchoolBaseline: false,
  });
  assert.equal(t1.degradationTier, "T1");
  assert.equal(t1.evidenceThresholdMet, true);
  assert.ok(t1.disabledModules.some((m) => m.module === "pacing_and_style"));

  const t2 = evaluateAiAnalysisReadiness({
    validSubjectiveAttempts: 14,
    distinctConceptCount: 4,
    unobservedConceptCount: 4,
    hasTimingLogs: true,
    hasSchoolBaseline: true,
  });
  assert.equal(t2.degradationTier, "T2");
  assert.equal(t2.disabledModules.length, 0);

  const prompt = buildGuardedAnalysisPrompt("请分析错因", "原答片段", t0);
  assert.ok(prompt.includes("只读建议模式"));
  assert.ok(prompt.includes("7 个考点尚无作答记录"));

  // ReviewService returns aiReadiness strictly read-only
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const snap = getReviewSnapshot(db);
    assert.ok(snap.aiReadiness);
    assert.equal(snap.aiReadiness.readOnlyMode, true);
    assert.equal(snap.aiReadiness.ledgerWriteAllowed, false);
    assert.equal(snap.aiReadiness.degradationTier, "T0");
    assert.equal(snap.aiReadiness.unobservedConceptCount, 8);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM mastery_ledger").get() as { c: number }).c,
      0,
    );
  } finally {
    db.close();
  }
});

test("Note Studio pre-save guard catches G02/G05 in imported AI drafts and passes after correction", async () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const badJson = JSON.stringify({
      standardized_notes: [
        {
          concept_title: "构想效度与平衡设计",
          summary_3min:
            "结构效度口诀：会聚效度高、区分效度低。把两组被试随机均分到先 A 后 B、先 B 后 A 叫做 ABBA 法。",
          formulas: [],
          conditions: [],
          boundaries: [],
          common_confusions: [],
          counter_example: "",
          source_quote: "",
        },
      ],
      subjective_exercises: [],
      objective_exercises: [],
      coverage: { covered_concepts: ["构想效度与平衡设计"], uncovered_concepts: [], conflicts_or_gaps: [] },
    });

    const res = await handleNoteGeneration(db, {
      action: "import_ai_result",
      rawText: "# 构想效度\n测试笔记",
      aiRawOutput: badJson,
    });
    assert.equal(res.ok, true);
    assert.ok("guardAudit" in res && res.guardAudit);
    assert.equal(res.guardAudit.passed, false);
    const ids = res.guardAudit.findings.map((f) => f.ruleId);
    assert.ok(ids.includes("G02"));
    assert.ok(ids.includes("G05"));

    const cleanAudit = auditNoteGenerationDraft({
      standardized_notes: [
        {
          concept_title: "构想效度与平衡设计",
          summary_3min:
            "同特质相关高支持会聚效度，异特质相关低支持区分效度高；单个被试内依次完成 A-B-B-A 属于 ABBA 法。",
        },
      ],
    });
    assert.equal(cleanAudit.passed, true);
  } finally {
    db.close();
  }
});

test("completing a mock_exam subjective attempt unlocks T1 AI readiness without mutating mastery_ledger", () => {
  const db = openDatabase(":memory:");
  try {
    scanAndImportContentPacks(db, packsRoot);
    const before = getReviewSnapshot(db);
    assert.equal(before.aiReadiness.degradationTier, "T0");
    assert.equal(before.aiReadiness.evidenceThresholdMet, false);

    submitPracticeAttempt(db, {
      question_id: "Q-REL-03",
      attempt_role: "mock_exam",
      answer_text: "模考闭卷作答：同一份量表对同一批被试间隔施测并按学号配对计算相关。",
      submission_id: randomUUID(),
    });

    const after = getReviewSnapshot(db);
    assert.equal(after.aiReadiness.evidenceThresholdMet, true);
    assert.equal(after.aiReadiness.degradationTier, "T1");
    assert.equal(after.aiReadiness.readOnlyMode, true);
    assert.equal(after.aiReadiness.ledgerWriteAllowed, false);
  } finally {
    db.close();
  }
});
