"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import {
  Callout,
  Disclosure,
  EmptyState,
  Metric,
  MetricBand,
  MiniBar,
  PageHeader,
  Section,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { WorkspaceTabs } from "@/components/ui/WorkspaceTabs";
import { ActivityBarsChart } from "@/components/review/ActivityBarsChart";
import { InlineMathText } from "@/components/MathFormula";
import {
  IconAlert,
  IconArrowRight,
  IconCalendar,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconClose,
  IconLightbulb,
  IconLock,
  IconPrinter,
  IconTrend,
} from "@/components/ui/Icons";
import { ERROR_TAGS, ERROR_TAG_LABELS, fmtDateTime, humanizeTitle, pointLabel, usePointTitles } from "@/lib/display";

interface ScheduleItem {
  schedule_id: string;
  concept_id: string;
  stable_point_id: string;
  sources: string[];
  status: string;
  window_state: string;
  window_start_at: number;
  window_end_at: number;
  due_at: number;
  sealed_question_id: string | null;
  unlocked: boolean;
}

interface LedgerRow {
  concept_id: string;
  concept_title?: string;
  pack_id?: string;
  pack_title?: string;
  stable_point_id: string;
  knowledge_version: string;
  effective_n: number;
  effective_m: number;
  m_score: number;
  fsrs_stability: number;
  fsrs_due_at: number | null;
  weak_signal_count: number;
  self_review_count: number;
  recovered_count: number;
}

interface PendingItem {
  judgment_id: string;
  attempt_id: string;
  stable_point_id: string;
  question_id: string;
  concept_id: string;
  submitted_at: number;
  answer_text?: string;
  answer_preview: string;
  stem?: string;
  reference_answer?: string;
  rule_text?: string;
  accept_examples?: string[];
  reject_examples?: string[];
  evidence_locator?: string;
}

interface ConflictItem {
  conflict_id: string;
  submission_id: string;
  existing_attempt_id: string;
  question_id: string;
  existing_answer_text: string;
  existing_submitted_at: number;
  incoming_answer_text: string;
  incoming_submitted_at: number;
  created_at: number;
  resolved_choice: string | null;
}

interface ModuleDistItem {
  concept_id: string;
  pack_id?: string;
  pack_title?: string;
  chapter: string;
  title: string;
  importance_level: string;
  practicedPoints: number;
  avgM: number | null;
  recoveredCount: number;
}

interface ReviewPackSummary {
  pack_id: string;
  title: string;
  totalConcepts: number;
  practicedConcepts: number;
  recoveredPoints: number;
}

interface RhythmDay {
  day: string;
  attempts: number;
  minutes: number;
}

interface WrongBookItem {
  stable_point_id: string;
  title: string;
  concept_id: string;
  concept_title: string;
  pack_id?: string;
  pack_title?: string;
  question_id: string;
  verdict: string;
  error_tag: string | null;
  answer_excerpt: string;
  remediation_text: string;
  personal_reminder: string;
  m_score: number;
  remediation_phase: "待复测" | "待巩固" | "已补回";
  submitted_at: number;
}

interface AiGuardFinding {
  ruleId: string;
  discipline: string;
  severity: "high" | "medium";
  title: string;
  matchedSnippet: string;
  correction: string;
}

interface AiGuardAuditResult {
  passed: boolean;
  guardVersion: string;
  totalRulesChecked: number;
  findings: AiGuardFinding[];
  summaryLabel: string;
}

interface AiReadinessData {
  schemaVersion: string;
  readOnlyMode: boolean;
  ledgerWriteAllowed: boolean;
  officialExamCiBlocked: boolean;
  degradationTier: "T0" | "T1" | "T2";
  tierLabel: string;
  evidenceThresholdMet: boolean;
  validSubjectiveAttempts: number;
  distinctConceptCount: number;
  unobservedConceptCount: number;
  disabledModules: Array<{ module: string; label: string; reason: string }>;
  statusSummary: string;
  guardrailsBlock: string;
}

interface ReviewData {
  now: number;
  clockOffsetHours: number;
  packs?: ReviewPackSummary[];
  evidenceSchedules: ScheduleItem[];
  selfReviewSchedules: ScheduleItem[];
  ledger: LedgerRow[];
  checklist: {
    rewriteAgain: Array<{ concept_id?: string; stable_point_id: string; title: string }>;
    quickGlance: Array<{ concept_id?: string; stable_point_id: string; title: string }>;
    deferrable: Array<{ concept_id?: string; stable_point_id: string; title: string }>;
  };
  conceptQuestionMap?: Record<string, string>;
  weeklyReport: {
    uniqueRecoveredPoints: number;
    effectiveStudyMinutes: number;
    organizingMinutes: number;
    recoveredPer10Min: number | null;
    recoveredPer10MinLabel: string;
    selfEvalCompletedCount: number;
    pendingCount: number;
    missedDispatchCount: number;
    absentCount: number;
    singleSuggestion: string;
  };
  pendingItems: PendingItem[];
  wrongBookItems?: WrongBookItem[];
  moduleDistribution: ModuleDistItem[];
  rhythm14Days: RhythmDay[];
  errorTagDistribution?: Array<{ tag: string; count: number }>;
  conflicts: ConflictItem[];
  aiDigest?: string;
  aiReadiness?: AiReadinessData;
}

interface PointHistoryData {
  stable_point_id: string;
  concept_id: string | null;
  personal_reminder: string;
  trail: Array<{
    at: number;
    attempt_id: string;
    verdict: string;
    counted_in_nm: boolean;
    reason: string;
    m_before: number;
    m_after: number;
  }>;
  judgments: Array<{
    judgment_id: string;
    attempt_id: string;
    verdict: string;
    judge_source: string;
    revision_type: string;
    answer_excerpt: string;
    answer_text: string;
    reason_note: string;
    submitted_at: number;
  }>;
}

const WINDOW_STATE: Record<
  string,
  { label: string; tone: "neutral" | "success" | "primary" | "warn" | "danger"; Icon: typeof IconLock }
> = {
  locked_early: { label: "未到复测窗口 · 密封保护中", tone: "neutral", Icon: IconLock },
  open: { label: "窗口已开启", tone: "success", Icon: IconCalendar },
  completed: { label: "已完成复测", tone: "primary", Icon: IconCheckCircle },
  absent_expired: { label: "窗口已过 · 单独记为缺席", tone: "warn", Icon: IconClock },
  missed_dispatch: { label: "暂无可用变式题", tone: "danger", Icon: IconAlert },
};

