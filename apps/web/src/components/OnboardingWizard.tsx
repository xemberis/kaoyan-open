"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Segmented, Tag } from "./ui/Primitives";
import {
  IconArrowRight,
  IconBook,
  IconCheck,
  IconClose,
  IconCompass,
  IconListChecks,
  IconPen,
} from "./ui/Icons";
import { HEALTH_REFRESH_EVENT } from "./NavShell";

const STAGE_CHOICES = [
  {
    id: "stage1_reading",
    label: "一轮过教材",
    desc: "刚起步，先把概念、公式和易混边界看懂",
  },
  {
    id: "stage2_notes",
    label: "二轮理笔记",
    desc: "上传或整理自己的笔记，生成标准化速查与配套习题",
  },
  {
    id: "stage3_practice",
    label: "分章闭卷刷题",
    desc: "合上书默写大题，逐点揪出真漏点",
  },
  {
    id: "stage5_sprint",
    label: "考前冲刺背诵",
    desc: "聚焦高危未补回考点与 A4 止血卷",
  },
];

export interface OnboardingWizardProps {
  mode: "inline" | "modal";
  initialStage?: string;
  initialBudget?: number;
  initialExamDate?: string | null;
  firstQuestionHref?: string;
  onDismiss: () => void;
  onSaved?: () => void | Promise<void>;
}

