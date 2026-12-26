"use client";

import Link from "next/link";
import { IconArrowRight, IconCompass, IconLock } from "@/components/ui/Icons";

export type WorkflowContextKind = "today" | "retest" | "study_from_practice";

const CONTEXT_COPY: Record<
  WorkflowContextKind,
  { title: string; detail: string; backLabel: string; backHref: string }
> = {
  today: {
    title: "今日推荐任务 · 正在执行",
    detail: "完成闭卷作答并核定提交后，系统会自动回写今日进度与复盘账本。",
    backLabel: "返回今日",
    backHref: "/",
  },
  retest: {
    title: "第 6–9 天换题复测 · 正在执行",
    detail: "无提示独立答回新变式后，会正式记为一次补回并降低该点遗漏度。",
    backLabel: "查看复盘",
    backHref: "/review",
  },
  study_from_practice: {
    title: "从练习页回看本节速查 · 草稿已保留",
    detail: "核对完核心条件与边界后，随时返回刚才那道题继续作答。",
    backLabel: "回到刚才作答",
    backHref: "/practice",
  },
};

export function WorkflowContextBar({
  kind,
  backHrefOverride,
}: {
  kind: WorkflowContextKind;
  backHrefOverride?: string;
}) {
  const copy = CONTEXT_COPY[kind];
  const href = backHrefOverride || copy.backHref;
  const Icon = kind === "retest" ? IconLock : IconCompass;

  return (
    <section
      className="workflow-context-bar"
      data-testid="workflow-task-context"
      aria-label="当前任务上下文"
    >
      <span className="workflow-context-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="grow stack-xs" style={{ gap: 2 }}>
        <strong className="text-sm">{copy.title}</strong>
        <span className="text-xs subtle">{copy.detail}</span>
      </div>
      <Link href={href} className="btn btn-sm" style={{ flexShrink: 0 }}>
        <IconArrowRight size={13} style={{ transform: "rotate(180deg)" }} />
        {copy.backLabel}
      </Link>
    </section>
  );
}
