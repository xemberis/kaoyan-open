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