export function OnboardingWizard({
  mode,
  initialStage = "stage3_practice",
  initialBudget = 30,
  initialExamDate = null,
  firstQuestionHref = "/practice?question_id=Q-REL-01",
  onDismiss,
  onSaved,
}: OnboardingWizardProps) {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [stage, setStage] = useState(initialStage);
  const [budget, setBudget] = useState(initialBudget);
  const [examDate, setExamDate] = useState(initialExamDate ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (mode !== "modal") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, onDismiss]);

  async function savePreferences(markDismissed: boolean) {
    setSaving(true);
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          study_stage: stage,
          daily_budget_minutes: budget,
          exam_date: examDate || null,
          ...(markDismissed ? { onboarding_dismissed: true } : {}),
        }),
      });
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      await onSaved?.();
    } finally {
      setSaving(false);
    }
  }

  async function finishAndGo(href?: string) {
    await savePreferences(true);
    onDismiss();
    if (href) router.push(href);
  }

  async function skipAll() {
    setSaving(true);
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ onboarding_dismissed: true }),
      });
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      await onSaved?.();
    } finally {
      setSaving(false);
      onDismiss();
    }
  }

  const content = (
    <section
      className={mode === "modal" ? "onboarding-modal-card" : "onboarding-wizard"}
      aria-label="新用户引导"
      role={mode === "modal" ? "dialog" : "region"}
      aria-modal={mode === "modal" ? "true" : undefined}
    >
      <div className="row-between" style={{ alignItems: "flex-start" }}>
        <div className="stack-sm">
          <div className="row" style={{ gap: 8 }}>
            <Tag tone="primary">
              <IconCompass size={12} />
              新手上手向导 · 第 {step} / 3 步
            </Tag>
            <div className="wizard-dots" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <span key={n} className="wizard-dot" data-active={step >= n ? "true" : undefined} />
              ))}
            </div>
          </div>
          <h2 style={{ fontSize: 17, fontWeight: 680 }}>
            {step === 1
              ? "10 秒看懂：怎么用这套工具把主观题真正背稳？"
              : step === 2
                ? "按你的节奏定制每天学习量（随时可改）"
                : "准备好了！选一个最顺手的第一步开始"}
          </h2>
        </div>

        <div className="row" style={{ gap: 4 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={saving}
            onClick={() => void skipAll()}
          >
            跳过引导
          </button>
          {mode === "modal" && (
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭新手引导"
              onClick={onDismiss}
            >
              <IconClose size={17} />
            </button>
          )}
        </div>
      </div>

      {step === 1 && (
        <div className="stack">
          <p className="text-sm muted">
            完全离线、无需注册、不搞惩罚式连续打卡；你的作答与笔记全部保存在自己电脑上。核心就三步：
          </p>
          <div className="onboarding-steps">
            <div className="onboarding-step">
              <div className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "flex-start" }}>
                <IconBook size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} />
                <strong className="text-sm">1. 速查样章 或 上传自有笔记</strong>
              </div>
              <span className="text-xs subtle">
                在「学习」页直接看 312 信度速查与合书回忆，或上传/粘贴你自己的笔记生成标准化笔记与习题。
              </span>
            </div>
            <div className="onboarding-step">
              <div className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "flex-start" }}>
                <IconPen size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} />
                <strong className="text-sm">2. 闭卷默写 + 双栏逐点核对</strong>
              </div>
              <span className="text-xs subtle">
                在「练习」页合上书写出要点，交卷后左右对照参考答案，用键盘 1/2/3 标出真漏点。
              </span>
            </div>
            <div className="onboarding-step">
              <div className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "flex-start" }}>
                <IconListChecks size={15} style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} />
                <strong className="text-sm">3. 第 6–9 天换新题复测</strong>
              </div>
              <span className="text-xs subtle">
                漏掉的点自动预约一道没见过的同考点变式，隔一周真写出来才算补回，拒绝虚假眼熟。
              </span>
            </div>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          <div className="stack-sm">
            <span className="text-xs subtle">你目前处于哪个备考阶段？</span>
            <div className="wizard-stage-grid">
              {STAGE_CHOICES.map((st) => {
                const active = stage === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    className="wizard-stage-card"
                    aria-pressed={active}
                    onClick={() => setStage(st.id)}
                  >
                    <div className="row-between">
                      <strong className="text-sm">{st.label}</strong>
                      {active && <IconCheck size={14} style={{ color: "var(--primary)" }} />}
                    </div>
                    <span className="text-xs subtle">{st.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
            <div className="row" style={{ gap: 10 }}>
              <span className="text-xs subtle">每天给专业课留多久？</span>
              <Segmented
                ariaLabel="向导每日学习预算"
                value={budget}
                onChange={setBudget}
                items={[15, 30, 45, 60].map((m) => ({ value: m, label: `${m} 分钟` }))}
              />
            </div>

            <div className="row" style={{ gap: 8 }}>
              <label htmlFor="wizard-exam-date" className="text-xs subtle">
                目标初试日（可选）
              </label>
              <input
                id="wizard-exam-date"
                type="date"
                className="input"
                style={{ width: 160 }}
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="wizard-start-grid">
          <button
            type="button"
            className="wizard-start-card"
            data-recommended="true"
            disabled={saving}
            onClick={() => void finishAndGo("/study")}
          >
            <div className="row-between">
              <strong className="text-sm">先看第 1 节速查（推荐新手）</strong>
              <Tag tone="primary">约 3 分钟</Tag>
            </div>
            <span className="text-xs subtle">
              从「经典测量理论与误差」开始，看懂公式和反例再合书练题，最顺手。
            </span>
          </button>

          <button
            type="button"
            className="wizard-start-card"
            disabled={saving}
            onClick={() => void finishAndGo("/practice?mode=objective")}
          >
            <div className="row-between">
              <strong className="text-sm">先刷 8 道客观选择题热身</strong>
              <Tag>约 5 分钟</Tag>
            </div>
            <span className="text-xs subtle">
              支持键盘 A/B/C/D 直答与干扰项排除，快速排查本章概念盲区。
            </span>
          </button>

          <button
            type="button"
            className="wizard-start-card"
            disabled={saving}
            onClick={() => void finishAndGo(firstQuestionHref)}
          >
            <div className="row-between">
              <strong className="text-sm">直接闭卷写第 1 道主观大题</strong>
              <Tag>约 8 分钟</Tag>
            </div>
            <span className="text-xs subtle">
              已经学过心理测量？直接合书默写，体验双栏逐点核对与漏点追踪。
            </span>
          </button>

          <button
            type="button"
            className="wizard-start-card"
            disabled={saving}
            onClick={() => void finishAndGo("/study/notes")}
          >
            <div className="row-between">
              <strong className="text-sm">上传我的笔记，生成笔记与习题</strong>
              <Tag tone="success">已有笔记推荐</Tag>
            </div>
            <span className="text-xs subtle">
              上传 .md / .txt 或粘贴讲义，自动提炼标准化速查卡与配套练习题，选中即练。
            </span>
          </button>
        </div>
      )}

      <div className="row-between" style={{ paddingTop: 4 }}>
        <div>
          {step > 1 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={saving}
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
            >
              上一步
            </button>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          {step === 1 && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setStep(2)}>
              下一步：定制节奏
              <IconArrowRight size={14} />
            </button>
          )}
          {step === 2 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={async () => {
                await savePreferences(false);
                setStep(3);
              }}
            >
              保存并选第一步
              <IconArrowRight size={14} />
            </button>
          )}
          {step === 3 && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving}
              onClick={() => void finishAndGo()}
            >
              完成并留在首页
            </button>
          )}
        </div>
      </div>
    </section>
  );

  if (mode === "modal") {
    return (
      <div
        className="palette-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onDismiss();
        }}
      >
        {content}
      </div>
    );
  }

  return content;
}
