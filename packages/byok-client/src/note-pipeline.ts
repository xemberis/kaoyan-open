export interface ExtractedConceptDraft {
  id: string;
  title: string;
  excerpt: string;
  charCount: number;
  hasFormula: boolean;
  formulas: string[];
  suggestedSelected: boolean;
}

export interface GeneratedStandardizedNote {
  concept_title: string;
  summary_3min: string;
  formulas: string[];
  conditions: string[];
  boundaries: string[];
  common_confusions: string[];
  counter_example: string;
  source_quote: string;
}

export interface GeneratedRubricPoint {
  title: string;
  rule_text: string;
  weight: number | null;
  accept_examples: string[];
  reject_examples: string[];
  remediation_text: string;
}

export interface GeneratedSubjectiveExercise {
  concept_title: string;
  stem: string;
  reference_answer: string;
  outline_hints: string[];
  rubric_points: GeneratedRubricPoint[];
  retest_variant?: {
    stem: string;
    reference_answer: string;
  } | null;
}

export interface GeneratedObjectiveExercise {
  concept_title: string;
  stem: string;
  options: string[];
  correct_option: string;
  reference_answer: string;
}

export interface NoteGenerationDraftResult {
  standardized_notes: GeneratedStandardizedNote[];
  subjective_exercises: GeneratedSubjectiveExercise[];
  objective_exercises: GeneratedObjectiveExercise[];
  coverage: {
    covered_concepts: string[];
    uncovered_concepts: string[];
    conflicts_or_gaps: string[];
  };
  degraded_plain_text: boolean;
  source_label: string;
}

const FORMULA_RE = /(?:\$[^$\n]{2,80}\$|[A-Za-z][A-Za-z0-9_]*\s*=\s*[^\s，。；！？]{1,40})/g;

function cleanHeading(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^(?:第[一二三四五六七八九十\d]+[章节节条]|[一二三四五六七八九十\d]+[.、．)]\s*|【|】)/g, "")
    .replace(/\*\*/g, "")
    .replace(/[：:]\s*$/, "")
    .trim();
}

/**
 * Pure offline parser: extracts candidate concepts from user-uploaded .md/.txt or pasted notes.
 */
export function extractConceptsFromNoteText(
  rawText: string,
  fileName?: string,
): ExtractedConceptDraft[] {
  const text = (rawText || "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const lines = text.split("\n");
  const blocks: Array<{ title: string; bodyLines: string[] }> = [];
  let current: { title: string; bodyLines: string[] } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const isMdHeading = /^#{1,4}\s+.+/.test(line);
    const isNumberedHeading =
      /^(?:[一二三四五六七八九十]+[、.．]|\d+[.、．)]\s*[^0-9]|【[^】]{2,24}】)/.test(line) &&
      line.length <= 42;
    const isBoldLead = /^\*\*[^*]{2,28}\*\*[：:]?/.test(line);

    if (isMdHeading || isNumberedHeading || isBoldLead) {
      let title = "";
      let remainder = "";
      if (isBoldLead) {
        const m = line.match(/^\*\*([^*]{2,28})\*\*[：:]?\s*(.*)$/);
        title = (m?.[1] ?? cleanHeading(line)).trim();
        remainder = (m?.[2] ?? "").trim();
      } else {
        const parts = line.split(/[：:]/);
        title = cleanHeading(parts[0] ?? line);
        remainder = parts.slice(1).join("：").trim();
      }
      if (title.length >= 2) {
        if (current) blocks.push(current);
        current = { title: title.slice(0, 36), bodyLines: remainder ? [remainder] : [] };
        continue;
      }
    }

    if (!current) {
      const fallbackTitle = fileName
        ? fileName.replace(/\.(md|txt|markdown)$/i, "").slice(0, 28) || "核心笔记要点"
        : cleanHeading(line).slice(0, 20) || "核心笔记要点";
      current = { title: fallbackTitle, bodyLines: [line] };
    } else {
      current.bodyLines.push(line);
    }
  }
  if (current) blocks.push(current);

  // Deduplicate by title and cap at 12 concepts per single-turn pass
  const seen = new Set<string>();
  const out: ExtractedConceptDraft[] = [];
  for (const b of blocks) {
    const key = b.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const body = b.bodyLines.join("\n").trim() || b.title;
    const formulas = Array.from(new Set(body.match(FORMULA_RE) ?? [])).slice(0, 4);
    out.push({
      id: `draft-c-${out.length + 1}`,
      title: b.title,
      excerpt: body.slice(0, 360),
      charCount: body.length,
      hasFormula: formulas.length > 0,
      formulas,
      suggestedSelected: out.length < 6,
    });
    if (out.length >= 12) break;
  }

  return out;
}

/**
 * Calibrated single-turn prompt aligned with V2.5 Section 02.1 & 03.
 */
export function buildNoteGenerationMessages(req: {
  rawText: string;
  selectedConcepts: string[];
  bookEdition: string;
  scopeLabel: string;
  questionCount: number;
  includeSubjective: boolean;
  includeObjective: boolean;
}): Array<{ role: "system" | "user"; content: string }> {
  const subjCount = req.includeSubjective
    ? req.includeObjective
      ? Math.max(1, Math.ceil(req.questionCount / 2))
      : req.questionCount
    : 0;
  const objCount = req.includeObjective
    ? req.includeSubjective
      ? Math.max(1, req.questionCount - subjCount)
      : req.questionCount
    : 0;

  const system = [
    "你是心理学考研备考助手。请严格仅依据考生提供的自有笔记，输出一份可直接用于闭卷复习的结构化 JSON（不要编造未提及的真题年份或贩卖焦虑）。",
    "JSON 顶层必须包含四个键：standardized_notes、subjective_exercises、objective_exercises、coverage。",
    "结构要求：",
    '1) standardized_notes: [{ "concept_title": string, "summary_3min": string, "formulas": string[], "conditions": string[], "boundaries": string[], "common_confusions": string[], "counter_example": string, "source_quote": string }]',
    '2) subjective_exercises: [{ "concept_title": string, "stem": string, "reference_answer": string, "outline_hints": string[], "rubric_points": [{ "title": string, "rule_text": string, "weight": number|null, "accept_examples": string[], "reject_examples": string[], "remediation_text": string }], "retest_variant": { "stem": string, "reference_answer": string } | null }]',
    '3) objective_exercises: [{ "concept_title": string, "stem": string, "options": ["A. ...","B. ...","C. ...","D. ..."], "correct_option": "A"|"B"|"C"|"D", "reference_answer": string }]',
    '4) coverage: { "covered_concepts": string[], "uncovered_concepts": string[], "conflicts_or_gaps": string[] }',
    "心理学防错要求：严禁把「区分效度高（异特质相关低）」误写成「区分效度低」；默认反应倾向主损效度；ABBA 法特指单个被试内平衡而非两组平分；固定显著性水平 α 时增大样本量主要降低 β；自由度不是样本量；严禁输出保过或小样本 95% 置信区间预测。",
    "材料不足或存在口径冲突时，必须在 coverage.conflicts_or_gaps 中如实注明，不可胡编。请直接输出纯 JSON 代码块。",
  ].join("\n");

  const user = [
    `【考试范围】${req.scopeLabel}`,
    `【参考书/讲义版本】${req.bookEdition || "未指定（按通用心理学口径）"}`,
    `【本次勾选要出题的概念】${req.selectedConcepts.join("、") || "全部核心概念"}`,
    `【题量要求】主观大题 ${subjCount} 道（每道含 2–4 个可独立核对的采分点与纠偏，至少 1 道附新情境复测变式）、客观选择题 ${objCount} 道（4 选 1 附解析）。`,
    "",
    "【考生自有笔记原文】",
    req.rawText.trim(),
  ].join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((x) => String(x ?? "").trim()).filter(Boolean);
}

/**
 * Resilient parser: tries strict JSON first (fenced or raw), gracefully degrades on plain Markdown.
 */
