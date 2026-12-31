"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Callout,
  Disclosure,
  EmptyState,
  Metric,
  MetricBand,
  MiniBar,
  PageHeader,
  Segmented,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { WorkspaceTabs } from "@/components/ui/WorkspaceTabs";
import {
  IconBook,
  IconCheck,
  IconCheckCircle,
  IconPackage,
  IconSearch,
  IconShield,
} from "@/components/ui/Icons";
import { isTypingTarget } from "@/lib/display";

interface VocabWord {
  word_id: string;
  pack_id: string;
  word: string;
  phonetic: string;
  part_of_speech: string;
  meaning: string;
  example: string;
  example_status: "cleared_original" | "redacted_unlicensed";
  word_root: string;
  synonyms: string[];
  frequency: number;
  syllabus_covered: boolean;
  tags: string[];
  reps: number;
  lapses: number;
  stability: number;
  due_at: number | null;
  last_rating: string | null;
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

interface VocabRightsAudit {
  pack_id: string;
  audited_at: string;
  license: string;
  policy: string;
  totals: {
    total_words: number;
    syllabus_words: number;
    cleared_examples: number;
    redacted_examples: number;
  };
  fields: Record<string, { policy: string; breakdown: Record<string, number> }>;
}

interface VocabSnapshotData {
  mounted: boolean;
  dailyLimit: number;
  reviewedToday: number;
  remainingToday: number;
  stats: {
    totalWords: number;
    studiedWords: number;
    masteredWords: number;
    dueWords: number;
  };
  optionalPacks: OptionalVocabPackSummary[];
  activePack: OptionalVocabPackSummary | null;
  rightsAudit: VocabRightsAudit | null;
  queue: Array<VocabWord & { pack_version: string; pack_checksum: string }>;
  browseItems: VocabWord[];
  browseTotal: number;
}

type VocabTab = "review" | "browse";
type BrowseFilter = "all" | "syllabus" | "cleared_example" | "redacted_example" | "mastered";

const RATINGS: Array<{
  id: "again" | "hard" | "good" | "easy";
  key: string;
  label: string;
  hint: string;
  tone?: "warn" | "primary" | "success";
}> = [
  { id: "again", key: "1", label: "重来", hint: "10 分钟后", tone: "warn" },
  { id: "hard", key: "2", label: "模糊", hint: "1 天后" },
  { id: "good", key: "3", label: "认识", hint: "稳步拉长", tone: "primary" },
  { id: "easy", key: "4", label: "熟练", hint: "大幅拉长", tone: "success" },
];

const FIELD_AUDIT_LABELS: Record<string, string> = {
  example_source: "例句来源",
  part_of_speech_source: "词性标注",
  phonetic_source: "英式音标",
  word_root_source: "词根词源",
  synonyms_source: "近义词",
};

export function VocabClient({ initialData }: { initialData: VocabSnapshotData }) {
  const [data, setData] = useState<VocabSnapshotData>(initialData);
  const [tab, setTab] = useState<VocabTab>("review");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [browseFilter, setBrowseFilter] = useState<BrowseFilter>("all");
  const toast = useToast();

  const currentCard = data.queue[0] ?? null;

  const reload = useCallback(
    async (nextQ = query, nextFilter = browseFilter) => {
      const qs = new URLSearchParams();
      if (nextQ.trim()) qs.set("q", nextQ.trim());
      if (nextFilter !== "all") qs.set("filter", nextFilter);
      const res = await fetch(`/api/vocab?${qs.toString()}`, { cache: "no-store" });
      if (res.ok) {
        setData(await res.json());
      }
    },
    [query, browseFilter],
  );

  async function mountPack(packId: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/vocab/packs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mount", pack_id: packId }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.ok) {
        toast.show(`已验签并挂载 ${out.wordCount} 词，独立每日队列已就绪`);
        setRevealed(false);
        await reload();
      } else {
        toast.show(out.error || "挂载失败，请稍后重试");
      }
    } finally {
      setBusy(false);
    }
  }

  async function updateDailyLimit(limit: number) {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vocab_daily_limit: limit }),
      });
      if (res.ok) {
        toast.show(`英语词卡每日上限已调整为 ${limit} 词`);
        await reload();
      }
    } finally {
      setBusy(false);
    }
  }

  const rateCard = useCallback(
    async (rating: "again" | "hard" | "good" | "easy") => {
      if (!currentCard || busy) return;
      setBusy(true);
      try {
        const res = await fetch("/api/vocab/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            word_id: currentCard.word_id,
            rating,
            pack_id: currentCard.pack_id,
            pack_version: currentCard.pack_version,
            pack_checksum: currentCard.pack_checksum,
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.ok && out.snapshot) {
          setData(out.snapshot);
          setRevealed(false);
        } else {
          toast.show(out.error || "记录失败，请稍后重试");
          if (res.status === 409 && out.code === "VOCAB_CARD_STALE") {
            setRevealed(false);
            await reload().catch(() => undefined);
          }
        }
      } finally {
        setBusy(false);
      }
    },
    [currentCard, busy, toast, reload],
  );

  // Keyboard shortcuts: Space to reveal, 1/2/3/4 to rate
  useEffect(() => {
    if (!data.mounted || tab !== "review" || !currentCard) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "Space" && !revealed) {
        e.preventDefault();
        setRevealed(true);
        return;
      }
      if (revealed) {
        const hit = RATINGS.find((r) => r.key === e.key);
        if (hit) {
          e.preventDefault();
          void rateCard(hit.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data.mounted, tab, currentCard, revealed, rateCard]);

  // Debounced browse search
  useEffect(() => {
    if (!data.mounted || tab !== "browse") return;
    const timer = setTimeout(() => {
      void reload(query, browseFilter);
    }, 180);
    return () => clearTimeout(timer);
  }, [query, browseFilter, tab, data.mounted, reload]);

  // Unmounted state: 1-click mount optional pack
  if (!data.mounted) {
    const candidate = data.optionalPacks[0] ?? null;
    return (
      <div className="page page-narrow" data-testid="vocab-unmounted">
        <PageHeader
          eyebrow="可选扩展包 · 独立队列"
          title="英语词卡复习"
          description="考研英语核心 5,544 词采用独立队列与每日上限，严格不修改心理学专业课主观题掌握度。"
        />

        {candidate ? (
          <div className="surface surface-pad stack">
            <div className="row-between" style={{ alignItems: "flex-start", gap: 12 }}>
              <div className="stack-xs">
                <div className="row" style={{ gap: 8 }}>
                  <IconPackage size={16} />
                  <strong>{candidate.title}</strong>
                  <Tag tone="primary">{candidate.license}</Tag>
                </div>
                <p className="text-sm muted">
                  共 {candidate.counts.total_words.toLocaleString()} 词（含考纲词{" "}
                  {candidate.counts.syllabus_words.toLocaleString()} 词），已完成逐字段版权清洗：
                  保留 {candidate.counts.cleared_examples.toLocaleString()} 条原创例句，
                  清空 {candidate.counts.redacted_examples.toLocaleString()} 条未获再分发权摘录例句。
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void mountPack(candidate.pack_id)}
              >
                {busy ? "正在验签导入…" : "一键验签并挂载词库"}
              </button>
            </div>
            <Callout tone="info" title="独立运行说明">
              词卡复习仅记录在独立词汇进度表中，每日默认上限 30 词，随时可在「设置与工具 → 题库与资料」停用，停用后进度仍安全保留。
            </Callout>
          </div>
        ) : (
          <div className="surface surface-pad">
            <EmptyState
              title="未发现可选英语词卡包"
              description="请确认 optional-packs/english-vocab-5544/ 目录存在于本地工作区或便携包内。"
              action={
                <Link href="/tools" className="btn btn-primary">
                  前往设置与工具
                </Link>
              }
            />
          </div>
        )}
        <Toast message={toast.message} />
      </div>
    );
  }

  const ratio = data.dailyLimit > 0 ? Math.min(1, data.reviewedToday / data.dailyLimit) : 0;

  return (
    <div className="page page-narrow" data-testid="vocab-workbench">
      <PageHeader
        eyebrow="可选扩展包 · 独立队列"
        title="英语词卡复习"
        description="使用独立复习队列与每日上限，不会影响心理学专业课主观题掌握度与换题复测。"
        meta={
          data.activePack ? (
            <Tag tone="success" dot>
              已挂载 {data.stats.totalWords.toLocaleString()} 词
            </Tag>
          ) : undefined
        }
      />

      <MetricBand>
        <Metric
          icon={<IconBook size={13} />}
          label="今日已复习"
          value={data.reviewedToday}
          unit={`/ ${data.dailyLimit} 词上限`}
          hint={data.remainingToday > 0 ? `今日还余 ${data.remainingToday} 词额度` : "今日独立额度已达上限"}
        />
        <Metric
          icon={<IconCheckCircle size={13} />}
          label="已接触 / 稳固"
          value={data.stats.studiedWords}
          unit={`/ ${data.stats.masteredWords} 稳固`}
          hint={`总词库 ${data.stats.totalWords.toLocaleString()} 词`}
        />
        <Metric
          icon={<IconShield size={13} />}
          label="待复习到期"
          value={data.stats.dueWords}
          unit="词"
          hint="优先安排到期词，再补高频考纲新词"
        />
      </MetricBand>

      <WorkspaceTabs
        ariaLabel="英语词卡分区"
        asTablist
        activeId={tab}
        onChange={(next) => setTab(next as VocabTab)}
        tabs={[
          { id: "review", label: "今日词卡复习", badge: data.queue.length },
          { id: "browse", label: "词库检索与清权透明", badge: data.stats.totalWords },
        ]}
      />

      {tab === "review" && (
        <div className="stack" role="tabpanel" aria-label="今日词卡复习">
          <div className="surface surface-pad stack-sm">
            <div className="row-between" style={{ gap: 10, flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="text-xs subtle">今日独立进度</span>
                <strong className="text-xs num">
                  {data.reviewedToday} / {data.dailyLimit} 词
                </strong>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="text-xs subtle">每日上限</span>
                <Segmented
                  ariaLabel="英语词卡每日上限"
                  value={data.dailyLimit}
                  disabled={busy}
                  onChange={(v) => void updateDailyLimit(v)}
                  items={[15, 30, 50, 100].map((n) => ({ value: n, label: `${n} 词` }))}
                />
              </div>
            </div>
            <MiniBar value={ratio} tone="primary" label={`今日已学 ${data.reviewedToday} 词`} />
          </div>

          {!currentCard ? (
            <div className="surface surface-pad">
              <EmptyState
                title={
                  data.remainingToday === 0
                    ? "今日英语词卡额度已完成"
                    : "当前队列已清空"
                }
                description={
                  data.remainingToday === 0
                    ? `今天已经完成 ${data.reviewedToday} 词（上限 ${data.dailyLimit} 词）。可以保持节奏明天继续，或在上方调高每日上限。`
                    : "所有到期词与新词均已完成，可以在「词库检索」中自由查阅。"
                }
                action={
                  data.remainingToday === 0 && data.dailyLimit < 100 ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void updateDailyLimit(Math.min(100, data.dailyLimit + 20))}
                    >
                      今天多练 20 词
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <article className="surface vocab-card stack" data-testid="vocab-flashcard">
              <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
                <div className="row" style={{ gap: 6 }}>
                  {currentCard.syllabus_covered && <Tag tone="primary">考研大纲词</Tag>}
                  {currentCard.part_of_speech && <Tag>{currentCard.part_of_speech}</Tag>}
                  {currentCard.frequency > 0 && (
                    <span className="text-xs subtle num">词频 {currentCard.frequency}</span>
                  )}
                </div>
                <span className="text-xs subtle num">
                  本轮待学 {data.queue.length} 词
                </span>
              </div>

              <div className="vocab-headword-block">
                <h2 className="vocab-headword">{currentCard.word}</h2>
                {currentCard.phonetic && (
                  <span className="text-sm mono subtle">{currentCard.phonetic}</span>
                )}
              </div>

              {!revealed ? (
                <div className="vocab-reveal-zone">
                  <p className="text-xs subtle">
                    先在脑中回想中文释义与常见搭配，再翻面核对（按 Space 键可快速翻面）
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setRevealed(true)}
                  >
                    显示释义与词根
                  </button>
                </div>
              ) : (
                <div className="stack" data-testid="vocab-card-back">
                  <div className="vocab-meaning-box">
                    <span className="text-xs subtle">核心释义</span>
                    <p className="text-base strong" style={{ marginTop: 4 }}>
                      {currentCard.meaning}
                    </p>
                  </div>

                  {currentCard.example ? (
                    <div className="stack-xs">
                      <span className="text-xs subtle">原创例句</span>
                      <p className="text-sm muted" style={{ lineHeight: 1.7 }}>
                        {currentCard.example}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs subtle">
                      该词原例句未获公开再分发许可，已按版权规范清空。
                    </p>
                  )}

                  {currentCard.word_root && (
                    <div className="stack-xs">
                      <span className="text-xs subtle">词根词源</span>
                      <p className="text-xs muted">{currentCard.word_root}</p>
                    </div>
                  )}

                  {currentCard.synonyms.length > 0 && (
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <span className="text-xs subtle">近义词：</span>
                      {currentCard.synonyms.map((syn) => (
                        <Tag key={syn}>{syn}</Tag>
                      ))}
                    </div>
                  )}

                  <div className="vocab-rating-grid" role="group" aria-label="记忆程度评分">
                    {RATINGS.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        className="btn vocab-rating-btn"
                        disabled={busy}
                        onClick={() => void rateCard(r.id)}
                      >
                        <span className="row" style={{ gap: 6 }}>
                          <span className="kbd">{r.key}</span>
                          <strong>{r.label}</strong>
                        </span>
                        <span className="text-xs subtle">{r.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </article>
          )}
        </div>
      )}

      {tab === "browse" && (
        <div className="stack" role="tabpanel" aria-label="词库检索与清权透明">
          {data.rightsAudit && (
            <Disclosure
              summary={`字段级版权清权明细：${data.rightsAudit.totals.total_words.toLocaleString()} 词 · 保留 ${data.rightsAudit.totals.cleared_examples.toLocaleString()} 条原创例句 · 清空 ${data.rightsAudit.totals.redacted_examples.toLocaleString()} 条受限例句`}
            >
              <div className="stack-sm">
                <p className="text-xs muted">{data.rightsAudit.policy}</p>
                <div className="directory-list">
                  {Object.entries(data.rightsAudit.fields).map(([field, meta]) => (
                    <div key={field} className="directory-list-row">
                      <strong className="text-xs">{FIELD_AUDIT_LABELS[field] ?? field}</strong>
                      <span className="text-xs subtle grow">{meta.policy}</span>
                    </div>
                  ))}
                </div>
              </div>
            </Disclosure>
          )}

          <div className="row-between" style={{ gap: 10, flexWrap: "wrap" }}>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {(
                [
                  { id: "all", label: "全部" },
                  { id: "syllabus", label: "考纲词" },
                  { id: "cleared_example", label: "含原创例句" },
                  { id: "redacted_example", label: "例句已清空" },
                  { id: "mastered", label: "已稳固" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="tag-pill"
                  aria-pressed={browseFilter === f.id}
                  onClick={() => setBrowseFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <IconSearch size={14} />
              <input
                type="text"
                className="input"
                aria-label="检索英语单词或中文释义"
                style={{ width: "min(220px, 100%)" }}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜单词、释义或词根…"
              />
            </div>
          </div>

          <p className="text-xs subtle num">
            共匹配 {data.browseTotal.toLocaleString()} 词（展示前 {data.browseItems.length} 条）
          </p>

          <div className="directory-list">
            {data.browseItems.map((w) => (
              <div
                key={w.word_id}
                className="directory-list-row"
                style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}
              >
                <div className="row-between" style={{ gap: 8 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong className="text-sm">{w.word}</strong>
                    {w.phonetic && <span className="text-xs mono subtle">{w.phonetic}</span>}
                    {w.part_of_speech && <Tag>{w.part_of_speech}</Tag>}
                    {w.syllabus_covered && <Tag tone="primary">考纲</Tag>}
                  </div>
                  {w.reps > 0 && (
                    <span className="text-xs subtle row" style={{ gap: 4 }}>
                      <IconCheck size={12} />
                      已复习 {w.reps} 次
                    </span>
                  )}
                </div>
                <p className="text-xs muted">{w.meaning}</p>
                {w.example ? (
                  <p className="text-xs subtle">{w.example}</p>
                ) : (
                  <p className="text-xs subtle">（受限来源例句已按版权规范清空）</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <Toast message={toast.message} />
    </div>
  );
}
