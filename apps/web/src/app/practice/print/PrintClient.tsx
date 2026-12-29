"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { EmptyState, Segmented, Toast, useToast } from "@/components/ui/Primitives";
import { IconArrowRight, IconDownload, IconPrinter } from "@/components/ui/Icons";
import { InlineMathText } from "@/components/MathFormula";
import { ERROR_TAGS, ERROR_TAG_LABELS, cleanText } from "@/lib/display";

interface PrintItem {
  question_id: string;
  pack_id: string;
  pack_version: string;
  question_version: string;
  rubric_version: string;
  role: string;
  stem: string;
  reference_answer: string;
  rubrics: Array<{
    stable_point_id: string;
    title: string;
    rule_text: string;
    weight: number | null;
    accept_examples: string[];
    reject_examples: string[];
    evidence_locator: string;
  }>;
  qrPayload: string;
  qrSvg: string;
}

type Mode = "questions" | "answers";
type FilterMode = "all" | "rewrite" | "error_tag" | "ids" | "custom";
type LineSpace = "compact" | "standard" | "wide";

interface PrintPackOption {
  pack_id: string;
  title: string;
  visible_count: number;
}

export function PrintClient({
  initialItems,
  initialBatchQrSvg,
  initialBatchQrMultiPack = false,
  initialAvailablePacks = [],
  initialPackId = "all",
  initialFilter,
  initialErrorTag,
  initialMaxMinutes,
}: {
  initialItems: PrintItem[];
  initialBatchQrSvg: string | null;
  initialBatchQrMultiPack?: boolean;
  initialAvailablePacks?: PrintPackOption[];
  initialPackId?: string;
  initialFilter: FilterMode;
  initialErrorTag: string;
  initialMaxMinutes: number;
}) {
  const [mode, setMode] = useState<Mode>("questions");
  const [items, setItems] = useState<PrintItem[]>(initialItems);
  const [batchQrSvg, setBatchQrSvg] = useState<string | null>(initialBatchQrSvg);
  const [batchQrMultiPack, setBatchQrMultiPack] = useState<boolean>(initialBatchQrMultiPack);
  const [availablePacks] = useState<PrintPackOption[]>(initialAvailablePacks);
  const [packId, setPackId] = useState<string>(initialPackId);
  const [filter, setFilter] = useState<FilterMode>(initialFilter);
  const [errorTag, setErrorTag] = useState(initialErrorTag);
  const [maxMinutes, setMaxMinutes] = useState<number>(initialMaxMinutes);
  const [lineSpace, setLineSpace] = useState<LineSpace>("standard");
  const [customTitle, setCustomTitle] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialItems.map((it) => it.question_id),
  );
  const [showPicker, setShowPicker] = useState(false);
  const [exporting, setExporting] = useState<"pdf" | "docx" | null>(null);
  const toast = useToast();

  const visibleItems =
    filter === "ids"
      ? items.filter((it) => selectedIds.includes(it.question_id))
      : items;

  const reloadBundle = useCallback(
    async (
      nextFilter: FilterMode,
      nextTag: string,
      nextMaxMin: number,
      customIds?: string[],
      nextPackId = packId,
    ) => {
      const qs = new URLSearchParams();
      qs.set("filter", nextFilter);
      if (nextPackId && nextPackId !== "all") qs.set("pack_id", nextPackId);
      if (nextFilter === "error_tag" && nextTag) qs.set("error_tag", nextTag);
      if (nextFilter === "ids" && customIds && customIds.length > 0) {
        qs.set("ids", customIds.join(","));
      }
      if (nextMaxMin > 0) qs.set("max_minutes", String(nextMaxMin));
      const res = await fetch(`/api/print/bundle?${qs.toString()}`, { cache: "no-store" });
      if (res.ok) {
        const d = await res.json();
        const nextItems = (d.items ?? []) as PrintItem[];
        if (nextFilter !== "ids") {
          setItems(nextItems);
          setSelectedIds(nextItems.map((it) => it.question_id));
        }
        setBatchQrSvg(d.batchQrSvg ?? null);
        setBatchQrMultiPack(Boolean(d.batchQrMultiPack));
      }
    },
    [packId],
  );

  async function downloadFile(format: "pdf" | "docx") {
    if (visibleItems.length === 0) return;
    setExporting(format);
    try {
      const qs = new URLSearchParams();
      qs.set("format", format);
      qs.set("mode", mode);
      qs.set("filter", filter === "ids" ? "ids" : filter);
      if (packId && packId !== "all") qs.set("pack_id", packId);
      if (filter === "ids") qs.set("ids", selectedIds.join(","));
      if (filter === "error_tag" && errorTag) qs.set("error_tag", errorTag);
      if (maxMinutes > 0) qs.set("max_minutes", String(maxMinutes));
      qs.set("line_space", lineSpace);
      if (customTitle.trim()) qs.set("title", customTitle.trim().slice(0, 60));

      const res = await fetch(`/api/print/export?${qs.toString()}`, { cache: "no-store" });
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const data = await res.json().catch(() => ({}));
        if (data.fallbackBrowserPrint) {
          toast.show(data.message || "已切换浏览器另存为 PDF");
          window.print();
          return;
        }
        toast.show(data.error || "导出失败，请稍后重试");
        return;
      }
      if (!res.ok) {
        toast.show("导出失败，请稍后重试");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        mode === "questions"
          ? `kaoyan-questions.${format}`
          : `kaoyan-answers.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      toast.show(`已生成并下载 ${format.toUpperCase()} 文件`);
    } finally {
      setExporting(null);
    }
  }

  return (
    <div>
      <div className="print-toolbar no-print">
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <Link href="/practice" className="btn btn-ghost btn-sm">
            <IconArrowRight size={14} style={{ transform: "rotate(180deg)" }} />
            返回练习
          </Link>
          <Segmented
            ariaLabel="选择分册"
            value={mode}
            onChange={setMode}
            items={[
              { value: "questions", label: "题册（仅题干）" },
              { value: "answers", label: "答案与量规册" },
            ]}
          />
          {availablePacks.length > 1 && (
            <select
              aria-label="按内容包导出"
              className="select select-sm"
              value={packId}
              onChange={(e) => {
                const np = e.target.value;
                setPackId(np);
                void reloadBundle(filter, errorTag, maxMinutes, undefined, np);
              }}
            >
              <option value="all">全部专题</option>
              {availablePacks.map((pk) => (
                <option key={pk.pack_id} value={pk.pack_id}>
                  {pk.title}（{pk.visible_count} 题）
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="筛选范围"
            className="select select-sm"
            value={filter}
            onChange={(e) => {
              const nf = e.target.value as FilterMode;
              setFilter(nf);
              setShowPicker(nf === "ids");
              if (nf !== "ids") void reloadBundle(nf, errorTag, maxMinutes);
            }}
          >
            <option value="all">全部可见题</option>
            <option value="custom">仅我的笔记生题</option>
            <option value="rewrite">考前「再写一次」止血卷</option>
            <option value="error_tag">按失因标签筛选</option>
            <option value="ids">自选题目导出</option>
          </select>
          {filter === "error_tag" && (
            <select
              aria-label="选择失因标签"
              className="select select-sm"
              value={errorTag}
              onChange={(e) => {
                setErrorTag(e.target.value);
                void reloadBundle("error_tag", e.target.value, maxMinutes);
              }}
            >
              <option value="">选择 E1–E5 失因</option>
              {ERROR_TAGS.map((t) => (
                <option key={t} value={t}>
                  {ERROR_TAG_LABELS[t].short} · {ERROR_TAG_LABELS[t].label}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="按时长截断"
            className="select select-sm"
            value={maxMinutes}
            onChange={(e) => {
              const nm = Number(e.target.value);
              setMaxMinutes(nm);
              void reloadBundle(filter, errorTag, nm);
            }}
          >
            <option value={0}>不限时长</option>
            <option value={15}>约 15 分钟（1 题）</option>
            <option value={30}>约 30 分钟（3 题）</option>
            <option value={45}>约 45 分钟（5 题）</option>
          </select>
          {mode === "questions" && (
            <select
              aria-label="手写留白调节"
              className="select select-sm"
              value={lineSpace}
              onChange={(e) => setLineSpace(e.target.value as LineSpace)}
            >
              <option value="compact">留白：紧凑</option>
              <option value="standard">留白：标准</option>
              <option value="wide">留白：宽裕</option>
            </select>
          )}
          <input
            type="text"
            className="input"
            aria-label="自定义试卷标题"
            style={{ width: "min(148px, 100%)" }}
            maxLength={60}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            placeholder="自定义卷名…"
          />
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={exporting !== null || visibleItems.length === 0}
            onClick={() => void downloadFile("pdf")}
          >
            <IconDownload size={14} />
            {exporting === "pdf" ? "正在生成 PDF…" : "下载 PDF"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={exporting !== null || visibleItems.length === 0}
            onClick={() => void downloadFile("docx")}
          >
            <IconDownload size={14} />
            {exporting === "docx" ? "正在生成 Word…" : "下载 Word (.docx)"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => window.print()}
            title="直接调用浏览器打印"
          >
            <IconPrinter size={14} />
            直接打印
          </button>
        </div>
      </div>

      {showPicker && filter === "ids" && (
        <div className="no-print" style={{ maxWidth: "210mm", margin: "12px auto 0", padding: "0 16px" }}>
          <div className="surface surface-pad stack-sm">
            <div className="row-between">
              <strong className="text-sm">勾选本次要导出的题目（已选 {selectedIds.length} / {items.length}）</strong>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    const allIds = items.map((it) => it.question_id);
                    setSelectedIds(allIds);
                    void reloadBundle("ids", errorTag, maxMinutes, allIds);
                  }}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSelectedIds([])}
                >
                  清空
                </button>
              </div>
            </div>
            <div className="list">
              {items.map((it, idx) => {
                const checked = selectedIds.includes(it.question_id);
                return (
                  <label key={it.question_id} className="list-row" style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const nextIds = e.target.checked
                          ? [...selectedIds, it.question_id]
                          : selectedIds.filter((x) => x !== it.question_id);
                        setSelectedIds(nextIds);
                        if (nextIds.length > 0) void reloadBundle("ids", errorTag, maxMinutes, nextIds);
                      }}
                    />
                    <span className="text-xs subtle num">第 {idx + 1} 题</span>
                    <span className="text-sm grow">{cleanText(it.stem).slice(0, 48)}…</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="print-desk">
        <article className="print-sheet" aria-label={mode === "questions" ? "A4 题册" : "A4 答案与量规册"}>
          <header className="print-head">
            <div className="stack-sm">
              <h1>
                {customTitle.trim() ||
                  (mode === "questions"
                    ? filter === "rewrite"
                      ? "考前止血闭卷默写题册"
                      : "闭卷默写题册"
                    : "参考答案与逐点量规")}
              </h1>
              <span>
                心理学考研开源版 · 共 {visibleItems.length} 题（约 {visibleItems.length * 8} 分钟）· 题册不含答案 · 离线可核
              </span>
            </div>
            {/* 整卷统一单个二维码（扫一次核对全部题目，告别逐题扫码！） */}
            {mode === "questions" && batchQrSvg && visibleItems.length > 0 && (
              <div className="print-head-qr">
                <div className="stack-sm" style={{ textAlign: "right" }}>
                  <strong className="text-xs" style={{ color: "#1d2128" }}>
                    {batchQrMultiPack ? "跨包统一离线核对码" : "本卷统一核对码"}
                  </strong>
                  <span className="print-meta">扫一次核对全部 {visibleItems.length} 题</span>
                </div>
                <div className="qr-frame" dangerouslySetInnerHTML={{ __html: batchQrSvg }} />
              </div>
            )}
          </header>

          {visibleItems.length === 0 ? (
            <EmptyState
              title="当前筛选下没有可导出的题目"
              description="可以切换为「全部可见题」，或在全局工具中确认内容包已启用。"
            />
          ) : (
            visibleItems.map((item, idx) => (
              <section key={item.question_id} className="print-item">
                <div className="grow stack-sm">
                  <div className="row-between" style={{ gap: 8 }}>
                    <p className="print-meta">
                      第 {idx + 1} 题 · 题号 {item.question_id}
                    </p>
                    {mode === "questions" && (
                      <span className="paper-selfcheck-box" aria-label="纸面自核勾选框">
                        □ 命中 &nbsp; □ 遗漏 &nbsp; □ 待核 ｜ 用时 ____ 分
                      </span>
                    )}
                  </div>
                  <p className="print-q">
                    <InlineMathText text={cleanText(item.stem)} />
                  </p>
                </div>

                {mode === "questions" ? (
                  <div className="print-lines" data-space={lineSpace} aria-hidden="true" />
                ) : (
                  <div className="stack">
                    <div className="print-answer">
                      <strong>参考答案：</strong>
                      <InlineMathText text={cleanText(item.reference_answer)} />
                    </div>
                    <div className="table-wrap">
                      <table className="print-table">
                        <thead>
                          <tr>
                            <th>采分点</th>
                            <th>判定规则与正反例</th>
                            <th>分值</th>
                            <th>依据</th>
                          </tr>
                        </thead>
                        <tbody>
                          {item.rubrics.map((r) => (
                            <tr key={r.stable_point_id}>
                              <td>
                                <strong>{r.title}</strong>
                              </td>
                              <td>
                                <div>{r.rule_text}</div>
                                <div className="print-meta">可算对：{r.accept_examples.join("；")}</div>
                                <div className="print-meta">不算对：{r.reject_examples.join("；")}</div>
                              </td>
                              <td className="num">{r.weight !== null ? `${r.weight} 分` : "逐点计数"}</td>
                              <td className="print-meta">{r.evidence_locator}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>
            ))
          )}
        </article>
      </div>

      <Toast message={toast.message} />
    </div>
  );
}