export function parseNoteGenerationOutput(
  rawOutput: string,
  fallbackConcepts: ExtractedConceptDraft[],
  sourceLabel = "用户自有笔记",
): NoteGenerationDraftResult {
  const trimmed = (rawOutput || "").trim();
  let parsed: Record<string, unknown> | null = null;

  // Try extracting ```json ... ``` block or raw outermost { ... }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenceMatch?.[1]?.trim(), trimmed].filter(Boolean) as string[];
  for (const cand of candidates) {
    const start = cand.indexOf("{");
    const end = cand.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const obj = JSON.parse(cand.slice(start, end + 1));
        if (obj && typeof obj === "object") {
          parsed = obj as Record<string, unknown>;
          break;
        }
      } catch {
        // try next candidate
      }
    }
  }

  if (parsed) {
    const rawNotes = Array.isArray(parsed.standardized_notes) ? parsed.standardized_notes : [];
    const standardized_notes: GeneratedStandardizedNote[] = rawNotes
      .map((n) => {
        const o = (n ?? {}) as Record<string, unknown>;
        return {
          concept_title: String(o.concept_title ?? "").trim(),
          summary_3min: String(o.summary_3min ?? "").trim(),
          formulas: asStringArray(o.formulas),
          conditions: asStringArray(o.conditions),
          boundaries: asStringArray(o.boundaries),
          common_confusions: asStringArray(o.common_confusions),
          counter_example: String(o.counter_example ?? "").trim(),
          source_quote: String(o.source_quote ?? "").trim(),
        };
      })
      .filter((n) => n.concept_title.length > 0 && n.summary_3min.length > 0);

    const rawSubj = Array.isArray(parsed.subjective_exercises) ? parsed.subjective_exercises : [];
    const subjective_exercises: GeneratedSubjectiveExercise[] = rawSubj
      .map((q) => {
        const o = (q ?? {}) as Record<string, unknown>;
        const rawPts = Array.isArray(o.rubric_points) ? o.rubric_points : [];
        const rubric_points: GeneratedRubricPoint[] = rawPts
          .map((p) => {
            const po = (p ?? {}) as Record<string, unknown>;
            const w = po.weight === null || po.weight === undefined ? null : Number(po.weight);
            return {
              title: String(po.title ?? "").trim(),
              rule_text: String(po.rule_text ?? "").trim(),
              weight: w !== null && Number.isFinite(w) && w > 0 ? w : null,
              accept_examples: asStringArray(po.accept_examples),
              reject_examples: asStringArray(po.reject_examples),
              remediation_text:
                String(po.remediation_text ?? "").trim() ||
                "回看原笔记该概念的成立前提与边界，用自己的话再写一遍。",
            };
          })
          .filter((p) => p.title.length > 0);

        const rv = o.retest_variant as Record<string, unknown> | null | undefined;
        return {
          concept_title: String(o.concept_title ?? "").trim() || "笔记核心考点",
          stem: String(o.stem ?? "").trim(),
          reference_answer: String(o.reference_answer ?? "").trim(),
          outline_hints: asStringArray(o.outline_hints),
          rubric_points:
            rubric_points.length > 0
              ? rubric_points
              : [
                  {
                    title: "核心概念与定义",
                    rule_text: "准确说出核心定义与关键特征",
                    weight: 2,
                    accept_examples: [],
                    reject_examples: [],
                    remediation_text: "对照标准化笔记补全核心定义。",
                  },
                  {
                    title: "成立条件与边界",
                    rule_text: "说明适用条件或常见混淆边界",
                    weight: 2,
                    accept_examples: [],
                    reject_examples: [],
                    remediation_text: "补充成立前提与反例边界。",
                  },
                ],
          retest_variant:
            rv && String(rv.stem ?? "").trim()
              ? {
                  stem: String(rv.stem).trim(),
                  reference_answer: String(rv.reference_answer ?? "").trim(),
                }
              : null,
        };
      })
      .filter((q) => q.stem.length > 0);

    const rawObj = Array.isArray(parsed.objective_exercises) ? parsed.objective_exercises : [];
    const objective_exercises: GeneratedObjectiveExercise[] = rawObj
      .map((q) => {
        const o = (q ?? {}) as Record<string, unknown>;
        const opts = asStringArray(o.options);
        const correct = String(o.correct_option ?? "A").trim().slice(0, 1).toUpperCase();
        return {
          concept_title: String(o.concept_title ?? "").trim() || "笔记概念辨析",
          stem: String(o.stem ?? "").trim(),
          options: opts.length >= 2 ? opts : [],
          correct_option: ["A", "B", "C", "D"].includes(correct) ? correct : "A",
          reference_answer: String(o.reference_answer ?? "").trim(),
        };
      })
      .filter((q) => q.stem.length > 0 && q.options.length >= 2);

    const rawCov = (parsed.coverage ?? {}) as Record<string, unknown>;
    const covered = asStringArray(rawCov.covered_concepts);
    const uncovered = asStringArray(rawCov.uncovered_concepts);
    const gaps = asStringArray(rawCov.conflicts_or_gaps);

    const inferredCovered =
      covered.length > 0
        ? covered
        : Array.from(
            new Set([
              ...subjective_exercises.map((q) => q.concept_title),
              ...objective_exercises.map((q) => q.concept_title),
            ]),
          );
    const inferredUncovered =
      uncovered.length > 0
        ? uncovered
        : fallbackConcepts
            .map((c) => c.title)
            .filter((t) => !inferredCovered.some((c) => c.includes(t) || t.includes(c)));

    if (
      standardized_notes.length > 0 ||
      subjective_exercises.length > 0 ||
      objective_exercises.length > 0
    ) {
      return {
        standardized_notes,
        subjective_exercises,
        objective_exercises,
        coverage: {
          covered_concepts: inferredCovered,
          uncovered_concepts: inferredUncovered,
          conflicts_or_gaps: gaps,
        },
        degraded_plain_text: false,
        source_label: sourceLabel,
      };
    }
  }

  // Graceful plain-text / Markdown degradation for small local models or free-form web AI output
  const firstTitle = fallbackConcepts[0]?.title || "我的整理笔记";
  const summaryLines = trimmed
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const summaryText = summaryLines.slice(0, 8).join("\n").slice(0, 1200) || trimmed.slice(0, 800);

  return {
    standardized_notes: [
      {
        concept_title: firstTitle,
        summary_3min: summaryText,
        formulas: Array.from(new Set(trimmed.match(FORMULA_RE) ?? [])).slice(0, 4),
        conditions: ["已按纯文本优雅降级保存，可在保存前手动补充成立条件"],
        boundaries: ["建议核对与目标教材表述是否存在口径差异"],
        common_confusions: [],
        counter_example: "",
        source_quote: trimmed.slice(0, 120),
      },
    ],
    subjective_exercises: [
      {
        concept_title: firstTitle,
        stem: `请合上笔记，结合你整理的内容简述「${firstTitle}」的核心要点、成立条件及易混边界。`,
        reference_answer: summaryText,
        outline_hints: fallbackConcepts.slice(0, 4).map((c) => c.title),
        rubric_points: [
          {
            title: "核心概念定义",
            rule_text: `能独立写出「${firstTitle}」的核心含义`,
            weight: 2,
            accept_examples: [],
            reject_examples: [],
            remediation_text: "回看标准化笔记首段，用自己的话复述核心定义。",
          },
          {
            title: "成立条件与易混边界",
            rule_text: "能指出关键前提条件或易混点",
            weight: 2,
            accept_examples: [],
            reject_examples: [],
            remediation_text: "对照笔记补充前提条件与典型反例。",
          },
        ],
        retest_variant: null,
      },
    ],
    objective_exercises: [],
    coverage: {
      covered_concepts: [firstTitle],
      uncovered_concepts: fallbackConcepts.slice(1).map((c) => c.title),
      conflicts_or_gaps: ["AI 返回为非 JSON 纯文本，已自动降级为可编辑的标准化笔记与闭卷自测题。"],
    },
    degraded_plain_text: true,
    source_label: sourceLabel,
  };
}

/**
 * 100% offline deterministic note structurer & exercise builder (zero network, zero API key).
 */
