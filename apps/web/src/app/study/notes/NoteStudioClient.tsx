"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Callout,
  Disclosure,
  EmptyState,
  PageHeader,
  Segmented,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { WorkspaceTabs } from "@/components/ui/WorkspaceTabs";
import {
  IconArrowRight,
  IconCheck,
  IconCompass,
  IconNotebook,
  IconPrinter,
  IconTrash,
} from "@/components/ui/Icons";
import { InlineMathText } from "@/components/MathFormula";

interface ExtractedConcept {
  id: string;
  title: string;
  excerpt: string;
  charCount: number;
  hasFormula: boolean;
  formulas: string[];
  suggestedSelected: boolean;
}

interface GeneratedStandardizedNote {
  concept_title: string;
  summary_3min: string;
  formulas: string[];
  conditions: string[];
  boundaries: string[];
  common_confusions: string[];
  counter_example: string;
  source_quote: string;
}

interface GeneratedSubjectiveExercise {
  concept_title: string;
  stem: string;
  reference_answer: string;
  outline_hints: string[];
  rubric_points: Array<{
    title: string;
    rule_text: string;
    weight: number | null;
    accept_examples: string[];
    reject_examples: string[];
    remediation_text: string;
  }>;
  retest_variant?: { stem: string; reference_answer: string } | null;
}

interface GeneratedObjectiveExercise {
  concept_title: string;
  stem: string;
  options: string[];
  correct_option: string;
  reference_answer: string;
}

