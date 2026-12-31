"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { WorkflowContextBar } from "@/components/ui/WorkflowContextBar";
import { MockExamRunner } from "@/components/practice/MockExamRunner";
import { HEALTH_REFRESH_EVENT } from "@/components/NavShell";
import {
  IconArrowRight,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconEye,
  IconFocus,
  IconHelp,
  IconNotebook,
  IconPrinter,
  IconQr,
  IconTimer,
  IconX,
} from "@/components/ui/Icons";
import { InlineMathText } from "@/components/MathFormula";
import {
  ERROR_TAGS,
  ERROR_TAG_LABELS,
  cleanText,
  countChars,
  fmtDateTime,
  fmtDuration,
  isDemoText,
  isTypingTarget,
  parseObjectiveOption,
  type ErrorTag,
} from "@/lib/display";

interface QuestionSummary {
  question_id: string;
  pack_id: string;
  pack_title?: string;
  concept_id: string;
  chapter?: string;
  concept_title?: string;
  is_user_generated?: boolean;
  family_id: string;
  role: string;
  question_version: string;
  rubric_version: string;
  stem: string;
  outline_hints: string[];
}

interface SelectedQuestion extends QuestionSummary {
  reference_answer: string;
  pack_version?: string;
}

interface RubricPoint {
  id: string;
  stable_point_id: string;
  title: string;
  rule_text: string;
  weight: number | null;
  required: boolean;
  accept_examples: string[];
  reject_examples: string[];
  evidence_locator: string;
  remediation_text: string;
}

interface DraftData {
  input_mode: "full_text" | "outline";
  answer_text: string;
  hint_used: boolean;
  seen_before: boolean;
  highlights: string[];
  strikethroughs: string[];
  updated_at: number;
}

interface ObjectiveQuestionItem {
  question_id: string;
  question_version: string;
  pack_id: string;
  pack_version: string;
  pack_title?: string;
  concept_id: string;
  chapter: string;
  concept_title: string;
  stem: string;
  options: string[];
  correct_option: string;
  reference_answer: string;
  wrong_count: number;
  is_user_generated?: boolean;
}

interface PracticePackSummary {
  pack_id: string;
  title: string;
  is_user_generated: boolean;
  subjective_count: number;
  objective_count: number;
}

interface PracticeSnapshotData {
  now: number;
  packs?: PracticePackSummary[];
  questions: QuestionSummary[];
  practicedQuestionIds?: string[];
  latestDraft?: {
    question_id: string;
    updated_at: number;
    preview: string;
    char_count: number;
  } | null;
  objectiveQuestions?: ObjectiveQuestionItem[];
  selected: SelectedQuestion | null;
  rubrics: RubricPoint[];
  activeSchedule: Record<string, unknown> | null;
  scopeBoundary: string | null;
  draft: DraftData | null;
  pointReminders: Record<string, string>;
}

type PracticePhase = "select" | "practice" | "result";

interface SubjectiveSessionRecord {
  question_id: string;
  stem: string;
  concept_id: string;
  hit: number;
  missed: number;
  pending: number;
  total: number;
}

type Verdict = "hit" | "missed" | "pending";

interface JudgeResponse {
  judge_source: string;
  attempt_is_effective_independent: boolean;
  summary: {
    mode: "conservative_interval" | "exact_weighted" | "counts_only";
    totalScore: number | null;
    maxPossibleScore: number | null;
    interval: [number, number] | null;
    counts: { hit: number; missed: number; pending: number; total: number };
    pendingPointIds: string[];
  };
  remediations: Array<{
    stable_point_id: string;
    title: string;
    verdict: string;
    evidence_locator: string;
    remediation_text: string;
  }>;
  scheduled: Array<{
    stable_point_id: string;
    title: string;
    source: string;
    status: string;
    windowStartAt: number;
    windowEndAt: number;
    dueAt: number;
  }>;
}

const VERDICTS: Array<{ value: Verdict; label: string; key: string }> = [
  { value: "hit", label: "命中", key: "1" },
  { value: "missed", label: "遗漏", key: "2" },
  { value: "pending", label: "待核", key: "3" },
];

function VerdictIcon({ v }: { v: Verdict }) {
  if (v === "hit") return <IconCheck size={13} />;
  if (v === "missed") return <IconX size={13} />;
  return <IconHelp size={13} />;
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function initVerdictMap(rubrics: RubricPoint[]): Record<string, Verdict> {
  const out: Record<string, Verdict> = {};
  for (const r of rubrics) out[r.stable_point_id] = "hit";
  return out;
}

const HINT_STOPWORDS = new Set([
  "说明", "指出", "区分", "写出", "分析", "结合", "正确", "表述", "影响", "以及", "及其", "不同", "条件", "边界", "概念", "基本", "关系", "主要",
]);

/** 纯本地确定性关键词预检提示：仅作核对参考，绝不替考生自动判定。 */
function estimatePointMention(answerText: string, rubric: RubricPoint): boolean {
  const normAns = answerText.replace(/\s+/g, "").toLowerCase();
  if (normAns.length < 6) return false;
  const titleClean = rubric.title.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
  if (titleClean.length >= 2 && normAns.includes(titleClean)) return true;
  // 提取标题与规则中的 2 字中文片段或英文词元进行轻量重合预检
  const cjkChunks = `${rubric.title} ${rubric.rule_text}`.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  const bigrams = new Set<string>();
  for (const chunk of cjkChunks) {
    for (let i = 0; i <= chunk.length - 2; i += 1) {
      const bg = chunk.slice(i, i + 2);
      if (!HINT_STOPWORDS.has(bg)) bigrams.add(bg);
    }
  }
  let hits = 0;
  for (const bg of bigrams) {
    if (normAns.includes(bg)) {
      hits += 1;
      if (hits >= 3) return true;
    }
  }
  return false;
}

function renderAnnotatedStem(
  stem: string,
  highlights: string[],
  strikethroughs: string[],
) {
  const tokens = [
    ...highlights.map((t) => ({ text: t, type: "mark" as const })),
    ...strikethroughs.map((t) => ({ text: t, type: "strike" as const })),
  ].filter((t) => t.text.trim().length > 0);

  if (tokens.length === 0) return stem;

  // Non-overlapping sequential split for clean safe rendering
  const segments: Array<{ text: string; type: "plain" | "mark" | "strike" }> = [
    { text: stem, type: "plain" },
  ];
  for (const tok of tokens) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.type !== "plain") continue;
      const pos = seg.text.indexOf(tok.text);
      if (pos < 0) continue;
      const before = seg.text.slice(0, pos);
      const after = seg.text.slice(pos + tok.text.length);
      const next: Array<{ text: string; type: "plain" | "mark" | "strike" }> = [];
      if (before) next.push({ text: before, type: "plain" });
      next.push({ text: tok.text, type: tok.type });
      if (after) next.push({ text: after, type: "plain" });
      segments.splice(i, 1, ...next);
      break;
    }
  }

  return segments.map((s, idx) =>
    s.type === "mark" ? (
      <mark key={idx} className="stem-mark">
        {s.text}
      </mark>
    ) : s.type === "strike" ? (
      <span key={idx} className="stem-strike">
        {s.text}
      </span>
    ) : (
      <span key={idx}>{s.text}</span>
    ),
  );
}

