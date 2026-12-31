"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import type { PackUpgradeDiffPreview, RestorePreviewResult } from "@kaoyan-open/kernel-schema";
import {
  Callout,
  Disclosure,
  PageHeader,
  Segmented,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import {
  IconArchive,
  IconArrowRight,
  IconCheck,
  IconClock,
  IconDownload,
  IconKey,
  IconPackage,
  IconRefresh,
  IconShield,
} from "@/components/ui/Icons";
import { HEALTH_REFRESH_EVENT } from "@/components/NavShell";
import { fmtDateTime } from "@/lib/display";

interface PackItem {
  pack_id: string;
  pack_version: string;
  schema_version: string;
  subject_group: string;
  title: string;
  demo_placeholder: boolean;
  license: string;
  checksum_sha256: string;
  enabled: boolean;
  counts: Record<string, number>;
  rights: {
    allow_display: boolean;
    allow_in_app_forward: boolean;
    allow_external_processing: boolean;
    allow_training: boolean;
  };
}

interface OptionalVocabPackSummary {
  pack_id: string;
  pack_version: string;
  title: string;
  license: string;
  source_note: string;
  counts: {
    total_words: number;
    syllabus_words: number;
    cleared_examples: number;
    redacted_examples: number;
  };
  installed: boolean;
  enabled: boolean;
  checksum_sha256: string;
}

interface ByokPreset {
  id: string;
  label: string;
  provider: string;
  endpointUrl: string;
  defaultModel: string;
  isLocal: boolean;
  apiKeyOptional: boolean;
  note: string;
}

interface ByokStatus {
  enabled: boolean;
  offlineMode: boolean;
  provider: string;
  endpointUrl: string;
  endpointValid: boolean;
  isLocalLoopback: boolean;
  model: string;
  hasConfiguredKey: boolean;
  maskedKey: string;
  presets: ByokPreset[];
  concepts: Array<{ concept_id: string; title: string; chapter: string }>;
  notes: Array<{ note_id: string; concept_id: string | null; title: string; content: string }>;
}

interface DiagnosticsData {
  userVersion: number;
  journalMode: string;
  foreignKeys: boolean;
  dbSizeBytes: number;
  migrations: Array<{ version: number; name: string; applied_at: number }>;
  counts: Record<string, number>;
  packVerifications: Array<{ pack_id: string; ok: boolean; detail: string }>;
}

type ToolSection = "packs" | "backup" | "byok" | "clock" | "diagnostics";

const PRIMARY_SECTIONS: Array<{ id: ToolSection; label: string; Icon: typeof IconPackage }> = [
  { id: "packs", label: "题库与资料", Icon: IconPackage },
  { id: "backup", label: "数据备份", Icon: IconArchive },
  { id: "byok", label: "AI 助手设置", Icon: IconKey },
];

const ADVANCED_SECTIONS: Array<{ id: ToolSection; label: string; Icon: typeof IconPackage }> = [
  { id: "clock", label: "隔周复测体验", Icon: IconClock },
  { id: "diagnostics", label: "本机自检与清理", Icon: IconShield },
];

const ALL_SECTION_IDS: ToolSection[] = ["packs", "backup", "byok", "clock", "diagnostics"];

const CLOCK_OPTIONS = [
  { hours: 0, title: "恢复真实时间", desc: "按电脑当前时间运行" },
  { hours: 144, title: "模拟 6 天后", desc: "换题复测窗口刚开启" },
  { hours: 168, title: "模拟 7 天后", desc: "正好到达建议复测日" },
  { hours: 245, title: "模拟 10 天后", desc: "错过窗口，体验缺席记录" },
];

const COUNT_LABELS: Record<string, string> = {
  concepts: "核心考点",
  total_questions: "练习题",
  rubric_points: "采分点",
  sealed_variants: "隔周换题",
};

const RESTORE_LABELS: Record<string, string> = {
  notes: "个人笔记",
  attempts: "作答记录",
  judgments: "核对记录",
  schedules: "复测安排",
  events: "提醒标记",
  ledger: "掌握账本",
  conflicts: "草稿冲突",
  reminders: "采分点提醒",
  settings: "个人偏好",
  vocab_progress: "英语词卡进度",
  custom_questions: "自建笔记题",
};

type RestoreResponse = RestorePreviewResult & { applied?: boolean; error?: string };
type RestoreAction = "preview" | "apply";

function isRestorableNote(note: RestorePreviewResult["notesPreview"][number]) {
  return !note.blockedByTombstone && !note.alreadyPresent && !note.newerLocalExists;
}

const SIMPLE_PROVIDER_LABELS: Record<string, string> = {
  deepseek: "DeepSeek（推荐·性价比高）",
  kimi: "Kimi（月之暗面）",
  siliconflow: "硅基流动",
  openai: "OpenAI",
  ollama: "本机 Ollama（免费离线）",
  lmstudio: "本机 LM Studio（免费离线）",
};

export function ToolsClient({
  initialSection,
  initialPacks,
  initialOptionalVocabPacks = [],
  initialClockOffset,
  initialByok,
  initialDiagnostics,
  initialLastBackupAt = null,
}: {
  initialSection: string | null;
  initialPacks: PackItem[];
  initialOptionalVocabPacks?: OptionalVocabPackSummary[];
  initialClockOffset: number;
  initialByok: ByokStatus;
  initialDiagnostics: DiagnosticsData;
  initialLastBackupAt?: number | null;
}) {
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(initialLastBackupAt);
  const validInitSection =
    initialSection && ALL_SECTION_IDS.includes(initialSection as ToolSection)
      ? (initialSection as ToolSection)
      : "packs";
  const [section, setSection] = useState<ToolSection>(validInitSection);
  const [packs, setPacks] = useState<PackItem[]>(initialPacks);
  const [optionalVocabPacks, setOptionalVocabPacks] = useState<OptionalVocabPackSummary[]>(
    initialOptionalVocabPacks,
  );
  const [vocabBusyId, setVocabBusyId] = useState<string | null>(null);
  const [packImportJson, setPackImportJson] = useState("");
  const [packDiff, setPackDiff] = useState<PackUpgradeDiffPreview | null>(null);
  const packPreviewGeneration = useRef(0);
  const [clockOffset, setClockOffset] = useState(initialClockOffset);

  const [restoreInput, setRestoreInput] = useState("");
  const [restoreResult, setRestoreResult] = useState<{ raw: string; data: RestoreResponse } | null>(null);
  const [excludeNoteIds, setExcludeNoteIds] = useState<string[]>([]);
  const [restoreNotice, setRestoreNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [restorePending, setRestorePending] = useState<RestoreAction | null>(null);
  const restoreGeneration = useRef(0);
  const applyInFlight = useRef(false);

  const [byok, setByok] = useState<ByokStatus>(initialByok);
  const [providerInput, setProviderInput] = useState(initialByok.provider);
  const [endpointInput, setEndpointInput] = useState(initialByok.endpointUrl);
  const [modelInput, setModelInput] = useState(initialByok.model);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [byokSourceType, setByokSourceType] = useState<"content_pack" | "user_note">("user_note");
  const [selectedConceptId, setSelectedConceptId] = useState(
    initialByok.concepts[0]?.concept_id ?? "",
  );
  const [byokPayload, setByokPayload] = useState(
    initialByok.notes[0]?.content ??
      "我的学习笔记：重测信度需对同一批被试按个体配对计算相关，并区分间隔过短的记忆效应与过长的真实变化。",
  );
  const [byokUserConfirmed, setByokUserConfirmed] = useState(false);
  const [byokConnResult, setByokConnResult] = useState<Record<string, unknown> | null>(null);
  const [byokResult, setByokResult] = useState<Record<string, unknown> | null>(null);
  const [byokBusy, setByokBusy] = useState(false);

  const [diagnostics, setDiagnostics] = useState<DiagnosticsData>(initialDiagnostics);
  const toast = useToast();

  const loadAll = useCallback(async () => {
    const [pRes, vRes, hRes, bRes, dRes] = await Promise.all([
      fetch("/api/tools/packs", { cache: "no-store" }),
      fetch("/api/vocab/packs", { cache: "no-store" }),
      fetch("/api/health", { cache: "no-store" }),
      fetch("/api/tools/byok", { cache: "no-store" }),
      fetch("/api/tools/diagnostics", { cache: "no-store" }),
    ]);
    if (pRes.ok) setPacks((await pRes.json()).packs ?? []);
    if (vRes.ok) setOptionalVocabPacks((await vRes.json()).packs ?? []);
    if (hRes.ok) setClockOffset(Number((await hRes.json()).clockOffsetHours || 0));
    if (bRes.ok) {
      const b = (await bRes.json()) as ByokStatus;
      setByok(b);
      setProviderInput(b.provider);
      setEndpointInput(b.endpointUrl);
      setModelInput(b.model);
    }
    if (dRes.ok) setDiagnostics(await dRes.json());
  }, []);

  function refreshShell() {
    window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
  }

  function selectSection(id: ToolSection) {
    setSection(id);
    const url = new URL(window.location.href);
    url.searchParams.set("section", id);
    window.history.replaceState(null, "", url.toString());
  }

  async function scanPacks() {
    packPreviewGeneration.current += 1;
    setPackDiff(null);
    const res = await fetch("/api/tools/packs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "scan" }),
    });
    const d = await res.json();
    toast.show(
      d.ok
        ? `已扫描题库目录：更新 ${d.imported?.length ?? 0} 个`
        : d.error || "扫描失败",
    );
    await loadAll();
    refreshShell();
  }

  async function togglePack(packId: string, enabled: boolean, title: string) {
    const res = await fetch("/api/tools/packs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle", pack_id: packId, enabled }),
    });
    if (res.ok) {
      toast.show(`「${title}」已${enabled ? "启用" : "停用"}`);
      await loadAll();
      refreshShell();
    }
  }

  async function handleOptionalVocabAction(
    action: "mount" | "toggle",
    packId: string,
    title: string,
    enabled?: boolean,
  ) {
    setVocabBusyId(packId);
    try {
      const res = await fetch("/api/vocab/packs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "mount" ? { action: "mount", pack_id: packId } : { action: "toggle", pack_id: packId, enabled },
        ),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.ok) {
        toast.show(
          action === "mount"
            ? `「${title}」已验签并挂载（共 ${out.wordCount ?? 0} 词）`
            : `「${title}」已${enabled ? "重新启用" : "停用（词卡进度已保留）"}`,
        );
        await loadAll();
        refreshShell();
      } else {
        toast.show(out.error || "操作失败，请稍后重试");
      }
    } finally {
      setVocabBusyId(null);
    }
  }

  async function choosePackFile(file?: File) {
    const generation = ++packPreviewGeneration.current;
    setPackImportJson("");
    setPackDiff(null);
    if (!file) return;
    try {
      const text = await file.text();
      if (generation === packPreviewGeneration.current) setPackImportJson(text);
    } catch {
      if (generation === packPreviewGeneration.current) toast.show("无法读取题包文件，请重新选择。");
    }
  }

  async function previewOrImportPack(action: "preview_diff" | "import") {
    const generation = ++packPreviewGeneration.current;
    if (action === "preview_diff") setPackDiff(null);
    try {
      const bundle = JSON.parse(packImportJson);
      const res = await fetch("/api/tools/packs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, bundle, autoComputeChecksum: true }),
      });
      const d = await res.json();
      if (action === "preview_diff") {
        if (generation !== packPreviewGeneration.current) return;
        setPackDiff(d.ok ? d.diff ?? null : null);
        toast.show(d.ok ? "已生成题包更新预览" : d.error || "预览失败");
      } else {
        toast.show(d.ok ? `已导入 ${d.imported.packId} v${d.imported.packVersion}` : d.error || "导入失败");
        if (d.ok && generation === packPreviewGeneration.current) {
          setPackImportJson("");
          setPackDiff(null);
        }
        await loadAll();
        refreshShell();
      }
    } catch (err) {
      if (generation === packPreviewGeneration.current) {
        toast.show(`文件格式有误：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async function setSimulationHours(hours: number) {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clock_offset_hours: hours }),
    });
    if (res.ok) {
      setClockOffset(hours);
      toast.show(hours === 0 ? "已恢复电脑真实时间" : `已模拟推进到 +${hours} 小时，去「复盘」即可体验换题复测`);
      refreshShell();
    }
  }

  async function downloadJsonBackup() {
    const generation = restoreGeneration.current;
    const res = await fetch("/api/tools/export", { cache: "no-store" });
    if (!res.ok) return;
    const text = JSON.stringify(await res.json(), null, 2);
    if (generation === restoreGeneration.current) replaceRestoreInput(text);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `心理学考研备份-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setLastBackupAt(Date.now());
    toast.show("已下载完整学习备份文件");
  }

  async function downloadMarkdownExport() {
    const res = await fetch("/api/tools/export?format=markdown", { cache: "no-store" });
    if (!res.ok) return;
    const md = await res.text();
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `心理学考研笔记与考前清单-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.show("已导出可读笔记与考前止血清单 (.md)");
  }

  function replaceRestoreInput(raw: string) {
    if (applyInFlight.current) return;
    const generation = ++restoreGeneration.current;
    setRestoreInput(raw);
    setRestoreResult(null);
    setRestoreNotice(null);
    setRestorePending(null);
    setExcludeNoteIds([]);
    return generation;
  }

  async function previewRestoreFile(file: File) {
    const generation = replaceRestoreInput("");
    if (generation === undefined) return;
    setRestorePending("preview");
    try {
      const raw = await file.text();
      if (generation !== restoreGeneration.current) return;
      setRestoreInput(raw);
      await runRestore("preview", raw);
    } catch {
      if (generation === restoreGeneration.current) {
        setRestoreNotice({ text: "无法读取备份文件，请重新选择。", error: true });
        setRestorePending(null);
      }
    }
  }

  async function runRestore(action: RestoreAction, rawOverride?: string) {
    if (applyInFlight.current || (action === "apply" && !canConfirmRestore)) return;
    const raw = rawOverride ?? restoreInput;
    const selectedExclusions = rawOverride === undefined ? excludeNoteIds : [];
    const generation = ++restoreGeneration.current;
    if (action === "apply") applyInFlight.current = true;
    else setRestoreResult(null);
    setRestorePending(action);
    setRestoreNotice(null);
    try {
      let bundle: unknown;
      try {
        bundle = JSON.parse(raw);
      } catch {
        setRestoreNotice({ text: "备份文件格式无效，请检查 JSON 后重新预览。", error: true });
        return;
      }
      const res = await fetch("/api/tools/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, bundle, excludeNoteIds: selectedExclusions }),
      });
      const data = await res.json().catch(() => null) as RestoreResponse | null;
      if (generation !== restoreGeneration.current) return;
      if (!res.ok || !data || (action === "apply" && !data.applied)) {
        setRestoreNotice({
          text: data?.error || data?.errors?.[0] || "备份操作未完成，请重试。",
          error: true,
        });
        return;
      }
      setRestoreResult({ raw, data });
      if (action === "apply") {
        setRestoreNotice({ text: `恢复完成，本次恢复 ${data.restorableCounts.notes} 条笔记。` });
      } else if (!data.valid) {
        setRestoreNotice({ text: data.errors?.[0] || "备份校验未通过，请检查文件。", error: true });
      }
    } catch {
      if (generation === restoreGeneration.current) {
        setRestoreNotice({ text: "无法连接本机恢复服务，请重试。", error: true });
      }
    } finally {
      if (action === "apply") applyInFlight.current = false;
      if (generation === restoreGeneration.current) setRestorePending(null);
    }
  }

  async function updateByok(body: Record<string, unknown>) {
    setByokBusy(true);
    try {
      const res = await fetch("/api/tools/byok", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok && data.error) {
        toast.show(data.error);
      }
      if (body.action === "test_connection") setByokConnResult(data);
      if (body.action === "preview" || body.action === "run") setByokResult(data);
      await loadAll();
    } finally {
      setByokBusy(false);
    }
  }

  async function saveByokOutputAsNote(outputText: string) {
    const res = await fetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        concept_id: selectedConceptId || null,
        title: `AI 辅助整理 · ${new Date().toLocaleDateString("zh-CN")}`,
        content: outputText,
      }),
    });
    if (res.ok) {
      toast.show("已一键存为本机个人笔记");
      await loadAll();
    }
  }

  async function runDiagAction(action: "verify_packs" | "clean_caches" | "rebuild_fts") {
    const res = await fetch("/api/tools/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const d = await res.json();
    if (action === "clean_caches") {
      toast.show(d.ok ? `安全清理完成（已清 ${d.removed?.length ?? 0} 项临时缓存，学习记录完好）` : d.error || "清理失败");
    } else if (action === "rebuild_fts") {
      toast.show("已刷新离线搜索索引");
    } else {
      toast.show("已完成题库完整性核验");
    }
    await loadAll();
  }

  const restorePreview = restoreResult?.raw === restoreInput ? restoreResult.data : null;
  const restoreApplied = Boolean(restorePreview?.applied);
  const canConfirmRestore = Boolean(restorePreview?.valid && !restoreApplied && !restorePending);
  const filtered = restorePreview?.filteredByTombstone ?? [];
  const restoreErrors = restorePreview?.errors ?? [];
  const notesPreview = restorePreview?.notesPreview ?? [];
  const restoreCounts = restorePreview?.restorableCounts
    ? {
        ...restorePreview.restorableCounts,
        notes: restoreApplied
          ? restorePreview.restorableCounts.notes
          : notesPreview.filter((note) => isRestorableNote(note) && !excludeNoteIds.includes(note.note_id)).length,
      }
    : null;

  const byokDisclosure = (byokResult?.disclosure ?? null) as {
    estimate?: { estimatedInputTokens: number; estimatedOutputTokens: number; estimatedCostLabel: string };
    rawMessages?: Array<{ role: string; content: string }>;
  } | null;

  return (
    <div className="page">
      <PageHeader
        title="设置与工具"
        description="管理你的题库资料、备份个人笔记、按需连接 AI 助手。所有学习记录默认仅保存在这台电脑里。"
      />

      <div className="settings">
        <nav className="settings-nav" aria-label="设置分区">
          {PRIMARY_SECTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="settings-link"
              aria-current={section === id ? "true" : undefined}
              onClick={() => selectSection(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
          <p className="settings-nav-sep">高级与体验</p>
          {ADVANCED_SECTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="settings-link"
              aria-current={section === id ? "true" : undefined}
              onClick={() => selectSection(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>

        {section === "packs" && (
          <section className="settings-panel" aria-label="题库与资料">
            <div className="settings-panel-head row-between" style={{ alignItems: "flex-start" }}>
              <div>
                <h2>题库与资料</h2>
                <p>在这里启用或更新学科资料包。更新会保留你的笔记、作答记录与掌握进度。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => void scanPacks()}>
                <IconRefresh size={14} />
                刷新本地题库
              </button>
            </div>
            <p className="text-xs subtle">
              刷新本地题库前，如果目录里的题包改了既有题目，请先提高题包版本。沿用原版本可能让旧作答或旧纸卷匹配到新题目。
            </p>

            <div className="stack-xs">
              <strong className="text-xs subtle">官方开源样章（只读 · 可接收勘误更新）</strong>
              <div className="directory-list">
                {packs
                  .filter((p) => p.pack_id !== "user-notes-custom")
                  .map((p) => (
                    <div key={p.pack_id} className="directory-list-row" style={{ alignItems: "flex-start" }}>
                      <div className="setting-copy">
                        <div className="row">
                          <strong>{p.title}</strong>
                          {p.demo_placeholder && <Tag tone="outline">旧占位包</Tag>}
                          <Tag tone={p.enabled ? "success" : undefined} dot>
                            {p.enabled ? "已启用" : "已停用"}
                          </Tag>
                        </div>
                        <span>
                          v{p.pack_version} ·{" "}
                          {Object.entries(COUNT_LABELS)
                            .filter(([k]) => p.counts?.[k] !== undefined)
                            .map(([k, label]) => `${label} ${p.counts[k]}`)
                            .join(" · ")}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={p.enabled ? "btn btn-sm" : "btn btn-soft btn-sm"}
                        onClick={() => void togglePack(p.pack_id, !p.enabled, p.title)}
                      >
                        {p.enabled ? "停用此包" : "重新启用"}
                      </button>
                    </div>
                  ))}
              </div>
            </div>

            {optionalVocabPacks.length > 0 && (
              <div className="stack-xs">
                <strong className="text-xs subtle">可选扩展包（独立队列 · 不影响专业课掌握度）</strong>
                <div className="directory-list">
                  {optionalVocabPacks.map((vp) => (
                    <div key={vp.pack_id} className="directory-list-row" style={{ alignItems: "flex-start" }}>
                      <div className="setting-copy">
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          <strong>{vp.title}</strong>
                          <Tag tone="outline">{vp.license}</Tag>
                          <Tag tone={vp.installed && vp.enabled ? "success" : undefined} dot>
                            {!vp.installed ? "未挂载" : vp.enabled ? "已挂载" : "已停用"}
                          </Tag>
                        </div>
                        <span>
                          v{vp.pack_version} · 共 {vp.counts.total_words.toLocaleString()} 词（考纲词{" "}
                          {vp.counts.syllabus_words.toLocaleString()}）· 原创例句{" "}
                          {vp.counts.cleared_examples.toLocaleString()} · 清空受限例句{" "}
                          {vp.counts.redacted_examples.toLocaleString()}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        {!vp.installed ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={vocabBusyId === vp.pack_id}
                            onClick={() => void handleOptionalVocabAction("mount", vp.pack_id, vp.title)}
                          >
                            {vocabBusyId === vp.pack_id ? "验签中…" : "验签并挂载"}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className={vp.enabled ? "btn btn-sm" : "btn btn-soft btn-sm"}
                              disabled={vocabBusyId === vp.pack_id}
                              onClick={() =>
                                void handleOptionalVocabAction("toggle", vp.pack_id, vp.title, !vp.enabled)
                              }
                            >
                              {vp.enabled ? "停用" : "重新启用"}
                            </button>
                            {vp.enabled && (
                              <Link href="/vocab" className="btn btn-sm">
                                打开英语词卡
                                <IconArrowRight size={14} />
                              </Link>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(() => {
              const customPack = packs.find((p) => p.pack_id === "user-notes-custom");
              return (
                <div className="stack-xs">
                  <strong className="text-xs subtle">我的笔记自建题库（个人可删改）</strong>
                  <div className="directory-list">
                    <div className="directory-list-row" style={{ alignItems: "center" }}>
                      <div className="setting-copy">
                        <div className="row">
                          <strong>个人上传笔记生成的标准化笔记与习题</strong>
                          {customPack && <Tag tone="primary">已建 {customPack.counts?.total_questions ?? 0} 题</Tag>}
                        </div>
                        <span>
                          {customPack
                            ? `包含 ${customPack.counts?.concepts ?? 0} 个自建考点与 ${customPack.counts?.total_questions ?? 0} 道练习题，仅保存在本机。`
                            : "把你的 Markdown / 文本讲义变成标准化速查笔记和闭卷练习题，仅保存在本机。"}
                        </span>
                      </div>
                      <Link href="/study/notes" className="btn btn-sm">
                        前往上传笔记生题
                        <IconArrowRight size={14} />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })()}

            <Disclosure summary="导入新题库文件 (.json)">
              <div className="stack">
                <div className="row">
                  <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                    选择本地 .json 题库文件
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="sr-only"
                      onChange={(e) => void choosePackFile(e.target.files?.[0])}
                    />
                  </label>
                </div>
                {packImportJson && (
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void previewOrImportPack("preview_diff")}
                    >
                      查看更新了哪些内容
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void previewOrImportPack("import")}
                    >
                      确认导入
                    </button>
                  </div>
                )}
                {packImportJson && !packDiff && (
                  <p className="text-xs subtle" role="status">
                    建议先查看更新。同一版本若改了既有题目，旧作答和旧纸卷可能对应新版内容，请先提高题包版本。
                  </p>
                )}
                {Boolean(packDiff?.sameVersionChangedQuestionIds?.length) && (
                  <Callout tone="warn" title="同一题包版本修改了既有题目" role="status">
                    旧作答可能按新题面或新量规核对，旧纸卷也可能找到新版题目。建议先提高题包版本，再导入。
                  </Callout>
                )}
                {packDiff && (
                  <Callout tone="info" title="题包更新预览">
                    <pre className="code">{JSON.stringify(packDiff, null, 2)}</pre>
                  </Callout>
                )}
              </div>
            </Disclosure>
          </section>
        )}

        {section === "backup" && (
          <section className="settings-panel" aria-label="数据备份">
            <div className="settings-panel-head">
              <div className="row-between">
                <h2>数据备份与换机迁移</h2>
                <Tag tone={lastBackupAt ? "success" : undefined}>
                  {lastBackupAt ? `上次备份：${fmtDateTime(lastBackupAt)}` : "尚未下载过本机备份"}
                </Tag>
              </div>
              <p>所有作答、笔记和复习进度完全归你所有，随时一键带走；恢复旧备份时会自动保护本机较新笔记，已删笔记不会复活。</p>
            </div>

            <div className="list">
              <div className="setting-row">
                <div className="setting-copy">
                  <strong>导出备份或可读笔记</strong>
                  <span>建议每周下载一次完整备份，换电脑或重装系统时可直接恢复</span>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-primary btn-sm" disabled={restorePending === "apply"} onClick={() => void downloadJsonBackup()}>
                    <IconDownload size={14} />
                    下载完整备份 (.json)
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void downloadMarkdownExport()}>
                    <IconDownload size={14} />
                    导出笔记与清单 (.md)
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-copy">
                  <strong>从备份文件恢复</strong>
                  <span>选择之前下载的 .json 备份文件，先预览再决定恢复哪些笔记</span>
                </div>
                <div className="row">
                  <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                    选择备份文件 (.json)
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="sr-only"
                      disabled={restorePending === "apply"}
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0];
                        e.currentTarget.value = "";
                        if (file) void previewRestoreFile(file);
                      }}
                    />
                  </label>
                  {restoreInput && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!canConfirmRestore}
                      onClick={() => void runRestore("apply")}
                    >
                      确认恢复
                    </button>
                  )}
                </div>
              </div>
            </div>

            {restorePending && (
              <Callout tone="info" role="status">
                {restorePending === "apply" ? "正在恢复备份…" : "正在预览备份…"}
              </Callout>
            )}
            {restoreNotice && (
              <Callout tone={restoreNotice.error ? "danger" : "success"} role={restoreNotice.error ? "alert" : "status"}>
                {restoreNotice.text}
              </Callout>
            )}

            {restorePreview && (
              <div className="stack">
                <Callout
                  tone={
                    !restorePreview.valid ? "danger" : restorePreview.staleBackupWarning ? "warn" : "success"
                  }
                  title={
                    !restorePreview.valid
                      ? "备份文件校验未通过"
                      : restorePreview.staleBackupWarning
                        ? "这是一份较早的备份"
                        : "备份校验通过"
                  }
                >
                  {Boolean(restorePreview.staleReason) && <p>{String(restorePreview.staleReason)}</p>}
                  <p>
                    {filtered.length > 0
                      ? `其中 ${filtered.length} 条你已经删掉的笔记会被自动跳过，不会复活。`
                      : "没有需要跳过的已删除笔记。"}
                    {restoreErrors.length > 0 ? ` 发现 ${restoreErrors.length} 个错误。` : ""}
                  </p>
                </Callout>

                {notesPreview.length > 0 && (
                  <div className="stack-sm">
                    <span className="text-xs subtle">{restoreApplied ? "本次核对的笔记" : "勾选要恢复的笔记"}</span>
                    <div className="list">
                      {notesPreview.map((np) => {
                        const eligible = isRestorableNote(np);
                        return (
                          <label key={np.note_id} className="list-row" style={{ cursor: "pointer" }}>
                            <input
                              type="checkbox"
                              disabled={!eligible || restoreApplied || restorePending === "apply"}
                              checked={eligible && !excludeNoteIds.includes(np.note_id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setExcludeNoteIds((prev) => prev.filter((x) => x !== np.note_id));
                                } else {
                                  setExcludeNoteIds((prev) => [...prev, np.note_id]);
                                }
                              }}
                            />
                            <span className="text-sm grow">{np.title}</span>
                            {np.blockedByTombstone && <Tag tone="danger">已删跳过</Tag>}
                            {np.newerLocalExists && <Tag tone="warn">本机较新 · 保留本机</Tag>}
                            {np.alreadyPresent && <Tag>本机已有相同笔记</Tag>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {restoreCounts && (
                  <div className="row" aria-live="polite">
                    {Object.entries(restoreCounts).map(([k, v]) => (
                      <Tag key={k} tone="outline">
                        {RESTORE_LABELS[k] ?? k} {v}
                      </Tag>
                    ))}
                  </div>
                )}
              </div>
            )}

            <Disclosure summary="高级：查看或手动粘贴备份原文">
              <div className="stack-sm">
                <textarea
                  id="restore-json"
                  className="textarea mono"
                  style={{ fontSize: 12, minHeight: 110 }}
                  value={restoreInput}
                  disabled={restorePending === "apply"}
                  onChange={(e) => replaceRestoreInput(e.target.value)}
                  placeholder="粘贴备份 JSON 文本…"
                />
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!restoreInput.trim() || Boolean(restorePending)}
                    onClick={() => void runRestore("preview")}
                  >
                    预览内容
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!canConfirmRestore}
                    onClick={() => void runRestore("apply")}
                  >
                    确认恢复
                  </button>
                </div>
              </div>
            </Disclosure>
          </section>
        )}

        {section === "byok" && (() => {
          const aiMode: "off" | "remote" | "local" = !byok.enabled
            ? "off"
            : byok.offlineMode
              ? "local"
              : "remote";
          const visiblePresets =
            aiMode === "local"
              ? byok.presets.filter((p) => p.isLocal)
              : byok.presets.filter((p) => !p.isLocal && p.id !== "custom");
          return (
            <section className="settings-panel" aria-label="AI 助手设置">
              <div className="settings-panel-head row-between" style={{ alignItems: "flex-start" }}>
                <div>
                  <h2>AI 助手设置（可选）</h2>
                  <p>
                    不开启也能 100% 离线使用全部刷题与复盘功能。如果你希望在「复盘」页让 AI 帮你做错因精细分析，可以在这里接上你自己的 AI 账号。
                  </p>
                </div>
                <Tag tone={byok.enabled ? "success" : undefined} dot>
                  {aiMode === "off"
                    ? "未开启 · 纯离线"
                    : aiMode === "local"
                      ? "已连接本机免费模型"
                      : "已开启在线 AI"}
                </Tag>
              </div>

              {/* 第 1 步：用 3 张通俗卡片决定要不要开 AI */}
              <div className="stack-sm">
                <strong className="text-sm">1. 选择使用方式</strong>
                <div className="ai-mode-grid" role="group" aria-label="AI 助手使用方式">
                  <button
                    type="button"
                    className="ai-mode-card"
                    aria-pressed={aiMode === "off"}
                    disabled={byokBusy}
                    onClick={() => void updateByok({ action: "config", enabled: false, offlineMode: true })}
                  >
                    <div className="row-between">
                      <strong className="text-sm">暂不开启（纯离线）</strong>
                      {aiMode === "off" && <IconCheck size={14} style={{ color: "var(--primary)" }} />}
                    </div>
                    <span className="text-xs subtle">完全不联网；在复盘页仍可一键复制文字去网页版 AI 提问。</span>
                  </button>

                  <button
                    type="button"
                    className="ai-mode-card"
                    aria-pressed={aiMode === "remote"}
                    disabled={byokBusy}
                    onClick={() => void updateByok({ action: "config", enabled: true, offlineMode: false })}
                  >
                    <div className="row-between">
                      <strong className="text-sm">接入在线 AI（推荐）</strong>
                      {aiMode === "remote" && <IconCheck size={14} style={{ color: "var(--primary)" }} />}
                    </div>
                    <span className="text-xs subtle">支持 DeepSeek、Kimi 等，填上密钥即可在复盘页直接生成精析。</span>
                  </button>

                  <button
                    type="button"
                    className="ai-mode-card"
                    aria-pressed={aiMode === "local"}
                    disabled={byokBusy}
                    onClick={() => {
                      const ollama = byok.presets.find((p) => p.id === "ollama");
                      if (ollama) {
                        setProviderInput(ollama.provider);
                        setEndpointInput(ollama.endpointUrl);
                        setModelInput(ollama.defaultModel);
                      }
                      void updateByok({
                        action: "config",
                        enabled: true,
                        offlineMode: true,
                        ...(ollama
                          ? {
                              provider: ollama.provider,
                              endpointUrl: ollama.endpointUrl,
                              model: ollama.defaultModel,
                            }
                          : {}),
                      });
                    }}
                  >
                    <div className="row-between">
                      <strong className="text-sm">连接本机免费模型</strong>
                      {aiMode === "local" && <IconCheck size={14} style={{ color: "var(--primary)" }} />}
                    </div>
                    <span className="text-xs subtle">如果你电脑装了 Ollama / LM Studio，无需密钥、断网零费用。</span>
                  </button>
                </div>
              </div>

              {/* 第 2 步：开启后只展示最简单的服务商选择 + 密钥输入（隐藏技术 URL/模型名） */}
              {aiMode !== "off" && (
                <div className="surface surface-pad stack">
                  <div className="stack-sm">
                    <strong className="text-sm">
                      2. {aiMode === "local" ? "选择你电脑上安装的本地模型软件" : "选择你常用的 AI 平台"}
                    </strong>
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      {visiblePresets.map((pr) => {
                        const active = endpointInput === pr.endpointUrl;
                        return (
                          <button
                            key={pr.id}
                            type="button"
                            className="tag-pill"
                            aria-pressed={active}
                            onClick={() => {
                              setProviderInput(pr.provider);
                              setEndpointInput(pr.endpointUrl);
                              setModelInput(pr.defaultModel);
                              void updateByok({
                                action: "config",
                                enabled: true,
                                offlineMode: pr.isLocal,
                                provider: pr.provider,
                                endpointUrl: pr.endpointUrl,
                                model: pr.defaultModel,
                              });
                            }}
                          >
                            {SIMPLE_PROVIDER_LABELS[pr.id] ?? pr.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {aiMode === "remote" && (
                    <div className="stack-sm">
                      <div className="row-between">
                        <strong className="text-sm">3. 粘贴你的平台密钥（仅保存在本机）</strong>
                        <span className="text-xs subtle">当前状态：{byok.maskedKey}</span>
                      </div>
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <label htmlFor="byok-key" className="sr-only">
                          平台密钥
                        </label>
                        <input
                          id="byok-key"
                          type="password"
                          className="input"
                          style={{ flex: "1 1 220px", maxWidth: 340 }}
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                          placeholder="去 DeepSeek / Kimi 开放平台复制 sk- 开头的密钥"
                        />
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!apiKeyInput.trim() || byokBusy}
                          onClick={async () => {
                            await updateByok({ action: "save_key", apiKey: apiKeyInput });
                            setApiKeyInput("");
                            toast.show("密钥已安全保存在本机");
                          }}
                        >
                          保存密钥
                        </button>
                        {byok.hasConfiguredKey && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-danger btn-sm"
                            onClick={() => void updateByok({ action: "clear_key" })}
                          >
                            清除密钥
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="row-between" style={{ paddingTop: 4 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={byokBusy}
                      onClick={() =>
                        void updateByok({
                          action: "test_connection",
                          endpointUrl: endpointInput,
                        })
                      }
                    >
                      测一下通不通
                    </button>
                    <Link href="/review" className="btn btn-soft btn-sm">
                      配好了，去复盘页做 AI 分析
                      <IconArrowRight size={14} />
                    </Link>
                  </div>

                  {byokConnResult && (
                    <Callout tone={byokConnResult.ok ? "success" : "warn"}>
                      {byokConnResult.ok
                        ? `连接成功（响应耗时 ${String(byokConnResult.latencyMs)}ms），可以直接去复盘页使用！`
                        : `暂时连不上：${String(byokConnResult.error ?? "请确认密钥是否正确或本地软件已打开")}`}
                    </Callout>
                  )}

                  <Disclosure summary="高级设置（自定义接口网址与模型名称）">
                    <div className="stack-sm">
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <input
                          aria-label="接口网址"
                          className="input"
                          style={{ flex: 2, minWidth: 200 }}
                          value={endpointInput}
                          onChange={(e) => setEndpointInput(e.target.value)}
                          placeholder="https://api.deepseek.com/v1"
                        />
                        <input
                          aria-label="模型名称"
                          className="input"
                          style={{ flex: 1, minWidth: 140 }}
                          value={modelInput}
                          onChange={(e) => setModelInput(e.target.value)}
                          placeholder="deepseek-chat"
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={byokBusy}
                          onClick={() =>
                            void updateByok({
                              action: "config",
                              enabled: byok.enabled,
                              offlineMode: byok.offlineMode,
                              provider: providerInput,
                              endpointUrl: endpointInput,
                              model: modelInput,
                            })
                          }
                        >
                          保存自定义配置
                        </button>
                      </div>
                      <p className="text-xs subtle">
                        安全保护：仅允许 https:// 加密网址或本机 127.0.0.1 / localhost。
                      </p>
                    </div>
                  </Disclosure>
                </div>
              )}

              {/* 高级透明核查区：折叠收纳，不干扰普通考生，同时保留完整隐私与发送内容审计能力 */}
              <Disclosure summary="高级：测试单轮整理与核对发送权限（隐私透明检视）">
                <div className="stack">
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <Segmented
                      ariaLabel="测试发送来源"
                      value={byokSourceType}
                      onChange={setByokSourceType}
                      items={[
                        { value: "user_note", label: "我自己的笔记（允许）" },
                        { value: "content_pack", label: "官方题库（禁止外发）" },
                      ]}
                    />
                    {byok.concepts.length > 0 && (
                      <select
                        aria-label="关联考点"
                        className="select select-sm"
                        value={selectedConceptId}
                        onChange={(e) => setSelectedConceptId(e.target.value)}
                      >
                        {byok.concepts.map((c) => (
                          <option key={c.concept_id} value={c.concept_id}>
                            {c.title}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 80 }}
                    value={byokPayload}
                    onChange={(e) => setByokPayload(e.target.value)}
                    aria-label="待测试文本"
                  />
                  <label className="check" style={{ color: "var(--ink-2)" }}>
                    <input
                      type="checkbox"
                      checked={byokUserConfirmed}
                      onChange={(e) => setByokUserConfirmed(e.target.checked)}
                    />
                    我已确认以上文本不含隐私，知悉调用费用由自己的平台账号承担
                  </label>
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={byokBusy}
                      onClick={() =>
                        void updateByok({
                          action: "preview",
                          sourceType: byokSourceType,
                          packId: packs[0]?.pack_id,
                          conceptIds: selectedConceptId ? [selectedConceptId] : [],
                          fields: ["payload_text"],
                          payloadText: byokPayload,
                          userConfirmed: byokUserConfirmed,
                        })
                      }
                    >
                      核对发送内容与权限
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={byokBusy || !byok.enabled || !byokUserConfirmed || byokSourceType !== "user_note"}
                      onClick={() =>
                        void updateByok({
                          action: "run",
                          sourceType: byokSourceType,
                          packId: packs[0]?.pack_id,
                          conceptIds: selectedConceptId ? [selectedConceptId] : [],
                          fields: ["payload_text"],
                          payloadText: byokPayload,
                          userConfirmed: byokUserConfirmed,
                        })
                      }
                    >
                      发送一次测试
                    </button>
                  </div>
                  {byokResult && (
                    <div className="stack-sm">
                      <Callout
                        tone={byokResult.executed || byokResult.allowed ? "success" : "warn"}
                        title={
                          byokResult.executed
                            ? "单轮整理完成"
                            : byokResult.allowed
                              ? "权限核对通过"
                              : "已拦截外发（保持离线）"
                        }
                      >
                        {Array.isArray(byokResult.reasons) && byokResult.reasons.length > 0 ? (
                          <ul style={{ margin: 0, paddingLeft: 18 }}>
                            {(byokResult.reasons as string[]).map((r) => (
                              <li key={r}>{r}</li>
                            ))}
                          </ul>
                        ) : (
                          String(byokResult.error ?? "当前配置允许发起本次单轮请求。")
                        )}
                      </Callout>
                      {byokDisclosure?.estimate && (
                        <div className="row">
                          <Tag tone="outline">预估字数约 {byokDisclosure.estimate.estimatedInputTokens} tokens</Tag>
                          <Tag tone="outline">{byokDisclosure.estimate.estimatedCostLabel}</Tag>
                        </div>
                      )}
                      {typeof byokResult.outputText === "string" && byokResult.outputText.length > 0 && (
                        <div className="surface surface-pad stack-sm">
                          <div className="row-between">
                            <strong className="text-sm">AI 返回结果</strong>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void saveByokOutputAsNote(String(byokResult.outputText))}
                            >
                              一键存为本地笔记
                            </button>
                          </div>
                          <pre className="code" style={{ whiteSpace: "pre-wrap" }}>
                            {byokResult.outputText}
                          </pre>
                        </div>
                      )}
                      {byokDisclosure?.rawMessages && (
                        <pre className="code" style={{ whiteSpace: "pre-wrap" }}>
                          {JSON.stringify(byokDisclosure.rawMessages, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              </Disclosure>
            </section>
          );
        })()}

        {section === "clock" && (
          <section className="settings-panel" aria-label="隔周复测体验">
            <div className="settings-panel-head row-between" style={{ alignItems: "flex-start" }}>
              <div>
                <h2>隔周复测体验（模拟时间）</h2>
                <p>
                  想立刻体验「今天写漏 → 7 天后自动解锁新题 → 补回掌握度」的完整流程？可以在这里临时把时间往后拨，体验完点「恢复真实时间」即可。
                </p>
              </div>
              <Tag tone={clockOffset !== 0 ? "warn" : undefined} dot>
                {clockOffset === 0 ? "真实时间" : `已模拟 +${clockOffset} 小时`}
              </Tag>
            </div>
            <div className="clock-options" role="group" aria-label="选择模拟时间偏移">
              {CLOCK_OPTIONS.map((o) => (
                <button
                  key={o.hours}
                  type="button"
                  className="clock-option"
                  aria-pressed={clockOffset === o.hours}
                  onClick={() => void setSimulationHours(o.hours)}
                >
                  <strong>{o.title}</strong>
                  <span>{o.desc}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {section === "diagnostics" && (
          <section className="settings-panel" aria-label="本机自检与清理">
            <div className="settings-panel-head row-between" style={{ alignItems: "flex-start" }}>
              <div>
                <h2>本机自检与缓存清理</h2>
                <p>检查本机学习库和题库是否完好；点击安全清理只会清临时缓存，绝不删除你的作答、笔记和备份。</p>
              </div>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => void runDiagAction("verify_packs")}>
                  核验题库完好
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void runDiagAction("rebuild_fts")}>
                  刷新离线搜索
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void runDiagAction("clean_caches")}>
                  安全清理缓存
                </button>
              </div>
            </div>

            <div className="list">
              <div className="list-row">
                <strong className="text-sm grow">本机学习库状态</strong>
                <Tag tone="success">
                  运行正常（{(diagnostics.dbSizeBytes / 1024).toFixed(1)} KB）
                </Tag>
              </div>
              <div className="list-row">
                <strong className="text-sm grow">离线全文检索</strong>
                <Tag tone="outline">
                  已索引 {diagnostics.counts.content_fts ?? 0} 条考点 · {diagnostics.counts.notes_fts ?? 0} 条笔记
                </Tag>
              </div>
              {diagnostics.packVerifications.map((pv) => (
                <div key={pv.pack_id} className="list-row">
                  <strong className="text-sm grow">题库完整性（{pv.pack_id}）</strong>
                  <Tag tone={pv.ok ? "success" : "danger"}>{pv.ok ? "校验完好" : pv.detail}</Tag>
                </div>
              ))}
            </div>

            <Disclosure summary="技术参数详情">
              <dl className="kv">
                <dt>数据库版本</dt>
                <dd className="mono">user_version = v{diagnostics.userVersion}</dd>
                <dt>日志模式 / 外键</dt>
                <dd className="mono">
                  {diagnostics.journalMode.toUpperCase()} / FK={diagnostics.foreignKeys ? "ON" : "OFF"}
                </dd>
              </dl>
            </Disclosure>
          </section>
        )}
      </div>

      <Toast message={toast.message} />
    </div>
  );
}