export function generateOfflineLocalDraft(req: {
  rawText: string;
  selectedConcepts: string[];
  allExtracted: ExtractedConceptDraft[];
  questionCount: number;
  includeSubjective: boolean;
  includeObjective: boolean;
  bookEdition?: string;
}): NoteGenerationDraftResult {
  const selectedSet = new Set(req.selectedConcepts);
  const chosen =
    selectedSet.size > 0
      ? req.allExtracted.filter((c) => selectedSet.has(c.title))
      : req.allExtracted.slice(0, 4);
  const effective = chosen.length > 0 ? chosen : req.allExtracted.slice(0, 3);

  const standardized_notes: GeneratedStandardizedNote[] = effective.map((c) => {
    const sentences = c.excerpt
      .split(/[。！？；\n]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
    const conds = sentences.filter((s) => /条件|前提|假设|要求|需要|必须|当/.test(s)).slice(0, 3);
    const bounds = sentences.filter((s) => /区别|不同于|误区|注意|不能|并非|混淆|局限/.test(s)).slice(0, 3);

    return {
      concept_title: c.title,
      summary_3min: sentences.slice(0, 3).join("。") + (sentences.length > 0 ? "。" : c.excerpt),
      formulas: c.formulas,
      conditions: conds.length > 0 ? conds : ["请结合教材原文补充该概念的成立前提或适用条件"],
      boundaries: bounds.length > 0 ? bounds : ["注意区分易混概念边界，避免在简答题中写反因果方向"],
      common_confusions: bounds.slice(0, 2),
      counter_example: "",
      source_quote: c.excerpt.slice(0, 140),
    };
  });

  const subjLimit = req.includeSubjective
    ? req.includeObjective
      ? Math.max(1, Math.ceil(req.questionCount / 2))
      : req.questionCount
    : 0;
  const subjective_exercises: GeneratedSubjectiveExercise[] = [];
  if (subjLimit > 0) {
    for (const note of standardized_notes.slice(0, subjLimit)) {
      subjective_exercises.push({
        concept_title: note.concept_title,
        stem: `请合上笔记，结合「${note.concept_title}」说明其核心含义、成立前提与易混边界，并举出一个典型应用或反例。`,
        reference_answer: [
          `核心要点：${note.summary_3min}`,
          note.conditions.length > 0 ? `成立条件：${note.conditions.join("；")}` : "",
          note.boundaries.length > 0 ? `边界与易混点：${note.boundaries.join("；")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        outline_hints: [note.concept_title, ...note.conditions.slice(0, 2)],
        rubric_points: [
          {
            title: `${note.concept_title}的核心定义`,
            rule_text: `准确界定「${note.concept_title}」的核心含义（不要求逐字照抄，等价表达即可）`,
            weight: 2,
            accept_examples: [note.summary_3min.slice(0, 48)],
            reject_examples: ["只写概念名称未解释核心含义"],
            remediation_text: `回看你整理的「${note.concept_title}」速查摘要，把最核心的定义句合书默写一遍。`,
          },
          {
            title: "成立条件与适用边界",
            rule_text: "明确指出成立前提、影响因素或与相邻概念的区分边界",
            weight: 2,
            accept_examples: note.conditions.slice(0, 1),
            reject_examples: ["遗漏前提条件或把适用边界说反"],
            remediation_text: "考场最容易失分的是前提条件与边界，下次作答先在脑中过一遍「什么时候成立、什么时候不成立」。",
          },
        ],
        retest_variant: null,
      });
    }
  }

  const covered = Array.from(new Set(subjective_exercises.map((q) => q.concept_title)));
  const uncovered = req.allExtracted
    .map((c) => c.title)
    .filter((t) => !covered.includes(t));

  return {
    standardized_notes,
    subjective_exercises,
    objective_exercises: [],
    coverage: {
      covered_concepts: covered,
      uncovered_concepts: uncovered,
      conflicts_or_gaps:
        req.includeObjective
          ? [
              "纯离线本地提炼已生成标准化笔记与闭卷主观大题；如需同时生成高迷惑性客观选择题干扰项，可接入 AI 或点击「复制指令去 DeepSeek / 豆包 / Kimi 生成」后粘回导入。",
            ]
          : [],
    },
    degraded_plain_text: false,
    source_label: req.bookEdition ? `用户自有笔记（${req.bookEdition}）` : "用户自有笔记",
  };
}

export type TopicFocusMode =
  | "balanced"
  | "boundary_compare"
  | "experiment_design"
  | "stats_method"
  | "application";

export type TopicDifficulty = "foundation" | "exam_standard" | "challenge";

export interface SyllabusTopicPreset {
  id: string;
  discipline: "心理学导论" | "实验心理学" | "心理统计" | "心理测量";
  title: string;
  summary_seed: string;
  formulas: string[];
  conditions: string[];
  boundaries: string[];
  common_confusions: string[];
  counter_example: string;
  rubric_seeds: Array<{ title: string; rule_text: string; remediation_text: string }>;
  objective_seed: {
    stem: string;
    options: string[];
    correct_option: "A" | "B" | "C" | "D";
    reference_answer: string;
  };
}

export const TOPIC_FOCUS_LABELS: Record<TopicFocusMode, string> = {
  balanced: "综合均衡（概念 + 条件 + 应用）",
  boundary_compare: "概念辨析与易混边界",
  experiment_design: "实验设计与变量控制",
  stats_method: "统计选型与推导条件",
  application: "真实情境与案例应用",
};

export const TOPIC_DIFFICULTY_LABELS: Record<TopicDifficulty, string> = {
  foundation: "基础巩固",
  exam_standard: "考研真题风格",
  challenge: "易混拔高",
};

/**
 * 16 original 312 syllabus topic anchor outlines across 4 core disciplines.
 * Strictly zero third-party textbook quotes and compliant with G01-G12 guardrails.
 */
export const SYLLABUS_TOPIC_PRESETS: SyllabusTopicPreset[] = [
  {
    id: "intro-emotion",
    discipline: "心理学导论",
    title: "情绪理论对比（詹姆斯—兰格 / 坎农—巴德 / 沙赫特）",
    summary_seed:
      "詹姆斯—兰格强调外周生理反应先于主观情绪体验；坎农—巴德批评其忽视中枢丘脑作用，主张生理唤醒与情绪体验同时发生；沙赫特—辛格二因素理论指出情绪取决于生理唤醒与认知标签的共同作用。",
    formulas: [],
    conditions: ["区分外周反馈、中枢丘脑同步加工与认知归因三类核心机制"],
    boundaries: ["坎农—巴德批评詹姆斯—兰格过分强调外周变化、忽视中枢机制，不可将批评方向说反"],
    common_confusions: ["把詹姆斯—兰格误说成中枢理论", "漏掉沙赫特理论中的认知评价环节"],
    counter_example: "肾上腺素注射实验中，同样生理唤醒在不同情境线索下被解释为愉快或愤怒，支持认知标签作用。",
    rubric_seeds: [
      {
        title: "外周 vs 中枢理论核心分歧",
        rule_text: "说清詹姆斯—兰格强调外周生理变化引发情绪，坎农—巴德强调丘脑中枢同时引发唤醒与体验",
        remediation_text: "记住「詹姆斯—兰格外周优先，坎农—巴德丘脑同步」，作答时点明批评方向。",
      },
      {
        title: "认知评价二因素机制",
        rule_text: "指出沙赫特—辛格理论要求生理唤醒与环境认知标签二者缺一不可",
        remediation_text: "单独生理唤醒无法决定情绪性质，必须结合对情境的认知归因。",
      },
    ],
    objective_seed: {
      stem: "关于主要情绪理论的对比，下列说法最准确的是：",
      options: [
        "A. 詹姆斯—兰格理论认为主观情绪体验先于外周自主神经反应",
        "B. 坎农—巴德理论批评詹姆斯—兰格过分强调外周生理变化而忽视中枢作用",
        "C. 沙赫特二因素理论认为只要存在生理唤醒即可直接确定情绪类别",
        "D. 坎农—巴德理论主张情绪体验完全由内脏反馈信号逐级触发",
      ],
      correct_option: "B",
      reference_answer: "詹姆斯—兰格属于外周情绪理论，坎农—巴德主张中枢丘脑同步机制并批评其忽视中枢作用。",
    },
  },
  {
    id: "intro-memory-interference",
    discipline: "心理学导论",
    title: "遗忘机制与前摄抑制 / 倒摄抑制",
    summary_seed:
      "遗忘并非单一时间消退，干扰说区分前摄抑制（先学材料干扰后学材料回忆）与倒摄抑制（后学材料干扰先学材料回忆）；系列位置效应的首因与近因分别映射长时与短时记忆机制。",
    formulas: [],
    conditions: ["明确干扰发生的时间方向：前摄向后干扰、倒摄向前干扰"],
    boundaries: ["前摄与倒摄抑制受材料相似度与间隔时间调节，不可仅凭时间流逝解释全部遗忘"],
    common_confusions: ["把前摄抑制和倒摄抑制的作用方向写反"],
    counter_example: "刚背完英语新词组再背同类法语词组，导致回想先前英语词组变差，属于倒摄抑制。",
    rubric_seeds: [
      {
        title: "准确界定前摄与倒摄方向",
        rule_text: "清晰区分先学干扰后学（前摄）与后学干扰先学（倒摄）",
        remediation_text: "看「谁去干扰谁」：前面的旧知识干扰新知识是前摄，后面的新知识干扰旧知识是倒摄。",
      },
      {
        title: "影响因素与复习启示",
        rule_text: "结合材料相似度、插入活动与间隔安排给出可操作抗干扰策略",
        remediation_text: "高相似材料交替复习需留出间隔，或穿插不同学科降低干扰。",
      },
    ],
    objective_seed: {
      stem: "考生上午学习了心理统计公式，下午继续学习极易混淆的测量公式，结果晚上回忆上午的统计公式时出现明显混淆。这一现象主要体现：",
      options: ["A. 前摄抑制", "B. 倒摄抑制", "C. 压抑遗忘", "D. 编码特异性"],
      correct_option: "B",
      reference_answer: "后学的测量公式干扰了先学的统计公式回忆，属于倒摄抑制。",
    },
  },
  {
    id: "intro-intelligence-gs",
    discipline: "心理学导论",
    title: "斯皮尔曼二因素理论与流体 / 晶体智力",
    summary_seed:
      "斯皮尔曼提出任何一项智力活动都同时包含一般因素（G）与特殊因素（S）；卡特尔区分流体智力（与神经生理发展相关、随成年后逐步下降）与晶体智力（依赖文化教育积累、终生保持或增长）。",
    formulas: [],
    conditions: ["坚持每一项智力任务均由 G 因素与对应 S 因素共同构成"],
    boundaries: ["不可将具体能力机械二分贴标签为「某项只归 G、某项只归 S」"],
    common_confusions: ["机械二分 G 因素与 S 因素", "混淆流体智力与晶体智力的毕生发展轨迹"],
    counter_example: "一位考生逻辑推理和言语理解均表现突出体现共有 G 因素较强，但具体音乐演奏能力仍同时含 G 与音乐特定 S 因素。",
    rubric_seeds: [
      {
        title: "G 与 S 共同构成原则",
        rule_text: "说明每一项智力活动同时包含一般因素 G 与特殊因素 S，不作机械二分",
        remediation_text: "作答斯皮尔曼二因素理论时，务必强调 G 与 S 共同参与每项具体任务。",
      },
      {
        title: "流体与晶体智力对比",
        rule_text: "对比二者的生理/经验基础、代表任务与年龄发展趋势",
        remediation_text: "流体智力看信息加工速度与新问题推理，晶体智力看词汇、常识与经验沉淀。",
      },
    ],
    objective_seed: {
      stem: "依据斯皮尔曼的智力二因素理论，对某人在数学推理和音乐演奏上的表现，最准确的解释是：",
      options: [
        "A. 数学推理完全由 G 因素决定，音乐演奏完全由 S 因素决定",
        "B. 两项活动都同时包含一般因素 G 与各自的特殊因素 S",
        "C. 只有抽象推理包含 G 因素，艺术活动不含 G 因素",
        "D. G 因素与 S 因素在成年后分别转化为流体与晶体智力",
      ],
      correct_option: "B",
      reference_answer: "斯皮尔曼主张每一项智力活动都由一般因素 G 与特定特殊因素 S 共同构成。",
    },
  },
  {
    id: "intro-problem-set",
    discipline: "心理学导论",
    title: "问题解决中的心理定势与功能固着",
    summary_seed:
      "心理定势指重复先前心理操作所引起的活动准备状态，其正负作用取决于旧解法是否匹配新问题的深层结构；功能固着指个体只看到物体常规用途而忽视其非常规解决功能。",
    formulas: [],
    conditions: ["以新旧问题的深层结构是否一致判断心理定势的促进或阻碍作用"],
    boundaries: ["表面相似但深层结构改变时，心理定势反而产生消极阻碍"],
    common_confusions: ["误以为问题表面相似就一定产生积极定势"],
    counter_example: "陆钦斯量水实验中，前几题形成的三步公式在后续只需一步的新题上反而阻碍了更简解法的发现。",
    rubric_seeds: [
      {
        title: "心理定势的双重作用前提",
        rule_text: "说明深层结构一致时起促进作用，深层结构变化时产生消极阻碍",
        remediation_text: "不要只写「相似就促进」，必须落到「深层结构是否适用」。",
      },
      {
        title: "功能固着与打破路径",
        rule_text: "界定功能固着含义并给出类比迁移、酝酿或拆解属性等克服策略",
        remediation_text: "结合蜡烛问题或生活实例说明如何跳出物体的常规功能标签。",
      },
    ],
    objective_seed: {
      stem: "关于心理定势对问题解决的影响，下列判断正确的是：",
      options: [
        "A. 只要新旧问题表面情境相似，心理定势就必然起促进作用",
        "B. 心理定势始终阻碍创造性思维，不存在积极作用",
        "C. 旧解法是否匹配新问题的深层结构决定心理定势的正负作用",
        "D. 功能固着属于启发式策略，与心理定势无关",
      ],
      correct_option: "C",
      reference_answer: "深层结构一致时心理定势可提高效率，表面相似但深层结构改变时则造成消极阻碍。",
    },
  },
  {
    id: "exp-sdt",
    discipline: "实验心理学",
    title: "信号检测论（d' 与似然比 β）",
    summary_seed:
      "信号检测论（SDT）将人的判断过程分离为客观感受性 d'（信号+噪声与噪声分布均值之差）和主观反应偏向 β（判断标准处两分布概率密度纵坐标之比 O_SN / O_N），借助 ROC 曲线直观呈现不同标准下的击中与虚报关系。",
    formulas: ["d' = Z_H - Z_FA", "\\beta = O_{SN} / O_N"],
    conditions: ["区分感受性 d'（不受奖惩与先验概率影响）与反应偏向 β（受先验概率与收益矩阵影响）"],
    boundaries: ["β 是概率密度纵坐标之比，不是击中率除以虚报率；SDT 不等同于反应时中的速度—准确率权衡"],
    common_confusions: ["把 β 写成击中率/虚报率", "混淆先验概率变化对 d' 与 β 的不同影响"],
    counter_example: "提高漏报惩罚会降低判断标准 β（更倾向报「有信号」），但被试的真实辨别力 d' 保持稳定。",
    rubric_seeds: [
      {
        title: "分离 d' 与 β 的含义",
        rule_text: "准确说明 d' 反映感受性、β 反映判断标准处概率密度纵坐标比 O_SN/O_N",
        remediation_text: "切记 β 是纵坐标密度之比而非击中率除以虚报率。",
      },
      {
        title: "先验概率与奖惩矩阵的影响",
        rule_text: "指出改变先验概率或收益矩阵仅移动 β（标准），理论上不改变 d'",
        remediation_text: "分析 SDT 应用题时，先判断变化影响的是刺激强度（改 d'）还是奖惩/概率（改 β）。",
      },
    ],
    objective_seed: {
      stem: "在信号检测论实验中，保持刺激物理强度不变，仅大幅提高「漏报」惩罚并降低「虚报」惩罚，结果最可能表现为：",
      options: [
        "A. d' 显著增大，β 保持不变",
        "B. d' 基本稳定，判断标准变宽松（β 减小）",
        "C. d' 显著减小，判断标准变严格（β 增大）",
        "D. β 等于击中率除以虚报率，随奖惩同比上升",
      ],
      correct_option: "B",
      reference_answer: "奖惩矩阵改变的是主观反应偏向 β（漏报惩罚加重使标准变宽松、β 减小），不改变刺激决定的感受性 d'。",
    },
  },
  {
    id: "exp-balance-abba",
    discipline: "实验心理学",
    title: "额外变量控制与 ABBA / 组间序列平衡",
    summary_seed:
      "控制顺序效应（练习效应与疲劳效应）需区分被试内平衡与组间序列平衡：ABBA 法特指单个被试内依次完成 A-B-B-A 四个区组以抵消线性顺序误差；将不同被试随机均分到先 A 后 B 与先 B 后 A 属于组间序列平衡或拉丁方平衡。",
    formulas: [],
    conditions: ["ABBA 法假设练习或疲劳效应随试次呈近似线性变化"],
    boundaries: ["若顺序效应是非线性的（如前两次练习效应极强、后续趋平），ABBA 法难以完全抵消"],
    common_confusions: ["把两组被试分别做先 A 后 B 与先 B 后 A 误叫成 ABBA 法"],
    counter_example: "实验仅让第一组先做 A 后做 B、第二组先做 B 后做 A，这属于组间序列平衡，而非单被试内的 ABBA 法。",
    rubric_seeds: [
      {
        title: "准确区分 ABBA 与组间序列平衡",
        rule_text: "指明 ABBA 是单个被试内完成 A-B-B-A，不同被试分顺序属于组间序列平衡/拉丁方",
        remediation_text: "看到「两组平分顺序」立刻写组间序列平衡，看到「同一被试四区组 A-B-B-A」才写 ABBA 法。",
      },
      {
        title: "ABBA 法的线性前提边界",
        rule_text: "指出 ABBA 依赖线性顺序效应假设，对非线性练习或不可逆迁移效应失效",
        remediation_text: "写额外变量控制方案时，顺手点出线性假设与不对称迁移的局限。",
      },
    ],
    objective_seed: {
      stem: "研究者将 40 名被试随机均分为两组，一组先完成条件 A 再完成条件 B，另一组先完成条件 B 再完成条件 A。这种平衡顺序效应的方法属于：",
      options: ["A. ABBA 法", "B. 组间序列平衡（拉丁方平衡）", "C. 恒定法", "D. 双盲匹配法"],
      correct_option: "B",
      reference_answer: "将不同被试随机分配到不同呈现顺序属于组间序列平衡；ABBA 法要求单个被试内依次完成 A-B-B-A。",
    },
  },
  {
    id: "exp-visual-search",
    discipline: "实验心理学",
    title: "特征整合理论（单特征 vs 联合特征搜索）",
    summary_seed:
      "特瑞斯曼特征整合理论区分前注意阶段的并行特征登记与注意集中阶段的特征捆绑。单特征搜索只需目标在某一单一维度上唯一（反应时几乎不随干扰项数量增加）；联合特征搜索需同时整合两个以上特征，呈现序列加工且反应时随项目数线性上升。",
    formulas: [],
    conditions: ["明确单特征搜索依赖「单一属性唯一性」，联合特征搜索需干扰项分别共享目标的部分特征"],
    boundaries: ["单特征搜索无须要求干扰项完全不含目标的全部特征，只要目标在某一单一维度上唯一即可"],
    common_confusions: ["误以为单特征搜索的干扰项必须排除目标的所有特征"],
    counter_example: "在蓝色圆形与绿色圆形干扰项中寻找红色圆形，虽然干扰项共享「圆形」，但「红色」唯一，仍属单特征并行搜索。",
    rubric_seeds: [
      {
        title: "单特征 vs 联合特征搜索机制",
        rule_text: "区分单特征并行弹出（单一属性唯一）与联合特征注意捆绑（序列搜索斜率显著为正）",
        remediation_text: "注意单特征搜索只需目标在单一维度上唯一，不需要干扰项排除目标的全部特征。",
      },
      {
        title: "实验设计与反应时预测",
        rule_text: "能操纵干扰项数量（集合大小）并预测两种任务下反应时斜率与交互作用",
        remediation_text: "画/写实验预期时点明「任务类型 × 集合大小」交互作用。",
      },
    ],
    objective_seed: {
      stem: "目标刺激为「红色圆形」。下列哪组干扰项构成的是典型的「单特征搜索」任务？",
      options: [
        "A. 红色方形 + 蓝色圆形",
        "B. 蓝色圆形 + 绿色圆形",
        "C. 红色三角 + 蓝色圆形 + 红色方形",
        "D. 红色大圆 + 蓝色小圆",
      ],
      correct_option: "B",
      reference_answer: "在蓝色圆形与绿色圆形中寻找红色圆形，目标仅在颜色（红色）这一单一属性上唯一，属单特征搜索。",
    },
  },
  {
    id: "exp-mixed-interaction",
    discipline: "实验心理学",
    title: "混合实验设计与交互作用分析",
    summary_seed:
      "混合设计同时包含至少一个被试间自变量与一个被试内自变量，兼顾减少被试量与避免某些变量跨条件迁移的优点；当存在显著交互作用时，应优先解释简单效应而非孤立下主效应结论。",
    formulas: [],
    conditions: ["明确哪一变量做被试间（如教学法/组别）、哪一变量做被试内（如测试时间/材料难度）"],
    boundaries: ["交互作用显著时，单独解读主效应可能掩盖不同水平下的相反趋势"],
    common_confusions: ["忽视被试内条件的顺序平衡", "交互作用显著时仍只报主效应不做简单效应检验"],
    counter_example: "两种记忆策略在简单词表上无差异、在抽象词表上策略 A 显著优于策略 B，交互作用显著，须分难度报告简单效应。",
    rubric_seeds: [
      {
        title: "变量分配与控制合理性",
        rule_text: "合理界定被试间与被试内自变量、因变量操作定义及无关变量控制",
        remediation_text: "设计混合实验时先检查不可逆处理放被试间，可重复维度放被试内并做平衡。",
      },
      {
        title: "交互作用与简单效应解释",
        rule_text: "说明交互作用显著时须开展简单效应检验，避免片面概括主效应",
        remediation_text: "只要出现交叉或明显不平行的交互趋势，结论必须分条件陈述。",
      },
    ],
    objective_seed: {
      stem: "在 2（组别：新手/专家，被试间）× 2（任务：常规/干扰，被试内）混合设计中，若交互作用极其显著，分析数据的优先做法是：",
      options: [
        "A. 直接只解释两个主效应并忽略交互作用",
        "B. 进一步进行简单效应检验，分条件说明差异模式",
        "C. 删除干扰条件重新做独立样本 t 检验",
        "D. 合并被试间与被试内误差项以增大自由度",
      ],
      correct_option: "B",
      reference_answer: "交互作用显著表明一个自变量的效应随另一自变量水平变化，应优先做简单效应检验。",
    },
  },
  {
    id: "stat-errors-power",
    discipline: "心理统计",
    title: "假设检验两类错误（α 与 β）及统计检验力",
    summary_seed:
      "一类错误 α 为弃真错误，二类错误 β 为取伪错误，统计检验力为 1-β。在常规假设检验（固定显著性水平 α）下，增大样本量通过缩小标准误主要降低 β、提高检验力 1-β，而 α 维持设定值不变。",
    formulas: ["\\text{Power} = 1 - \\beta", "SE = \\sigma / \\sqrt{n}"],
    conditions: ["区分「固定显著性水平 α」与「固定原始判定界限」两种不同前提"],
    boundaries: ["常规设定下固定 α 后，增大样本量不会同时降低 α；仅当固定原始判定界限时二者才会同降"],
    common_confusions: ["笼统宣称增大样本量必然同时降低 α 与 β"],
    counter_example: "在 α=0.05 固定的单样本 t 检验中，将样本量从 25 扩到 100 后，α 仍为 0.05，主要收益是检验力 1-β 显著提高。",
    rubric_seeds: [
      {
        title: "准确界定 α、β 与检验力",
        rule_text: "说清弃真错误 α、取伪错误 β 及正确拒绝虚无假设的概率 1-β",
        remediation_text: "把 α（虚无为真却拒绝）和 β（虚无为假却未拒绝）与 1-β 对应写准。",
      },
      {
        title: "增大样本量与前提区分",
        rule_text: "明确指出在常规固定 α 设定下增大样本量主要降 β、升检验力，不改变 α",
        remediation_text: "谈样本量对两类错误的影响前，先写明「在固定显著性水平 α 的前提下」。",
      },
    ],
    objective_seed: {
      stem: "在显著性水平 α=0.05 固定的假设检验中，其他条件不变时将样本量增大到原来的 4 倍，最准确的结果是：",
      options: [
        "A. 一类错误 α 与二类错误 β 同时减半",
        "B. 一类错误 α 保持 0.05 不变，二类错误 β 降低、检验力 1-β 提高",
        "C. 检验力 1-β 不变，仅效应量 d 增大",
        "D. 一类错误 α 降低，二类错误 β 升高",
      ],
      correct_option: "B",
      reference_answer: "固定显著性水平 α 时，临界值随标准误收紧，α 保持不变，增大样本量主要降低 β 并提高检验力 1-β。",
    },
  },
  {
    id: "stat-df-t-test",
    discipline: "心理统计",
    title: "自由度本质与独立 / 配对样本 t 检验选型",
    summary_seed:
      "自由度是在一定限制条件下可自由变动的数值个数（并非样本量本身）。计算样本均值本身包含 n 个自由数据；用样本均值估计总体均值计算样本方差或单样本/配对样本 t 检验时，受离均差和为零约束，自由度为 n-1（独立样本为 n1+n2-2）。",
    formulas: ["df_{\\text{paired}} = n - 1", "df_{\\text{ind}} = n_1 + n_2 - 2"],
    conditions: ["配对样本要求前后测或匹配对按个体一一对应；独立样本要求两组独立且方差齐性"],
    boundaries: ["不可把自由度说成「可自由变动的样本量」，也不可把计算样本均值本身的自由度说成 n-1"],
    common_confusions: ["把自由度等同于样本量", "混淆独立样本与配对样本的误差项与自由度"],
    counter_example: "同一批 30 名学生接受训练前后测应使用配对样本 t 检验（df=29），若误用独立样本 t 检验会丢失个体配对控制、降低检验力。",
    rubric_seeds: [
      {
        title: "自由度定义与约束来源",
        rule_text: "指出自由度是受限制条件下可自由变动的数值个数，说明均值估计消耗 1 个自由度",
        remediation_text: "自由度是「数值个数」而非「样本量」，计算样本方差/单样本 t 时才因均值约束变为 n-1。",
      },
      {
        title: "独立 vs 配对选型依据",
        rule_text: "结合数据结构、个体配对关系与前提检验（正态性、方差齐性）选择正确 t 检验",
        remediation_text: "先判两组数据是否同一批人或匹配对，再检查方差齐性与自由度公式。",
      },
    ],
    objective_seed: {
      stem: "关于自由度（df）的准确理解，下列说法正确的是：",
      options: [
        "A. 自由度就是可以自由变动的样本量",
        "B. 计算样本均值本身时自由度为 n-1",
        "C. 自由度是在限制条件下可自由变动的数值个数，用样本均值估算总体方差时 df=n-1",
        "D. 配对样本 t 检验的自由度为 2n-2",
      ],
      correct_option: "C",
      reference_answer: "自由度是可自由变动的数值个数；样本均值本身无 n-1 约束，计算样本方差或单样本/配对 t 检验时 df=n-1。",
    },
  },
  {
    id: "stat-anova-posthoc",
    discipline: "心理统计",
    title: "单因素方差分析（ANOVA）与事后多重比较",
    summary_seed:
      "单因素完全随机 ANOVA 将总变异分解为组间变异（处理造成的系统变异 + 随机误差）与组内变异（随机误差），检验 F = MS_b / MS_w。F 检验显著仅说明至少有两组均值不同，需用 Tukey HSD 或 Bonferroni 等事后比较定位差异并控制族错误率膨胀。",
    formulas: ["F = MS_b / MS_w", "SS_T = SS_b + SS_w"],
    conditions: ["独立性、各总体正态分布、各组方差齐性"],
    boundaries: ["组间均方含处理造成的系统变异而非「系统误差」；共享组别的多次两两比较并不相互独立，不可硬套精确 1-(1-α)^k"],
    common_confusions: ["把组间均方写成系统误差加随机误差", "混淆 SS 与 MS 或漏做方差齐性检验"],
    counter_example: "三组均值比较若直接做三次独立 t 检验而不校正，至少出现一次误报的风险明显上升，应先做整体 ANOVA 再做事后校正。",
    rubric_seeds: [
      {
        title: "变异分解与 F 检验逻辑",
        rule_text: "准确区分 MS_b（处理造成的系统变异 + 随机误差）与 MS_w（随机误差），写对 F=MS_b/MS_w",
        remediation_text: "注意区分 SS（离均差平方和）与 MS（均方=SS/df），处理效应称系统变异而非系统误差。",
      },
      {
        title: "事后多重比较与族错误率控制",
        rule_text: "说明 F 显著后需做多重比较控制误报风险膨胀，且共享组别检验不独立",
        remediation_text: "三组及以上不要连做未校正 t 检验，应报告校正后的事后比较结果。",
      },
    ],
    objective_seed: {
      stem: "在三组完全随机单因素方差分析中，组间均方 MS_b 的统计构成最准确的表述是：",
      options: [
        "A. 系统误差 + 随机误差",
        "B. 实验处理造成的系统变异 + 随机误差",
        "C. 仅包含组内随机误差",
        "D. 总平方和除以总样本量 N",
      ],
      correct_option: "B",
      reference_answer: "组间均方 MS_b 包含实验处理造成的系统变异与随机误差，不宜将处理效应称为系统误差。",
    },
  },
  {
    id: "stat-corr-reg",
    discipline: "心理统计",
    title: "积差相关、零相关与统计独立性边界",
    summary_seed:
      "皮尔逊积差相关 r 仅度量两连续变量之间的线性相关强度与方向。独立必推出零相关，但零相关不推出统计独立；如 Y=X² 仅在 X 的取值分布关于 0 对称（如 X∈{-1,0,1} 等概率）时积差相关为零，但两变量完全函数相依。",
    formulas: ["r = \\frac{\\sum (X-\\bar{X})(Y-\\bar{Y})}{\\sqrt{\\sum (X-\\bar{X})^2 \\sum (Y-\\bar{Y})^2}}"],
    conditions: ["两变量为连续变量、成对观测、近似呈线性关系且无极端离群点扭曲"],
    boundaries: ["不可仅凭 Y=X² 图形对称就断言 r=0，必须限定 X 取值分布关于 0 对称；相关不等于因果"],
    common_confusions: ["把 r=0 等同于两变量独立", "举 Y=X² 反例时漏写 X 取值分布对称前提"],
    counter_example: "若 X 仅取 {0, 1}，尽管 Y=X² 是抛物线，但此时 Y=X，两变量积差相关 r=1 而非 0。",
    rubric_seeds: [
      {
        title: "线性度量与相关非因果",
        rule_text: "指出积差相关仅刻画线性关系，不能直接推断因果关系",
        remediation_text: "审题遇到相关系数先检查线性假设、样本异质性与第三变量混杂。",
      },
      {
        title: "零相关与统计独立反例前提",
        rule_text: "说明零相关推不出独立，举 Y=X² 反例时补全 X 取值分布关于 0 对称的条件",
        remediation_text: "举 Y=X² 反例务必写清「X 的取值分布关于 0 对称（如 -1, 0, 1 等概率）」。",
      },
    ],
    objective_seed: {
      stem: "关于积差相关系数 r 与统计独立性的关系，下列判断最严谨的是：",
      options: [
        "A. 若两变量积差相关 r=0，则两变量一定统计独立",
        "B. 只要 Y=X²，不论 X 如何取值，X 与 Y 的积差相关必为 0",
        "C. 统计独立可推出积差相关为 0，但 r=0 推不出独立（如 X 取值关于 0 对称时的 Y=X²）",
        "D. 相关系数 r=0.80 表示一个变量是另一个变量的直接原因",
      ],
      correct_option: "C",
      reference_answer: "独立必然零相关，但零相关仅说明无线性相关；Y=X² 需限定 X 取值分布关于 0 对称才能得到 r=0。",
    },
  },
  {
    id: "meas-validity-mtmm",
    discipline: "心理测量",
    title: "效度体系与多质多法矩阵（MTMM）",
    summary_seed:
      "效度指测验实际测到所要测量特质的程度，包括内容效度（双向细目表与专家评定）、效标关联效度（同时/预测效度）与构想效度。MTMM 矩阵中，同特质异方法高相关支持会聚效度好，异特质测量间低相关支持区分效度高。",
    formulas: ["r_{xy} \\le \\sqrt{r_{xx}}"],
    conditions: ["构想效度取证需同时检验会聚效度（同特质高相关）与区分效度（异特质低相关）"],
    boundaries: ["异特质相关低支持的是「区分效度高/好」，绝不可说成「区分效度低」；信度是效度的必要非充分条件"],
    common_confusions: ["把区分效度说反成「区分效度低」", "把表面效度当成严格效度证据"],
    counter_example: "用问卷法与行为观察法测同一焦虑特质相关达 0.72（会聚效度好），而焦虑与创造力相关仅 0.08（区分效度高）。",
    rubric_seeds: [
      {
        title: "三类效度与检验方法对应",
        rule_text: "区分内容效度（双向细目表）、效标效度与构想效度（MTMM/因素分析）",
        remediation_text: "明确表面效度只是外在印象，不能替代内容效度检验。",
      },
      {
        title: "MTMM 会聚与区分效度方向",
        rule_text: "准确表述同特质异方法高相关支持会聚效度，异特质低相关支持区分效度高",
        remediation_text: "记住口诀「同质相关高（会聚好），异质相关低（区分高）」，绝不写「区分效度低」。",
      },
    ],
    objective_seed: {
      stem: "在多质多法矩阵（MTMM）中，若不同心理特质之间的相关系数普遍很低，这最直接支持的结论是：",
      options: [
        "A. 测验的区分效度很低",
        "B. 测验具有良好的（高）区分效度",
        "C. 测验的会聚效度严重不足",
        "D. 测验的重测信度不合格",
      ],
      correct_option: "B",
      reference_answer: "异特质测量间相关低说明测验未把不同特质混为一谈，支持良好的（高）区分效度。",
    },
  },
  {
    id: "meas-norm-z-pr",
    discipline: "心理测量",
    title: "常模参照分数（百分等级与标准分数）",
    summary_seed:
      "常模参照解释常用百分等级（PR，顺序量表，单位不等距）与标准分数（线性 z 分数保留原分布形态，正态化标准分数经面积转换）。有实际常模数据时线性 z 分数可直接查对应经验百分等级；仅凭 z 值直接查标准正态表推算 PR 时才要求正态假设。",
    formulas: ["z = (X - \\bar{X}) / S", "T = 50 + 10z"],
    conditions: ["明确顺序量表（PR）与等距量表（线性 z/T）的运算边界"],
    boundaries: ["并非只有正态分布才能建立 PR 与 z 的对应：有实测常模可查经验百分等级，查标准正态表才需正态前提"],
    common_confusions: ["对百分等级直接求算术平均数", "误认为非正态数据完全不能把 z 分数对应到百分等级"],
    counter_example: "百分等级 90 到 95 对应的原始分差距远大于 50 到 55，说明 PR 属于顺序量表，不能直接加减求均值。",
    rubric_seeds: [
      {
        title: "百分等级与标准分数量表属性",
        rule_text: "区分 PR 的顺序量表特征（中间密两端疏）与线性 z 分数的等距属性",
        remediation_text: "解释 PR 局限时点明「单位不等距，不能直接做加减平均运算」。",
      },
      {
        title: "转换的正态假设边界",
        rule_text: "区分「有常模查经验百分等级」与「仅凭 z 值查标准正态表需正态假设」",
        remediation_text: "看到正态假设判断，先看题干是用实测常模查经验分布还是直接查标准正态表。",
      },
    ],
    objective_seed: {
      stem: "关于百分等级（PR）与线性标准分数（z）的关系，下列说法最准确的是：",
      options: [
        "A. 百分等级是等距量表，可直接求均值比较团体差异",
        "B. 只有在总体严格正态分布时，z 分数才能对应到任何百分等级",
        "C. 有实测常模时可查经验百分等级；仅凭 z 值直接查标准正态表推算 PR 时才需正态假设",
        "D. 线性 z 转换能把严重偏态分布自动变成标准正态分布",
      ],
      correct_option: "C",
      reference_answer: "线性 z 转换不改变分布形态；有实测常模可查经验百分等级，直接查标准正态表才需要正态假设。",
    },
  },
  {
    id: "meas-response-bias",
    discipline: "心理测量",
    title: "问卷反应偏差（默认反应倾向与社会赞许性）",
    summary_seed:
      "反应偏差指被试独立于题目内容而表现出的系统作答倾向。默认反应倾向（一味赞同）与社会赞许性引入的是系统偏差，主要破坏测验的效度（混淆目标特质解释）；全选赞同在同向题编排下甚至可能虚假抬高内部一致性信度。",
    formulas: [],
    conditions: ["通过正反向平衡计分、迫选法与效度量表控制反应偏差"],
    boundaries: ["默认反应倾向主损效度而非必然降低信度，对内部一致性的影响取决于正反向题编排"],
    common_confusions: ["把默认反应倾向说成主要破坏测验信度"],
    counter_example: "一份全为正向计分的量表若被试一味选「非常同意」，题目间一致性反而看似很高，但测到的并非真实人格特质，效度严重受损。",
    rubric_seeds: [
      {
        title: "系统偏差与效度受损机制",
        rule_text: "指出默认反应倾向与社会赞许性引入系统变异，主要损害测验效度",
        remediation_text: "把反应偏差归入系统误差/构想无关变异，核心威胁是效度而非必然降信度。",
      },
      {
        title: "编题控制技术",
        rule_text: "给出正反向平衡编题、迫选题形式或测谎/效度量表等控制措施",
        remediation_text: "控制默认倾向靠正反向平衡，控制社会赞许性常用等社会赞许度迫选法。",
      },
    ],
    objective_seed: {
      stem: "在人格自陈量表中，若许多被试存在明显的「默认反应倾向（无论题干内容如何都倾向选赞同）」，其最核心的测量学后果是：",
      options: [
        "A. 引入随机误差，必然大幅降低测验内部一致性信度",
        "B. 引入系统偏差，主要损害测验的构想效度（同向计分下甚至可能虚高内部一致性）",
        "C. 同时提高测验的内容效度与预测效度",
        "D. 仅影响分半信度，不影响效度解释",
      ],
      correct_option: "B",
      reference_answer: "默认反应倾向引入构想无关的系统偏差，主要破坏测验效度；在全正向题下甚至会虚假抬高内部一致性。",
    },
  },
  {
    id: "meas-item-analysis",
    discipline: "心理测量",
    title: "项目分析（难度 P、区分度 D 与 IRT 项目特征曲线）",
    summary_seed:
      "经典测量理论的项目分析关注难度 P（通过率，选拔性测验常取接近 0.50 或与录取率匹配）与区分度 D（高低分组通过率之差或点二列相关）；项目反应理论（IRT）以项目特征曲线（ICC）刻画能力 θ 与答对概率的关系，具备参数样本不变性优势。",
    formulas: ["P = R / N", "D = P_H - P_L"],
    conditions: ["区分常模参照测验（追求适当中等难度与高区分度）与标准参照测验（贴合达标切点）"],
    boundaries: ["CTT 的难度与区分度依赖施测样本水平；IRT 参数不变性需以模型拟合与单维性假设成立为前提"],
    common_confusions: ["认为所有测验都必须把难度定在 0.50", "忽略 IRT 单维性与局部独立性假设"],
    counter_example: "录取率为 10% 的高选拔性竞赛测验，若把全部题目难度设为 0.50 反而难以在顶端考生中拉开区分度。",
    rubric_seeds: [
      {
        title: "难度与区分度关系及选型",
        rule_text: "说明中等难度有利于获得最大区分度，但具体目标难度应随测验目的（常模/标准/录取率）调整",
        remediation_text: "先分清测验目的（一般常模选拔 vs 特定录取率 vs 达标切点），再给目标难度。",
      },
      {
        title: "CTT 与 IRT 核心差异",
        rule_text: "指出 CTT 项目参数依赖样本，IRT 在满足单维性与局部独立假设下具有参数不变性",
        remediation_text: "对比 CTT 与 IRT 时，落实到「样本依赖性」「测验信息函数」与「模型前提」。",
      },
    ],
    objective_seed: {
      stem: "与经典测量理论（CTT）相比，项目反应理论（IRT）最突出的理论优势在于：",
      options: [
        "A. 不需要任何模型前提假设即可适用于所有小样本测验",
        "B. 在模型拟合与单维性等假设满足时，项目参数估计具有样本不变性",
        "C. 测验总分对所有能力水平考生具有完全相同的测量标准误",
        "D. 完全取消了对项目区分度和猜测参数的估计",
      ],
      correct_option: "B",
      reference_answer: "IRT 在单维性、局部独立性等假设满足时具有项目参数与能力估计的样本不变性，且可给出随能力变化的测验信息函数。",
    },
  },
];

export function buildTopicGenerationMessages(req: {
  topicList: string[];
  bookEdition: string;
  scopeLabel: string;
  topicFocus: TopicFocusMode;
  difficulty: TopicDifficulty;
  questionCount: number;
  includeSubjective: boolean;
  includeObjective: boolean;
}): Array<{ role: "system" | "user"; content: string }> {
  const subjCount = req.includeSubjective
    ? req.includeObjective
      ? Math.max(1, Math.ceil(req.questionCount / 2))
      : req.questionCount
    : 0;
  const objCount = req.includeObjective
    ? req.includeSubjective
      ? Math.max(1, req.questionCount - subjCount)
      : req.questionCount
    : 0;

  const system = [
    "你是心理学考研专业课命题与教研助手。考生未上传笔记，请你仅依据指定的考纲主题、考查侧重与教材口径，原创生成一套可直接用于闭卷复习的结构化 JSON（严禁搬运未授权教材原段、严禁编造真题年份或贩卖焦虑）。",
    "JSON 顶层必须包含四个键：standardized_notes、subjective_exercises、objective_exercises、coverage。",
    "结构要求：",
    '1) standardized_notes: [{ "concept_title": string, "summary_3min": string, "formulas": string[], "conditions": string[], "boundaries": string[], "common_confusions": string[], "counter_example": string, "source_quote": string }]',
    '2) subjective_exercises: [{ "concept_title": string, "stem": string, "reference_answer": string, "outline_hints": string[], "rubric_points": [{ "title": string, "rule_text": string, "weight": number|null, "accept_examples": string[], "reject_examples": string[], "remediation_text": string }], "retest_variant": { "stem": string, "reference_answer": string } | null }]',
    '3) objective_exercises: [{ "concept_title": string, "stem": string, "options": ["A. ...","B. ...","C. ...","D. ..."], "correct_option": "A"|"B"|"C"|"D", "reference_answer": string }]',
    '4) coverage: { "covered_concepts": string[], "uncovered_concepts": string[], "conflicts_or_gaps": string[] }',
    "心理学防错硬底线：严禁把「区分效度高（异特质相关低）」误写成「区分效度低」；默认反应倾向主损效度；ABBA 法特指单个被试内平衡而非两组平分；似然比 β 是概率密度纵坐标之比 O_SN/O_N 而非击中率除以虚报率；固定显著性水平 α 时增大样本量主要降低 β；自由度不是样本量；斯皮尔曼每项活动均含 G+S；严禁输出保过或小样本 95% 置信区间预测。",
    "请直接输出纯 JSON 代码块。",
  ].join("\n");

  const user = [
    `【出题模式】免笔记按主题/考点原创出题`,
    `【考试范围】${req.scopeLabel}`,
    `【参考教材口径】${req.bookEdition || "全国统考 312 通用心理学口径"}`,
    `【考查侧重】${TOPIC_FOCUS_LABELS[req.topicFocus]}`,
    `【难度梯度】${TOPIC_DIFFICULTY_LABELS[req.difficulty]}`,
    `【指定出题主题】${req.topicList.join("、")}`,
    `【题量要求】主观大题 ${subjCount} 道（每道含 2–4 个可独立核对的采分点与纠偏，至少 1 道附新情境复测变式）、客观选择题 ${objCount} 道（4 选 1 附解析）。`,
  ].join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function findTopicPreset(topic: string): SyllabusTopicPreset | null {
  const norm = topic.trim().toLowerCase();
  if (!norm) return null;
  const exact = SYLLABUS_TOPIC_PRESETS.find((p) => p.title.toLowerCase() === norm || p.id === norm);
  if (exact) return exact;
  return (
    SYLLABUS_TOPIC_PRESETS.find(
      (p) => p.title.toLowerCase().includes(norm) || norm.includes(p.title.toLowerCase().split("（")[0]),
    ) ?? null
  );
}

function focusStemTemplate(topic: string, focus: TopicFocusMode, difficulty: TopicDifficulty): string {
  const diffHint =
    difficulty === "challenge"
      ? "请特别点出易混反例与前提失效情形。"
      : difficulty === "foundation"
        ? "请分条清晰作答。"
        : "请结合典型心理学研究或测验情境作答。";
  switch (focus) {
    case "boundary_compare":
      return `请闭卷辨析「${topic}」的核心界定、成立前提与最易混淆的相邻概念边界。${diffHint}`;
    case "experiment_design":
      return `请围绕「${topic}」设计一项规范的心理学实验或控制方案，说明自变量、因变量、关键额外变量控制方法及预期结果解释边界。${diffHint}`;
    case "stats_method":
      return `请结合「${topic}」说明对应统计方法的适用前提、核心公式或自由度构成，以及前提不满足时的分析边界。${diffHint}`;
    case "application":
      return `某心理学研究团队拟在真实教学或测评场景中考察「${topic}」，请结合原理说明核心分析步骤、潜在偏差及结果解释注意事项。${diffHint}`;
    default:
      return `请合上书本，系统阐述「${topic}」的核心机制、成立条件、适用边界，并举出一个说明其边界的典型事例或反例。${diffHint}`;
  }
}

/**
 * Zero-network offline topic-based question & study card generator (no notes required).
 */
export function generateOfflineTopicDraft(req: {
  topicList: string[];
  bookEdition?: string;
  topicFocus?: TopicFocusMode;
  difficulty?: TopicDifficulty;
  questionCount: number;
  includeSubjective: boolean;
  includeObjective: boolean;
}): NoteGenerationDraftResult {
  const topics = Array.from(
    new Set(req.topicList.map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 12);
  const focus = req.topicFocus ?? "balanced";
  const difficulty = req.difficulty ?? "exam_standard";

  const standardized_notes: GeneratedStandardizedNote[] = topics.map((topic) => {
    const preset = findTopicPreset(topic);
    if (preset) {
      return {
        concept_title: topic,
        summary_3min: preset.summary_seed,
        formulas: preset.formulas,
        conditions: preset.conditions,
        boundaries: preset.boundaries,
        common_confusions: preset.common_confusions,
        counter_example: preset.counter_example,
        source_quote: `312 考纲原创骨架 · ${preset.discipline}`,
      };
    }
    return {
      concept_title: topic,
      summary_3min: `围绕「${topic}」展开闭卷自测：请先界定核心概念与作用机制，再逐条检查成立条件、易混对比点及典型研究/应用情境。`,
      formulas: [],
      conditions: [`明确「${topic}」发挥作用或方法适用的核心前提条件`],
      boundaries: [`区分「${topic}」与相邻易混概念的边界，避免方向说反或漏掉前提`],
      common_confusions: [`只背定义名词而漏写成立条件与反例`],
      counter_example: `请结合你所学教材，为「${topic}」补写一条前提不成立时的反例。`,
      source_quote: req.bookEdition ? `免笔记按主题出题（${req.bookEdition}）` : "免笔记按主题出题",
    };
  });

  const subjLimit = req.includeSubjective
    ? req.includeObjective
      ? Math.max(1, Math.ceil(req.questionCount / 2))
      : req.questionCount
    : 0;
  const objLimit = req.includeObjective
    ? req.includeSubjective
      ? Math.max(1, req.questionCount - subjLimit)
      : req.questionCount
    : 0;

  const subjective_exercises: GeneratedSubjectiveExercise[] = [];
  if (subjLimit > 0) {
    for (let i = 0; i < Math.min(subjLimit, topics.length); i++) {
      const topic = topics[i];
      const preset = findTopicPreset(topic);
      const note = standardized_notes[i];
      const rubrics = preset
        ? preset.rubric_seeds.map((r) => ({
            title: r.title,
            rule_text: r.rule_text,
            weight: 2,
            accept_examples: [r.rule_text.slice(0, 48)],
            reject_examples: ["概念方向写反或遗漏关键前提条件"],
            remediation_text: r.remediation_text,
          }))
        : [
            {
              title: `${topic}核心定义与机制`,
              rule_text: `准确阐述「${topic}」的核心含义或作用机制（等价表达即可得分）`,
              weight: 2,
              accept_examples: ["用规范术语清晰说明核心机制"],
              reject_examples: ["仅复述题干名词未展开解释"],
              remediation_text: `对照教材先用两句话讲清「${topic}」的本质，再合书默写一遍。`,
            },
            {
              title: "成立条件与适用边界",
              rule_text: `点明「${topic}」的前提条件、影响因素或与相邻概念的区分边界`,
              weight: 2,
              accept_examples: ["明确给出适用条件与易混概念对照"],
              reject_examples: ["省略前提或混淆相邻概念方向"],
              remediation_text: "考场扣分多发生在前提与边界，下次作答前先追问「何时成立、何时不成立」。",
            },
            {
              title: "典型情境或反例支撑",
              rule_text: "结合具体心理学研究、测验或生活情境举例说明，并与原理逻辑自洽",
              weight: 2,
              accept_examples: ["举例贴合前提且能推导出对应结论"],
              reject_examples: ["例子与所论原理脱节或反例方向错误"],
              remediation_text: "为该考点固定准备 1 个正例和 1 个边界反例，答题时快速调用。",
            },
          ];

      subjective_exercises.push({
        concept_title: topic,
        stem: focusStemTemplate(topic, focus, difficulty),
        reference_answer: [
          `【核心要点】${note.summary_3min}`,
          note.conditions.length > 0 ? `【成立条件】${note.conditions.join("；")}` : "",
          note.boundaries.length > 0 ? `【边界与易混】${note.boundaries.join("；")}` : "",
          note.counter_example ? `【典型反例】${note.counter_example}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        outline_hints: [topic, ...note.conditions.slice(0, 2)],
        rubric_points: rubrics,
        retest_variant: {
          stem: `【换情境复测】若将「${topic}」应用到一项新的心理学实证或测评案例中，当其中一个关键前提条件被破坏时，结果解释会发生什么变化？请结合边界说明理由。`,
          reference_answer: `需回扣「${topic}」成立前提：${note.conditions.join("；")}；并结合边界（${note.boundaries.join("；")}）指出前提失效后的误判风险。`,
        },
      });
    }
  }

  const objective_exercises: GeneratedObjectiveExercise[] = [];
  if (objLimit > 0) {
    for (let i = 0; i < topics.length && objective_exercises.length < objLimit; i++) {
      const topic = topics[i];
      const preset = findTopicPreset(topic);
      if (preset) {
        objective_exercises.push({
          concept_title: topic,
          stem: preset.objective_seed.stem,
          options: preset.objective_seed.options,
          correct_option: preset.objective_seed.correct_option,
          reference_answer: preset.objective_seed.reference_answer,
        });
      }
    }
  }

  const covered = Array.from(
    new Set([
      ...subjective_exercises.map((q) => q.concept_title),
      ...objective_exercises.map((q) => q.concept_title),
    ]),
  );
  const uncovered = topics.filter((t) => !covered.includes(t));
  const customOnlyNoObj =
    req.includeObjective && objective_exercises.length < objLimit
      ? [
          "自定义主题已纯离线生成标准化速查卡与闭卷主观大题（附新情境复测变式）；如需为自定义主题额外生成高迷惑性客观选择题干扰项，可点击「复制出题指令去 DeepSeek / 豆包 / Kimi」或接入内置 AI 一键生成。",
        ]
      : [];

  return {
    standardized_notes,
    subjective_exercises,
    objective_exercises,
    coverage: {
      covered_concepts: covered,
      uncovered_concepts: uncovered,
      conflicts_or_gaps: customOnlyNoObj,
    },
    degraded_plain_text: false,
    source_label: req.bookEdition
      ? `免笔记按主题出题（${req.bookEdition}）`
      : "免笔记按主题出题（312 通用）",
  };
}