type ReviewTab = "queues" | "wrongbook" | "ledger" | "checklist" | "ai";

const AI_TEMPLATES = [
  {
    id: "diagnosis",
    label: "错因根源深度诊断",
    instruction:
      "请作为心理学考研 312 资深辅导老师，结合以下我的脱敏复盘记录，帮我逐条剖析：① 最容易丢分的根源模式是什么；② 哪些概念边界发生了混淆；③ 给出 3 条具体可落地的改错口诀。",
  },
  {
    id: "expression",
    label: "主观题表达与逻辑精修",
    instruction:
      "请检查我最近的闭卷原答片段，指出论证跳步、术语不够规范和遗漏成立条件的地方，并示范如何用简明分点结构写出高分答卷（不要编造我未提供的原题）。",
  },
  {
    id: "plan7d",
    label: "未来 7 天针对性提分计划",
    instruction:
      "请结合我目前的薄弱采分点与遗漏度，帮我安排一份未来 7 天每天 30 分钟的温和提分复习计划，优先解决高危未补回要点。",
  },
];

export function ReviewClient({
  initialData,
  initialPointTitles,
  initialTab = "queues",
}: {
  initialData: ReviewData;
  initialPointTitles: Record<string, string>;
  initialTab?: ReviewTab;
}) {
  const [tab, setTab] = useState<ReviewTab>(initialTab);
  const [packFilter, setPackFilter] = useState<string>("all");
  const [data, setData] = useState<ReviewData>(initialData);
  const [busy, setBusy] = useState(false);
  const [drawerPoint, setDrawerPoint] = useState<{
    conceptId: string;
    stablePointId: string;
    title: string;
  } | null>(null);
  const [history, setHistory] = useState<PointHistoryData | null>(null);

  // Manual AI deep analysis state (strictly opt-in & transparent)
  const [aiTemplateId, setAiTemplateId] = useState(AI_TEMPLATES[0].id);
  const [aiInput, setAiInput] = useState(initialData.aiDigest ?? "");
  const [aiConfirmed, setAiConfirmed] = useState(false);
  const [byokInfo, setByokInfo] = useState<{
    enabled: boolean;
    offlineMode: boolean;
    endpointUrl: string;
    model: string;
  } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiCopied, setAiCopied] = useState(false);
  const [aiOutput, setAiOutput] = useState<string | null>(null);
  const [aiGuardAudit, setAiGuardAudit] = useState<AiGuardAuditResult | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [offlineCheckInput, setOfflineCheckInput] = useState("");
  const [offlineCheckBusy, setOfflineCheckBusy] = useState(false);
  const [offlineCheckAudit, setOfflineCheckAudit] = useState<AiGuardAuditResult | null>(null);

  // Wrong-question & error-cause book filters + inline reminder editor
  const [wbTagFilter, setWbTagFilter] = useState<string>("all");
  const [wbQuery, setWbQuery] = useState("");
  const [wbEditingPt, setWbEditingPt] = useState<string | null>(null);
  const [wbDraftReminder, setWbDraftReminder] = useState("");

  const toast = useToast();
  const pointTitles = usePointTitles(0, initialPointTitles);

  const load = useCallback(async () => {
    const res = await fetch("/api/review", { cache: "no-store" });
    if (res.ok) {
      const next = (await res.json()) as ReviewData;
      setData(next);
      if (next.aiDigest && !aiInput) setAiInput(next.aiDigest);
    }
  }, [aiInput]);

  const loadByokInfo = useCallback(async () => {
    const res = await fetch("/api/tools/byok", { cache: "no-store" });
    if (res.ok) {
      const b = await res.json();
      setByokInfo({
        enabled: Boolean(b.enabled),
        offlineMode: Boolean(b.offlineMode),
        endpointUrl: String(b.endpointUrl || ""),
        model: String(b.model || ""),
      });
    }
  }, []);

  const currentAiTemplate =
    AI_TEMPLATES.find((t) => t.id === aiTemplateId) ?? AI_TEMPLATES[0];
  const fullAiPrompt = data.aiReadiness?.guardrailsBlock
    ? `${currentAiTemplate.instruction}\n\n${data.aiReadiness.guardrailsBlock}\n\n${aiInput}`
    : `${currentAiTemplate.instruction}\n\n${aiInput}`;

  async function copyAiPrompt() {
    try {
      await navigator.clipboard.writeText(fullAiPrompt);
      setAiCopied(true);
      setTimeout(() => setAiCopied(false), 2500);
      toast.show("已复制完整脱敏诊断 Prompt，可直接粘贴到任意 AI 工具");
    } catch {
      toast.show("复制失败，请手动全选下方文本框复制");
    }
  }

  function downloadAiMarkdown() {
    const sections = [
      `# 心理学考研复盘分析 · ${currentAiTemplate.label}`,
      "",
      "## 分析指令",
      currentAiTemplate.instruction,
      "",
      "## 个人脱敏复盘材料",
      aiInput,
    ];
    if (aiOutput) {
      sections.push("", "## AI 精细分析结论", aiOutput);
    }
    const blob = new Blob([sections.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `复盘分析-${currentAiTemplate.label}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.show("已下载复盘分析素材（.md）");
  }

  async function runManualAiAnalysis() {
    setAiBusy(true);
    setAiNotice(null);
    setAiOutput(null);
    setAiGuardAudit(null);
    try {
      const res = await fetch("/api/tools/byok", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "run",
          sourceType: "user_note",
          fields: ["payload_text"],
          payloadText: fullAiPrompt,
          userConfirmed: aiConfirmed,
        }),
      });
      const out = await res.json();
      if (out.executed && typeof out.outputText === "string") {
        setAiOutput(out.outputText);
        setAiGuardAudit(out.guardAudit ?? null);
        toast.show("AI 精细分析已完成，并自动通过本地防幻觉核查");
      } else {
        const reason = Array.isArray(out.reasons) && out.reasons.length > 0
          ? out.reasons.join("；")
          : out.error || "当前未开启本机/远端模型，你可以先一键复制 Prompt 手动分析，或前往全局工具开启 BYOK。";
        setAiNotice(reason);
      }
    } finally {
      setAiBusy(false);
    }
  }

  async function runOfflineGuardAudit() {
    if (!offlineCheckInput.trim()) return;
    setOfflineCheckBusy(true);
    try {
      const res = await fetch("/api/review/audit-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: offlineCheckInput }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.audit) {
        setOfflineCheckAudit(out.audit as AiGuardAuditResult);
      } else {
        toast.show(out.error || "核查失败，请检查输入内容");
      }
    } finally {
      setOfflineCheckBusy(false);
    }
  }

  async function saveAiAnalysisToNote() {
    if (!aiOutput) return;
    const res = await fetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: `复盘 AI 精细分析 · ${currentAiTemplate.label}`,
        content: aiOutput,
      }),
    });
    if (res.ok) toast.show("分析结论已存为本机个人笔记");
  }

  async function openHistoryDrawer(conceptId: string, stablePointId: string) {
    setDrawerPoint({
      conceptId,
      stablePointId,
      title: pointLabel(stablePointId, pointTitles),
    });
    setHistory(null);
    const res = await fetch(
      `/api/review/history?concept_id=${encodeURIComponent(conceptId)}&stable_point_id=${encodeURIComponent(stablePointId)}`,
      { cache: "no-store" },
    );
    if (res.ok) setHistory(await res.json());
  }

  async function resolvePending(
    attemptId: string,
    stablePointId: string,
    verdict: "hit" | "missed",
  ) {
    setBusy(true);
    try {
      const res = await fetch("/api/review/resolve-pending", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attempt_id: attemptId,
          stable_point_id: stablePointId,
          verdict,
          judge_source: "regrade_override",
          revision_type: "regrade",
          reason_note: verdict === "hit" ? "复盘核对确认命中" : "复盘核对确认遗漏",
        }),
      });
      if (res.ok) {
        toast.show(`已就地核定为「${verdict === "hit" ? "命中" : "遗漏"}」，掌握度已即时重算`);
        await load();
        if (drawerPoint) {
          await openHistoryDrawer(drawerPoint.conceptId, drawerPoint.stablePointId);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveWrongBookReminder(stablePointId: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/review/reminder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stable_point_id: stablePointId, content: wbDraftReminder }),
      });
      if (res.ok) {
        setWbEditingPt(null);
        toast.show("个人提醒已保存，下次遇到同采分点会自动提示");
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function resolveConflict(
    conflictId: string,
    choice: "keep_existing" | "adopt_incoming" | "keep_both",
  ) {
    setBusy(true);
    try {
      const res = await fetch("/api/review/conflicts/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conflict_id: conflictId, choice }),
      });
      if (res.ok) {
        toast.show("已保存双版本草稿裁决结果");
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  const wr = data.weeklyReport;
  const reviewPacks = data.packs ?? [];
  const activePackMeta =
    packFilter !== "all" ? reviewPacks.find((p) => p.pack_id === packFilter) ?? null : null;
  const packConceptSet =
    packFilter !== "all"
      ? new Set(
          (data.moduleDistribution ?? [])
            .filter((m) => m.pack_id === packFilter)
            .map((m) => m.concept_id),
        )
      : null;

  const filteredModules = packConceptSet
    ? (data.moduleDistribution ?? []).filter((m) => m.pack_id === packFilter)
    : data.moduleDistribution ?? [];
  const filteredLedger = packConceptSet
    ? data.ledger.filter((l) => l.pack_id === packFilter || packConceptSet.has(l.concept_id))
    : data.ledger;
  const filteredEvidence = packConceptSet
    ? data.evidenceSchedules.filter((s) => packConceptSet.has(s.concept_id))
    : data.evidenceSchedules;
  const filteredSelfReview = packConceptSet
    ? data.selfReviewSchedules.filter((s) => packConceptSet.has(s.concept_id))
    : data.selfReviewSchedules;
  const filteredWrongBook = packConceptSet
    ? (data.wrongBookItems ?? []).filter(
        (w) => w.pack_id === packFilter || packConceptSet.has(w.concept_id),
      )
    : data.wrongBookItems ?? [];
  const filteredChecklist = packConceptSet
    ? {
        rewriteAgain: data.checklist.rewriteAgain.filter(
          (i) => !i.concept_id || packConceptSet.has(i.concept_id),
        ),
        quickGlance: data.checklist.quickGlance.filter(
          (i) => !i.concept_id || packConceptSet.has(i.concept_id),
        ),
        deferrable: data.checklist.deferrable.filter(
          (i) => !i.concept_id || packConceptSet.has(i.concept_id),
        ),
      }
    : data.checklist;

  const checklistCount =
    filteredChecklist.rewriteAgain.length +
    filteredChecklist.quickGlance.length +
    filteredChecklist.deferrable.length;
  const activeDaysCount = (data.rhythm14Days ?? []).filter((d) => d.attempts > 0 || d.minutes > 0).length;

  return (
    <div className="page">
      <PageHeader
        title="复盘"
        description="自主复习与换题复测分开记录；正式掌握度只随无提示的闭卷作答和窗口内换题复测更新。"
      />

      <div className="stack">
        <MetricBand>
          <Metric
            icon={<IconTrend size={13} />}
            label="独立补回"
            value={wr.uniqueRecoveredPoints}
            unit="个要点"
            hint={`每 10 分钟补回 ${wr.recoveredPer10MinLabel} · 有效学习 ${wr.effectiveStudyMinutes} 分钟`}
          />
          <Metric
            icon={<IconCheckCircle size={13} />}
            label="自评 / 待核"
            value={
              <>
                {wr.selfEvalCompletedCount}
                <span className="metric-unit">/</span> {wr.pendingCount}
              </>
            }
            hint="单独统计，不影响正式掌握度"
          />
          <Metric
            icon={<IconCalendar size={13} />}
            label="缺席 / 无可用变式"
            value={
              <>
                {wr.absentCount}
                <span className="metric-unit">/</span> {wr.missedDispatchCount}
              </>
            }
            hint="如实保留，不会倒填成完成"
          />
        </MetricBand>

        <div className="suggestion">
          <IconLightbulb size={16} />
          <span>
            <strong>本周建议 · </strong>
            {wr.singleSuggestion}
          </span>
        </div>

        {/* 14 天温和事实节律与纯 SVG 频次柱状图（严禁惩罚式连续打卡） */}
        <div className="rhythm-inline" aria-label="近 14 天事实节律点阵">
          <div className="stack-xs" style={{ gap: 2 }}>
            <div className="row" style={{ gap: 8 }}>
              <strong className="text-xs">近 14 天学习节律</strong>
              <span className="text-xs subtle">
                近两周有 {activeDaysCount} 天留下练习记录 · 仅客观记录，不设中断惩罚
              </span>
            </div>
            <div className="rhythm-dots-row">
              {(data.rhythm14Days ?? []).map((d) => {
                const lvl =
                  d.attempts >= 3 || d.minutes >= 25
                    ? 3
                    : d.attempts >= 2 || d.minutes >= 10
                      ? 2
                      : d.attempts >= 1 || d.minutes > 0
                        ? 1
                        : 0;
                return (
                  <span
                    key={d.day}
                    className="rhythm-dot"
                    data-level={lvl}
                    title={`${d.day}：${d.attempts} 次作答 · ${d.minutes} 分钟`}
                  />
                );
              })}
            </div>
          </div>
          <ActivityBarsChart days={data.rhythm14Days ?? []} />
        </div>
      </div>

      <div className="stack">
        <WorkspaceTabs
          ariaLabel="复盘分区"
          asTablist
          activeId={tab}
          onChange={(next) => {
            const t = next as ReviewTab;
            setTab(t);
            if (t === "ai") void loadByokInfo();
          }}
          tabs={[
            {
              id: "queues",
              label: "复测与复习",
              badge:
                filteredEvidence.length +
                filteredSelfReview.length +
                (data.pendingItems?.length ?? 0),
            },
            { id: "wrongbook", label: "错题与失因本", badge: filteredWrongBook.length },
            { id: "ledger", label: "掌握账本", badge: filteredLedger.length },
            { id: "checklist", label: "考前清单", badge: checklistCount },
            { id: "ai", label: "AI 精细分析" },
          ]}
        />

        {reviewPacks.length > 1 && (
          <div className="pack-filter-bar" role="group" aria-label="按内容包筛选复盘">
            <span className="text-xs subtle">专题筛选：</span>
            <button
              type="button"
              className="tag-pill"
              aria-pressed={packFilter === "all"}
              onClick={() => setPackFilter("all")}
            >
              全部专题（{(data.moduleDistribution ?? []).length} 节）
            </button>
            {reviewPacks.map((pk) => (
              <button
                key={pk.pack_id}
                type="button"
                className="tag-pill"
                aria-pressed={packFilter === pk.pack_id}
                onClick={() => setPackFilter(pk.pack_id)}
              >
                {pk.title}（{pk.practicedConcepts}/{pk.totalConcepts}）
              </button>
            ))}
          </div>
        )}

        {tab === "queues" && (
          <div className="stack" role="tabpanel" aria-label="复测与复习">
            {/* 待核要点归属首屏「复测与复习」分栏，切换账本/清单/AI 时不再跨栏遮挡 */}
            {(data.pendingItems ?? []).length > 0 && (
              <Section title="待核采分点（核对依据后可就地判定）" meta={`${data.pendingItems.length} 项`}>
                <div className="list">
                  {data.pendingItems.map((pi) => (
                    <div key={pi.judgment_id} className="list-row" style={{ alignItems: "flex-start" }}>
                      <div className="grow stack-sm">
                        <div className="row" style={{ gap: 8 }}>
                          <strong className="text-sm">{pointLabel(pi.stable_point_id, pointTitles)}</strong>
                          <span className="text-xs subtle num">{fmtDateTime(pi.submitted_at)}</span>
                        </div>
                        <p className="text-xs muted">
                          <strong>我的原答：</strong>
                          {pi.answer_text || pi.answer_preview || "（暂无摘录）"}
                        </p>
                        {(pi.rule_text || pi.reference_answer) && (
                          <div className="pending-criteria">
                            {pi.rule_text && (
                              <div>
                                <strong>判定规则：</strong>
                                <InlineMathText text={pi.rule_text} />
                              </div>
                            )}
                            {pi.accept_examples && pi.accept_examples.length > 0 && (
                              <div>
                                <strong>可算对：</strong>
                                {pi.accept_examples.join("；")}
                              </div>
                            )}
                            {pi.reject_examples && pi.reject_examples.length > 0 && (
                              <div>
                                <strong>不算对：</strong>
                                {pi.reject_examples.join("；")}
                              </div>
                            )}
                            {pi.reference_answer && (
                              <Disclosure summary="展开本题参考答案">
                                <p>
                                  <InlineMathText text={pi.reference_answer} />
                                </p>
                              </Disclosure>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="row" style={{ flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => void resolvePending(pi.attempt_id, pi.stable_point_id, "hit")}
                        >
                          核定为命中
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void resolvePending(pi.attempt_id, pi.stable_point_id, "missed")}
                        >
                          核定为遗漏
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            <div className="review-queues-grid">
            <div className="review-queues-col">
            <Section title="换题复测" meta={`${filteredEvidence.length} 项 · 第 6–9 天窗口`}>
              {filteredEvidence.length === 0 ? (
                <EmptyState
                  art="calendar"
                  title="暂无换题复测"
                  description="先去练习页完成第一道闭卷作答并核定提交；标出漏点后，这里会自动预约一道没见过的同考点变式题。"
                  action={
                    <Link href="/practice" className="btn btn-primary btn-sm">
                      去完成第一道闭卷题
                      <IconArrowRight size={14} />
                    </Link>
                  }
                />
              ) : (
                <div className="list">
                  {filteredEvidence.map((s) => {
                    const ws = WINDOW_STATE[s.window_state] ?? WINDOW_STATE.locked_early;
                    return (
                      <div key={s.schedule_id} className="list-row" style={{ alignItems: "flex-start" }}>
                        <div className="grow stack-sm">
                          <strong className="text-sm">{pointLabel(s.stable_point_id, pointTitles)}</strong>
                          <span className="text-xs subtle num">
                            {fmtDateTime(s.window_start_at)} – {fmtDateTime(s.window_end_at)}
                          </span>
                          <span>
                            <Tag tone={ws.tone === "neutral" ? undefined : ws.tone}>
                              <ws.Icon size={11} />
                              {ws.label}
                            </Tag>
                          </span>
                        </div>
                        {s.window_state === "open" && s.sealed_question_id && (
                          <Link
                            href={`/practice?schedule_id=${encodeURIComponent(s.schedule_id)}&question_id=${encodeURIComponent(s.sealed_question_id)}`}
                            className="btn btn-primary btn-sm"
                          >
                            开始换题复测
                            <IconArrowRight size={14} />
                          </Link>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Section>
            </div>

            <div className="review-queues-col">
            <Section title="自主复习" meta={`${filteredSelfReview.length} 项 · 我标记的薄弱点`}>
              {filteredSelfReview.length === 0 ? (
                <EmptyState
                  art="tray"
                  title="暂无自主复习"
                  description="在练习页记录自主自评并标出漏点后，会出现在这里。"
                />
              ) : (
                <div className="list">
                  {filteredSelfReview.map((s) => (
                    <div key={s.schedule_id} className="list-row">
                      <div className="grow stack-sm">
                        <strong className="text-sm">{pointLabel(s.stable_point_id, pointTitles)}</strong>
                        <span className="text-xs subtle num">建议在 {fmtDateTime(s.due_at)} 前回看</span>
                      </div>
                      <Link href="/practice" className="btn btn-sm">
                        去复习
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </Section>
            </div>
            </div>
          </div>
        )}

        {tab === "wrongbook" && (
          <div className="stack" role="tabpanel" aria-label="错题与失因本">
            <div className="row-between" style={{ gap: 10, flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="tag-pill"
                  aria-pressed={wbTagFilter === "all"}
                  onClick={() => setWbTagFilter("all")}
                >
                  全部失因
                </button>
                {ERROR_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="tag-pill"
                    aria-pressed={wbTagFilter === tag}
                    onClick={() => setWbTagFilter(tag)}
                  >
                    {ERROR_TAG_LABELS[tag].short}
                  </button>
                ))}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <input
                  type="text"
                  className="input"
                  style={{ width: "min(200px, 100%)" }}
                  aria-label="检索错题关键词"
                  value={wbQuery}
                  onChange={(e) => setWbQuery(e.target.value)}
                  placeholder="搜采分点或原答…"
                />
                {wbTagFilter !== "all" && (
                  <Link
                    href={`/practice/print?filter=error_tag&error_tag=${encodeURIComponent(wbTagFilter)}`}
                    className="btn btn-sm"
                  >
                    <IconPrinter size={14} />
                    导出此类失因卷
                  </Link>
                )}
              </div>
            </div>

            {(() => {
              const items = filteredWrongBook.filter((it) => {
                if (wbTagFilter !== "all" && it.error_tag !== wbTagFilter) return false;
                if (wbQuery.trim()) {
                  const q = wbQuery.trim().toLowerCase();
                  const hay = `${it.title} ${it.concept_title} ${it.answer_excerpt} ${it.personal_reminder}`.toLowerCase();
                  if (!hay.includes(q)) return false;
                }
                return true;
              });
              if (items.length === 0) {
                return (
                  <EmptyState
                    art="tray"
                    title={(data.wrongBookItems ?? []).length === 0 ? "目前还没有记录在案的错题漏点" : "当前筛选条件下没有匹配错题"}
                    description="在练习页标出遗漏或待核要点并可选打上 E1–E5 失因标签后，这里会自动归档并支持写下个人防错提醒。"
                    action={
                      <Link href="/practice" className="btn btn-primary btn-sm">
                        去闭卷练一题
                        <IconArrowRight size={14} />
                      </Link>
                    }
                  />
                );
              }
              return (
                <div className="directory-list">
                  {items.map((it) => {
                    const editing = wbEditingPt === it.stable_point_id;
                    const tagMeta = it.error_tag
                      ? ERROR_TAG_LABELS[it.error_tag as keyof typeof ERROR_TAG_LABELS]
                      : null;
                    return (
                      <div key={it.stable_point_id} className="directory-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                        <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
                          <div className="row" style={{ gap: 8 }}>
                            <strong className="text-sm">{pointLabel(it.stable_point_id, pointTitles)}</strong>
                            <Tag tone={it.remediation_phase === "已补回" ? "success" : it.remediation_phase === "待复测" ? "primary" : "warn"}>
                              {it.remediation_phase}
                            </Tag>
                            {tagMeta && <Tag>{tagMeta.short}</Tag>}
                            <span className="text-xs subtle">{it.concept_title}</span>
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            <Link href={`/study?concept_id=${encodeURIComponent(it.concept_id)}`} className="btn btn-ghost btn-sm">
                              看速查
                            </Link>
                            <Link href={`/practice?question_id=${encodeURIComponent(it.question_id)}`} className="btn btn-sm">
                              再练一题
                              <IconArrowRight size={13} />
                            </Link>
                          </div>
                        </div>

                        {it.answer_excerpt && (
                          <p className="text-xs muted">
                            <strong>上次原答摘录：</strong>
                            {it.answer_excerpt}
                          </p>
                        )}
                        {it.remediation_text && (
                          <div className="feedback-missed">
                            <span className="text-xs muted">{it.remediation_text}</span>
                          </div>
                        )}

                        {editing ? (
                          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                            <input
                              type="text"
                              className="input grow"
                              value={wbDraftReminder}
                              onChange={(e) => setWbDraftReminder(e.target.value)}
                              placeholder="写一条下次遇到同采分点时给自己的防错提醒…"
                            />
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() => void saveWrongBookReminder(it.stable_point_id)}
                            >
                              保存提醒
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setWbEditingPt(null)}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="row-between" style={{ gap: 8 }}>
                            <span className="text-xs" style={{ color: it.personal_reminder ? "var(--primary-ink)" : "var(--ink-3)" }}>
                              {it.personal_reminder ? `我的防错提醒：${it.personal_reminder}` : "尚未写个人防错提醒"}
                            </span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                setWbEditingPt(it.stable_point_id);
                                setWbDraftReminder(it.personal_reminder);
                              }}
                            >
                              {it.personal_reminder ? "修改提醒" : "写一条防错提醒"}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}

        {tab === "ledger" && (
          <div className="stack" role="tabpanel" aria-label="掌握账本">
            {/* 模块掌握分布条（按包与章节自然序，与下方账本表统一使用「遗漏度 M · 越短越稳」） */}
            {filteredModules.length > 0 && (
              <Section
                title={`${activePackMeta ? `${activePackMeta.title} · ` : ""}各模块掌握分布（共 ${filteredModules.length} 个考点）`}
                meta="与下方账本口径一致：展示平均遗漏程度 M（条越短越稳，0.00 为稳固）"
              >
                <div className="module-bars">
                  {filteredModules.map((mod) => {
                    const chMatch = mod.chapter.match(/第\s*(\d+)\s*节/);
                    const chLabel = chMatch ? `第 ${chMatch[1]} 节` : mod.chapter;
                    const statusTag =
                      mod.avgM === null
                        ? { label: "未首练", tone: undefined as undefined | "warn" | "success" }
                        : mod.avgM >= 0.5
                          ? { label: `待巩固 · M=${mod.avgM.toFixed(2)}`, tone: "warn" as const }
                          : { label: `较稳 · M=${mod.avgM.toFixed(2)}`, tone: "success" as const };
                    return (
                      <div key={mod.concept_id} className="module-bar-item">
                        <div className="row-between" style={{ gap: 6 }}>
                          <span className="text-xs subtle">
                            {reviewPacks.length > 1 && packFilter === "all" && mod.pack_title
                              ? `${mod.pack_title} · ${chLabel}`
                              : chLabel}
                          </span>
                          <Tag tone={statusTag.tone}>{statusTag.label}</Tag>
                        </div>
                        <strong className="text-xs" style={{ lineHeight: 1.45 }}>
                          {mod.title}
                        </strong>
                        <MiniBar
                          value={mod.avgM !== null ? mod.avgM : 0}
                          tone={mod.avgM !== null && mod.avgM >= 0.5 ? "warn" : "success"}
                        />
                      </div>
                    );
                  })}
                </div>
              </Section>
            )}

            {filteredLedger.length === 0 ? (
              <EmptyState
                art="ledger"
                title="还没有核定过的作答"
                description="完成一次闭卷作答并选择「核定提交」后，这里会显示每个采分点的掌握情况。"
              />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>采分点（点击追溯原答）</th>
                      <th>遗漏程度 M</th>
                      <th>有效独答 / 遗漏</th>
                      <th>补回</th>
                      <th>自评</th>
                      <th>下次回看</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedger.map((l) => (
                      <tr
                        key={`${l.concept_id}-${l.stable_point_id}-${l.knowledge_version}`}
                        className="ledger-row-btn"
                        onClick={() => void openHistoryDrawer(l.concept_id, l.stable_point_id)}
                      >
                        <td>
                          <div className="strong">{pointLabel(l.stable_point_id, pointTitles)}</div>
                          <div className="text-xs subtle">{l.concept_title || l.concept_id}</div>
                        </td>
                        <td>
                          <div className="m-cell">
                            <MiniBar
                              value={l.m_score}
                              tone={l.m_score >= 0.5 ? "warn" : "success"}
                              label={`遗漏程度 ${l.m_score.toFixed(4)}`}
                            />
                            <span className="mono strong">{l.m_score.toFixed(4)}</span>
                            <Tag tone={l.m_score >= 0.5 ? "warn" : l.m_score < 0.25 ? "success" : undefined}>
                              {l.m_score >= 0.5 ? "待巩固" : l.m_score < 0.25 ? "已稳固" : "稳固中"}
                            </Tag>
                          </div>
                        </td>
                        <td className="num">
                          {l.effective_n} 次 / {l.effective_m} 次
                        </td>
                        <td className="num">{l.recovered_count}</td>
                        <td className="num">{l.self_review_count}</td>
                        <td className="text-xs subtle num">{fmtDateTime(l.fsrs_due_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <Disclosure summary="掌握度怎么算">
              <p>
                M 表示一个采分点「被漏掉的程度」，0 到 1，越低越好。只有无提示的闭卷独答，以及在第 6–9
                天窗口内完成的换题复测会更新它；自评、看过答案后的补写、阅读卡壳等只作提醒，单独统计。点击账本任意一行即可展开完整因果追溯。
              </p>
            </Disclosure>

            {/* 双版本草稿 Diff 裁决器（自然中文文案，绝不裸露工程代号） */}
            {data.conflicts.length > 0 && (
              <Section title="双版本草稿裁决" meta={`${data.conflicts.length} 条`}>
                <div className="stack">
                  {data.conflicts.map((c) => (
                    <div key={c.conflict_id} className="surface surface-pad stack-sm">
                      <div className="row-between">
                        <strong className="text-sm">
                          同一作答出现两份不同草稿（{fmtDateTime(c.created_at)}）
                        </strong>
                        <Tag tone={c.resolved_choice ? "success" : "warn"}>
                          {c.resolved_choice === "keep_existing"
                            ? "已裁决：保留原版"
                            : c.resolved_choice === "adopt_incoming"
                              ? "已裁决：采纳新稿并留痕"
                              : c.resolved_choice === "keep_both"
                                ? "已裁决：双版并存"
                                : "待裁决"}
                        </Tag>
                      </div>
                      <div className="diff-grid">
                        <div className="stack-sm">
                          <span className="text-xs subtle">
                            原保存版本（{fmtDateTime(c.existing_submitted_at)}）
                          </span>
                          <div className="diff-box">{c.existing_answer_text || "（空）"}</div>
                        </div>
                        <div className="stack-sm">
                          <span className="text-xs subtle">
                            新提交草稿（{fmtDateTime(c.incoming_submitted_at)}）
                          </span>
                          <div className="diff-box">{c.incoming_answer_text || "（空）"}</div>
                        </div>
                      </div>
                      {!c.resolved_choice && (
                        <div className="row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void resolveConflict(c.conflict_id, "keep_existing")}
                          >
                            保留原版
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void resolveConflict(c.conflict_id, "adopt_incoming")}
                          >
                            采纳新稿并留痕
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => void resolveConflict(c.conflict_id, "keep_both")}
                          >
                            双版并存
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}
          </div>
        )}

        {tab === "checklist" && (
          <div className="stack" role="tabpanel" aria-label="考前清单">
            <div className="row-between">
              <span className="text-sm subtle">
                按重要程度与未补回状态自动分三栏，可直接导出为专属 A4 止血题册。
              </span>
              <Link
                href={
                  packFilter !== "all"
                    ? `/practice/print?filter=rewrite&pack_id=${encodeURIComponent(packFilter)}`
                    : "/practice/print?filter=rewrite"
                }
                className="btn btn-primary btn-sm"
              >
                <IconPrinter size={14} />
                生成专属 A4 止血题册
              </Link>
            </div>
            <div className="split-3">
              {(
                [
                  { key: "rewriteAgain", title: "再写一次", hint: "重要且还没补回", tone: "var(--warn)" },
                  { key: "quickGlance", title: "扫一眼", hint: "重要但已经补回", tone: "var(--primary)" },
                  { key: "deferrable", title: "可暂缓", hint: "拓展要点，时间紧可放", tone: "var(--ink-3)" },
                ] as const
              ).map((col) => {
                const items = filteredChecklist[col.key];
                return (
                  <Section
                    key={col.key}
                    title={
                      <>
                        <span className="dot" style={{ color: col.tone }} aria-hidden="true" />
                        {col.title}
                      </>
                    }
                    meta={`${items.length} · ${col.hint}`}
                  >
                    {items.length === 0 ? (
                      <p className="text-sm subtle" style={{ padding: "8px 0" }}>
                        暂无
                      </p>
                    ) : (
                      <div className="list">
                        {items.map((i) => {
                          const cid = i.concept_id ?? "";
                          const qid = cid ? data.conceptQuestionMap?.[cid] : undefined;
                          const href =
                            col.key === "rewriteAgain" && qid
                              ? `/practice?question_id=${encodeURIComponent(qid)}`
                              : cid
                                ? `/study?concept_id=${encodeURIComponent(cid)}`
                                : "/practice";
                          return (
                            <Link key={i.stable_point_id} href={href} className="checklist-link">
                              <span>{humanizeTitle(i.title, pointTitles)}</span>
                              <IconArrowRight size={14} style={{ color: "var(--ink-3)", flexShrink: 0 }} />
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </Section>
                );
              })}
            </div>
          </div>
        )}

        {tab === "ai" && (
          <div className="stack" role="tabpanel" aria-label="手动 AI 精细分析">
            {data.aiReadiness && (
              <div className="surface surface-pad stack-sm" data-testid="ai-readiness-strip">
                <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <Tag tone="success" dot>
                      严格只读 · 绝不改写掌握账本
                    </Tag>
                    <Tag tone="primary">{data.aiReadiness.tierLabel}</Tag>
                    <Tag tone="outline">小样本禁出 95% 置信区间</Tag>
                  </div>
                  <span className="text-xs subtle num">
                    有效独答 {data.aiReadiness.validSubjectiveAttempts} 次 · 覆盖{" "}
                    {data.aiReadiness.distinctConceptCount} 考点 · 未测{" "}
                    {data.aiReadiness.unobservedConceptCount} 考点不判薄弱
                  </span>
                </div>
                <p className="text-xs muted">{data.aiReadiness.statusSummary}</p>
                {data.aiReadiness.disabledModules.length > 0 && (
                  <div className="stack-xs">
                    {data.aiReadiness.disabledModules.map((dm) => (
                      <p key={dm.module} className="text-xs subtle">
                        · 已自动关闭「{dm.label}」：{dm.reason}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="surface surface-pad stack">
              <div className="row-between" style={{ alignItems: "flex-start" }}>
                <div className="stack-sm">
                  <strong className="text-sm">手动单轮 AI 精细分析（仅发你的脱敏复盘，绝不自动外发）</strong>
                  <span className="text-xs subtle">
                    自动汇总你自己的原答片段、薄弱采分点、错因分布与笔记，不含受版权保护题面与密封变式。你可以自由删改后再发送或复制。
                  </span>
                </div>
                <Tag tone={byokInfo?.enabled ? "success" : undefined} dot>
                  {byokInfo?.enabled
                    ? byokInfo.offlineMode
                      ? `本机模型 · ${byokInfo.model}`
                      : `已连远端 · ${byokInfo.model}`
                    : "纯离线模式（支持一键复制分析文字）"}
                </Tag>
              </div>

              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className="text-xs subtle">选择分析方向：</span>
                {AI_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="tag-pill"
                    aria-pressed={aiTemplateId === tpl.id}
                    onClick={() => setAiTemplateId(tpl.id)}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>

              <div className="field">
                <label htmlFor="review-ai-input">待分析的个人脱敏复盘材料（可手动补充你的困惑）</label>
                <textarea
                  id="review-ai-input"
                  className="textarea"
                  style={{ minHeight: 150 }}
                  value={aiInput}
                  onChange={(e) => setAiInput(e.target.value)}
                />
              </div>

              <label className="check" style={{ color: "var(--ink-2)" }}>
                <input
                  type="checkbox"
                  checked={aiConfirmed}
                  onChange={(e) => setAiConfirmed(e.target.checked)}
                />
                我已核对以上个人复盘文本，确认无敏感隐私后再手动发起单轮分析
              </label>

              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={aiBusy || !byokInfo?.enabled || !aiConfirmed || !aiInput.trim()}
                  onClick={() => void runManualAiAnalysis()}
                >
                  {aiBusy ? "正在分析中…" : "手动发起 AI 精细分析"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!aiInput.trim()}
                  onClick={() => void copyAiPrompt()}
                >
                  {aiCopied ? (
                    <>
                      <IconCheck size={13} />
                      已复制
                    </>
                  ) : (
                    "一键复制给 DeepSeek / 豆包 / Kimi 分析"
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!aiInput.trim()}
                  onClick={downloadAiMarkdown}
                >
                  下载复盘分析素材 (.md)
                </button>
                <Link href="/tools?section=byok" className="btn btn-ghost btn-sm">
                  {byokInfo?.enabled ? "调整 AI 助手设置" : "去开启内置 AI 助手 →"}
                </Link>
              </div>

              {!byokInfo?.enabled && (
                <p className="text-xs subtle">
                  提示：没配 AI 账号也能用——点「一键复制给 DeepSeek / 豆包 / Kimi 分析」直接粘到你常用的 AI 网页即可；想在这里一键生成，点右侧去开启 AI 助手。
                </p>
              )}

              {aiNotice && <Callout tone="warn">{aiNotice}</Callout>}

              {aiOutput && (
                <div className="gen-card stack-sm">
                  <div className="row-between">
                    <strong className="text-sm">AI 精细分析结论</strong>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void saveAiAnalysisToNote()}
                    >
                      一键存为本机笔记
                    </button>
                  </div>
                  {aiGuardAudit && (
                    <Callout
                      tone={aiGuardAudit.passed ? "success" : "warn"}
                      title={aiGuardAudit.summaryLabel}
                    >
                      {aiGuardAudit.findings.length > 0 && (
                        <div className="stack-xs" style={{ marginTop: 6 }}>
                          {aiGuardAudit.findings.map((f) => (
                            <div key={f.ruleId} className="stack-xs">
                              <strong className="text-xs">
                                [{f.ruleId} · {f.discipline}] {f.title}（命中：「{f.matchedSnippet}」）
                              </strong>
                              <span className="text-xs muted">准确纠偏：{f.correction}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </Callout>
                  )}
                  <pre className="code" style={{ whiteSpace: "pre-wrap", background: "var(--surface)" }}>
                    {aiOutput}
                  </pre>
                </div>
              )}

              <Disclosure summary="查看将要发给 AI 的完整文字">
                <pre className="code" style={{ whiteSpace: "pre-wrap" }}>
                  {fullAiPrompt}
                </pre>
              </Disclosure>
            </div>

            <div className="surface surface-pad stack" data-testid="offline-ai-guard-box">
              <div className="stack-xs">
                <strong className="text-sm">外部 AI 回复防幻觉体检（纯本机离线 · 12 条心理学高危口误核查）</strong>
                <span className="text-xs subtle">
                  把 DeepSeek / 豆包 / Kimi 等外部工具生成的心理学解析或记忆口诀粘贴到这里，本机即时拦截「区分效度低」「ABBA 混用」「增大样本量同降 α 与 β」及小样本伪精确预测等常见口误。
                </span>
              </div>
              <textarea
                className="textarea"
                aria-label="粘贴外部 AI 回复进行防幻觉核查"
                style={{ minHeight: 110 }}
                value={offlineCheckInput}
                onChange={(e) => setOfflineCheckInput(e.target.value)}
                placeholder="粘贴外部 AI 给你的心理学纠偏、记忆口诀或分数预测…"
              />
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={offlineCheckBusy || !offlineCheckInput.trim()}
                  onClick={() => void runOfflineGuardAudit()}
                >
                  {offlineCheckBusy ? "核查中…" : "运行 12 条防幻觉核查"}
                </button>
                {offlineCheckInput && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setOfflineCheckInput("");
                      setOfflineCheckAudit(null);
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
              {offlineCheckAudit && (
                <div data-testid="offline-ai-guard-result" className="stack-sm">
                  <Callout
                    tone={offlineCheckAudit.passed ? "success" : "warn"}
                    title={offlineCheckAudit.summaryLabel}
                  >
                    {offlineCheckAudit.findings.length > 0 ? (
                      <div className="stack-sm" style={{ marginTop: 6 }}>
                        {offlineCheckAudit.findings.map((f) => (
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
                      </div>
                    ) : (
                      <p className="text-xs muted">
                        未检测到 12 条心理学高危幻觉、伪精确 95% 置信区间或焦虑夸大表述。
                      </p>
                    )}
                  </Callout>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 原答全链路追溯抽屉 */}
      {drawerPoint && (
        <div
          className="drawer-sheet-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerPoint(null);
          }}
        >
          <aside className="drawer-sheet" role="dialog" aria-modal="true" aria-label="原答全链路追溯">
            <div className="row-between">
              <div>
                <p className="eyebrow">原答全链路追溯</p>
                <h2 style={{ fontSize: 18, fontWeight: 680 }}>{drawerPoint.title}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭追溯抽屉"
                onClick={() => setDrawerPoint(null)}
              >
                <IconClose size={18} />
              </button>
            </div>

            {!history ? (
              <p className="subtle">正在载入历史原答与演变轨迹…</p>
            ) : (
              <>
                {history.personal_reminder && (
                  <Callout tone="info" title="我的个人提醒">
                    {history.personal_reminder}
                  </Callout>
                )}

                <Section title="掌握度演变轨迹">
                  {history.trail.length === 0 ? (
                    <p className="text-sm subtle">暂无演变记录。</p>
                  ) : (
                    <div className="list">
                      {history.trail.map((step, idx) => (
                        <div key={`${step.attempt_id}-${idx}`} className="list-row" style={{ alignItems: "flex-start" }}>
                          <div className="grow stack-sm">
                            <div className="row">
                              <Tag tone={step.verdict === "hit" ? "success" : step.verdict === "missed" ? "warn" : undefined}>
                                {step.verdict === "hit" ? "命中" : step.verdict === "missed" ? "遗漏" : "待核"}
                              </Tag>
                              <span className="text-xs subtle num">{fmtDateTime(step.at)}</span>
                              <span className="text-xs mono">
                                M: {step.m_before.toFixed(2)} → {step.m_after.toFixed(2)}
                              </span>
                            </div>
                            <span className="text-xs muted">{step.reason}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Section>

                <Section title="历史原答与修订记录（可复核改判）">
                  <div className="directory-list">
                    {history.judgments.map((j) => (
                      <div key={j.judgment_id} className="directory-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                        <div className="row-between">
                          <Tag tone={j.verdict === "hit" ? "success" : j.verdict === "missed" ? "warn" : undefined}>
                            {j.verdict === "hit" ? "命中" : j.verdict === "missed" ? "遗漏" : "待核"}
                          </Tag>
                          <span className="text-xs subtle num">{fmtDateTime(j.submitted_at)}</span>
                        </div>
                        <p className="text-sm" style={{ overflowWrap: "anywhere" }}>{j.answer_excerpt || j.answer_text}</p>
                        {j.reason_note && <p className="text-xs subtle">备注：{j.reason_note}</p>}
                        <div className="row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void resolvePending(j.attempt_id, drawerPoint.stablePointId, "hit")}
                          >
                            改判为命中
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => void resolvePending(j.attempt_id, drawerPoint.stablePointId, "missed")}
                          >
                            改判为遗漏
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
              </>
            )}
          </aside>
        </div>
      )}

      <Toast message={toast.message} />
    </div>
  );
}