interface DraftResult {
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

interface DraftGuardFinding {
  ruleId: string;
  discipline: string;
  severity: "high" | "medium";
  title: string;
  matchedSnippet: string;
  correction: string;
}

interface DraftGuardAudit {
  passed: boolean;
  guardVersion: string;
  totalRulesChecked: number;
  findings: DraftGuardFinding[];
  summaryLabel: string;
}

interface SavedSet {
  concept_id: string;
  title: string;
  chapter: string;
  summary_3min: string;
  subjective_questions: Array<{ question_id: string; stem: string }>;
  objective_questions: Array<{ question_id: string; stem: string }>;
}

interface UserNoteItem {
  note_id: string;
  title: string;
  content: string;
  updated_at: number;
}

interface TopicPresetItem {
  id: string;
  discipline: "心理学导论" | "实验心理学" | "心理统计" | "心理测量";
  title: string;
  summary_seed: string;
}

interface StudioData {
  scopeLabel: string;
  defaultBookEdition: string;
  byokEnabled: boolean;
  aiReady: boolean;
  provider: string;
  model: string;
  isLocalLoopback: boolean;
  savedSets: SavedSet[];
  userNotes?: UserNoteItem[];
  topicPresets?: TopicPresetItem[];
  installedConceptTopics?: Array<{ concept_id: string; title: string; chapter: string }>;
  weakTopics?: Array<{ concept_id: string; title: string; m_score: number }>;
}

type StudioSourceMode = "note" | "topic";
type TopicFocusMode =
  | "balanced"
  | "boundary_compare"
  | "experiment_design"
  | "stats_method"
  | "application";
type TopicDifficulty = "foundation" | "exam_standard" | "challenge";

const TOPIC_DISCIPLINES = ["全部", "心理学导论", "实验心理学", "心理统计", "心理测量"] as const;

const TOPIC_FOCUS_OPTIONS: Array<{ value: TopicFocusMode; label: string }> = [
  { value: "balanced", label: "综合均衡（概念 + 条件 + 应用）" },
  { value: "boundary_compare", label: "概念辨析与易混边界" },
  { value: "experiment_design", label: "实验设计与变量控制" },
  { value: "stats_method", label: "统计选型与推导条件" },
  { value: "application", label: "真实情境与案例应用" },
];

const TOPIC_DIFFICULTY_OPTIONS: Array<{ value: TopicDifficulty; label: string }> = [
  { value: "foundation", label: "基础巩固" },
  { value: "exam_standard", label: "考研真题风格" },
  { value: "challenge", label: "易混拔高" },
];

const SAMPLE_PSYCH_NOTE = `# 效度与信度的关系
信度是效度的必要非充分条件。随机误差同时降低信度与效度；系统误差稳定混入真分数，不降低信度，但会严重损害效度。
效度系数的理论上限受公式 $r_{xy} \\le \\sqrt{r_{xx}}$ 限制。常见误区是认为高信度测验一定具有高效度（反例：一把每次固定多称 2 公斤的秤信度极高，但效度很低）。

# 内容效度与构想效度区分
内容效度考察测验题目对目标内容领域的代表性，主要依靠双向细目表与专家评定法检验，常用于成就测验，不适用于智力测验。
构想效度（结构效度）考察测验能否测到理论上的心理特质，需通过多质多法矩阵（MTMM）、因素分析及相容/区分效度综合验证。

# 影响效度的关键因素
测验本身构成（题目难度、长度、指导语）、施测过程干扰、样本异质性（同质样本会低估效度系数）以及效标本身的污染与缺失都会影响效度估计。`;

export function NoteStudioClient({
  initialData,
  initialNoteId = null,
  initialMode = "note",
}: {
  initialData: StudioData;
  initialNoteId?: string | null;
  initialMode?: StudioSourceMode;
}) {
  const prefillNote = initialNoteId
    ? (initialData.userNotes ?? []).find((n) => n.note_id === initialNoteId) ?? null
    : null;
  const [sourceMode, setSourceMode] = useState<StudioSourceMode>(prefillNote ? "note" : initialMode);
  const [studio, setStudio] = useState<StudioData>(initialData);
  const [rawText, setRawText] = useState(() =>
    prefillNote ? `# ${prefillNote.title}\n${prefillNote.content}` : "",
  );
  const [fileName, setFileName] = useState(() => prefillNote?.title ?? "");
  const [chapterLabel, setChapterLabel] = useState(() =>
    prefillNote
      ? prefillNote.title.slice(0, 32)
      : initialMode === "topic"
        ? "按主题自建专题"
        : "我的笔记专题",
  );
  const [bookEdition, setBookEdition] = useState(initialData.defaultBookEdition);
  const [dragOver, setDragOver] = useState(false);

  // No-note topic generation state
  const [disciplineFilter, setDisciplineFilter] = useState<(typeof TOPIC_DISCIPLINES)[number]>("全部");
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [customTopicInput, setCustomTopicInput] = useState("");
  const [topicFocus, setTopicFocus] = useState<TopicFocusMode>("balanced");
  const [difficulty, setDifficulty] = useState<TopicDifficulty>("exam_standard");

  // Step 2: extracted concepts & config
  const [extracted, setExtracted] = useState<ExtractedConcept[]>([]);
  const [selectedTitles, setSelectedTitles] = useState<string[]>([]);
  const [questionCount, setQuestionCount] = useState<number>(4);
  const [includeSubjective, setIncludeSubjective] = useState(true);
  const [includeObjective, setIncludeObjective] = useState(true);
  const [promptText, setPromptText] = useState("");
  const [costLabel, setCostLabel] = useState("");
  const [userConfirmed, setUserConfirmed] = useState(false);

  // Web AI paste-back import
  const [showPasteImport, setShowPasteImport] = useState(false);
  const [aiRawOutput, setAiRawOutput] = useState("");

  // Step 3: preview & save
  const [draft, setDraft] = useState<DraftResult | null>(null);
  const [draftGuardAudit, setDraftGuardAudit] = useState<DraftGuardAudit | null>(null);
  const [guardRechecking, setGuardRechecking] = useState(false);
  const [editingNoteIdx, setEditingNoteIdx] = useState<number | null>(null);
  const [editingSubjIdx, setEditingSubjIdx] = useState<number | null>(null);
  const [savedQids, setSavedQids] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const toast = useToast();

  function triggerMarkdownDownload(filename: string, content: string) {
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportDraftMarkdown() {
    if (!draft) return;
    const lines: string[] = [
      `# ${chapterLabel || "心理学考研标准化笔记"}`,
      "",
      `> 适用范围：${studio.scopeLabel} · 参考版本：${bookEdition}`,
      "",
      "## 一、3 分钟速查标准化笔记",
      "",
    ];
    for (const n of draft.standardized_notes) {
      lines.push(`### ${n.concept_title}`, "", n.summary_3min, "");
      if (n.conditions.length > 0) lines.push(`- **成立条件**：${n.conditions.join("；")}`);
      if (n.boundaries.length > 0) lines.push(`- **边界与易混点**：${n.boundaries.join("；")}`);
      if (n.counter_example) lines.push(`- **典型反例**：${n.counter_example}`);
      lines.push("");
    }
    if (draft.subjective_exercises.length > 0) {
      lines.push("## 二、配套闭卷主观题", "");
      draft.subjective_exercises.forEach((q, i) => {
        lines.push(`### 主观题 ${i + 1}（${q.concept_title}）`, "", q.stem, "");
        lines.push(`**参考答案**：${q.reference_answer}`, "");
        if (q.rubric_points.length > 0) {
          lines.push("**采分点**：");
          q.rubric_points.forEach((r) => lines.push(`- ${r.title}：${r.rule_text}`));
          lines.push("");
        }
      });
    }
    if (draft.objective_exercises.length > 0) {
      lines.push("## 三、配套客观选择题", "");
      draft.objective_exercises.forEach((q, i) => {
        lines.push(`${i + 1}. ${q.stem}`);
        q.options.forEach((opt) => lines.push(`   - ${opt}`));
        lines.push(`   - **参考答案**：${q.correct_option}（${q.reference_answer}）`, "");
      });
    }
    const safeName = (chapterLabel || "standardized-notes").replace(/[\\/:*?"<>|]/g, "_");
    triggerMarkdownDownload(`${safeName}.md`, lines.join("\n"));
    toast.show("已下载标准化笔记与配套习题（.md）");
  }

  function exportSavedSetMarkdown(s: SavedSet) {
    const lines = [
      `# ${s.title}`,
      "",
      `> 专题：${s.chapter}`,
      "",
      "## 3 分钟速查摘要",
      "",
      s.summary_3min,
      "",
      "## 配套练习题",
      "",
      ...s.subjective_questions.map((q, i) => `- **主观题 ${i + 1}**：${q.stem}`),
      ...s.objective_questions.map((q, i) => `- **客观题 ${i + 1}**：${q.stem}`),
      "",
    ];
    const safeName = s.title.replace(/[\\/:*?"<>|]/g, "_");
    triggerMarkdownDownload(`${safeName}.md`, lines.join("\n"));
    toast.show(`已导出「${s.title}」(.md)`);
  }

  function updateDraftNoteSummary(idx: number, summary: string) {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextNotes = prev.standardized_notes.map((item, i) =>
        i === idx ? { ...item, summary_3min: summary } : item,
      );
      return { ...prev, standardized_notes: nextNotes };
    });
  }

  async function recheckDraftGuard() {
    if (!draft) return;
    const parts: string[] = [];
    for (const n of draft.standardized_notes) {
      parts.push(
        n.concept_title,
        n.summary_3min,
        ...n.formulas,
        ...n.conditions,
        ...n.boundaries,
        ...n.common_confusions,
        n.counter_example,
      );
    }
    for (const q of draft.subjective_exercises) {
      parts.push(q.stem, q.reference_answer, ...q.outline_hints);
      for (const r of q.rubric_points) {
        parts.push(r.title, r.rule_text, ...r.accept_examples, r.remediation_text);
      }
      if (q.retest_variant?.stem) parts.push(q.retest_variant.stem);
      if (q.retest_variant?.reference_answer) parts.push(q.retest_variant.reference_answer);
    }
    for (const oq of draft.objective_exercises) {
      parts.push(oq.stem, oq.reference_answer);
      const letter = String(oq.correct_option || "").trim().toUpperCase().slice(0, 1);
      const correctOpt = oq.options.find((opt) => opt.trim().toUpperCase().startsWith(letter));
      if (correctOpt) parts.push(correctOpt);
    }
    const joined = parts.filter(Boolean).join("\n").trim();
    if (!joined) return;
    setGuardRechecking(true);
    try {
      const res = await fetch("/api/review/audit-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: joined.slice(0, 29000) }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.audit) {
        const nextAudit = out.audit as DraftGuardAudit;
        setDraftGuardAudit(nextAudit);
        toast.show(
          nextAudit.passed
            ? "修改后的草稿已全部通过 12 条心理学防幻觉核查"
            : `仍有 ${nextAudit.findings.length} 处高危口误待修正`,
        );
      }
    } finally {
      setGuardRechecking(false);
    }
  }

  function updateDraftSubj(idx: number, patch: Partial<GeneratedSubjectiveExercise>) {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextSubj = prev.subjective_exercises.map((item, i) =>
        i === idx ? { ...item, ...patch } : item,
      );
      return { ...prev, subjective_exercises: nextSubj };
    });
  }

  async function postGenerate(payload: Record<string, unknown>) {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/notes/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.guardAudit) {
          setDraftGuardAudit(data.guardAudit as DraftGuardAudit);
        }
        setErrorMsg(data.error || "处理失败，请检查输入后重试");
        return null;
      }
      return data;
    } finally {
      setBusy(false);
    }
  }

  async function handleFileUpload(file: File | null) {
    if (!file) return;
    if (file.size > 512 * 1024) {
      setErrorMsg("单个文本笔记文件请控制在 500KB 以内，建议按章拆分导入。");
      return;
    }
    const text = await file.text();
    setFileName(file.name);
    setChapterLabel(file.name.replace(/\.(md|txt|markdown)$/i, "").slice(0, 32) || "我的笔记专题");
    setRawText(text);
    setDraft(null);
    setDraftGuardAudit(null);
    setSavedQids([]);
    toast.show(`已读取「${file.name}」，点击「识别概念并预览」进入下一步`);
  }

  async function runExtract(overrideText?: string, overrideName?: string) {
    const textToUse = (overrideText ?? rawText).trim();
    if (!textToUse) {
      setErrorMsg("请先上传本地笔记文件（.md / .txt）或粘贴一段心理学笔记。");
      return;
    }
    const data = await postGenerate({
      action: "extract",
      rawText: textToUse,
      fileName: overrideName ?? fileName,
      bookEdition,
      questionCount,
      includeSubjective,
      includeObjective,
    });
    if (!data?.ok) return;
    const list = (data.extracted ?? []) as ExtractedConcept[];
    setExtracted(list);
    setSelectedTitles(list.filter((c) => c.suggestedSelected).map((c) => c.title));
    setPromptText(data.promptText ?? "");
    setCostLabel(data.estimate?.estimatedCostLabel ?? "");
    setDraft(null);
    setDraftGuardAudit(null);
    setSavedQids([]);
    toast.show(`已识别出 ${list.length} 个候选概念，请勾选本次要出题的概念`);
  }

  function toggleConcept(title: string) {
    setSelectedTitles((prev) =>
      prev.includes(title) ? prev.filter((t) => t !== title) : [...prev, title],
    );
  }

  function toggleTopic(title: string) {
    setSelectedTopics((prev) => {
      if (prev.includes(title)) return prev.filter((t) => t !== title);
      if (prev.length >= 12) {
        toast.show("单次最多同时选择 12 个主题");
        return prev;
      }
      return [...prev, title];
    });
  }

  function addCustomTopics() {
    const items = customTopicInput
      .split(/[\n,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    setSelectedTopics((prev) => {
      const merged = Array.from(new Set([...prev, ...items])).slice(0, 12);
      return merged;
    });
    setCustomTopicInput("");
    setErrorMsg(null);
  }

  function switchSourceMode(next: StudioSourceMode) {
    setSourceMode(next);
    setErrorMsg(null);
    if (next === "topic" && chapterLabel === "我的笔记专题") {
      setChapterLabel("按主题自建专题");
    } else if (next === "note" && chapterLabel === "按主题自建专题") {
      setChapterLabel("我的笔记专题");
    }
  }

  async function runOfflineGenerate() {
    if (sourceMode === "topic" && selectedTopics.length === 0) {
      setErrorMsg("请先点选下方 312 高频专题或输入至少 1 个心理学考点主题。");
      return;
    }
    const data = await postGenerate(
      sourceMode === "topic"
        ? {
            action: "generate_offline",
            sourceMode: "topic",
            topicList: selectedTopics,
            topicFocus,
            difficulty,
            bookEdition,
            questionCount,
            includeSubjective,
            includeObjective,
          }
        : {
            action: "generate_offline",
            sourceMode: "note",
            rawText,
            fileName,
            bookEdition,
            selectedConcepts: selectedTitles,
            questionCount,
            includeSubjective,
            includeObjective,
          },
    );
    if (data?.ok && data.draft) {
      setDraft(data.draft as DraftResult);
      setDraftGuardAudit((data.guardAudit as DraftGuardAudit | undefined) ?? null);
      setPromptText(data.promptText ?? promptText);
      setSavedQids([]);
      toast.show(
        sourceMode === "topic"
          ? "已免笔记纯离线生成标准化速查卡与闭卷练习题"
          : "已纯离线提炼出标准化笔记与闭卷练习题",
      );
    }
  }

  async function runByokGenerate() {
    if (sourceMode === "topic" && selectedTopics.length === 0) {
      setErrorMsg("请先点选或输入至少 1 个心理学考点主题。");
      return;
    }
    if (!userConfirmed) {
      setErrorMsg("请先勾选下方的外发内容确认框，再发起单轮 AI 生成。");
      return;
    }
    const data = await postGenerate(
      sourceMode === "topic"
        ? {
            action: "generate_byok",
            sourceMode: "topic",
            topicList: selectedTopics,
            topicFocus,
            difficulty,
            bookEdition,
            questionCount,
            includeSubjective,
            includeObjective,
            userConfirmed: true,
          }
        : {
            action: "generate_byok",
            sourceMode: "note",
            rawText,
            fileName,
            bookEdition,
            selectedConcepts: selectedTitles,
            questionCount,
            includeSubjective,
            includeObjective,
            userConfirmed: true,
          },
    );
    if (!data) return;
    if (data.ok && data.draft) {
      setDraft(data.draft as DraftResult);
      setDraftGuardAudit((data.guardAudit as DraftGuardAudit | undefined) ?? null);
      setSavedQids([]);
      toast.show("已通过你配置的 AI 生成标准化笔记与配套习题");
    } else {
      setErrorMsg(
        data.error ||
          (Array.isArray(data.reasons) ? data.reasons.join("；") : "AI 调用未执行，可改用纯离线提炼或复制指令去网页版生成。"),
      );
    }
  }

  async function copyPromptForWebAi() {
    if (sourceMode === "topic" && selectedTopics.length === 0) {
      setErrorMsg("请先点选或输入至少 1 个心理学考点主题。");
      return;
    }
    let textToCopy = sourceMode === "topic" ? "" : promptText;
    if (!textToCopy) {
      const data = await postGenerate(
        sourceMode === "topic"
          ? {
              action: "extract",
              sourceMode: "topic",
              topicList: selectedTopics,
              topicFocus,
              difficulty,
              bookEdition,
              questionCount,
              includeSubjective,
              includeObjective,
            }
          : {
              action: "extract",
              sourceMode: "note",
              rawText,
              fileName,
              bookEdition,
              selectedConcepts: selectedTitles,
              questionCount,
              includeSubjective,
              includeObjective,
            },
      );
      textToCopy = data?.promptText ?? "";
      setPromptText(textToCopy);
    }
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setShowPasteImport(true);
      toast.show("已复制完整出题指令！粘贴到 DeepSeek / 豆包 / Kimi 后把结果贴回下方即可导入");
    } catch {
      setShowPasteImport(true);
      toast.show("浏览器限制自动复制，请在下方展开指令框手动复制");
    }
  }

  async function runImportAiOutput() {
    if (!aiRawOutput.trim()) {
      setErrorMsg("请先粘贴 DeepSeek / 豆包 / Kimi 返回的结果文本");
      return;
    }
    const data = await postGenerate({
      action: "import_ai_result",
      sourceMode,
      topicList: sourceMode === "topic" ? selectedTopics : undefined,
      rawText,
      fileName,
      aiRawOutput,
    });
    if (data?.ok && data.draft) {
      setDraft(data.draft as DraftResult);
      setDraftGuardAudit((data.guardAudit as DraftGuardAudit | undefined) ?? null);
      setSavedQids([]);
      toast.show(
        data.draft.degraded_plain_text
          ? "已兼容解析纯文本回复为标准化笔记与自测题"
          : "已成功解析标准化笔记与主/客观配套习题",
      );
    }
  }

  async function saveToLibrary() {
    if (!draft) return;
    const data = await postGenerate({
      action: "save_to_library",
      chapterLabel,
      draftResult: draft,
    });
    if (data?.ok) {
      setSavedQids(data.savedQuestionIds ?? []);
      setStudio((prev) => ({ ...prev, savedSets: data.savedSets ?? prev.savedSets }));
      toast.show("已保存到「我的笔记」与「练习中心」，点击下方题目可直接闭卷开练！");
    }
  }

  async function deleteSavedSet(conceptId: string) {
    const data = await postGenerate({ action: "delete_set", conceptId });
    if (data?.ok) {
      setStudio((prev) => ({ ...prev, savedSets: data.savedSets ?? [] }));
      toast.show("已移除该自建笔记题组");
    }
  }

  return (
    <div className="page page-narrow" data-testid="note-studio">
      <WorkspaceTabs
        ariaLabel="学习工作区"
        activeId="notes"
        tabs={[
          { id: "study", label: "考点速查", href: "/study" },
          { id: "map", label: "逻辑地图", href: "/study?view=map" },
          { id: "notes", label: "主题/笔记生题", href: "/study/notes" },
        ]}
      />

      <PageHeader
        eyebrow="智能生题工坊"
        title="免笔记按主题出题，或上传笔记生成专属题库"
        description="没整理笔记可以直接选 312 高频主题或输入任意考点生成新题；有自己的讲义也能一键提炼成标准化速查卡与主客观闭卷题，入库前自动过 12 条心理学防幻觉核查。"
        meta={
          <>
            <Tag tone="primary">{studio.scopeLabel}</Tag>
            <Tag tone={studio.aiReady ? "success" : undefined}>
              {studio.aiReady
                ? studio.isLocalLoopback
                  ? `已连本机模型 · ${studio.model}`
                  : `已连在线 AI · ${studio.model}`
                : "纯离线 / 网页版 AI 均可用"}
            </Tag>
          </>
        }
      />

      {errorMsg && (
        <Callout tone="warn" title="请检查这一步">
          <p>{errorMsg}</p>
        </Callout>
      )}

      <div className="row-between" style={{ flexWrap: "wrap", gap: 10 }} data-testid="studio-mode-switcher">
        <Segmented
          ariaLabel="选择生题方式"
          value={sourceMode}
          onChange={switchSourceMode}
          items={[
            { value: "note", label: "上传/粘贴已有笔记" },
            { value: "topic", label: "按考点/主题出题（无需笔记）" },
          ]}
        />
        <span className="text-xs subtle">
          {sourceMode === "topic"
            ? "零笔记即可选考纲专题、薄弱点或自定义考点直接出题"
            : "基于你的 Markdown / 文本讲义提炼速查卡与闭卷题"}
        </span>
      </div>

      {/* 模式 B：免笔记按考点/主题直接出题 */}
      {sourceMode === "topic" && (
        <section
          className="surface surface-pad stack"
          aria-label="免笔记按主题或考点直接出题"
          data-testid="topic-generator-panel"
        >
          <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
            <strong className="text-sm">① 选择或输入你想练的心理学考点/主题（无需上传笔记）</strong>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {(studio.weakTopics ?? []).length > 0 && (
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() => {
                    const titles = (studio.weakTopics ?? []).map((w) => w.title);
                    setSelectedTopics((prev) => Array.from(new Set([...prev, ...titles])).slice(0, 12));
                    toast.show(`已载入 ${titles.length} 个当前薄弱考点`);
                  }}
                >
                  载入我的薄弱考点（{(studio.weakTopics ?? []).length}）
                </button>
              )}
              {(studio.installedConceptTopics ?? []).length > 0 && (
                <select
                  aria-label="从已挂载内容包加入考点标题"
                  className="select select-sm"
                  defaultValue=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    toggleTopic(e.target.value);
                    e.target.value = "";
                  }}
                >
                  <option value="">+ 从已挂载内容包加考点…</option>
                  {(studio.installedConceptTopics ?? []).map((c) => (
                    <option key={c.concept_id} value={c.title}>
                      {c.chapter} · {c.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="row" style={{ gap: 6, flexWrap: "wrap" }} role="group" aria-label="按学科筛选高频专题">
            {TOPIC_DISCIPLINES.map((disc) => (
              <button
                key={disc}
                type="button"
                className="tag-pill"
                aria-pressed={disciplineFilter === disc}
                onClick={() => setDisciplineFilter(disc)}
              >
                {disc}
              </button>
            ))}
          </div>

          <div className="row" style={{ gap: 6, flexWrap: "wrap" }} role="group" aria-label="312 高频专题快捷选择">
            {(studio.topicPresets ?? [])
              .filter((p) => disciplineFilter === "全部" || p.discipline === disciplineFilter)
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="tag-pill"
                  aria-pressed={selectedTopics.includes(p.title)}
                  onClick={() => toggleTopic(p.title)}
                >
                  {p.title}
                </button>
              ))}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="stack-xs" style={{ flex: 1, minWidth: 240 }}>
              <span className="text-xs subtle">自由输入自定义考点或主题（逗号或换行分隔，支持任意心理学章节）</span>
              <input
                type="text"
                className="input"
                aria-label="自定义输入心理学考点或主题"
                value={customTopicInput}
                onChange={(e) => setCustomTopicInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomTopics();
                  }
                }}
                placeholder="例如：记忆的三级加工模型、埃里克森人格发展八阶段…"
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!customTopicInput.trim()}
              onClick={addCustomTopics}
            >
              添加主题
            </button>
          </div>

          {selectedTopics.length > 0 && (
            <div className="stack-xs">
              <div className="row-between" style={{ gap: 8 }}>
                <span className="text-xs subtle">已选出题主题（{selectedTopics.length} / 12 · 点击可移除）</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSelectedTopics([])}
                >
                  清空已选
                </button>
              </div>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {selectedTopics.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="tag-pill"
                    aria-pressed="true"
                    onClick={() => toggleTopic(t)}
                  >
                    {t} ×
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            <label className="stack-xs" style={{ flex: 1, minWidth: 180 }}>
              <span className="text-xs subtle">专题名称</span>
              <input
                type="text"
                className="input"
                value={chapterLabel}
                onChange={(e) => setChapterLabel(e.target.value)}
                placeholder="例如：实验心理学 · 信号检测论专项"
              />
            </label>
            <label className="stack-xs" style={{ flex: 1, minWidth: 180 }}>
              <span className="text-xs subtle">考查侧重</span>
              <select
                aria-label="考查侧重"
                className="select select-sm"
                value={topicFocus}
                onChange={(e) => setTopicFocus(e.target.value as TopicFocusMode)}
              >
                {TOPIC_FOCUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="stack-xs" style={{ minWidth: 140 }}>
              <span className="text-xs subtle">难度梯度</span>
              <select
                aria-label="难度梯度"
                className="select select-sm"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as TopicDifficulty)}
              >
                {TOPIC_DIFFICULTY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="text-xs subtle">题量</span>
              <Segmented
                ariaLabel="免笔记出题题量"
                value={questionCount}
                onChange={setQuestionCount}
                items={[
                  { value: 2, label: "2 题" },
                  { value: 4, label: "4 题" },
                  { value: 6, label: "6 题" },
                ]}
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={includeSubjective}
                onChange={(e) => setIncludeSubjective(e.target.checked)}
              />
              <span className="text-xs">含闭卷主观大题</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={includeObjective}
                onChange={(e) => setIncludeObjective(e.target.checked)}
              />
              <span className="text-xs">含客观选择题</span>
            </label>
          </div>

          {studio.aiReady && (
            <label className="check">
              <input
                type="checkbox"
                checked={userConfirmed}
                onChange={(e) => setUserConfirmed(e.target.checked)}
              />
              <span className="text-xs">
                我确认本次仅发送已选主题标题与教材口径（不含任何受版权保护题面），同意发起单轮 AI 出题
              </span>
            </label>
          )}

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || selectedTopics.length === 0}
              onClick={() => void runOfflineGenerate()}
            >
              {busy ? "正在生成…" : "纯离线立即生成题目与速查卡"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || selectedTopics.length === 0}
              onClick={() => void copyPromptForWebAi()}
            >
              <IconNotebook size={14} />
              复制出题指令去 DeepSeek / 豆包 / Kimi
            </button>
            {studio.aiReady && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || selectedTopics.length === 0 || !userConfirmed}
                onClick={() => void runByokGenerate()}
              >
                <IconCompass size={14} />
                一键用 AI 生成笔记与习题
              </button>
            )}
          </div>

          {showPasteImport && (
            <div className="stack-sm" style={{ paddingTop: 6, borderTop: "1px solid var(--line)" }}>
              <strong className="text-xs">粘贴网页版 AI 生成的结果，自动转成标准化速查卡与可练题库</strong>
              <textarea
                id="ai-paste-import"
                className="textarea"
                style={{ minHeight: 110 }}
                value={aiRawOutput}
                onChange={(e) => setAiRawOutput(e.target.value)}
                placeholder="把 DeepSeek / 豆包 / Kimi 返回的 JSON 或文字直接粘贴在这里…"
              />
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !aiRawOutput.trim()}
                  onClick={() => void runImportAiOutput()}
                >
                  解析 AI 结果并预览
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowPasteImport(false)}
                >
                  收起
                </button>
              </div>
            </div>
          )}

          {promptText && (
            <Disclosure summary="查看将发给 AI 的完整出题指令（透明检视）">
              <pre
                className="text-xs"
                style={{
                  whiteSpace: "pre-wrap",
                  margin: 0,
                  maxHeight: 220,
                  overflowY: "auto",
                  lineHeight: 1.55,
                }}
              >
                {promptText}
              </pre>
            </Disclosure>
          )}
        </section>
      )}

      {/* 模式 A：步骤 1：上传或粘贴个人笔记 */}
      {sourceMode === "note" && (
        <section className="surface surface-pad stack" aria-label="步骤一：导入你的笔记">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
          <strong className="text-sm">① 导入你的心理学笔记</strong>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setFileName("心理测量-效度复习笔记.md");
                setChapterLabel("我的笔记 · 效度专题");
                setRawText(SAMPLE_PSYCH_NOTE);
                void runExtract(SAMPLE_PSYCH_NOTE, "心理测量-效度复习笔记.md");
              }}
            >
              填入示例笔记试体验
            </button>
            <label className="btn btn-sm" style={{ cursor: "pointer" }}>
              <IconNotebook size={14} />
              选择 .md / .txt 文件
              <input
                type="file"
                accept=".md,.txt,.markdown,text/plain,text/markdown"
                style={{ display: "none" }}
                onChange={(e) => void handleFileUpload(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <label className="stack-xs" style={{ flex: 1, minWidth: 200 }}>
            <span className="text-xs subtle">专题/章节名称</span>
            <input
              type="text"
              className="input"
              value={chapterLabel}
              onChange={(e) => setChapterLabel(e.target.value)}
              placeholder="例如：心理测量学 · 效度笔记"
            />
          </label>
          <label className="stack-xs" style={{ flex: 1, minWidth: 220 }}>
            <span className="text-xs subtle">对应书目或讲义版本</span>
            <input
              type="text"
              className="input"
              value={bookEdition}
              onChange={(e) => setBookEdition(e.target.value)}
              placeholder="例如：戴海崎《心理与教育测量》第 4 版"
            />
          </label>
          {(studio.userNotes ?? []).length > 0 && (
            <label className="stack-xs" style={{ flex: 1, minWidth: 200 }}>
              <span className="text-xs subtle">或直接载入已有学习笔记</span>
              <select
                aria-label="载入已有学习笔记"
                className="select select-sm"
                defaultValue=""
                onChange={(e) => {
                  const hit = (studio.userNotes ?? []).find((n) => n.note_id === e.target.value);
                  if (!hit) return;
                  const composed = `# ${hit.title}\n${hit.content}`;
                  setFileName(hit.title);
                  setChapterLabel(hit.title.slice(0, 32));
                  setRawText(composed);
                  void runExtract(composed, hit.title);
                }}
              >
                <option value="">选择一篇你在学习页写过的笔记…</option>
                {(studio.userNotes ?? []).map((n) => (
                  <option key={n.note_id} value={n.note_id}>
                    {n.title.startsWith("客观错题：") ? `[错题] ${n.title}` : n.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div
          className="note-dropzone"
          data-drag={dragOver ? "true" : undefined}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0] ?? null;
            if (f) void handleFileUpload(f);
          }}
        >
          <textarea
            id="note-upload-textarea"
            className="textarea"
            style={{ minHeight: 150, border: 0, background: "transparent", boxShadow: "none" }}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="把你的 Markdown / 文本笔记粘贴在这里，或直接拖入 .md / .txt 文件（建议用 # 标题分段，方便自动切分概念）…"
          />
        </div>

        <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="text-xs subtle">
            当前 {rawText.trim().length} 字{fileName ? ` · 来源文件：${fileName}` : ""} · 开源首版支持纯文本与 Markdown（拍照/PDF 识别在后续版本开放）
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !rawText.trim()}
            onClick={() => void runExtract()}
          >
            识别概念并预览
            <IconArrowRight size={14} />
          </button>
        </div>
      </section>
      )}

      {/* 步骤 2：预览识别结果、勾选概念与生成方式 */}
      {sourceMode === "note" && extracted.length > 0 && (
        <section className="section" aria-label="步骤二：勾选要练的概念与出题设置">
          <div className="section-head">
            <h2 className="section-title">② 勾选本次要生成笔记与习题的概念</h2>
            <span className="section-meta">
              已勾选 {selectedTitles.length} / {extracted.length} 个概念
            </span>
          </div>

          <div className="concept-check-grid" role="group" aria-label="识别出的候选概念">
            {extracted.map((c) => {
              const checked = selectedTitles.includes(c.title);
              return (
                <button
                  key={c.id}
                  type="button"
                  className="concept-check-item"
                  aria-pressed={checked}
                  onClick={() => toggleConcept(c.title)}
                >
                  <div className="row-between" style={{ width: "100%", gap: 6 }}>
                    <strong className="text-sm">{c.title}</strong>
                    {checked && <IconCheck size={14} />}
                  </div>
                  <p className="text-xs subtle" style={{ lineHeight: 1.5 }}>
                    {c.excerpt.slice(0, 72)}
                    {c.excerpt.length > 72 ? "…" : ""}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <span className="text-xs subtle">计划出题数</span>
            <Segmented
              ariaLabel="计划出题数"
              value={String(questionCount)}
              onChange={(v) => setQuestionCount(Number(v))}
              items={[
                { value: "3", label: "3 题" },
                { value: "4", label: "4 题" },
                { value: "6", label: "6 题" },
              ]}
            />
            <label className="check">
              <input
                type="checkbox"
                checked={includeSubjective}
                onChange={(e) => setIncludeSubjective(e.target.checked)}
              />
              <span className="text-xs">含主观大题 + 采分点</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={includeObjective}
                onChange={(e) => setIncludeObjective(e.target.checked)}
              />
              <span className="text-xs">含客观选择题</span>
            </label>
          </div>

          {studio.aiReady ? (
            <div className="callout" data-tone="info">
              <div className="callout-body">
                <p className="callout-title">外发与费用透明说明</p>
                <p>
                  准备发送 <strong>{rawText.trim().length} 字</strong>（仅含你自己上传/粘贴的笔记，绝不含受版权保护的内置题库），预计生成 <strong>{questionCount} 道题</strong>，适用范围：<strong>{studio.scopeLabel}</strong>。费用由你自己的账号承担（{costLabel || "按服务商实扣"}）。
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs subtle">
              当前仅处理你自己的笔记（{rawText.trim().length} 字 · 预计 {questionCount} 题 · 纯离线零费用，也可一键复制指令去网页版 DeepSeek / 豆包 / Kimi 生成后贴回导入）。
            </p>
          )}

          {studio.aiReady && (
            <label className="check">
              <input
                type="checkbox"
                checked={userConfirmed}
                onChange={(e) => setUserConfirmed(e.target.checked)}
              />
              <span className="text-xs">
                我已核对以上发送内容、概念范围与费用承担方，同意发起本次单轮 AI 生成
              </span>
            </label>
          )}

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {studio.aiReady && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || selectedTitles.length === 0 || !userConfirmed}
                onClick={() => void runByokGenerate()}
              >
                <IconCompass size={14} />
                {busy ? "正在生成…" : "一键用 AI 生成笔记与习题"}
              </button>
            )}
            <button
              type="button"
              className={studio.aiReady ? "btn btn-sm" : "btn btn-primary btn-sm"}
              disabled={busy || selectedTitles.length === 0}
              onClick={() => void runOfflineGenerate()}
            >
              纯离线本地快速提炼
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || selectedTitles.length === 0}
              onClick={() => void copyPromptForWebAi()}
            >
              <IconNotebook size={14} />
              复制指令去 DeepSeek / 豆包 / Kimi
            </button>
            {!studio.aiReady && (
              <Link href="/tools?section=byok" className="btn btn-ghost btn-sm">
                接上我的 AI 账号
              </Link>
            )}
          </div>

          {showPasteImport && (
            <div className="stack-sm" style={{ paddingTop: 6, borderTop: "1px solid var(--line)" }}>
              <strong className="text-xs">粘贴网页版 AI 生成的结果，自动转成标准化笔记与可练题库</strong>
              <textarea
                id="ai-paste-import"
                className="textarea"
                style={{ minHeight: 110 }}
                value={aiRawOutput}
                onChange={(e) => setAiRawOutput(e.target.value)}
                placeholder="把 DeepSeek / 豆包 / Kimi 返回的 JSON 或文字直接粘贴在这里…"
              />
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !aiRawOutput.trim()}
                  onClick={() => void runImportAiOutput()}
                >
                  解析 AI 结果并预览
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowPasteImport(false)}
                >
                  收起
                </button>
              </div>
            </div>
          )}

          {promptText && (
            <Disclosure summary="查看将发给 AI 的完整生成指令（透明检视）">
              <pre
                className="text-xs"
                style={{
                  whiteSpace: "pre-wrap",
                  margin: 0,
                  maxHeight: 220,
                  overflowY: "auto",
                  lineHeight: 1.55,
                }}
              >
                {promptText}
              </pre>
            </Disclosure>
          )}
        </section>
      )}

      {/* 步骤 3：生成结果预览、覆盖清单与一键入库开练 */}
      {draft && (
        <section className="section" aria-label="步骤三：预览标准化笔记与配套习题">
          <div className="section-head">
            <h2 className="section-title">③ 核对覆盖情况与生成结果</h2>
            <div className="row" style={{ gap: 6 }}>
              <Tag tone="success">
                标准化笔记 {draft.standardized_notes.length} 份
              </Tag>
              <Tag tone="primary">
                主观大题 {draft.subjective_exercises.length} 道
              </Tag>
              {draft.objective_exercises.length > 0 && (
                <Tag>客观选择题 {draft.objective_exercises.length} 道</Tag>
              )}
            </div>
          </div>

          {/* 覆盖与未覆盖清单（V2.5 §03 明确要求） */}
          <div className="coverage-grid">
            <div className="gen-card">
              <span className="text-xs" style={{ fontWeight: 650, color: "var(--success)" }}>
                已出题覆盖（{draft.coverage.covered_concepts.length}）
              </span>
              <p className="text-xs subtle" style={{ marginTop: 4 }}>
                {draft.coverage.covered_concepts.length > 0
                  ? draft.coverage.covered_concepts.join("、")
                  : "暂无"}
              </p>
            </div>
            <div className="gen-card">
              <span className="text-xs" style={{ fontWeight: 650, color: "var(--warn)" }}>
                尚未覆盖（{draft.coverage.uncovered_concepts.length}）
              </span>
              <p className="text-xs subtle" style={{ marginTop: 4 }}>
                {draft.coverage.uncovered_concepts.length > 0
                  ? draft.coverage.uncovered_concepts.join("、")
                  : "全部已勾选概念均已覆盖"}
              </p>
            </div>
          </div>

          {draft.coverage.conflicts_or_gaps.length > 0 && (
            <Callout tone="info" title="提示与补充说明">
              {draft.coverage.conflicts_or_gaps.map((g, i) => (
                <p key={i}>{g}</p>
              ))}
            </Callout>
          )}

          {/* 入库前 12 条心理学防幻觉自检闸门 */}
          {draftGuardAudit && (
            <div data-testid="note-studio-guard-audit" className="stack-xs">
              <Callout
                tone={draftGuardAudit.passed ? "success" : "warn"}
                title={
                  draftGuardAudit.passed
                    ? `入库前防幻觉自检通过 · ${draftGuardAudit.summaryLabel}`
                    : `入库前拦截到 ${draftGuardAudit.findings.length} 处心理学高危口误，建议先微调再入库`
                }
              >
                {draftGuardAudit.findings.length > 0 ? (
                  <div className="stack-sm" style={{ marginTop: 6 }}>
                    {draftGuardAudit.findings.map((f) => (
                      <div key={f.ruleId} className="stack-xs">
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          <Tag tone={f.severity === "high" ? "danger" : "warn"}>
                            {f.ruleId} · {f.discipline}
                          </Tag>
                          <strong className="text-xs">{f.title}</strong>
                        </div>
                        <span className="text-xs subtle">命中片段：「{f.matchedSnippet}」</span>
                        <span className="text-xs muted">准确纠偏：{f.correction}</span>
                      </div>
                    ))}
                    <div className="row" style={{ gap: 8, marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={guardRechecking}
                        onClick={() => void recheckDraftGuard()}
                      >
                        {guardRechecking ? "核查中…" : "重新核查修改后的草稿"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs muted">
                    已核查 12 条心理学常见幻觉、小样本伪精确预测与无焦虑底线，可放心保存到个人题库。
                  </p>
                )}
              </Callout>
            </div>
          )}

          {/* 标准化笔记预览（支持入库前微调） */}
          <div className="stack-sm">
            <strong className="text-xs subtle">生成的标准化笔记（点击「微调」可先修改措辞，入库后同步进入「考点速查」与个人笔记）</strong>
            {draft.standardized_notes.map((n, idx) => (
              <article key={idx} className="gen-card gen-card-soft stack-xs">
                <div className="row-between">
                  <strong className="text-sm">{n.concept_title}</strong>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditingNoteIdx(editingNoteIdx === idx ? null : idx)}
                    >
                      {editingNoteIdx === idx ? "完成微调" : "微调"}
                    </button>
                    <Tag tone="primary">标准化速查卡</Tag>
                  </div>
                </div>
                {editingNoteIdx === idx ? (
                  <textarea
                    className="textarea"
                    style={{ minHeight: 84 }}
                    value={n.summary_3min}
                    onChange={(e) => updateDraftNoteSummary(idx, e.target.value)}
                  />
                ) : (
                  <p className="text-sm">
                    <InlineMathText text={n.summary_3min} />
                  </p>
                )}
                {n.conditions.length > 0 && (
                  <p className="text-xs subtle">
                    <strong>成立条件：</strong>
                    {n.conditions.join("；")}
                  </p>
                )}
                {n.boundaries.length > 0 && (
                  <p className="text-xs subtle">
                    <strong>边界与易混点：</strong>
                    {n.boundaries.join("；")}
                  </p>
                )}
              </article>
            ))}
          </div>

          {/* 配套习题预览（支持入库前微调题干与答案） */}
          <div className="stack-sm">
            <strong className="text-xs subtle">生成的配套习题（保存后点任意一题即可直接进入练习页作答）</strong>
            {draft.subjective_exercises.map((q, idx) => (
              <div key={idx} className="gen-card gen-card-soft stack-xs">
                <div className="row-between">
                  <Tag tone="primary">主观大题 {idx + 1}</Tag>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="text-xs subtle">
                      {q.rubric_points.length} 个采分点
                      {q.retest_variant ? " · 附新情境复测变式" : ""}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditingSubjIdx(editingSubjIdx === idx ? null : idx)}
                    >
                      {editingSubjIdx === idx ? "完成微调" : "微调题干/答案"}
                    </button>
                  </div>
                </div>
                {editingSubjIdx === idx ? (
                  <div className="stack-xs">
                    <label className="stack-xs">
                      <span className="text-xs subtle">题干</span>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 70 }}
                        value={q.stem}
                        onChange={(e) => updateDraftSubj(idx, { stem: e.target.value })}
                      />
                    </label>
                    <label className="stack-xs">
                      <span className="text-xs subtle">参考答案</span>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 70 }}
                        value={q.reference_answer}
                        onChange={(e) => updateDraftSubj(idx, { reference_answer: e.target.value })}
                      />
                    </label>
                  </div>
                ) : (
                  <p className="text-sm">
                    <InlineMathText text={q.stem} />
                  </p>
                )}
                <p className="text-xs subtle">
                  采分点：{q.rubric_points.map((r) => r.title).join(" / ")}
                </p>
              </div>
            ))}
            {draft.objective_exercises.map((q, idx) => (
              <div key={idx} className="gen-card gen-card-soft stack-xs">
                <div className="row-between">
                  <Tag>客观选择题 {idx + 1}</Tag>
                  <span className="text-xs subtle">答案：{q.correct_option}</span>
                </div>
                <p className="text-sm">
                  <InlineMathText text={q.stem} />
                </p>
              </div>
            ))}
          </div>

          <div className="row-between" style={{ flexWrap: "wrap", gap: 10 }}>
            {savedQids.length === 0 ? (
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void saveToLibrary()}
                >
                  保存到我的笔记与练习题库
                  <IconArrowRight size={15} />
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={exportDraftMarkdown}
                >
                  下载标准化笔记 (.md)
                </button>
              </div>
            ) : (
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <Tag tone="success">已保存入库（{savedQids.length} 道题可练）</Tag>
                <Link
                  href={`/practice?question_id=${encodeURIComponent(savedQids[0])}`}
                  className="btn btn-primary btn-sm"
                >
                  立即闭卷练第 1 题
                  <IconArrowRight size={14} />
                </Link>
                <button type="button" className="btn btn-sm" onClick={exportDraftMarkdown}>
                  下载笔记 (.md)
                </button>
                <Link href="/practice/print" className="btn btn-sm">
                  <IconPrinter size={14} />
                  导出 PDF / Word
                </Link>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 已保存的个人自建笔记题组 */}
      <section className="surface surface-pad stack" aria-label="我已生成的笔记与题组">
        <div className="row-between">
          <strong className="text-sm">我已生成的标准化笔记与题组（{studio.savedSets.length}）</strong>
          {studio.savedSets.length > 0 && (
            <Link href="/practice" className="btn btn-ghost btn-sm">
              去练习中心筛选开练
            </Link>
          )}
        </div>
        {studio.savedSets.length === 0 ? (
          <EmptyState
            art="notes"
            title="还没有自建笔记题组"
            description="在上方上传或粘贴你的笔记，几秒就能生成标准化速查笔记和配套习题，选中一道即可直接进入练习页。"
          />
        ) : (
          <div className="directory-list">
            {studio.savedSets.map((s) => (
              <div key={s.concept_id} className="directory-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong className="text-sm">{s.title}</strong>
                    <Tag>{s.chapter}</Tag>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {s.subjective_questions[0] && (
                      <Link
                        href={`/practice?question_id=${encodeURIComponent(s.subjective_questions[0].question_id)}`}
                        className="btn btn-primary btn-sm"
                      >
                        去闭卷练这道题
                        <IconArrowRight size={13} />
                      </Link>
                    )}
                    {s.objective_questions.length > 0 && (
                      <Link href="/practice?mode=objective" className="btn btn-sm">
                        练客观题（{s.objective_questions.length}）
                      </Link>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => exportSavedSetMarkdown(s)}
                    >
                      导出 .md
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`删除自建题组：${s.title}`}
                      onClick={() => void deleteSavedSet(s.concept_id)}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                </div>
                <p className="text-xs subtle">{s.summary_3min.slice(0, 120)}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <Toast message={toast.message} />
    </div>
  );
}
