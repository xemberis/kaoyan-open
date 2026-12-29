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
  Section,
  Segmented,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { OnboardingWizard } from "@/components/OnboardingWizard";
import { HEALTH_REFRESH_EVENT } from "@/components/NavShell";
import {
  IconArrowRight,
  IconBook,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconCompass,
  IconHelp,
  IconListChecks,
  IconPen,
  IconPrinter,
  IconTarget,
} from "@/components/ui/Icons";
import {
  fmtDateTime,
  fmtDay,
  greetingFor,
  humanizeTitle,
  ROUTE_INFO,
  SOURCE_LABELS,
  SOURCE_REASONS,
  usePointTitles,
} from "@/lib/display";

interface TodayTask {
  target_key: string;
  concept_id: string;
  stable_point_id: string;
  title: string;
  sources: string[];
  priority_p: number;
  estimated_minutes: number;
  schedule_id: string | null;
  question_id: string | null;
  reason: string;
}

interface TodayData {
  now: number;
  clockOffsetHours: number;
  isSimulatedClock: boolean;
  settings: {
    study_stage: string;
    active_exam_scope_id: string;
    daily_budget_minutes: number;
    pause_new_questions: boolean;
    last_question_id: string | null;
    exam_date: string | null;
    easy_days: number[];
    onboarding_dismissed: boolean;
    deload_max_items: number | null;
  };
  stage: {
    id: string;
    code: string;
    label: string;
    summary: string;
    primaryActions: Array<{ label: string; href: string; hint: string }>;
    collapsibleTip: string;
  };
  allStages: Array<{ id: string; code: string; label: string }>;
  activeScope: {
    exam_scope_id: string;
    school_name: string;
    year: number;
    exam_code: string;
    route_status: string;
    textbook_edition: string;
  } | null;
  scopes: Array<{ exam_scope_id: string; school_name: string; route_status: string }>;
  enabledPackCount: number;
  onlyDemoPack: boolean;
  lastAttempt: { submitted_at: number; question_id: string } | null;
  chapterProgress: {
    totalConcepts: number;
    practicedConcepts: number;
    totalEffectivePoints: number;
    recoveredPoints: number;
  };
  packBreakdown?: Array<{
    pack_id: string;
    title: string;
    totalConcepts: number;
    practicedConcepts: number;
    recoveredPoints: number;
  }>;
  conceptPackMap?: Record<string, { pack_id: string; pack_title: string }>;
  backupHealth?: {
    lastBackupAt: number | null;
    realRecordCount: number;
    needsReminder: boolean;
  };
  hasUndoSnapshot: boolean;
  queue: {
    tasks: TodayTask[];
    overflowCount: number;
    totalEstimatedMinutes: number;
    interruptionDays: number;
    deloadRecommended: boolean;
    isEasyDay: boolean;
    effectiveBudgetMinutes: number;
    examDaysRemaining: number | null;
  };
}

interface ReviewSnapshot {
  evidenceSchedules: Array<{ window_state: string; window_start_at: number }>;
  ledger: Array<{ effective_n: number }>;
}

const WEEKDAYS = [
  { id: 1, label: "周一" },
  { id: 2, label: "周二" },
  { id: 3, label: "周三" },
  { id: 4, label: "周四" },
  { id: 5, label: "周五" },
  { id: 6, label: "周六" },
  { id: 0, label: "周日" },
];

function taskHref(task: TodayTask | null) {
  if (!task) return "/practice?from=today";
  if (task.schedule_id) return `/practice?schedule_id=${encodeURIComponent(task.schedule_id)}&from=today`;
  if (task.question_id) return `/practice?question_id=${encodeURIComponent(task.question_id)}&from=today`;
  return "/practice?from=today";
}

function taskReason(task: TodayTask) {
  const primary = task.sources.includes("evidence_retest")
    ? "evidence_retest"
    : task.sources[0] ?? "initial_core";
  return SOURCE_REASONS[primary] ?? "按目标重点、个人漏点与剩余时间排在今天的第一位。";
}