export function PracticeClient({
  initialData,
  initialQuestionId,
  initialScheduleId,
  initialPracticeMode = "subjective",
  initialFrom = null,
}: {
  initialData: PracticeSnapshotData;
  initialQuestionId: string | null;
  initialScheduleId: string | null;
  initialPracticeMode?: "subjective" | "objective";
  initialFrom?: string | null;
}) {
  const [phase, setPhase] = useState<PracticePhase>(() =>
    initialQuestionId || initialScheduleId || initialPracticeMode === "objective"
      ? "practice"
      : "select",
  );
  const [practiceMode, setPracticeMode] = useState<"subjective" | "objective" | "mock">(
    initialScheduleId ? "subjective" : initialPracticeMode,
  );
  const [mockPreset, setMockPreset] = useState<"mini" | "standard" | "full">("mini");
  const [questions, setQuestions] = useState<QuestionSummary[]>(initialData.questions ?? []);
  const [practicedIds, setPracticedIds] = useState<string[]>(initialData.practicedQuestionIds ?? []);
  const [objectiveQuestions, setObjectiveQuestions] = useState<ObjectiveQuestionItem[]>(
    initialData.objectiveQuestions ?? [],
  );
  const [packs] = useState<PracticePackSummary[]>(initialData.packs ?? []);
  // 练习中心筛选状态
  const [packFilter, setPackFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "unpracticed" | "wrong">("all");
  const [chapterFilter, setChapterFilter] = useState<string>("");
  const [countLimit, setCountLimit] = useState<number>(0); // 0 = 全部
  const [sessionQuestionIds, setSessionQuestionIds] = useState<string[] | null>(null);
  const [subjSessionItems, setSubjSessionItems] = useState<SubjectiveSessionRecord[]>([]);

  const [objWrongOnly, setObjWrongOnly] = useState(false);
  const [objIdx, setObjIdx] = useState(0);
  const [objAnswers, setObjAnswers] = useState<Record<string, { picked: string; correct: boolean; explanation: string }>>({});
  const objectiveRequests = useRef(new Set<string>());
  const [objEliminated, setObjEliminated] = useState<Record<string, string[]>>({});
  const [savedObjNotes, setSavedObjNotes] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<SelectedQuestion | null>(initialData.selected ?? null);
  const [rubrics, setRubrics] = useState<RubricPoint[]>(initialData.rubrics ?? []);
  const [activeSchedule, setActiveSchedule] = useState<Record<string, unknown> | null>(
    initialData.activeSchedule ?? null,
  );
  const [scopeBoundary, setScopeBoundary] = useState<string | null>(initialData.scopeBoundary ?? null);

  const [inputMode, setInputMode] = useState<"full_text" | "outline">(
    initialData.draft?.input_mode ?? "full_text",
  );
  const [answerText, setAnswerText] = useState(initialData.draft?.answer_text ?? "");
  const [highlights, setHighlights] = useState<string[]>(initialData.draft?.highlights ?? []);
  const [strikethroughs, setStrikethroughs] = useState<string[]>(
    initialData.draft?.strikethroughs ?? [],
  );
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(
    initialData.draft?.updated_at ?? null,
  );
  const [showOutlineHints, setShowOutlineHints] = useState(false);

  const [submissionId, setSubmissionId] = useState<string>(() => makeUuid());
  const [startedAt, setStartedAt] = useState<number>(() => initialData.now ?? Date.now());
  const [localStart, setLocalStart] = useState<number>(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [firstAnswerViewedAt, setFirstAnswerViewedAt] = useState<number | null>(null);
  const [hintUsed, setHintUsed] = useState(Boolean(initialData.draft?.hint_used));
  const [seenBefore, setSeenBefore] = useState(Boolean(initialData.draft?.seen_before));
  const [showAnswer, setShowAnswer] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [allowRevise, setAllowRevise] = useState(false);

  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [attemptMeta, setAttemptMeta] = useState<{
    is_effective_independent: boolean;
    attempt_role: string;
  } | null>(null);
  const [conflictInfo, setConflictInfo] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>(() =>
    initVerdictMap(initialData.rubrics ?? []),
  );
  const [reviewedPoints, setReviewedPoints] = useState<Record<string, boolean>>({});
  const [excerpts, setExcerpts] = useState<Record<string, string>>({});
  const [errorTags, setErrorTags] = useState<Record<string, ErrorTag | null>>({});
  const [reminders, setReminders] = useState<Record<string, string>>(
    initialData.pointReminders ?? {},
  );
  const [expandedRow, setExpandedRow] = useState<Record<string, boolean>>({});
  const [activeRow, setActiveRow] = useState(0);
  const [judgeResult, setJudgeResult] = useState<JudgeResponse | null>(null);
  const [busy, setBusy] = useState(false);

  // Assisted append rewrite state after judgment
  const [appendText, setAppendText] = useState("");
  const [appendSaved, setAppendSaved] = useState(false);

  const toast = useToast();
  const checkRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const loadQuestion = useCallback(async (questionId?: string | null, scheduleId?: string | null) => {
    const qs = new URLSearchParams();
    if (questionId) qs.set("question_id", questionId);
    if (scheduleId) qs.set("schedule_id", scheduleId);
    const res = await fetch(`/api/practice/questions?${qs.toString()}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as PracticeSnapshotData;
    setQuestions(data.questions ?? []);
    if (data.practicedQuestionIds) setPracticedIds(data.practicedQuestionIds);
    if (data.objectiveQuestions) setObjectiveQuestions(data.objectiveQuestions);
    setSelected(data.selected ?? null);
    setRubrics(data.rubrics ?? []);
    setActiveSchedule(data.activeSchedule ?? null);
    setScopeBoundary(data.scopeBoundary ?? null);
    setStartedAt(data.now ?? Date.now());
    setLocalStart(Date.now());
    setElapsed(0);
    setSubmissionId(makeUuid());
    setAttemptId(null);
    setAttemptMeta(null);
    setJudgeResult(null);
    setShowAnswer(false);
    setShowOutlineHints(false);
    setFirstAnswerViewedAt(null);
    setConflictInfo(null);
    setErrorMsg(null);
    setAllowRevise(false);
    setActiveRow(0);
    setAppendText("");
    setAppendSaved(false);

    // Restore server draft if present
    setInputMode(data.draft?.input_mode ?? "full_text");
    setAnswerText(data.draft?.answer_text ?? "");
    setHintUsed(Boolean(data.draft?.hint_used));
    setSeenBefore(Boolean(data.draft?.seen_before));
    setHighlights(data.draft?.highlights ?? []);
    setStrikethroughs(data.draft?.strikethroughs ?? []);
    setDraftSavedAt(data.draft?.updated_at ?? null);

    setVerdicts(initVerdictMap(data.rubrics ?? []));
    setReviewedPoints({});
    setExcerpts({});
    setErrorTags({});
    setReminders(data.pointReminders ?? {});
    setExpandedRow({});
  }, []);

  // Re-sync if URL params change
  useEffect(() => {
    if (
      initialQuestionId !== (initialData.selected?.question_id ?? null) &&
      initialQuestionId
    ) {
      void loadQuestion(initialQuestionId, initialScheduleId);
    }
  }, [initialQuestionId, initialScheduleId, initialData.selected?.question_id, loadQuestion]);

  // Auto-save lossless draft (debounced 400ms) while editing before submit
  useEffect(() => {
    if (!selected || attemptId) return;
    const hasContent =
      answerText.trim().length > 0 ||
      highlights.length > 0 ||
      strikethroughs.length > 0;
    if (!hasContent && !hintUsed && !seenBefore) return;

    const timer = setTimeout(() => {
      void fetch("/api/practice/draft", {
        method: "PUT",
        keepalive: !hasContent,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: selected.question_id,
          schedule_id: activeSchedule ? String(activeSchedule.schedule_id) : null,
          input_mode: inputMode,
          answer_text: answerText,
          hint_used: hintUsed,
          seen_before: seenBefore,
          highlights,
          strikethroughs,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.draft?.updated_at) setDraftSavedAt(d.draft.updated_at);
        })
        .catch(() => {});
    }, hasContent ? 400 : 0);
    return () => clearTimeout(timer);
  }, [
    selected,
    attemptId,
    activeSchedule,
    inputMode,
    answerText,
    hintUsed,
    seenBefore,
    highlights,
    strikethroughs,
  ]);

  // 诚实闭卷计时：仅在当前标签页可见时推进，切出查别处自动暂停
  useEffect(() => {
    if (attemptId) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") {
        setElapsed((s) => s + 1);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [localStart, attemptId]);

  // 专注模式
  useEffect(() => {
    const el = document.documentElement;
    if (focusMode) el.setAttribute("data-focus", "on");
    else el.removeAttribute("data-focus");
    return () => el.removeAttribute("data-focus");
  }, [focusMode]);

  const visibleObjectives = useMemo(() => {
    if (!objWrongOnly) return objectiveQuestions;
    return objectiveQuestions.filter(
      (q) => q.wrong_count > 0 || (objAnswers[q.question_id] && !objAnswers[q.question_id].correct),
    );
  }, [objectiveQuestions, objWrongOnly, objAnswers]);

  const displayObjQuestions = useMemo(() => {
    if (sessionQuestionIds && practiceMode === "objective") {
      const filtered = visibleObjectives.filter((q) =>
        sessionQuestionIds.includes(q.question_id),
      );
      if (filtered.length > 0) return filtered;
      if (objWrongOnly) return [];
    }
    return visibleObjectives;
  }, [visibleObjectives, sessionQuestionIds, practiceMode, objWrongOnly]);

  const activeObj = displayObjQuestions[objIdx] ?? displayObjQuestions[0] ?? null;
  const objDoneCount = Object.keys(objAnswers).length;
  const objCorrectCount = Object.values(objAnswers).filter((a) => a.correct).length;

  const answerObjective = useCallback(
    async (q: ObjectiveQuestionItem, letter: string) => {
      const pending = objectiveRequests.current;
      if (pending.has(q.question_id)) return;
      pending.add(q.question_id);
      const normPicked = letter.trim().toUpperCase().slice(0, 1);
      try {
        const res = await fetch("/api/practice/objective", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question_id: q.question_id,
            question_version: q.question_version,
            pack_version: q.pack_version,
            picked_option: normPicked,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.show(data.error || "提交选择题失败，请重试");
          return;
        }
        setObjAnswers((prev) => ({
          ...prev,
          [q.question_id]: { picked: data.picked_option, correct: data.correct, explanation: data.explanation },
        }));
        if (!data.correct) {
          setObjectiveQuestions((prev) =>
            prev.map((item) =>
              item.question_id === q.question_id
                ? { ...item, wrong_count: item.wrong_count + 1 }
                : item,
            ),
          );
        }
      } catch {
        toast.show("提交选择题失败，请重试");
      } finally {
        pending.delete(q.question_id);
      }
    },
    [toast],
  );

  const saveObjectiveWrongNote = useCallback(
    async (q: ObjectiveQuestionItem, picked: string) => {
      if (savedObjNotes[q.question_id]) return;
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          concept_id: q.concept_id,
          title: `客观错题：${q.concept_title}`,
          content: `题干：${cleanText(q.stem)}\n我选了：${picked}｜正确答案：${q.correct_option}\n解析：${q.reference_answer}`,
        }),
      });
      if (res.ok) {
        setSavedObjNotes((prev) => ({ ...prev, [q.question_id]: true }));
        toast.show("已存为个人错题笔记，可在学习页或「上传笔记生题」复用");
      }
    },
    [savedObjNotes, toast],
  );

  // Objective quiz keyboard shortcuts: A/B/C/D answer, ArrowRight / Enter next
  useEffect(() => {
    if (phase !== "practice" || practiceMode !== "objective" || !activeObj) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toUpperCase();
      if (
        ["A", "B", "C", "D"].includes(key) &&
        activeObj.options.some((o, idx) => parseObjectiveOption(o, idx).letter === key)
      ) {
        e.preventDefault();
        void answerObjective(activeObj, key);
        return;
      }
      if ((e.key === "ArrowRight" || e.key === "Enter") && objAnswers[activeObj.question_id]) {
        e.preventDefault();
        setObjIdx((i) =>
          displayObjQuestions.length > 0 ? (i + 1) % displayObjQuestions.length : 0,
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, practiceMode, activeObj, objAnswers, displayObjQuestions.length, answerObjective]);

  const judging = practiceMode === "subjective" && Boolean(attemptId) && !judgeResult;

  // Gradescope keyboard workflow: J/K, 1/2/3, E (excerpt), N (personal reminder)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && focusMode && !isTypingTarget(e.target)) {
        setFocusMode(false);
        return;
      }
      if (!judging || rubrics.length === 0) return;
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

      const v = VERDICTS.find((x) => x.key === e.key);
      if (v) {
        e.preventDefault();
        const point = rubrics[activeRow];
        if (!point) return;
        setVerdicts((prev) => ({ ...prev, [point.stable_point_id]: v.value }));
        setReviewedPoints((prev) => ({ ...prev, [point.stable_point_id]: true }));
        setActiveRow((i) => Math.min(rubrics.length - 1, i + 1));
        return;
      }
      const lower = e.key.toLowerCase();
      if (e.key === "ArrowDown" || lower === "j") {
        e.preventDefault();
        setActiveRow((i) => Math.min(rubrics.length - 1, i + 1));
      } else if (e.key === "ArrowUp" || lower === "k") {
        e.preventDefault();
        setActiveRow((i) => Math.max(0, i - 1));
      } else if (lower === "e") {
        e.preventDefault();
        const pt = rubrics[activeRow];
        if (!pt) return;
        setExpandedRow((p) => ({ ...p, [pt.stable_point_id]: true }));
        requestAnimationFrame(() => {
          document.getElementById(`excerpt-${pt.stable_point_id}`)?.focus();
        });
      } else if (lower === "n") {
        e.preventDefault();
        const pt = rubrics[activeRow];
        if (!pt) return;
        setExpandedRow((p) => ({ ...p, [pt.stable_point_id]: true }));
        requestAnimationFrame(() => {
          document.getElementById(`reminder-${pt.stable_point_id}`)?.focus();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [judging, rubrics, activeRow, focusMode]);

  useEffect(() => {
    if (!judging) return;
    const activeEl = checkRef.current?.querySelector('.rubric-row[data-active="true"]') as HTMLElement | null;
    activeEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [judging, activeRow]);

  useEffect(() => {
    if (judgeResult) summaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [judgeResult]);

  const verdictCounts = useMemo(() => {
    const c = { hit: 0, missed: 0, pending: 0 };
    for (const r of rubrics) c[verdicts[r.stable_point_id] ?? "hit"] += 1;
    return c;
  }, [rubrics, verdicts]);

  // Live conservative simulation interval preview while grading
  const livePreviewLabel = useMemo(() => {
    const allWeighted =
      rubrics.length > 0 && rubrics.every((r) => typeof r.weight === "number" && r.weight > 0);
    if (!allWeighted) {
      return `命中 ${verdictCounts.hit} · 遗漏 ${verdictCounts.missed} · 待核 ${verdictCounts.pending}`;
    }
    let confirmed = 0;
    let pendingSum = 0;
    let maxTotal = 0;
    for (const r of rubrics) {
      const w = r.weight as number;
      maxTotal += w;
      const v = verdicts[r.stable_point_id] ?? "hit";
      if (v === "hit") confirmed += w;
      else if (v === "pending") pendingSum += w;
    }
    if (pendingSum > 0) return `预估保守区间 ${confirmed}–${confirmed + pendingSum} / ${maxTotal}`;
    return `预估 ${confirmed} / ${maxTotal} 分`;
  }, [rubrics, verdicts, verdictCounts]);

  const answerSentences = useMemo(
    () =>
      answerText
        .split(/(?<=[。！？；\n])/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    [answerText],
  );

  function onEditAnswer(nextText: string) {
    setAnswerText(nextText);
    if (!attemptId) setSubmissionId(makeUuid());
  }

  function applyStemAnnotation(kind: "highlight" | "strike") {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (!sel || sel.length < 2) {
      toast.show("请先用鼠标在题干中选中 2 个字以上的词句");
      return;
    }
    if (kind === "highlight") {
      setHighlights((prev) => (prev.includes(sel) ? prev : [...prev, sel]));
    } else {
      setStrikethroughs((prev) => (prev.includes(sel) ? prev : [...prev, sel]));
    }
  }

  function revealAnswerEarly() {
    if (showAnswer) return;
    setShowAnswer(true);
    if (firstAnswerViewedAt === null && !attemptId) {
      setFirstAnswerViewedAt(Date.now());
      setHintUsed(true);
    }
  }

  async function submitAttempt(keepSameSubmissionId = false) {
    if (!selected || busy) return;
    if (!keepSameSubmissionId && (attemptId || answerText.trim().length === 0)) return;
    setBusy(true);
    setConflictInfo(null);
    setErrorMsg(null);
    const sid = keepSameSubmissionId ? submissionId : submissionId || makeUuid();
    try {
      const res = await fetch("/api/practice/attempt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: selected.question_id,
          question_version: selected.question_version,
          pack_version: selected.pack_version,
          rubric_version: selected.rubric_version,
          attempt_role: activeSchedule ? "retest" : "initial",
          input_mode: inputMode,
          answer_text: answerText,
          submission_id: sid,
          started_at: startedAt,
          first_answer_viewed_at: firstAnswerViewedAt,
          hint_used: hintUsed,
          seen_before: seenBefore,
          status: "submitted",
          schedule_id: activeSchedule ? String(activeSchedule.schedule_id) : null,
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.conflict) {
        setConflictInfo(data.error || "同一份草稿出现了不同版本，两份都已保留。");
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.error || "提交失败，请稍后重试");
        return;
      }
      setAttemptId(data.attempt_id);
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      setAttemptMeta({
        is_effective_independent: Boolean(data.is_effective_independent),
        attempt_role: String(data.attempt_role),
      });
      setShowAnswer(true);
      setActiveRow(0);
      setDraftSavedAt(null);
      toast.show(
        data.idempotent
          ? "这份作答已经保存过，未重复记录"
          : data.is_effective_independent
            ? "已交卷，本次计入有效闭卷独答"
            : "已交卷，本次记作辅助练习",
      );
      requestAnimationFrame(() =>
        checkRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitJudgments(judgeSource: "self_eval" | "verified_rubric", forceCountsOnly = false) {
    if (!attemptId || !selected) return;
    setBusy(true);
    try {
      const res = await fetch("/api/practice/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attempt_id: attemptId,
          judge_source: judgeSource,
          force_counts_only: forceCountsOnly,
          points: rubrics.map((r) => ({
            stable_point_id: r.stable_point_id,
            verdict: verdicts[r.stable_point_id] ?? "pending",
            answer_excerpt: excerpts[r.stable_point_id] ?? "",
            error_tag:
              verdicts[r.stable_point_id] === "missed"
                ? (errorTags[r.stable_point_id] ?? null)
                : null,
            personal_reminder: reminders[r.stable_point_id],
          })),
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setJudgeResult(data);
        window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
        if (selected) {
          setSubjSessionItems((prev) => {
            const nextRec: SubjectiveSessionRecord = {
              question_id: selected.question_id,
              stem: selected.stem,
              concept_id: selected.concept_id,
              hit: data.summary?.counts?.hit ?? 0,
              missed: data.summary?.counts?.missed ?? 0,
              pending: data.summary?.counts?.pending ?? 0,
              total: data.summary?.counts?.total ?? rubrics.length,
            };
            const idx = prev.findIndex((p) => p.question_id === selected.question_id);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = nextRec;
              return copy;
            }
            return [...prev, nextRec];
          });
        }
        toast.show(judgeSource === "self_eval" ? "自评已记录，不影响正式掌握度" : "已核定，复测已自动安排");
      } else {
        setErrorMsg(data.error || "核对保存失败");
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitAssistedAppend() {
    if (!selected || !appendText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/practice/attempt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: selected.question_id,
          question_version: selected.question_version,
          pack_version: selected.pack_version,
          rubric_version: selected.rubric_version,
          attempt_role: "assisted_append",
          input_mode: "full_text",
          answer_text: appendText.trim(),
          submission_id: makeUuid(),
          started_at: Date.now() - 30_000,
          first_answer_viewed_at: Date.now() - 60_000,
          hint_used: true,
          seen_before: true,
          status: "submitted",
        }),
      });
      if (res.ok) {
        setAppendSaved(true);
        toast.show("当场补写已留痕（记作辅助巩固，不改写首答正式掌握度）");
      }
    } finally {
      setBusy(false);
    }
  }

  if (!selected) {
    return (
      <div className="page page-narrow">
        <div className="surface surface-pad">
          <EmptyState
            title="暂无可练习的题目"
            description="当前没有启用的内容包。请到「全局工具」挂载正式内容包，或重新启用示例内容包。"
            action={
              <Link href="/tools" className="btn btn-primary">
                前往全局工具
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const isRetest = Boolean(activeSchedule);
  const chars = countChars(answerText);
  const demo = isDemoText(selected.stem);
  const locked = Boolean(attemptId);

  const packChoices: PracticePackSummary[] =
    packs.length > 0
      ? packs
      : Array.from(
          new Map(
            [...questions, ...objectiveQuestions].map((q) => [
              q.pack_id,
              {
                pack_id: q.pack_id,
                title: q.pack_title || q.pack_id,
                is_user_generated: Boolean(q.is_user_generated),
                subjective_count: questions.filter((x) => x.pack_id === q.pack_id).length,
                objective_count: objectiveQuestions.filter((x) => x.pack_id === q.pack_id).length,
              },
            ]),
          ).values(),
        );
  const showPackFilter = packChoices.length > 1;
  const activePackMeta = packFilter !== "all" ? packChoices.find((p) => p.pack_id === packFilter) ?? null : null;

  const chapterOptionPool = (practiceMode === "subjective" ? questions : objectiveQuestions).filter(
    (q) => packFilter === "all" || q.pack_id === packFilter,
  );
  const chapterOptionsMap = new Map<string, string>();
  for (const q of chapterOptionPool) {
    const ch = q.chapter || "综合章节";
    const key = showPackFilter && packFilter === "all" ? `${q.pack_id}::${ch}` : ch;
    const label =
      showPackFilter && packFilter === "all"
        ? `${q.pack_title || q.pack_id} · ${ch}`
        : ch;
    if (!chapterOptionsMap.has(key)) chapterOptionsMap.set(key, label);
  }
  const availableChapters = [...chapterOptionsMap.entries()].map(([value, label]) => ({
    value,
    label,
  }));

  const matchesChapter = (q: { pack_id: string; chapter?: string }) => {
    if (!chapterFilter) return true;
    const ch = q.chapter || "综合章节";
    if (chapterFilter.includes("::")) {
      return `${q.pack_id}::${ch}` === chapterFilter;
    }
    return ch === chapterFilter;
  };

  const filteredSubjPool = questions.filter((q) => {
    if (packFilter !== "all" && q.pack_id !== packFilter) return false;
    if (statusFilter === "unpracticed" && practicedIds.includes(q.question_id)) return false;
    if (!matchesChapter(q)) return false;
    return true;
  });

  const filteredObjPool = objectiveQuestions.filter((q) => {
    if (packFilter !== "all" && q.pack_id !== packFilter) return false;
    if (statusFilter === "wrong" && q.wrong_count === 0) return false;
    if (!matchesChapter(q)) return false;
    return true;
  });

  const mockObjectivesPool = objectiveQuestions.filter(
    (q) => packFilter === "all" || q.pack_id === packFilter,
  );
  const mockSubjectivesPool = questions.filter(
    (q) => packFilter === "all" || q.pack_id === packFilter,
  );
  const mockScopeSuffix = activePackMeta ? ` · ${activePackMeta.title}` : showPackFilter ? " · 全部专题" : "";

  const mockPresetSpec =
    mockPreset === "mini"
      ? {
          label: `迷你卷${mockScopeSuffix}`,
          minutes: 15,
          objCount: Math.min(4, mockObjectivesPool.length),
          subjCount: Math.min(1, mockSubjectivesPool.length),
        }
      : mockPreset === "standard"
        ? {
            label: `标准卷${mockScopeSuffix}`,
            minutes: 30,
            objCount: Math.min(6, mockObjectivesPool.length),
            subjCount: Math.min(2, mockSubjectivesPool.length),
          }
        : {
            label: `全章卷${mockScopeSuffix}`,
            minutes: 45,
            objCount: Math.min(8, mockObjectivesPool.length),
            subjCount: Math.min(3, mockSubjectivesPool.length),
          };

  const activePoolCount =
    practiceMode === "mock"
      ? mockPresetSpec.objCount + mockPresetSpec.subjCount
      : practiceMode === "subjective"
        ? filteredSubjPool.length
        : filteredObjPool.length;
  const plannedSessionCount =
    practiceMode === "mock"
      ? activePoolCount
      : countLimit > 0
        ? Math.min(countLimit, activePoolCount)
        : activePoolCount;

  const sessionSubjQuestions =
    sessionQuestionIds && practiceMode === "subjective"
      ? questions.filter((q) => sessionQuestionIds.includes(q.question_id))
      : questions;
  const displaySubjQuestions =
    sessionSubjQuestions.length > 0 ? sessionSubjQuestions : questions;

  const currentIdx = displaySubjQuestions.findIndex((q) => q.question_id === selected.question_id);
  const prevQuestion = currentIdx > 0 ? displaySubjQuestions[currentIdx - 1] : null;
  const nextQuestion =
    currentIdx >= 0 && currentIdx < displaySubjQuestions.length - 1
      ? displaySubjQuestions[currentIdx + 1]
      : null;

  async function startPracticeSession() {
    if (practiceMode === "mock") {
      if (mockPresetSpec.objCount + mockPresetSpec.subjCount === 0) {
        toast.show("当前题库为空，无法组卷");
        return;
      }
      setPhase("practice");
      return;
    }
    if (practiceMode === "subjective") {
      const picked =
        countLimit > 0 ? filteredSubjPool.slice(0, countLimit) : filteredSubjPool;
      if (picked.length === 0) {
        toast.show("当前筛选条件下没有题目，请调整筛选范围");
        return;
      }
      setSessionQuestionIds(picked.map((q) => q.question_id));
      setSubjSessionItems([]);
      setPhase("practice");
      if (picked[0].question_id !== selected?.question_id) {
        await loadQuestion(picked[0].question_id, null);
      }
    } else {
      const picked =
        countLimit > 0 ? filteredObjPool.slice(0, countLimit) : filteredObjPool;
      if (picked.length === 0) {
        toast.show("当前筛选条件下没有客观选择题，请调整筛选范围");
        return;
      }
      setSessionQuestionIds(picked.map((q) => q.question_id));
      setObjAnswers({});
      setObjEliminated({});
      setObjIdx(0);
      setObjWrongOnly(false);
      setPhase("practice");
    }
  }

  // --- SELECT PHASE: 练习中心（对齐原版选题配置流） ---
  if (phase === "select" && !isRetest) {
    const practicedSubjCount = questions.filter((q) => practicedIds.includes(q.question_id)).length;
    const unpracticedSubjCount = Math.max(0, questions.length - practicedSubjCount);
    const wrongObjCount = objectiveQuestions.filter((q) => q.wrong_count > 0).length;
    const customCount =
      questions.filter((q) => q.is_user_generated).length +
      objectiveQuestions.filter((q) => q.is_user_generated).length;

    return (
      <div className="page page-narrow" data-testid="practice-select">
        <WorkspaceTabs
          ariaLabel="练习工作区"
          activeId="practice"
          tabs={[
            { id: "practice", label: "按题型练习", href: "/practice" },
            { id: "notes", label: "主题/笔记生题", href: "/study/notes" },
            { id: "print", label: "导出试卷", href: "/practice/print" },
          ]}
        />

        <PageHeader
          eyebrow="练习中心"
          title="选择今天的练习方式"
          description="先选择题型与范围，再进入纯净作答页；每次提交都会自动沉淀到复盘账本。"
          meta={
            customCount > 0 ? (
              <Tag tone="success">含我的笔记生题 {customCount} 题</Tag>
            ) : undefined
          }
        />

        {initialData.latestDraft && (
          <Callout
            tone="info"
            title="你有一道尚未交卷的闭卷草稿"
            action={
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={async () => {
                  setPracticeMode("subjective");
                  setSessionQuestionIds(null);
                  setPhase("practice");
                  await loadQuestion(initialData.latestDraft!.question_id, null);
                }}
              >
                继续上次草稿
                <IconArrowRight size={14} />
              </button>
            }
          >
            已写 {initialData.latestDraft.char_count} 字 · {cleanText(initialData.latestDraft.preview)}…
          </Callout>
        )}

        <section className="section">
          <div className="section-head">
            <h2 className="section-title">1. 选择题型</h2>
          </div>
          <div className="type-pick-grid" role="group" aria-label="选择题型">
            <button
              type="button"
              className="type-pick-card"
              aria-pressed={practiceMode === "subjective"}
              onClick={() => {
                setPracticeMode("subjective");
                setStatusFilter("all");
                setChapterFilter("");
              }}
            >
              <span className="type-pick-title row" style={{ gap: 6 }}>
                <IconNotebook size={15} />
                主观大题（闭卷默写）
              </span>
              <span className="type-pick-desc">
                合书写出核心观点与边界，交卷后左右双栏逐点核对，漏掉的点自动约 7 天后换新题复测。
              </span>
              <span className="type-pick-meta">
                未练新题 {unpracticedSubjCount} 题 · 已练 {practicedSubjCount} / {questions.length} 题
              </span>
            </button>

            <button
              type="button"
              className="type-pick-card"
              aria-pressed={practiceMode === "objective"}
              onClick={() => {
                setPracticeMode("objective");
                setStatusFilter("all");
                setChapterFilter("");
              }}
            >
              <span className="type-pick-title row" style={{ gap: 6 }}>
                <IconCheck size={15} />
                客观选择题（辨析刷题）
              </span>
              <span className="type-pick-desc">
                快速排查概念盲区，支持点 × 划掉干扰项与键盘直答，选错记提醒且不混淆主观正式掌握度。
              </span>
              <span className="type-pick-meta">
                共 {objectiveQuestions.length} 题 · 历史错题 {wrongObjCount} 题
              </span>
            </button>

            <button
              type="button"
              className="type-pick-card"
              aria-pressed={practiceMode === "mock"}
              onClick={() => {
                setPracticeMode("mock");
                setStatusFilter("all");
                setChapterFilter("");
              }}
            >
              <span className="type-pick-title row" style={{ gap: 6 }}>
                <IconTimer size={15} />
                章节小模考（合卷限时）
              </span>
              <span className="type-pick-desc">
                客观选择 + 主观大题合并成一套限时小卷，配分组答题卡、跳到未答与统一交卷核对。
              </span>
              <span className="type-pick-meta">
                15 / 30 / 45 分钟 · 主客观合卷
              </span>
            </button>
          </div>
        </section>

        <section className="practice-config-panel">
          <div className="row-between">
            <strong className="text-sm">
              {practiceMode === "mock" ? "2. 选择模考套卷规格" : "2. 选择范围与题量"}
            </strong>
            <span className="text-xs subtle num">
              {practiceMode === "mock"
                ? `${mockPresetSpec.objCount} 客 + ${mockPresetSpec.subjCount} 主 · 约 ${mockPresetSpec.minutes} 分钟`
                : `匹配 ${activePoolCount} 题`}
            </span>
          </div>

          {showPackFilter && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="text-xs subtle" style={{ minWidth: 56 }}>专题题库</span>
              <select
                aria-label="按内容包筛选题库"
                className="select select-sm"
                value={packFilter}
                onChange={(e) => {
                  setPackFilter(e.target.value);
                  setChapterFilter("");
                }}
              >
                <option value="all">全部专题（{packChoices.length} 个内容包）</option>
                {packChoices.map((pk) => (
                  <option key={pk.pack_id} value={pk.pack_id}>
                    {pk.title}（{pk.subjective_count} 主 / {pk.objective_count} 客）
                  </option>
                ))}
              </select>
            </div>
          )}

          {practiceMode === "mock" ? (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="text-xs subtle" style={{ minWidth: 56 }}>套卷规格</span>
              <Segmented
                ariaLabel="模考套卷规格"
                value={mockPreset}
                onChange={(v) => setMockPreset(v as "mini" | "standard" | "full")}
                items={[
                  { value: "mini", label: "迷你卷 · 15 分 (4客+1主)" },
                  { value: "standard", label: "标准卷 · 30 分 (6客+2主)" },
                  { value: "full", label: "全章卷 · 45 分 (8客+3主)" },
                ]}
              />
            </div>
          ) : (
            <>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="text-xs subtle" style={{ minWidth: 56 }}>筛选条件</span>
            {practiceMode === "subjective" ? (
              <Segmented
                ariaLabel="主观题筛选"
                value={statusFilter === "unpracticed" ? "unpracticed" : "all"}
                onChange={(v) => setStatusFilter(v as "all" | "unpracticed")}
                items={[
                  { value: "all", label: "全部题" },
                  { value: "unpracticed", label: "仅未练新题" },
                ]}
              />
            ) : (
              <Segmented
                ariaLabel="客观题筛选"
                value={statusFilter === "wrong" ? "wrong" : "all"}
                onChange={(v) => setStatusFilter(v as "all" | "wrong")}
                items={[
                  { value: "all", label: "全部题" },
                  { value: "wrong", label: "仅历史错题" },
                ]}
              />
            )}

            <select
              aria-label="按章节筛选"
              className="select select-sm"
              value={chapterFilter}
              onChange={(e) => setChapterFilter(e.target.value)}
            >
              <option value="">全部章节</option>
              {availableChapters.map((ch) => (
                <option key={ch.value} value={ch.value}>
                  {ch.label}
                </option>
              ))}
            </select>
          </div>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="text-xs subtle" style={{ minWidth: 56 }}>本轮题量</span>
            <Segmented
              ariaLabel="本轮题量"
              value={String(countLimit)}
              onChange={(v) => setCountLimit(Number(v))}
              items={[
                { value: "3", label: "3 题" },
                { value: "5", label: "5 题" },
                { value: "0", label: `全部 (${activePoolCount} 题)` },
              ]}
            />
          </div>

          {practiceMode === "subjective" && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="text-xs subtle" style={{ minWidth: 56 }}>作答方式</span>
              <Segmented
                ariaLabel="默认作答方式"
                value={inputMode}
                onChange={setInputMode}
                items={[
                  { value: "full_text", label: "完整作答" },
                  { value: "outline", label: "只列提纲" },
                ]}
              />
            </div>
          )}
            </>
          )}
        </section>

        <div className="row-between" style={{ flexWrap: "wrap", gap: 10 }}>
          <span className="text-xs subtle">
            {plannedSessionCount > 0
              ? practiceMode === "mock"
                ? `准备就绪：${mockPresetSpec.label}（${mockPresetSpec.objCount} 客观 + ${mockPresetSpec.subjCount} 主观，限时 ${mockPresetSpec.minutes} 分钟）`
                : `准备就绪：本轮共 ${plannedSessionCount} 道${practiceMode === "subjective" ? "主观大题" : "客观选择题"}`
              : "当前筛选下没有可练题目，请放宽条件。"}
          </span>
          <div className="row" style={{ gap: 8 }}>
            <Link href="/study/notes?mode=topic" className="btn">
              免笔记按主题出题
            </Link>
            <button
              type="button"
              className="btn btn-primary"
              disabled={plannedSessionCount === 0}
              onClick={() => void startPracticeSession()}
            >
              开始练习（{plannedSessionCount} 题）
              <IconArrowRight size={15} />
            </button>
          </div>
        </div>

        <Toast message={toast.message} />
      </div>
    );
  }

  // --- RESULT PHASE: 本轮结算页 ---
  if (phase === "result") {
    const isObjRes = practiceMode === "objective";
    const totalRes = isObjRes ? Object.keys(objAnswers).length : subjSessionItems.length;
    const objAcc = totalRes > 0 ? Math.round((objCorrectCount / totalRes) * 100) : 0;
    const subjHits = subjSessionItems.reduce((s, r) => s + r.hit, 0);
    const subjTotalPts = subjSessionItems.reduce((s, r) => s + r.total, 0);
    const subjPct = subjTotalPts > 0 ? Math.round((subjHits / subjTotalPts) * 100) : 0;
    const displayPct = isObjRes ? objAcc : subjPct;
    const circleTone = displayPct >= 80 ? "success" : displayPct >= 60 ? undefined : "warn";
    const wrongRetryIds = isObjRes
      ? displayObjQuestions
          .filter((q) => objAnswers[q.question_id] && !objAnswers[q.question_id].correct)
          .map((q) => q.question_id)
      : subjSessionItems.filter((r) => r.missed > 0).map((r) => r.question_id);

    async function retryWrongItems() {
      if (wrongRetryIds.length === 0) return;
      setSessionQuestionIds(wrongRetryIds);
      if (isObjRes) {
        setObjAnswers({});
        setObjEliminated({});
        setObjIdx(0);
        setObjWrongOnly(false);
        setPhase("practice");
      } else {
        setSubjSessionItems([]);
        setPhase("practice");
        await loadQuestion(wrongRetryIds[0], null);
      }
    }

    return (
      <div className="page page-narrow" data-testid="practice-result">
        <PageHeader
          eyebrow="练习结算"
          title="本轮练习完成"
          description={
            isObjRes
              ? `共作答 ${totalRes} 道客观题，答对 ${objCorrectCount} 题。`
              : `共完成 ${totalRes} 道主观大题核对，命中 ${subjHits} / ${subjTotalPts} 个采分点。`
          }
          actions={
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {wrongRetryIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn-soft"
                  onClick={() => void retryWrongItems()}
                >
                  只重练本轮错题（{wrongRetryIds.length} 题）
                  <IconArrowRight size={14} />
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSessionQuestionIds(null);
                  setPhase("select");
                }}
              >
                再来一组
              </button>
              <Link href="/review" className="btn btn-primary">
                去复盘看错因
                <IconArrowRight size={14} />
              </Link>
            </div>
          }
        />

        <section className="surface surface-pad row" style={{ gap: 20, flexWrap: "wrap" }}>
          <div className="result-score-circle" data-tone={circleTone}>
            {totalRes > 0 ? `${displayPct}%` : "—"}
          </div>
          <div className="stack-xs" style={{ flex: 1, minWidth: 220 }}>
            <strong style={{ fontSize: 16 }}>
              {isObjRes
                ? `正确率 ${displayPct}%（${objCorrectCount} / ${totalRes} 题）`
                : `采分点命中率 ${displayPct}%（${subjHits} / ${subjTotalPts} 点）`}
            </strong>
            <p className="text-sm subtle">
              {isObjRes
                ? "答错的客观题已自动记入提醒，不会混淆主观大题的正式掌握度。"
                : "核定出的遗漏要点已自动安排第 6–9 天换新题复测，可在「复盘」页随时追溯原答。"}
            </p>
            <div className="row" style={{ gap: 8, marginTop: 4 }}>
              <Link href="/" className="btn btn-ghost btn-sm">
                返回今日学习
              </Link>
              <Link href="/practice/print" className="btn btn-ghost btn-sm">
                导出本轮试卷 PDF / Word
              </Link>
            </div>
          </div>
        </section>

        <section className="stack-sm">
          <strong className="text-sm">本轮逐题回顾</strong>
          {isObjRes
            ? displayObjQuestions
                .filter((q) => Boolean(objAnswers[q.question_id]))
                .map((q) => {
                  const ans = objAnswers[q.question_id];
                  return (
                    <div key={q.question_id} className="result-recap-item">
                      <div className="stack-xs" style={{ flex: 1, minWidth: 0 }}>
                        <div className="row" style={{ gap: 8 }}>
                          <Tag tone={ans.correct ? "success" : "warn"}>
                            {ans.correct ? "答对" : `选 ${ans.picked} · 应选 ${q.correct_option}`}
                          </Tag>
                          <span className="text-xs subtle">{q.chapter}</span>
                        </div>
                        <p className="text-sm">
                          <InlineMathText text={cleanText(q.stem)} />
                        </p>
                      </div>
                      <Link
                        href={`/study?concept_id=${encodeURIComponent(q.concept_id)}`}
                        className="btn btn-ghost btn-sm"
                      >
                        看速查
                      </Link>
                    </div>
                  );
                })
            : subjSessionItems.map((item) => (
                <div key={item.question_id} className="result-recap-item">
                  <div className="stack-xs" style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <Tag tone={item.missed === 0 ? "success" : "warn"}>
                        命中 {item.hit} · 遗漏 {item.missed}
                        {item.pending > 0 ? ` · 待核 ${item.pending}` : ""}
                      </Tag>
                    </div>
                    <p className="text-sm">
                      <InlineMathText text={cleanText(item.stem)} />
                    </p>
                  </div>
                  <Link
                    href={`/study?concept_id=${encodeURIComponent(item.concept_id)}`}
                    className="btn btn-ghost btn-sm"
                  >
                    看速查
                  </Link>
                </div>
              ))}
        </section>

        <Toast message={toast.message} />
      </div>
    );
  }

  // --- PRACTICE PHASE: 纯净专注作答页 ---
  if (practiceMode === "mock") {
    return (
      <MockExamRunner
        presetLabel={mockPresetSpec.label}
        durationMinutes={mockPresetSpec.minutes}
        objectives={mockObjectivesPool.slice(0, mockPresetSpec.objCount)}
        subjectives={mockSubjectivesPool.slice(0, mockPresetSpec.subjCount)}
        onExit={() => {
          setFocusMode(false);
          setPhase("select");
        }}
      />
    );
  }

  const sessionTotal =
    practiceMode === "objective" ? displayObjQuestions.length : displaySubjQuestions.length;
  const sessionPos =
    practiceMode === "objective"
      ? Math.min(objIdx + 1, Math.max(1, sessionTotal))
      : Math.max(1, currentIdx + 1);
  const progressPct =
    sessionTotal > 0
      ? Math.round(
          ((practiceMode === "objective"
            ? Object.keys(objAnswers).length
            : Math.max(subjSessionItems.length, judgeResult ? 1 : 0)) /
            sessionTotal) *
            100,
        )
      : 0;

  return (
    <div>
      {/* 居中对齐答题纸的精简作答顶栏（无突兀通栏条） */}
      <div
        className={`practice-workspace-bar ${attemptId && practiceMode === "subjective" ? "is-grading" : ""}`}
        role="toolbar"
        aria-label="当前练习控制栏"
      >
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setFocusMode(false);
              setPhase("select");
            }}
          >
            <IconArrowRight size={14} style={{ transform: "rotate(180deg)" }} />
            返回练习中心
          </button>
          <Tag tone="primary">
            {isRetest
              ? "第 6–9 天换题复测"
              : practiceMode === "subjective"
                ? "主观大题"
                : "客观选择题"}
          </Tag>
          <span className="text-xs subtle num">
            第 {sessionPos} / {sessionTotal} 题
          </span>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className={focusMode ? "btn btn-soft btn-sm" : "btn btn-ghost btn-sm"}
            aria-pressed={focusMode}
            onClick={() => setFocusMode((v) => !v)}
            title="专注模式：收起侧栏（Esc 退出）"
          >
            <IconFocus size={15} />
            {focusMode ? "退出专注" : "专注模式"}
          </button>
          <Link href="/practice/print" className="btn btn-ghost btn-sm" title="导出 PDF / Word 试卷">
            <IconPrinter size={15} />
            导出试卷
          </Link>
        </div>
      </div>

      <div className={`practice-progress-wrap ${attemptId && practiceMode === "subjective" ? "is-grading" : ""}`}>
        <div
          className="practice-progress-track"
          role="progressbar"
          aria-label="本轮练习进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct}
        >
          <span style={{ width: `${Math.max(4, progressPct)}%` }} />
        </div>
      </div>

      {practiceMode === "objective" ? (
        <div className="practice-stage" aria-label="客观选择题练习">
          {/* 客观题直观题号答题卡 */}
          <div className="q-sheet-bar" aria-label="客观题答题卡">
            <div className="q-sheet-nums">
              <span className="text-xs subtle" style={{ marginRight: 4 }}>题号</span>
              {displayObjQuestions.map((q, idx) => {
                const ans = objAnswers[q.question_id];
                const state = ans ? (ans.correct ? "done" : "wrong") : undefined;
                const isCur = activeObj?.question_id === q.question_id;
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    className="q-sheet-num"
                    data-state={state}
                    aria-current={isCur ? "step" : undefined}
                    aria-label={`第 ${idx + 1} 题`}
                    onClick={() => setObjIdx(idx)}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="row" style={{ gap: 8 }}>
              {objDoneCount > 0 && (
                <span className="text-xs subtle num">
                  已答 {objDoneCount}/{objectiveQuestions.length} · 正确率 {Math.round((objCorrectCount / objDoneCount) * 100)}%
                </span>
              )}
              <button
                type="button"
                className="tag-pill"
                aria-pressed={objWrongOnly}
                onClick={() => {
                  setObjWrongOnly((v) => !v);
                  setObjIdx(0);
                }}
              >
                {objWrongOnly ? "仅看错题" : "全部题"}
              </button>
              {objDoneCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setObjAnswers({});
                    setObjEliminated({});
                    setObjIdx(0);
                  }}
                >
                  重做本轮
                </button>
              )}
            </div>
          </div>

          {!activeObj ? (
            <div className="surface surface-pad">
              <EmptyState
                title={objWrongOnly ? "目前没有错题记录" : "暂无客观选择题"}
                description={objWrongOnly ? "所有已答客观题目前都答对了，可以切回全部题或练主观大题。" : "请检查题库是否已启用。"}
                action={
                  objWrongOnly ? (
                    <button type="button" className="btn btn-sm" onClick={() => setObjWrongOnly(false)}>
                      查看全部客观题
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <article className="paper">
              <div className="paper-header-strip">
                <span className="text-xs subtle">
                  {activeObj.chapter} · {activeObj.concept_title}
                </span>
                <div className="row" style={{ gap: 8 }}>
                  {activeObj.wrong_count > 0 && (
                    <Tag tone="warn">历史选错 {activeObj.wrong_count} 次</Tag>
                  )}
                  <span className="text-xs subtle desktop-only">键盘 A/B/C/D 直答 · → 下一题</span>
                </div>
              </div>

              <p className="paper-stem">
                <InlineMathText text={cleanText(activeObj.stem)} />
              </p>

              <div className="stack-sm">
                {activeObj.options.map((opt, idx) => {
                  const { letter, body: bodyText } = parseObjectiveOption(opt, idx);
                  const ans = objAnswers[activeObj.question_id];
                  const isPicked = ans?.picked === letter;
                  const normCorrect = activeObj.correct_option.trim().toUpperCase().slice(0, 1);
                  const resultTone = ans
                    ? letter === normCorrect
                      ? "correct"
                      : isPicked
                        ? "wrong"
                        : undefined
                    : undefined;
                  const eliminated = (objEliminated[activeObj.question_id] ?? []).includes(letter);
                  return (
                    <div key={`${letter}-${idx}`} className="obj-option-wrap" data-eliminated={eliminated ? "true" : undefined}>
                      <button
                        type="button"
                        className="option-card"
                        aria-pressed={isPicked}
                        data-result={resultTone}
                        onClick={() => void answerObjective(activeObj, letter)}
                      >
                        <span className="option-letter">{letter}</span>
                        <span>
                          <InlineMathText text={bodyText} />
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`排除选项 ${letter}`}
                        title={eliminated ? "恢复此选项" : "排除干扰项"}
                        onClick={() =>
                          setObjEliminated((prev) => {
                            const cur = prev[activeObj.question_id] ?? [];
                            const next = cur.includes(letter)
                              ? cur.filter((x) => x !== letter)
                              : [...cur, letter];
                            return { ...prev, [activeObj.question_id]: next };
                          })
                        }
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>

              {objAnswers[activeObj.question_id] && (
                <Callout
                  tone={objAnswers[activeObj.question_id].correct ? "success" : "warn"}
                  title={
                    objAnswers[activeObj.question_id].correct
                      ? "回答正确"
                      : `正确答案是 ${activeObj.correct_option}`
                  }
                  action={
                    !objAnswers[activeObj.question_id].correct ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={Boolean(savedObjNotes[activeObj.question_id])}
                        onClick={() =>
                          void saveObjectiveWrongNote(activeObj, objAnswers[activeObj.question_id].picked)
                        }
                      >
                        {savedObjNotes[activeObj.question_id] ? (
                          <>
                            <IconCheck size={13} />
                            已存入笔记
                          </>
                        ) : (
                          "存为个人错题笔记"
                        )}
                      </button>
                    ) : undefined
                  }
                >
                  <p>
                    <InlineMathText text={objAnswers[activeObj.question_id].explanation} />
                  </p>
                </Callout>
              )}

              <div className="paper-foot">
                <Link
                  href={`/study?concept_id=${encodeURIComponent(activeObj.concept_id)}`}
                  className="btn btn-ghost btn-sm"
                >
                  查看本节速查
                </Link>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={displayObjQuestions.length <= 1 || objIdx === 0}
                    onClick={() => setObjIdx((i) => Math.max(0, i - 1))}
                  >
                    上一题
                  </button>
                  {objIdx < displayObjQuestions.length - 1 ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setObjIdx((i) => Math.min(displayObjQuestions.length - 1, i + 1))}
                    >
                      下一题
                      <IconArrowRight size={14} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={Object.keys(objAnswers).length === 0}
                      onClick={() => setPhase("result")}
                    >
                      查看本轮结果
                      <IconArrowRight size={14} />
                    </button>
                  )}
                </div>
              </div>
            </article>
          )}
          <p className="text-xs subtle">
            客观选择题用于快速排查概念盲区，选错会自动记为提醒，不会混淆主观大题的正式掌握度。
          </p>
        </div>
      ) : (
      <div className={`practice-stage ${attemptId ? "is-grading" : ""}`}>
        {/* 主观题直观题号答题卡（一键切题，不再用截断下拉框） */}
        {!isRetest && (
          <div className="q-sheet-bar" aria-label="主观题答题卡">
            <div className="q-sheet-nums">
              <span className="text-xs subtle" style={{ marginRight: 4 }}>选做题号</span>
              {displaySubjQuestions.map((q, idx) => {
                const isCur = q.question_id === selected.question_id;
                const done = practicedIds.includes(q.question_id);
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    className="q-sheet-num"
                    data-state={done ? "done" : undefined}
                    aria-current={isCur ? "step" : undefined}
                    aria-label={`第 ${idx + 1} 题${done ? "，已练" : ""}`}
                    title={`第 ${idx + 1} 题 · ${cleanText(q.stem).slice(0, 26)}…`}
                    onClick={() => void loadQuestion(q.question_id, null)}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="row" style={{ gap: 6 }}>
              {draftSavedAt && !locked && (
                <span className="text-xs subtle">草稿已自动保存</span>
              )}
              {prevQuestion && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void loadQuestion(prevQuestion.question_id, null)}
                >
                  上一题
                </button>
              )}
              {nextQuestion && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void loadQuestion(nextQuestion.question_id, null)}
                >
                  下一题
                </button>
              )}
            </div>
          </div>
        )}

        {(isRetest || initialFrom === "today") && !locked && (
          <WorkflowContextBar kind={isRetest ? "retest" : "today"} />
        )}

        {isRetest && (
          <div className="row" style={{ gap: 8 }}>
            <Tag tone="warn">
              <IconCalendar size={11} />
              正在执行第 6–9 天换题复测
            </Tag>
            {draftSavedAt && !locked && (
              <span className="text-xs subtle" style={{ marginLeft: "auto" }}>
                草稿已自动保存
              </span>
            )}
          </div>
        )}

        {/* 交卷后收起大答题框，避免原答双份重复；闭卷态将边界与作答方式自然融入题纸内 */}
        {locked && !allowRevise ? (
          <article className="paper-compact" aria-label="已交卷题干">
            <div className="row-between">
              <div className="row" style={{ gap: 8 }}>
                <Tag tone={attemptMeta?.is_effective_independent ? "success" : "warn"} dot>
                  {attemptMeta?.is_effective_independent ? "已交卷 · 有效闭卷独答" : "已交卷 · 辅助练习"}
                </Tag>
                <span className="text-xs subtle num">
                  {chars} 字 · 用时 {fmtDuration(elapsed)}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setAllowRevise(true)}
              >
                查看/修改原答
              </button>
            </div>
            <p className="paper-stem">
              <InlineMathText text={cleanText(selected.stem)} />
            </p>
          </article>
        ) : (
          <article className="paper" aria-label="题目与作答">
            {/* 零剧透作答边界融入题纸顶栏（不再在题纸外多堆一个灰框） */}
            {scopeBoundary && (
              <div className="paper-header-strip" role="note" aria-label="本题核心考查边界">
                <span className="text-xs subtle">{scopeBoundary}</span>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  {demo && <Tag tone="outline">示例内容</Tag>}
                  <Link
                    href={`/study?concept_id=${encodeURIComponent(selected.concept_id)}&from=practice&return_qid=${encodeURIComponent(selected.question_id)}`}
                    className="btn btn-subtle btn-sm"
                    title="回到本节速查，当前草稿会自动保留"
                  >
                    回看本节速查（保留草稿）
                  </Link>
                </div>
              </div>
            )}

            <p className="paper-stem">
              {highlights.length > 0 || strikethroughs.length > 0 ? (
                renderAnnotatedStem(cleanText(selected.stem), highlights, strikethroughs)
              ) : (
                <InlineMathText text={cleanText(selected.stem)} />
              )}
            </p>

            {/* 作答方式就近放在答题区紧上方（完整作答 / 只列提纲） */}
            <div className="paper-write-bar">
              <Segmented
                ariaLabel="作答模式"
                value={inputMode}
                onChange={setInputMode}
                disabled={locked}
                items={[
                  { value: "full_text", label: "完整作答" },
                  { value: "outline", label: "只列提纲" },
                ]}
              />
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  onClick={() => applyStemAnnotation("highlight")}
                >
                  标亮选中词
                </button>
                {(highlights.length > 0 || strikethroughs.length > 0) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setHighlights([]);
                      setStrikethroughs([]);
                    }}
                  >
                    清除标记
                  </button>
                )}
                {selected.outline_hints.length > 0 && !locked && (
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    onClick={() => {
                      setShowOutlineHints((v) => !v);
                      if (!showOutlineHints) setHintUsed(true);
                    }}
                  >
                    {showOutlineHints ? "收起提示" : "看关键词提示"}
                  </button>
                )}
              </div>
            </div>

            {showOutlineHints && selected.outline_hints.length > 0 && (
              <Callout tone="info" title="提纲关键词提示（已记为看过提示）">
                {selected.outline_hints.join(" · ")}
              </Callout>
            )}

            {inputMode === "outline" && (
              <p className="text-xs subtle">
                提纲模式只核对是否提到要点；完整作答才会判断论证与边界是否到位。
              </p>
            )}

            <div className="field">
              <label htmlFor="answer-textarea" className="sr-only">
                闭卷作答区
              </label>
              <textarea
                id="answer-textarea"
                className="writing"
                value={answerText}
                readOnly={locked && !allowRevise}
                aria-readonly={locked && !allowRevise}
                onChange={(e) => onEditAnswer(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void submitAttempt(false);
                  }
                }}
                placeholder={
                  inputMode === "outline"
                    ? "合上资料，用关键词列出你的要点…"
                    : "合上资料，按条写出核心观点、成立条件与适用边界…"
                }
              />
            </div>

            <div className="paper-foot">
              <div className="row" style={{ gap: 14 }}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={hintUsed}
                    disabled={locked}
                    onChange={(e) => setHintUsed(e.target.checked)}
                  />
                  看过提示
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={seenBefore}
                    disabled={locked}
                    onChange={(e) => setSeenBefore(e.target.checked)}
                  />
                  此前见过本题
                </label>
                {!showAnswer && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={revealAnswerEarly}>
                    <IconEye size={14} />
                    先看答案
                  </button>
                )}
              </div>
              <div className="row" style={{ gap: 12 }}>
                <span className="paper-meta" aria-live="off">
                  <span>{chars} 字</span>
                  <span className="row" style={{ gap: 4 }} title="温和参考节奏，不设倒计时压迫">
                    <IconTimer size={13} />
                    {fmtDuration(elapsed)}
                    <span className="desktop-only subtle"> / 建议 8 分</span>
                  </span>
                  <span className="desktop-only row" style={{ gap: 3 }}>
                    <span className="kbd">Ctrl</span>
                    <span className="kbd">Enter</span>
                  </span>
                </span>
                {allowRevise && locked ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setAllowRevise(false)}
                  >
                    收起原答框
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || locked || answerText.trim().length === 0}
                    onClick={() => void submitAttempt(false)}
                  >
                    {locked ? "已交卷" : "交卷并核对"}
                  </button>
                )}
              </div>
            </div>
          </article>
        )}

        {firstAnswerViewedAt && !attemptId && (
          <Callout tone="warn" title="已先看答案">
            首次查看于 {fmtDateTime(firstAnswerViewedAt)}，之后的提交会记作辅助练习，不计入无提示独答。
          </Callout>
        )}
        {errorMsg && (
          <Callout tone="danger" role="alert">
            {errorMsg}
          </Callout>
        )}
        {conflictInfo && (
          <Callout tone="warn" role="alert" title="检测到同一份作答出现不同草稿">
            {conflictInfo} 两个版本都已保留，可在「复盘 → 掌握账本」对照裁决。
          </Callout>
        )}

        {/* 交卷后展开：Gradescope 风格桌面双栏（左：固定我的原答 + 参考答案同屏；右：宽栏逐点核对） */}
        {showAnswer && (
          <section
            className={`practice-split reveal ${attemptId ? "is-two-col" : ""}`}
            ref={checkRef}
            aria-label="参考答案与逐点核对"
          >
            {attemptId && (
              <aside className="practice-answer-pane" aria-label="我的原答对照">
                <div className="stack-sm">
                  <div className="row-between">
                    <strong className="text-sm">我的原答</strong>
                    <span className="text-xs subtle">点句子摘录到当前采分点</span>
                  </div>
                  <div className="stack-sm">
                    {answerSentences.map((sent, sIdx) => (
                      <button
                        key={sIdx}
                        type="button"
                        className="sentence-quote"
                        disabled={!judging}
                        onClick={() => {
                          const pt = rubrics[activeRow];
                          if (!pt) return;
                          setExcerpts((prev) => ({ ...prev, [pt.stable_point_id]: sent }));
                          setExpandedRow((p) => ({ ...p, [pt.stable_point_id]: true }));
                          toast.show(`已摘录至「${pt.title}」`);
                        }}
                      >
                        {sent}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="hairline" />

                <div className="stack-sm">
                  <strong className="text-sm">参考答案</strong>
                  <div className="reference">
                    <p className="prose-study" style={{ fontSize: 14 }}>
                      <InlineMathText text={cleanText(selected.reference_answer)} />
                    </p>
                  </div>
                </div>
              </aside>
            )}

            <div className="stack-lg">
              {!attemptId && (
                <div className="section">
                  <div className="section-head">
                    <h2 className="section-title">参考答案</h2>
                  </div>
                  <div className="reference">
                    <p className="prose-study">
                      <InlineMathText text={cleanText(selected.reference_answer)} />
                    </p>
                  </div>
                </div>
              )}

              <div className="section">
                <div className="section-head">
                  <h2 className="section-title">
                    逐点核对
                    {judging && (
                      <span className="text-xs subtle num">
                        （已逐点复核 {Object.keys(reviewedPoints).length} / {rubrics.length}）
                      </span>
                    )}
                  </h2>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="section-meta">{livePreviewLabel}</span>
                    {judging && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          const reset: Record<string, Verdict> = {};
                          for (const r of rubrics) reset[r.stable_point_id] = "pending";
                          setVerdicts(reset);
                          setReviewedPoints({});
                          setActiveRow(0);
                        }}
                      >
                        全部先标待核
                      </button>
                    )}
                  </div>
                </div>

                {judging && (
                  <p className="judge-hint">
                    <span className="kbd">J</span>/<span className="kbd">K</span> 切换 ·{" "}
                    <span className="kbd">1</span>命中 <span className="kbd">2</span>遗漏{" "}
                    <span className="kbd">3</span>待核 · <span className="kbd">E</span>摘录{" "}
                    <span className="kbd">N</span>个人提醒 · <span className="kbd">?</span>快捷键
                  </p>
                )}

                <div className="rubric-list">
                  {rubrics.map((r, idx) => {
                    const current = verdicts[r.stable_point_id] ?? "hit";
                    const existingRem = reminders[r.stable_point_id] ?? "";
                    const likelyMentioned = judging && estimatePointMention(answerText, r);
                    return (
                      <div
                        key={r.stable_point_id}
                        className="rubric-row"
                        data-verdict={current}
                        data-active={judging && idx === activeRow ? "true" : undefined}
                        tabIndex={judging ? 0 : -1}
                        onFocus={() => setActiveRow(idx)}
                        onClick={() => judging && setActiveRow(idx)}
                      >
                        <span className="rubric-num">{idx + 1}</span>
                        <div className="rubric-main">
                          <span className="rubric-title">
                            {r.title}
                            <span className="text-xs subtle num">
                              {r.weight !== null ? `${r.weight} 分` : "逐点计数"}
                            </span>
                            {likelyMentioned && (
                              <Tag tone="success">原答似已提及</Tag>
                            )}
                          </span>
                          <span className="rubric-rule">
                            <InlineMathText text={r.rule_text} />
                          </span>
                          {existingRem && (
                            <span className="text-xs" style={{ color: "var(--primary)", marginTop: 4 }}>
                              个人提醒：{existingRem}
                            </span>
                          )}
                          {current === "missed" && judging && (
                            <div className="error-tag-row" role="group" aria-label={`采分点 ${r.title} 失因标签`}>
                              {ERROR_TAGS.map((tag) => {
                                const meta = ERROR_TAG_LABELS[tag];
                                const activeTag = errorTags[r.stable_point_id] === tag;
                                return (
                                  <button
                                    key={tag}
                                    type="button"
                                    className="tag-pill"
                                    aria-pressed={activeTag}
                                    title={meta.hint}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setErrorTags((prev) => ({
                                        ...prev,
                                        [r.stable_point_id]: activeTag ? null : tag,
                                      }));
                                    }}
                                  >
                                    {meta.short}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <div className="verdict-seg" role="group" aria-label={`采分点 ${r.title} 判定`}>
                          {VERDICTS.map((v) => (
                            <button
                              key={v.value}
                              type="button"
                              className="verdict-btn"
                              data-active={current === v.value ? v.value : undefined}
                              aria-pressed={current === v.value}
                              disabled={!judging}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveRow(idx);
                                setVerdicts((prev) => ({ ...prev, [r.stable_point_id]: v.value }));
                                setReviewedPoints((prev) => ({ ...prev, [r.stable_point_id]: true }));
                              }}
                            >
                              <VerdictIcon v={v.value} />
                              {v.label}
                            </button>
                          ))}
                        </div>
                        <div className="rubric-extra">
                          <Disclosure
                            summary="正反例、原答摘录与个人提醒"
                            defaultOpen={Boolean(expandedRow[r.stable_point_id])}
                          >
                            <div className="stack-sm">
                              <p>
                                <strong>可以算对：</strong>
                                {r.accept_examples.join("；")}
                              </p>
                              <p>
                                <strong>不能算对：</strong>
                                {r.reject_examples.join("；")}
                              </p>
                              <p className="subtle">
                                依据：{r.evidence_locator} · <span className="mono">{r.stable_point_id}</span>
                              </p>
                              <input
                                id={`excerpt-${r.stable_point_id}`}
                                className="input"
                                value={excerpts[r.stable_point_id] ?? ""}
                                disabled={!judging}
                                onChange={(e) =>
                                  setExcerpts((prev) => ({ ...prev, [r.stable_point_id]: e.target.value }))
                                }
                                placeholder="可选（快捷键 E）：摘录你原答中对应的句子"
                                aria-label={`采分点 ${r.title} 原答摘录`}
                              />
                              <input
                                id={`reminder-${r.stable_point_id}`}
                                className="input"
                                value={reminders[r.stable_point_id] ?? ""}
                                disabled={!judging}
                                onChange={(e) =>
                                  setReminders((prev) => ({ ...prev, [r.stable_point_id]: e.target.value }))
                                }
                                placeholder="可选（快捷键 N）：写一条下次遇到同采分点的个人提醒"
                                aria-label={`采分点 ${r.title} 个人复用提醒`}
                              />
                            </div>
                          </Disclosure>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {judging && (
                  <div className="judge-bar">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() => void submitJudgments("self_eval", true)}
                      title="只排入自主复习，不改变正式掌握度"
                    >
                      记录自主自评（不改正式掌握度）
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-lg"
                      disabled={busy}
                      onClick={() => void submitJudgments("verified_rubric", false)}
                    >
                      核定提交并安排换题复测
                      <IconArrowRight size={15} />
                    </button>
                  </div>
                )}
                {!attemptId && (
                  <p className="text-xs subtle">交卷后即可逐点核对。</p>
                )}
              </div>
            </div>
          </section>
        )}

        {/* 三问总结 + 当场 assisted_append 补写 + 下一题 */}
        {judgeResult && (
          <section className="section reveal" ref={summaryRef} aria-label="本次复盘三问总结">
            <div className="section-head">
              <h2 className="section-title">本次复盘三问总结</h2>
              <Tag tone={judgeResult.judge_source === "self_eval" ? undefined : "success"} dot>
                {judgeResult.judge_source === "self_eval" ? "自主自评 · 不改正式掌握度" : "已核定 · 计入正式掌握度"}
              </Tag>
            </div>

            <div className="summary-grid">
              <div className="summary-cell">
                <span className="summary-q">这次写得怎样</span>
                <span className="summary-a">
                  {judgeResult.summary.mode === "conservative_interval" && judgeResult.summary.interval
                    ? `保守模拟区间 ${judgeResult.summary.interval[0]}–${judgeResult.summary.interval[1]}`
                    : judgeResult.summary.mode === "exact_weighted"
                      ? `${judgeResult.summary.totalScore} / ${judgeResult.summary.maxPossibleScore} 分`
                      : `命中 ${judgeResult.summary.counts.hit} · 遗漏 ${judgeResult.summary.counts.missed} · 待核 ${judgeResult.summary.counts.pending}`}
                </span>
                <span className="text-xs subtle">
                  {judgeResult.summary.mode === "conservative_interval"
                    ? "还有待核要点，因此不给单一总分"
                    : judgeResult.summary.mode === "counts_only"
                      ? "无分值或自评时只报逐点计数"
                      : "仅作练习参考，不代表院校实际给分"}
                </span>
              </div>
              <div className="summary-cell">
                <span className="summary-q">哪里要纠偏</span>
                <span className="summary-a">
                  {judgeResult.remediations.length === 0 ? "没有明显漏点" : `${judgeResult.remediations.length} 个要点`}
                </span>
                <span className="text-xs subtle">
                  {judgeResult.remediations.map((r) => r.title).join("、") || "保持这个写法"}
                </span>
              </div>
              <div className="summary-cell">
                <span className="summary-q">下次什么时候</span>
                <span className="summary-a">
                  {judgeResult.scheduled.length > 0
                    ? fmtDateTime(judgeResult.scheduled[0].windowStartAt)
                    : "暂无安排"}
                </span>
                <span className="text-xs subtle">
                  {judgeResult.scheduled.length > 0
                    ? `共 ${judgeResult.scheduled.length} 项，到期前换题题面保持密封`
                    : "本次没有需要复测的漏点"}
                </span>
              </div>
            </div>

            {judgeResult.summary.counts.hit > 0 && (
              <div className="feedback-hit stack-xs">
                <strong className="text-xs" style={{ color: "var(--success)" }}>
                  本次已稳稳命中（{judgeResult.summary.counts.hit} 个要点）
                </strong>
                <span className="text-xs muted">
                  {rubrics
                    .filter((r) => (verdicts[r.stable_point_id] ?? "hit") === "hit")
                    .map((r) => r.title)
                    .join(" · ")}
                </span>
              </div>
            )}

            {judgeResult.remediations.length > 0 && (
              <div className="stack">
                {judgeResult.remediations.map((rem) => (
                  <div key={rem.stable_point_id} className="feedback-missed stack-xs">
                    <div className="row">
                      <Tag tone={rem.verdict === "missed" ? "warn" : undefined}>
                        {rem.verdict === "missed" ? <IconX size={11} /> : <IconHelp size={11} />}
                        {rem.verdict === "missed" ? "遗漏" : "待核"}
                      </Tag>
                      <strong className="text-sm">{rem.title}</strong>
                    </div>
                    <p className="text-sm muted">{rem.remediation_text}</p>
                    <span className="text-xs subtle">依据：{rem.evidence_locator}</span>
                  </div>
                ))}
              </div>
            )}

            {/* 当场辅助补写巩固（assisted_append） */}
            <div className="surface surface-pad stack-sm">
              <div className="row-between">
                <strong className="text-sm">当场补写巩固（辅助练习）</strong>
                <span className="text-xs subtle">把漏掉的关键一句用自己的话补写一遍，单独留痕，不改写首答正式掌握度</span>
              </div>
              <textarea
                id="assisted-append-textarea"
                className="textarea"
                style={{ minHeight: 72 }}
                value={appendText}
                disabled={appendSaved}
                onChange={(e) => setAppendText(e.target.value)}
                placeholder="例如：还应补充按学号个体配对以及间隔过短/过长对重测信度的不同影响…"
              />
              <div className="row-between">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || appendSaved || !appendText.trim()}
                  onClick={() => void submitAssistedAppend()}
                >
                  {appendSaved ? "已保存当场补写" : "保存当场补写"}
                </button>
                <div className="row">
                  <Link href="/review" className="btn btn-ghost btn-sm">
                    去复盘看进度
                  </Link>
                  {nextQuestion ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void loadQuestion(nextQuestion.question_id, null)}
                    >
                      下一题
                      <IconArrowRight size={14} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setPhase("result")}
                    >
                      查看本轮结果
                      <IconArrowRight size={14} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {judgeResult.scheduled.length > 0 && (
              <Callout
                tone="success"
                title="已自动安排换题复测"
                action={
                  <Link href="/review" className="btn btn-sm">
                    去复盘查看
                  </Link>
                }
              >
                漏掉的要点已预留未见变式题，将在第 6–9 天复测窗口开启。
              </Callout>
            )}
          </section>
        )}
      </div>
      )}

      <Toast message={toast.message} />
    </div>
  );
}
