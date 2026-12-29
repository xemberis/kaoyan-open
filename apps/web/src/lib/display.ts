"use client";

import { useEffect, useState } from "react";

export const ERROR_TAGS = [
  "E1_KNOWLEDGE_GAP",
  "E2_TERM_MAPPING",
  "E3_BOUNDARY_FLIP",
  "E4_INFERENCE_GAP",
  "E5_UNFORCED_SLIP",
] as const;

export type ErrorTag = (typeof ERROR_TAGS)[number];

export const ERROR_TAG_LABELS: Record<ErrorTag, { short: string; label: string; hint: string }> = {
  E1_KNOWLEDGE_GAP: {
    short: "E1 盲区",
    label: "知识/目录盲区",
    hint: "未想起该条核心定义或要点",
  },
  E2_TERM_MAPPING: {
    short: "E2 术语",
    label: "术语映射缺口",
    hint: "意思接近但漏了标准学术术语",
  },
  E3_BOUNDARY_FLIP: {
    short: "E3 边界",
    label: "概念边界写反",
    hint: "成立条件、适用范围或因果方向写反",
  },
  E4_INFERENCE_GAP: {
    short: "E4 推断",
    label: "最后一公里断层",
    hint: "写出概念但未落到题干情境的推演",
  },
  E5_UNFORCED_SLIP: {
    short: "E5 审题",
    label: "审题与手滑损耗",
    hint: "漏看限定词、否定词或笔误",
  },
};

/** 去掉题干/卡片开头的「【演示…】」类内部标签，前台只呈现自然语言。 */
export function cleanText(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/^\s*【[^】]{1,24}】\s*/, "");
}

/** 解析客观题选项：支持 A./B、/C) 等前缀，也兼容无字母前缀时按索引回退为 A/B/C/D。 */
export function parseObjectiveOption(
  opt: string,
  index: number,
): { letter: string; body: string } {
  const trimmed = String(opt ?? "").trim();
  const m = trimmed.match(/^([A-Z])(?:[\s.．、:：)）]+(.*))$/i);
  if (m) {
    return { letter: m[1].toUpperCase(), body: m[2].trim() };
  }
  return {
    letter: String.fromCharCode(65 + Math.max(0, Math.min(25, index))),
    body: trimmed,
  };
}

/** 是否带有内部演示标签（用于显示一个克制的「示例内容」小标签）。 */
export function isDemoText(text: string | null | undefined): boolean {
  return Boolean(text && /^\s*【[^】]*演示[^】]*】/.test(text));
}

/** 「概念标题 · stable.point.id」→「概念标题 · 采分点中文名」。 */
export function humanizeTitle(raw: string, pointTitles: Record<string, string>): string {
  const stripped = raw.replace(/\s*（首练闭卷）\s*$/, "");
  const parts = stripped.split(" · ");
  if (parts.length < 2) return stripped;
  const last = parts[parts.length - 1];
  if (/^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(last)) {
    const head = parts.slice(0, -1).join(" · ");
    const human = pointTitles[last];
    return human ? `${head} · ${human}` : head;
  }
  return stripped;
}

export function pointLabel(id: string, pointTitles: Record<string, string>): string {
  return pointTitles[id] ?? id.split(".").slice(-1)[0];
}

export const SOURCE_LABELS: Record<string, string> = {
  evidence_retest: "换题复测",
  fsrs_daily: "记忆回看",
  self_review: "自主复习",
  initial_core: "首练",
};

export const SOURCE_REASONS: Record<string, string> = {
  evidence_retest: "上次漏掉的要点已进入第 6–9 天复测窗口，换一道没见过的题检验是否真正补回。",
  fsrs_daily: "按记忆曲线今天适合回看一次，趁还记得时巩固最划算。",
  self_review: "这是你自己标记过的薄弱点，今天适合再自主过一遍。",
  initial_core: "尚未完成闭卷首练。先合上书写一遍，才能知道哪里真会、哪里只是眼熟。",
};

export const ROUTE_INFO: Record<
  string,
  { label: string; short: string; tone: "success" | "primary" | "warn" }
> = {
  verified_school: { label: "院校范围已核", short: "已核", tone: "success" },
  generic_only: { label: "学科通用范围", short: "通用", tone: "primary" },
  hold: { label: "依据不足 · 暂不判定", short: "缺证", tone: "warn" },
};

export const IMPORTANCE_LABEL: Record<string, string> = {
  core: "核心",
  standard: "常规",
  extension: "拓展",
  unclassified: "未分级",
};

export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

export function fmtDay(ms: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(ms);
}

export function greetingFor(ms: number): string {
  const h = new Date(ms).getHours();
  if (h < 5) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 13) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

export function fmtDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function countChars(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/**
 * 采分点中文名映射：使用轻量 GET /api/points/titles（单条 SQL，不生成 QR SVG）。
 * 支持接收 RSC 首屏直出初始映射，避免挂载时冗余请求。
 */
export function usePointTitles(
  refreshKey: unknown = 0,
  initialMap?: Record<string, string>,
): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>(initialMap ?? {});
  useEffect(() => {
    if (initialMap && Object.keys(initialMap).length > 0 && refreshKey === 0) {
      return;
    }
    let active = true;
    fetch("/api/points/titles", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active || !d?.titles) return;
        setMap(d.titles);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [refreshKey, initialMap]);
  return map;
}