const PATH_STEPS = [
  { href: "/study", title: "范围与速查", desc: "确认考什么，三分钟抓住要点", Icon: IconBook },
  { href: "/practice", title: "闭卷首答", desc: "合上书写一遍，暴露真实漏点", Icon: IconPen },
  { href: "/review", title: "核对纠偏", desc: "逐点对照答案，只记真正漏掉的", Icon: IconListChecks },
  { href: "/practice/print", title: "复测分印", desc: "隔几天换题再写，纸笔同样可核", Icon: IconPrinter },
];

export function TodayClient({
  initialData,
  initialReview,
  initialPointTitles,
}: {
  initialData: TodayData;
  initialReview: ReviewSnapshot;
  initialPointTitles: Record<string, string>;
}) {
  const [data, setData] = useState<TodayData>(initialData);
  const [review, setReview] = useState<ReviewSnapshot>(initialReview);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const pointTitles = usePointTitles(0, initialPointTitles);

  const load = useCallback(async () => {
    const [tRes, rRes] = await Promise.all([
      fetch("/api/today", { cache: "no-store" }),
      fetch("/api/review", { cache: "no-store" }),
    ]);
    if (tRes.ok) setData(await tRes.json());
    if (rRes.ok) setReview(await rRes.json());
  }, []);

  async function patchSetting(patch: Record<string, unknown>, msg?: string) {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok && msg) toast.show(msg);
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function runDeload(action: "pause_new" | "resume_new" | "top_two" | "reschedule" | "undo_reschedule") {
    setSaving(true);
    try {
      const res = await fetch("/api/today/deload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const out = await res.json().catch(() => ({}));
      if (out.message) toast.show(out.message);
      await load();
    } finally {
      setSaving(false);
    }
  }

  const route = data.activeScope
    ? ROUTE_INFO[data.activeScope.route_status] ?? ROUTE_INFO.generic_only
    : null;
  const topTask = data.queue.tasks[0] ?? null;
  const budget = Math.max(1, data.queue.effectiveBudgetMinutes || data.settings.daily_budget_minutes);
  const planned = data.queue.totalEstimatedMinutes;

  const evidence = review?.evidenceSchedules ?? [];
  const openWindows = evidence.filter((s) => s.window_state === "open").length;
  const upcoming = evidence
    .filter((s) => s.window_state === "locked_early")
    .sort((a, b) => a.window_start_at - b.window_start_at)[0];
  const effectivePoints = (review?.ledger ?? []).filter((l) => Number(l.effective_n) > 0).length;

  const showOnboarding =
    !data.settings.onboarding_dismissed &&
    !data.lastAttempt &&
    data.enabledPackCount > 0;

  const cp = data.chapterProgress;
  const progressRatio = cp.totalConcepts > 0 ? cp.practicedConcepts / cp.totalConcepts : 0;

  function toggleEasyDay(dayId: number) {
    const cur = new Set(data.settings.easy_days ?? []);
    if (cur.has(dayId)) cur.delete(dayId);
    else cur.add(dayId);
    void patchSetting({ easy_days: [...cur] }, "已更新轻松日安排");
  }

  return (
    <div className="page page-compact">
      <header className="today-head">
        <div className="page-header-copy">
          <div className="page-header-meta">
            <span className="eyebrow">
              今日学习 · <span className="num">{fmtDay(data.now)}</span>
            </span>
            {data.activeScope && route && (
              <Tag tone={route.tone} dot>
                {data.activeScope.school_name}
              </Tag>
            )}
            {data.queue.isEasyDay && <Tag tone="success">今日轻松日</Tag>}
            {data.queue.examDaysRemaining !== null && (
              <Tag tone="primary">距考期 {data.queue.examDaysRemaining} 天</Tag>
            )}
            {data.isSimulatedClock && (
              <Tag tone="warn">
                <IconClock size={12} />
                演练 +{data.clockOffsetHours}h
              </Tag>
            )}
          </div>
          <h1 className="serif-title" style={{ fontSize: 25 }}>
            {greetingFor(data.now)}，今天从最该做的一步开始
          </h1>
        </div>
        <div className="today-stage">
          <label htmlFor="stage-select" className="text-xs subtle">
            备考阶段
          </label>
          <select
            id="stage-select"
            className="select select-sm"
            disabled={saving}
            value={data.settings.study_stage}
            onChange={(e) => void patchSetting({ study_stage: e.target.value })}
          >
            {data.allStages.map((st) => (
              <option key={st.id} value={st.id}>
                {st.code} · {st.label}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* 新用户上线必经第一步：聚焦首登引导弹窗（完成或跳过后直入浓缩一屏首页） */}
      {showOnboarding && (
        <OnboardingWizard
          mode="modal"
          initialStage={data.settings.study_stage}
          initialBudget={data.settings.daily_budget_minutes}
          initialExamDate={data.settings.exam_date}
          firstQuestionHref={taskHref(topTask)}
          onDismiss={() => void load()}
          onSaved={() => load()}
        />
      )}

      {data.enabledPackCount === 0 ? (
        <div className="surface surface-pad">
          <EmptyState
            title="当前未挂载已启用的内容包"
            description="把正式资料库的内容包放进 content-packs 目录后在全局工具中扫描，或重新启用示例内容包，即可恢复今日排程。"
            action={
              <Link href="/tools" className="btn btn-primary">
                前往全局工具管理内容包
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <div className="focus-zone">
            <div className="stack">
              <section className="hero" aria-label="下一步建议">
                <div className="hero-main">
                  <p className="hero-kicker">
                    <IconCompass size={14} />
                    下一步建议
                  </p>
                  <h2 className="hero-title">
                    {topTask
                      ? humanizeTitle(topTask.title, pointTitles)
                      : "今天的排程已经清空，可以自主闭卷试一题"}
                  </h2>
                  <p className="hero-reason">
                    {topTask
                      ? taskReason(topTask)
                      : data.lastAttempt
                        ? "今天的任务都完成了。想多练一点，可以再闭卷写一题，或去复盘页看看本周进展。"
                        : "无需登录、完全离线：闭卷写一遍 → 逐点核对 → 第 6–9 天换题复测。"}
                  </p>
                  <div className="hero-actions">
                    <Link
                      href={data.settings.study_stage === "stage2_notes" ? "/study/notes" : taskHref(topTask)}
                      className="btn btn-primary btn-lg"
                    >
                      <span>
                        {data.settings.study_stage === "stage2_notes"
                          ? "导入我的笔记生题"
                          : topTask
                            ? "开始这一项"
                            : "进入闭卷练习"}
                      </span>
                      <IconArrowRight size={16} />
                    </Link>
                    <Link href="/study/notes?mode=topic" className="btn btn-lg">
                      <IconBook size={14} />
                      主题 / 笔记生题
                    </Link>
                    <span className="hero-pill">
                      <IconClock size={14} />
                      预计 {topTask ? topTask.estimated_minutes : 8} 分钟
                    </span>
                  </div>
                  {topTask && (
                    <details className="hero-why">
                      <summary>
                        <IconHelp size={13} />
                        为什么推荐这一项
                      </summary>
                      <div className="hero-why-body">
                        <p>
                          系统会优先安排「已经到期的隔周复测」和「还没闭卷摸底的高频核心考点」，每天只挑最值得练的 2–3 项，避免盲目刷题。
                        </p>
                      </div>
                    </details>
                  )}
                </div>
                <div className="hero-aside" aria-label="今日预算与本章进度">
                  <div className="hero-stat">
                    <span className="hero-stat-label">今日排程占用</span>
                    <span className="hero-stat-value">
                      {planned}′ <span className="hero-stat-sub">/ {budget}′ 预算</span>
                    </span>
                    <MiniBar value={planned / budget} tone="primary" />
                  </div>
                  <div className="hero-stat">
                    <span className="hero-stat-label">
                      {(data.packBreakdown?.length ?? 0) > 1 ? "总闭卷进度" : "本章闭卷进度"}
                    </span>
                    <span className="hero-stat-value">
                      {cp.practicedConcepts} <span className="hero-stat-sub">/ {cp.totalConcepts} 节</span>
                    </span>
                    <MiniBar value={progressRatio} tone="primary" label={`已闭卷 ${cp.practicedConcepts} 节`} />
                    <span className="hero-stat-sub">
                      {(data.packBreakdown?.length ?? 0) > 1
                        ? `跨 ${data.packBreakdown!.length} 个专题 · 已补回 ${cp.recoveredPoints} 点`
                        : `已补回 ${cp.recoveredPoints} 个要点`}
                    </span>
                  </div>
                </div>
              </section>

              {data.activeScope?.route_status === "hold" && (
                <Callout
                  tone="warn"
                  title="当前考试范围依据不足，暂不判定"
                  action={
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void patchSetting({ active_exam_scope_id: "scope-312-2028-generic" })}
                    >
                      切回学科通用范围
                    </button>
                  }
                >
                  缺少当年官方依据或书目存在冲突，系统不会冒充院校结论。可以先按学科通用范围练习。
                </Callout>
              )}

              {/* 三项减压全接线 + 一键撤销 */}
              {(data.queue.deloadRecommended || data.settings.pause_new_questions || data.settings.deload_max_items === 2 || data.hasUndoSnapshot) && (
                <Callout
                  tone="warn"
                  title={
                    data.queue.interruptionDays >= 7
                      ? `已经 ${data.queue.interruptionDays} 天没练了，先减量找回节奏`
                      : "随时按今天精力调节任务量（中断不记错）"
                  }
                >
                  <div className="row" style={{ marginTop: 6, gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={saving}
                      onClick={() =>
                        void runDeload(data.settings.pause_new_questions ? "resume_new" : "pause_new")
                      }
                    >
                      {data.settings.pause_new_questions ? "恢复新题" : "暂停新题"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={saving}
                      onClick={() => void runDeload("top_two")}
                    >
                      今天只做 2 项
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={saving}
                      onClick={() => void runDeload("reschedule")}
                    >
                      重排剩余任务
                    </button>
                    {data.hasUndoSnapshot && (
                      <button
                        type="button"
                        className="btn btn-soft btn-sm"
                        disabled={saving}
                        onClick={() => void runDeload("undo_reschedule")}
                      >
                        撤销重排
                      </button>
                    )}
                  </div>
                </Callout>
              )}
            </div>

            <section className="schedule" aria-label="今日排程">
              <div className="section-head">
                <h2 className="section-title">今日排程</h2>
                <span className="section-meta">
                  {data.queue.tasks.length} 项 · 约 {planned} 分钟
                </span>
              </div>

              <div className="row-between">
                <span className="text-xs subtle">每日预算</span>
                <Segmented
                  ariaLabel="每日学习预算"
                  value={data.settings.daily_budget_minutes}
                  disabled={saving}
                  onChange={(min) => void patchSetting({ daily_budget_minutes: min })}
                  items={[15, 30, 45, 60].map((m) => ({ value: m, label: `${m}m` }))}
                />
              </div>

              <div className="budget-bar">
                <MiniBar value={planned / budget} />
                <span>{Math.min(100, Math.round((planned / budget) * 100))}%</span>
              </div>

              {data.queue.tasks.length === 0 ? (
                <EmptyState
                  art="calendar"
                  title="今天没有排程"
                  description="可以自主选一题闭卷练习，或去学习页看看速查。"
                />
              ) : (
                <div className="list">
                  {data.queue.tasks.map((task, idx) => {
                    const packMeta =
                      (data.packBreakdown?.length ?? 0) > 1
                        ? data.conceptPackMap?.[task.concept_id]
                        : undefined;
                    return (
                    <Link key={task.target_key} href={taskHref(task)} className="task-row">
                      <span className="task-index">{idx + 1}</span>
                      <span className="task-body">
                        <span className="task-title">{humanizeTitle(task.title, pointTitles)}</span>
                        <span className="row" style={{ gap: 6 }}>
                          {packMeta && <Tag>{packMeta.pack_title}</Tag>}
                          {task.sources.map((src) => (
                            <Tag
                              key={src}
                              tone={
                                src === "evidence_retest"
                                  ? "warn"
                                  : src === "self_review"
                                    ? "primary"
                                    : undefined
                              }
                            >
                              {SOURCE_LABELS[src] ?? src}
                            </Tag>
                          ))}
                        </span>
                      </span>
                      <span className="task-min num">{task.estimated_minutes}′</span>
                      <IconChevronRight size={15} style={{ color: "var(--ink-3)" }} />
                    </Link>
                    );
                  })}
                </div>
              )}

              <div className="row-between text-xs subtle">
                <span>
                  {data.queue.overflowCount > 0
                    ? `另有 ${data.queue.overflowCount} 项超出预算，已顺延`
                    : data.settings.pause_new_questions
                      ? "已暂停新题，只保留复测与复习"
                      : "排程会随作答实时更新"}
                </span>
                <Link href="/review" className="link">
                  全部复盘
                  <IconArrowRight size={13} />
                </Link>
              </div>
            </section>
          </div>

          <MetricBand>
            <Link href="/practice" className="metric-link-wrap" aria-label="前往练习中心查看今日待办">
              <Metric
                icon={<IconTarget size={13} />}
                label="今日待办"
                value={data.queue.tasks.length}
                unit="项"
                hint={`约 ${planned} 分钟 · 预算 ${budget} 分钟`}
              />
            </Link>
            <Link href="/review?tab=ledger" className="metric-link-wrap" aria-label="前往掌握账本查看闭卷已练">
              <Metric
                icon={<IconPen size={13} />}
                label="闭卷已练"
                value={effectivePoints}
                unit="个采分点"
                hint={
                  data.lastAttempt
                    ? `最近一次作答 ${fmtDateTime(data.lastAttempt.submitted_at)}`
                    : "只统计无提示的闭卷作答"
                }
              />
            </Link>
            <Link href="/review" className="metric-link-wrap" aria-label="前往复盘查看换题复测窗口">
              <Metric
                icon={<IconCalendar size={13} />}
                label="复测窗口"
                value={openWindows}
                unit={`/ ${evidence.length} 已开启`}
                hint={
                  upcoming
                    ? `下一个窗口 ${fmtDateTime(upcoming.window_start_at)} 开启`
                    : evidence.length > 0
                      ? "窗口内换题复测才计入正式掌握度"
                      : "核对出漏点后会自动预约"
                }
              />
            </Link>
          </MetricBand>

          {/* 4 步学习闭环紧凑条（单行呈现从速查到换题复测的真实进度） */}
          <nav className="loop-strip" aria-label="学习闭环进度">
            {[
              {
                num: 1,
                label: "速查与逻辑图",
                meta: `${cp.totalConcepts} 节考点`,
                href: "/study",
                done: cp.practicedConcepts > 0,
              },
              {
                num: 2,
                label: "闭卷首答",
                meta: `已练 ${cp.practicedConcepts}/${cp.totalConcepts} 节`,
                href: "/practice",
                done: cp.practicedConcepts > 0,
              },
              {
                num: 3,
                label: "逐点核对",
                meta: `已补回 ${cp.recoveredPoints} 点`,
                href: "/review?tab=ledger",
                done: cp.recoveredPoints > 0,
              },
              {
                num: 4,
                label: "隔周换题复测",
                meta: evidence.length > 0 ? `${openWindows}/${evidence.length} 开启` : "核漏后自动约",
                href: "/review",
                done: openWindows > 0,
              },
            ].map((step) => (
              <Link
                key={step.num}
                href={step.href}
                className="loop-step"
                data-done={step.done ? "true" : undefined}
              >
                <span className="loop-step-dot" aria-hidden="true" />
                <span className="stack-xs" style={{ gap: 2, minWidth: 0 }}>
                  <strong className="text-xs" style={{ color: "var(--ink)" }}>{step.label}</strong>
                  <span className="text-xs subtle num">{step.meta}</span>
                </span>
              </Link>
            ))}
          </nav>

          {/* 低频数据备份提醒（仅在有 ≥3 条真实记录且超过 7 天未备份时温和提示） */}
          {data.backupHealth?.needsReminder && (
            <div className="feedback-missed row-between" role="status" data-testid="backup-reminder">
              <span className="text-xs">
                <strong>本机已有 {data.backupHealth.realRecordCount} 条作答与笔记，</strong>
                {data.backupHealth.lastBackupAt
                  ? `上次备份于 ${fmtDateTime(data.backupHealth.lastBackupAt)}，建议顺手导出最新备份。`
                  : "尚未下载过离线备份，建议花 3 秒存一份在电脑里。"}
              </span>
              <Link href="/tools?section=backup" className="btn btn-sm">
                去备份
                <IconArrowRight size={13} />
              </Link>
            </div>
          )}

          {/* 浓缩折叠设置区（移除与左侧栏重复的 4 张路径大卡，保证一屏看完无需滚动） */}
          <Disclosure summary="考试范围、目标考期、每周轻松日与手动减量设置">
            <div className="stack">
              <p>{data.stage.summary}</p>
              <p className="subtle">{data.stage.collapsibleTip}</p>
              {data.activeScope && (
                <div className="row">
                  <label htmlFor="scope-switch" className="subtle">
                    考试范围
                  </label>
                  <select
                    id="scope-switch"
                    className="select select-sm"
                    style={{ maxWidth: "24rem" }}
                    disabled={saving}
                    value={data.activeScope.exam_scope_id}
                    onChange={(e) => void patchSetting({ active_exam_scope_id: e.target.value })}
                  >
                    {data.scopes.map((sc) => (
                      <option key={sc.exam_scope_id} value={sc.exam_scope_id}>
                        {sc.school_name}（{ROUTE_INFO[sc.route_status]?.short ?? "通用"}）
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="row">
                <label htmlFor="exam-date-input" className="subtle">
                  目标初试日期（考前自动前置拉回复习）
                </label>
                <input
                  id="exam-date-input"
                  type="date"
                  className="input"
                  style={{ maxWidth: 180 }}
                  value={data.settings.exam_date ?? ""}
                  onChange={(e) =>
                    void patchSetting(
                      { exam_date: e.target.value || null },
                      e.target.value ? "已设定考期，临考前将自动前置拉回复习" : "已清除考期设定",
                    )
                  }
                />
              </div>
              <div className="stack-sm">
                <span className="subtle">每周轻松日（当日自动降低非紧急任务量）</span>
                <div className="row" style={{ gap: 6 }}>
                  {WEEKDAYS.map((wd) => {
                    const active = (data.settings.easy_days ?? []).includes(wd.id);
                    return (
                      <button
                        key={wd.id}
                        type="button"
                        className="tag-pill"
                        aria-pressed={active}
                        onClick={() => toggleEasyDay(wd.id)}
                      >
                        {wd.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="stack-sm">
                <span className="subtle">今天精力不足？可随时手动减量（不记作错误）</span>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving}
                    onClick={() =>
                      void runDeload(data.settings.pause_new_questions ? "resume_new" : "pause_new")
                    }
                  >
                    {data.settings.pause_new_questions ? "恢复新题" : "暂停新题"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving}
                    onClick={() => void runDeload("top_two")}
                  >
                    今天只做 2 项
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving}
                    onClick={() => void runDeload("reschedule")}
                  >
                    重排剩余任务
                  </button>
                  {data.hasUndoSnapshot && (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={saving}
                      onClick={() => void runDeload("undo_reschedule")}
                    >
                      撤销重排
                    </button>
                  )}
                </div>
              </div>
            </div>
          </Disclosure>
        </>
      )}

      <Toast message={toast.message} />
    </div>
  );
}
