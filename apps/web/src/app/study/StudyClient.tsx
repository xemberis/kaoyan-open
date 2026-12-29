"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Callout,
  Disclosure,
  EmptyState,
  Segmented,
  Tag,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { WorkspaceTabs } from "@/components/ui/WorkspaceTabs";
import { WorkflowContextBar } from "@/components/ui/WorkflowContextBar";
import { ChapterLogicMap } from "@/components/study/ChapterLogicMap";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconDiff,
  IconEye,
  IconFlag,
  IconLightbulb,
  IconNotebook,
  IconPanelRight,
  IconPen,
  IconTrash,
} from "@/components/ui/Icons";
import { InlineMathText, MathFormula } from "@/components/MathFormula";
import {
  cleanText,
  IMPORTANCE_LABEL,
  isDemoText,
  isTypingTarget,
  parseObjectiveOption,
  ROUTE_INFO,
} from "@/lib/display";

interface StudyScope {
  exam_scope_id: string;
  year: number;
  school_name: string;
  major_direction: string;
  exam_code: string;
  syllabus_version: string;
  book_designation_status: string;
  textbook_edition: string;
  applicable_chapters: string[];
  past_exam_provenance: string;
  verified_date: string;
  material_rights: string;
  source_locator: string;
  route_status: string;
  change_or_revoke_reason: string | null;
}

interface StudyConcept {
  concept_id: string;
  pack_id: string;
  pack_title: string;
  pack_version: string;
  license: string;
  demo_placeholder: boolean;
  chapter: string;
  title: string;
  importance_level: string;
  importance_weight: number;
  quick_card: {
    summary_3min: string;
    formulas: string[];
    conditions: string[];
    boundaries: string[];
    common_confusions: string[];
    counter_example: string;
    evidence_locator: string;
  };
  initial_question_id: string | null;
  micro_check: {
    question_id: string;
    stem: string;
    options: string[];
    correct_option: string;
    reference_answer: string;
  } | null;
  weak_signals: Array<{ event_source: string; cnt: number }>;
  mastery_summary: { practicedPoints: number; avgM: number; recoveredCount: number } | null;
}

interface NoteItem {
  note_id: string;
  concept_id: string | null;
  title: string;
  content: string;
  note_version: number;
  updated_at: number;
}

interface StudyPackSummary {
  pack_id: string;
  title: string;
  pack_version: string;
  subject_group: string;
  demo_placeholder: boolean;
  concept_count: number;
  practiced_count: number;
}

interface StudySnapshotData {
  active_exam_scope_id: string;
  scopes: StudyScope[];
  concepts: StudyConcept[];
  notes: NoteItem[];
  packs?: StudyPackSummary[];
  enabledPackCount: number;
}

const BOOK_STATUS: Record<string, string> = {
  designated: "官方指定参考书目",
  explicitly_not_designated: "官方明确不指定书目",
  not_yet_verified: "尚未查到官方书目",
};

const SIGNAL_LABEL: Record<string, string> = {
  reading_flag: "阅读卡壳",
  note_diff: "笔记差异",
  objective_distractor: "微检选错",
  vocab_card_review: "卡片复习",
  retest_interview: "复试记录",
};

type Pane = "read" | "notes";

export function StudyClient({
  initialData,
  initialConceptId,
  initialView = "study",
  initialFrom = null,
  initialReturnQid = null,
}: {
  initialData: StudySnapshotData;
  initialConceptId: string | null;
  initialView?: "study" | "map";
  initialFrom?: string | null;
  initialReturnQid?: string | null;
}) {
  const [viewMode, setViewMode] = useState<"study" | "map">(initialView);

  useEffect(() => {
    setViewMode(initialView);
  }, [initialView]);
  const [scopes, setScopes] = useState<StudyScope[]>(initialData.scopes ?? []);
  const [activeScopeId, setActiveScopeId] = useState(initialData.active_exam_scope_id ?? "");
  const [concepts, setConcepts] = useState<StudyConcept[]>(initialData.concepts ?? []);
  const [packs, setPacks] = useState<StudyPackSummary[]>(initialData.packs ?? []);
  const [notes, setNotes] = useState<NoteItem[]>(initialData.notes ?? []);
  const [enabledPackCount, setEnabledPackCount] = useState(initialData.enabledPackCount ?? 0);
  const [packFilter, setPackFilter] = useState<string>("all");
  const [mapHeaderTitle, setMapHeaderTitle] = useState<string>(
    initialData.packs?.[0]?.title || "知识骨架",
  );
  const [selectedConceptId, setSelectedConceptId] = useState<string>(
    initialConceptId || initialData.concepts?.[0]?.concept_id || "",
  );
  const [coreOnly, setCoreOnly] = useState(false);
  const [blurtingMode, setBlurtingMode] = useState(false);
  const [revealedBlocks, setRevealedBlocks] = useState<Record<string, boolean>>({});
  const [popoverConceptId, setPopoverConceptId] = useState<string | null>(null);
  const [microChoice, setMicroChoice] = useState<Record<string, string>>({});
  const [pane, setPane] = useState<Pane>("read");
  const [notesHidden, setNotesHidden] = useState(false);
  const [showStudyGuide, setShowStudyGuide] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    setNotesHidden(document.documentElement.getAttribute("data-notes") === "hidden");
    try {
      if (localStorage.getItem("kaoyan-open-guide-study") !== "1") {
        setShowStudyGuide(true);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (initialConceptId) setSelectedConceptId(initialConceptId);
  }, [initialConceptId]);

  const load = useCallback(async () => {
    const res = await fetch("/api/study", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    setScopes(data.scopes ?? []);
    setActiveScopeId(data.active_exam_scope_id ?? "");
    setConcepts(data.concepts ?? []);
    setPacks(data.packs ?? []);
    setNotes(data.notes ?? []);
    setEnabledPackCount(data.enabledPackCount ?? 0);
    setSelectedConceptId((prev) => prev || data.concepts?.[0]?.concept_id || "");
  }, []);

  const visibleConcepts = useMemo(
    () =>
      concepts.filter((c) => {
        if (packFilter !== "all" && c.pack_id !== packFilter) return false;
        if (coreOnly && c.importance_level !== "core") return false;
        return true;
      }),
    [concepts, coreOnly, packFilter],
  );

  const activeScope = scopes.find((s) => s.exam_scope_id === activeScopeId) ?? scopes[0] ?? null;
  const activeConcept =
    concepts.find((c) => c.concept_id === selectedConceptId) ??
    visibleConcepts[0] ??
    concepts[0] ??
    null;
  const popoverConcept = popoverConceptId
    ? concepts.find((c) => c.concept_id === popoverConceptId) ?? null
    : null;
  const route = activeScope ? ROUTE_INFO[activeScope.route_status] ?? ROUTE_INFO.generic_only : null;

  const genericScopeId =
    scopes.find((s) => s.route_status === "generic_only")?.exam_scope_id ??
    "scope-312-2028-generic";

  const emitSignal = useCallback(
    async (
      conceptId: string,
      eventSource: string,
      payload: Record<string, unknown>,
      successMsg: string,
    ) => {
      const res = await fetch("/api/study/event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ concept_id: conceptId, event_source: eventSource, payload }),
      });
      const data = await res.json().catch(() => ({}));
      toast.show(res.ok ? successMsg : data.error || "记录失败，请稍后重试");
      await load();
    },
    [load, toast],
  );

  // Micro-check keyboard answering: A / B / C / D
  const micro = activeConcept?.micro_check ?? null;
  useEffect(() => {
    if (!micro || !activeConcept) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toUpperCase();
      if (!["A", "B", "C", "D"].includes(key)) return;
      if (!micro.options.some((o, idx) => parseObjectiveOption(o, idx).letter === key)) return;
      e.preventDefault();
      const normCorrect = micro.correct_option.trim().toUpperCase().slice(0, 1);
      setMicroChoice((prev) => ({ ...prev, [micro.question_id]: key }));
      if (key !== normCorrect) {
        void emitSignal(
          activeConcept.concept_id,
          "objective_distractor",
          { question_id: micro.question_id, picked: key },
          "已记下这次选错，之后会提醒你回看",
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [micro, activeConcept, emitSignal]);

  function toggleNotesPanel() {
    const next = !notesHidden;
    setNotesHidden(next);
    if (next) document.documentElement.setAttribute("data-notes", "hidden");
    else document.documentElement.removeAttribute("data-notes");
    try {
      localStorage.setItem("kaoyan-open-notes", next ? "hidden" : "shown");
    } catch {
      // ignore
    }
  }

  async function switchScope(scopeId: string) {
    await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active_exam_scope_id: scopeId }),
    });
    await load();
  }

  async function saveNote() {
    if (!noteTitle.trim() || !noteContent.trim()) return;
    setNoteBusy(true);
    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          note_id: editingNoteId ?? undefined,
          concept_id: activeConcept?.concept_id ?? null,
          title: noteTitle,
          content: noteContent,
        }),
      });
      if (res.ok) {
        const wasEdit = Boolean(editingNoteId);
        setEditingNoteId(null);
        setNoteTitle("");
        setNoteContent("");
        toast.show(wasEdit ? "笔记已更新（版本号已递增）" : "笔记已安全保存在本机");
        await load();
      }
    } finally {
      setNoteBusy(false);
    }
  }

  function startEditNote(n: NoteItem) {
    setEditingNoteId(n.note_id);
    setNoteTitle(n.title);
    setNoteContent(n.content);
    setPane("notes");
  }

  async function deleteNote(noteId: string) {
    setNoteBusy(true);
    try {
      const res = await fetch(`/api/notes?note_id=${encodeURIComponent(noteId)}`, {
        method: "DELETE",
      });
      if (editingNoteId === noteId) {
        setEditingNoteId(null);
        setNoteTitle("");
        setNoteContent("");
      }
      toast.show(res.ok ? "笔记已删除，并留下删除记录" : "删除失败，请稍后重试");
      await load();
    } finally {
      setNoteBusy(false);
    }
  }

  if (enabledPackCount === 0) {
    return (
      <div className="page page-narrow">
        <div className="surface surface-pad">
          <EmptyState
            title="当前未挂载已启用的内容包"
            description="在「全局工具 → 内容包」中扫描或导入内容包后，这里会出现考点目录与速查卡。"
            action={
              <Link href="/tools" className="btn btn-primary">
                前往内容包管理
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const picked = micro ? microChoice[micro.question_id] : undefined;
  const signalTotal = activeConcept?.weak_signals.reduce((s, w) => s + Number(w.cnt), 0) ?? 0;
  const conceptNotes = notes.filter((n) => !activeConcept || n.concept_id === activeConcept.concept_id);
  const otherNotes = notes.filter((n) => activeConcept && n.concept_id !== activeConcept.concept_id);
  const relatedConcepts = concepts.filter((c) => c.concept_id !== activeConcept?.concept_id);

  const isRevealed = (key: string) => !blurtingMode || Boolean(revealedBlocks[key]);

  const conceptQuestionMap = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const c of concepts) map[c.concept_id] = c.initial_question_id;
    return map;
  }, [concepts]);

  if (viewMode === "map") {
    return (
      <div className="page">
        <WorkspaceTabs
          ariaLabel="学习分区"
          activeId="map"
          tabs={[
            { id: "study", label: "考点速查", href: "/study" },
            { id: "map", label: "逻辑地图", href: "/study?view=map" },
            { id: "notes", label: "主题/笔记生题", href: "/study/notes" },
          ]}
        />
        <header className="page-heading stack-xs">
          <p className="eyebrow">学科逻辑地图</p>
          <h1 style={{ fontSize: 24, fontWeight: 700 }}>{mapHeaderTitle}</h1>
          <p className="text-sm subtle">
            先看懂「核心问题 → 母概念 → 推导要点」的因果链，再回到单节速查与闭卷默写，告别死记硬背。
          </p>
        </header>
        <ChapterLogicMap
          conceptQuestionMap={conceptQuestionMap}
          concepts={concepts}
          packs={packs}
          focusConceptId={activeConcept?.concept_id ?? null}
          initialPackId={packFilter !== "all" ? packFilter : activeConcept?.pack_id ?? null}
          onActivePackChange={(_pid, title) => setMapHeaderTitle(title)}
          onSelectConcept={(cid) => {
            setSelectedConceptId(cid);
            setViewMode("study");
            setPane("read");
          }}
        />
        <Toast message={toast.message} />
      </div>
    );
  }

  return (
    <div className="reader" data-pane={pane}>
      {/* 左栏：范围 + 高频筛选 + 考点目录 */}
      <aside className="reader-toc" aria-label="考点目录">
        {activeScope && route && (
          <div className="scope-switch">
            <div className="row-between">
              <span className="text-xs subtle">考试范围</span>
              <Tag tone={route.tone} dot>
                {route.short}
              </Tag>
            </div>
            {scopes.length > 1 ? (
              <select
                aria-label="切换考试范围"
                className="select select-sm"
                style={{ width: "100%" }}
                value={activeScope.exam_scope_id}
                onChange={(e) => void switchScope(e.target.value)}
              >
                {scopes.map((sc) => (
                  <option key={sc.exam_scope_id} value={sc.exam_scope_id}>
                    {sc.school_name}
                  </option>
                ))}
              </select>
            ) : (
              <strong className="text-sm" style={{ lineHeight: 1.45 }}>
                {activeScope.school_name}
              </strong>
            )}
          </div>
        )}

        <div className="stack-sm">
          {packs.length > 1 && (
            <select
              aria-label="按内容包筛选目录"
              className="select select-sm"
              style={{ width: "100%" }}
              value={packFilter}
              onChange={(e) => {
                const nextPack = e.target.value;
                setPackFilter(nextPack);
                const firstHit = concepts.find(
                  (c) => nextPack === "all" || c.pack_id === nextPack,
                );
                if (firstHit) setSelectedConceptId(firstHit.concept_id);
              }}
            >
              <option value="all">全部专题（{concepts.length} 节）</option>
              {packs.map((pk) => (
                <option key={pk.pack_id} value={pk.pack_id}>
                  {pk.title}（{pk.concept_count} 节）
                </option>
              ))}
            </select>
          )}
          <div className="row-between" style={{ paddingInline: 4 }}>
            <p className="text-xs subtle">考点目录 · {visibleConcepts.length}</p>
            <button
              type="button"
              className="tag-pill"
              aria-pressed={coreOnly}
              onClick={() => setCoreOnly((v) => !v)}
            >
              {coreOnly ? "仅看核心高频" : "全部考点"}
            </button>
          </div>
          <div className="toc-list" role="list">
            {visibleConcepts.length === 0 ? (
              <div className="stack-xs" style={{ padding: "12px 6px" }}>
                <p className="text-xs subtle">当前筛选下暂无核心考点</p>
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  onClick={() => {
                    setCoreOnly(false);
                    setPackFilter("all");
                  }}
                >
                  显示全部考点
                </button>
              </div>
            ) : (
              visibleConcepts.map((c, idx) => {
                const weakCnt = c.weak_signals.reduce((s, w) => s + Number(w.cnt), 0);
                const chMatch = c.chapter.match(/第\s*(\d+)/);
                const secNum = chMatch ? chMatch[1].padStart(2, "0") : null;
                const showGroupHead =
                  packs.length > 1 &&
                  packFilter === "all" &&
                  (idx === 0 || visibleConcepts[idx - 1].pack_id !== c.pack_id);
                return (
                  <div key={c.concept_id}>
                    {showGroupHead && (
                      <p className="toc-group-head">{c.pack_title}</p>
                    )}
                    <button
                      type="button"
                      role="listitem"
                      className="toc-item"
                      aria-current={activeConcept?.concept_id === c.concept_id ? "true" : undefined}
                      onClick={() => {
                        setSelectedConceptId(c.concept_id);
                        setRevealedBlocks({});
                        setPopoverConceptId(null);
                        setPane("read");
                      }}
                      title={`${c.pack_title} · ${c.chapter} · ${IMPORTANCE_LABEL[c.importance_level] ?? ""}考点`}
                    >
                      <span className="importance-dot" data-level={c.importance_level} aria-hidden="true" />
                      {secNum ? (
                        <span className="toc-num">{secNum}</span>
                      ) : c.pack_id === "user-notes-custom" ? (
                        <span className="toc-num" style={{ color: "var(--success)" }}>笔</span>
                      ) : null}
                      <span className="grow">{c.title}</span>
                      {weakCnt > 0 && (
                        <span className="toc-state-icon text-xs subtle num" title={`已标记 ${weakCnt} 次`}>
                          <IconFlag size={11} />
                          {weakCnt}
                        </span>
                      )}
                      {c.mastery_summary && c.mastery_summary.recoveredCount > 0 ? (
                        <span
                          className="toc-state-icon"
                          style={{ color: "var(--success)" }}
                          title="已独立补回"
                          aria-label="已独立补回"
                        >
                          <IconCheck size={13} />
                        </span>
                      ) : c.mastery_summary && c.mastery_summary.avgM > 0.5 ? (
                        <span className="toc-state-dot" title="待巩固" aria-label="待巩固" />
                      ) : null}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* 中栏：精排阅读画布 */}
      <section className="reader-canvas" aria-label="速查阅读">
        <div className="reader-paper">
          <div className="reader-topbar" style={{ margin: 0 }}>
            <div className="mobile-only" style={{ width: "100%" }}>
              <WorkspaceTabs
                ariaLabel="学习分区"
                activeId="study"
                tabs={[
                  { id: "study", label: "考点速查", href: "/study" },
                  { id: "map", label: "逻辑地图", href: "/study?view=map" },
                  { id: "notes", label: "主题/笔记生题", href: "/study/notes" },
                ]}
              />
            </div>
            <span className="text-xs subtle desktop-only">
              {activeConcept ? `${activeConcept.chapter}` : "考点速查"}
            </span>
            <div className="row">
              {activeConcept && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setViewMode("map")}
                  title="在学科逻辑地图中查看本节的因果位置"
                >
                  逻辑地图定位
                </button>
              )}
              <button
                type="button"
                className={blurtingMode ? "btn btn-soft btn-sm" : "btn btn-ghost btn-sm"}
                aria-pressed={blurtingMode}
                onClick={() => {
                  setBlurtingMode((v) => !v);
                  setRevealedBlocks({});
                }}
              >
                <IconEye size={14} />
                {blurtingMode ? "退出回忆模式" : "合书回忆"}
              </button>
              <div className="seg reader-mobile-tabs" role="group" aria-label="阅读或笔记">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={pane === "read"}
                  onClick={() => setPane("read")}
                >
                  阅读
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={pane === "notes"}
                  onClick={() => setPane("notes")}
                >
                  笔记 {notes.length > 0 ? notes.length : ""}
                </button>
              </div>
              <button
                type="button"
                className="icon-btn notes-toggle"
                aria-pressed={!notesHidden}
                aria-label={notesHidden ? "展开个人笔记边栏" : "收起个人笔记边栏"}
                title={notesHidden ? "展开个人笔记" : "收起个人笔记"}
                onClick={toggleNotesPanel}
              >
                <IconPanelRight size={17} />
              </button>
            </div>
          </div>

          {initialFrom === "practice" && (
            <WorkflowContextBar
              kind="study_from_practice"
              backHrefOverride={
                initialReturnQid
                  ? `/practice?question_id=${encodeURIComponent(initialReturnQid)}`
                  : "/practice"
              }
            />
          )}

          {activeConcept && (
            <>
              {activeScope?.route_status === "hold" && (
                <Callout
                  tone="warn"
                  title="这个考试范围依据不足，暂不判定"
                  action={
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void switchScope(genericScopeId)}
                    >
                      切到学科通用范围
                    </button>
                  }
                >
                  {activeScope.change_or_revoke_reason}
                </Callout>
              )}

              <header className="stack-sm page-heading">
                <div className="row">
                  {activeConcept.pack_id === "user-notes-custom" ? (
                    <Tag tone="success">我的笔记生成</Tag>
                  ) : (
                    <Tag tone={activeConcept.importance_level === "core" ? "primary" : undefined}>
                      {IMPORTANCE_LABEL[activeConcept.importance_level] ?? "考点"}考点
                    </Tag>
                  )}
                  <span className="text-xs subtle">{activeConcept.chapter}</span>
                  {(activeConcept.demo_placeholder || isDemoText(activeConcept.quick_card.summary_3min)) && (
                    <Tag tone="outline">示例内容</Tag>
                  )}
                  {signalTotal > 0 && (
                    <Tag tone="warn">
                      <IconFlag size={11} />
                      已标记 {signalTotal} 次
                    </Tag>
                  )}
                </div>
                <h2 className="reader-title">{activeConcept.title}</h2>
              </header>

              <div className="reader-block">
                <h3 className="reader-block-title">3 分钟速查</h3>
                {isRevealed("summary") ? (
                  <div className="study-summary-lead">
                    <p className="prose-study">
                      <InlineMathText text={cleanText(activeConcept.quick_card.summary_3min)} />
                    </p>
                  </div>
                ) : (
                  <div className="blurting-mask">
                    <span className="text-sm subtle">先用自己的话口述定义与核心机制，再点展开核对</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRevealedBlocks((p) => ({ ...p, summary: true }))}
                    >
                      展开速查
                    </button>
                  </div>
                )}
              </div>

              {activeConcept.quick_card.formulas.length > 0 && (
                <div className="reader-block">
                  <h3 className="reader-block-title">核心公式与口径</h3>
                  {isRevealed("formulas") ? (
                    <div className="stack-sm">
                      {activeConcept.quick_card.formulas.map((f) => (
                        <MathFormula key={f} formula={f} />
                      ))}
                    </div>
                  ) : (
                    <div className="blurting-mask">
                      <span className="text-sm subtle">默写核心公式后再核对</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRevealedBlocks((p) => ({ ...p, formulas: true }))}
                      >
                        展开公式
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="reader-block">
                <h3 className="reader-block-title">成立条件 · 易混对比</h3>
                {isRevealed("compare") ? (
                  <div className="compare">
                    <div className="compare-col">
                      <h3>
                        <IconCheckCircle size={14} style={{ color: "var(--success)" }} />
                        成立条件
                      </h3>
                      <ul>
                        {activeConcept.quick_card.conditions.map((item) => (
                          <li key={item}>
                            <InlineMathText text={item} />
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="compare-col">
                      <h3>
                        <IconAlert size={14} style={{ color: "var(--warn)" }} />
                        边界与常见混淆
                      </h3>
                      <ul>
                        {[...activeConcept.quick_card.boundaries, ...activeConcept.quick_card.common_confusions].map(
                          (item) => (
                            <li key={item}>
                              <InlineMathText text={item} />
                            </li>
                          ),
                        )}
                      </ul>
                    </div>
                  </div>
                ) : (
                  <div className="blurting-mask">
                    <span className="text-sm subtle">回忆成立条件与至少一条易混边界</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRevealedBlocks((p) => ({ ...p, compare: true }))}
                    >
                      展开条件与边界
                    </button>
                  </div>
                )}
              </div>

              <div className="reader-block">
                <h3 className="reader-block-title">典型反例</h3>
                {isRevealed("counter") ? (
                  <blockquote className="quote" style={{ margin: 0 }}>
                    {activeConcept.quick_card.counter_example}
                    <p className="quote-cite">依据：{activeConcept.quick_card.evidence_locator}</p>
                  </blockquote>
                ) : (
                  <div className="blurting-mask">
                    <span className="text-sm subtle">尝试举一个违反前提的反例</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRevealedBlocks((p) => ({ ...p, counter: true }))}
                    >
                      展开反例
                    </button>
                  </div>
                )}
              </div>

              {micro && (
                <div className="reader-block">
                  <div className="row-between">
                    <h3 className="reader-block-title">1 分钟微检</h3>
                    <span className="text-xs subtle desktop-only">可按 A / B / C / D 键盘直选</span>
                  </div>
                  <div className="micro">
                    <p className="prose-study" style={{ fontSize: 15 }}>
                      <InlineMathText text={cleanText(micro.stem)} />
                    </p>
                    <div className="options">
                      {micro.options.map((opt, idx) => {
                        const { letter, body: bodyText } = parseObjectiveOption(opt, idx);
                        const normCorrect = micro.correct_option.trim().toUpperCase().slice(0, 1);
                        const isPicked = picked === letter;
                        const result =
                          picked && letter === normCorrect
                            ? "correct"
                            : isPicked && letter !== normCorrect
                              ? "wrong"
                              : undefined;
                        return (
                          <button
                            key={`${letter}-${idx}`}
                            type="button"
                            className="option-card"
                            aria-pressed={isPicked}
                            data-result={result}
                            onClick={() => {
                              setMicroChoice((prev) => ({ ...prev, [micro.question_id]: letter }));
                              if (letter !== normCorrect) {
                                void emitSignal(
                                  activeConcept.concept_id,
                                  "objective_distractor",
                                  { question_id: micro.question_id, picked: letter },
                                  "已记下这次选错，之后会提醒你回看",
                                );
                              }
                            }}
                          >
                            <span className="option-letter">{letter}</span>
                            <span>
                              <InlineMathText text={bodyText} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {picked && (
                      <Callout
                        tone={picked === micro.correct_option ? "success" : "warn"}
                        title={picked === micro.correct_option ? "判断正确" : `正确答案是 ${micro.correct_option}`}
                      >
                        {micro.reference_answer}
                      </Callout>
                    )}
                  </div>
                </div>
              )}

              {relatedConcepts.length > 0 && (
                <Disclosure summary="同章其他考点速查（不离开当前页）">
                  <div className="stack-sm">
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      {relatedConcepts.map((rc) => (
                        <button
                          key={rc.concept_id}
                          type="button"
                          className="tag-pill"
                          aria-pressed={popoverConceptId === rc.concept_id}
                          onClick={() =>
                            setPopoverConceptId((prev) =>
                              prev === rc.concept_id ? null : rc.concept_id,
                            )
                          }
                        >
                          {rc.title}
                        </button>
                      ))}
                    </div>
                    {popoverConcept && (
                      <div className="popover-card stack-sm" role="region" aria-label="考点悬浮速查卡">
                        <div className="row-between">
                          <strong className="text-sm">{popoverConcept.title}</strong>
                          <div className="row">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                setSelectedConceptId(popoverConcept.concept_id);
                                setPopoverConceptId(null);
                              }}
                            >
                              切到此考点
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setPopoverConceptId(null)}
                            >
                              收起
                            </button>
                          </div>
                        </div>
                        <p className="text-sm muted">
                          <InlineMathText text={cleanText(popoverConcept.quick_card.summary_3min)} />
                        </p>
                      </div>
                    )}
                  </div>
                </Disclosure>
              )}

              {/* 底部非重叠阅读操作栏（新增「下一节」连贯阅读 + 闭卷试本题） */}
              <div className="reader-footer-bar" role="toolbar" aria-label="阅读操作">
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      void emitSignal(
                        activeConcept.concept_id,
                        "reading_flag",
                        { note: "一轮阅读标记卡壳" },
                        "已标记卡壳，之后会优先安排相关练习",
                      )
                    }
                  >
                    <IconFlag size={15} />
                    标记卡壳
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      void emitSignal(
                        activeConcept.concept_id,
                        "note_diff",
                        { note: "记录笔记差异待核" },
                        "已记下一条笔记差异",
                      )
                    }
                  >
                    <IconDiff size={15} />
                    记录差异
                  </button>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  {(() => {
                    const curIdx = visibleConcepts.findIndex(
                      (c) => c.concept_id === activeConcept.concept_id,
                    );
                    const prevC = curIdx > 0 ? visibleConcepts[curIdx - 1] : null;
                    const nextC =
                      curIdx >= 0 && curIdx < visibleConcepts.length - 1
                        ? visibleConcepts[curIdx + 1]
                        : null;
                    return (
                      <>
                        {prevC && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              setSelectedConceptId(prevC.concept_id);
                              setRevealedBlocks({});
                              setPopoverConceptId(null);
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                          >
                            <IconArrowRight size={14} style={{ transform: "rotate(180deg)" }} />
                            上一节
                          </button>
                        )}
                        {nextC && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setSelectedConceptId(nextC.concept_id);
                              setRevealedBlocks({});
                              setPopoverConceptId(null);
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                          >
                            下一节
                            <IconArrowRight size={14} />
                          </button>
                        )}
                      </>
                    );
                  })()}
                  {activeConcept.initial_question_id && (
                    <Link
                      href={`/practice?question_id=${encodeURIComponent(activeConcept.initial_question_id)}`}
                      className="btn btn-primary btn-sm"
                    >
                      合书试本题
                      <IconArrowRight size={14} />
                    </Link>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* 右栏：个人笔记（新建 + 原地编辑 + 墓碑删除） */}
      <aside className="reader-notes" aria-label="个人笔记">
        <div className="row-between">
          <h2 className="section-title">
            <IconNotebook size={16} />
            个人笔记
            <span className="tab-count">{notes.length}</span>
          </h2>
          <Link href="/study/notes" className="btn btn-ghost btn-sm" title="上传或粘贴笔记生成标准化笔记与习题">
            笔记生题
            <IconArrowRight size={12} />
          </Link>
        </div>

        <div className="note-editor">
          {editingNoteId && (
            <div className="row-between">
              <Tag tone="primary">正在编辑已有笔记</Tag>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setEditingNoteId(null);
                  setNoteTitle("");
                  setNoteContent("");
                }}
              >
                取消编辑
              </button>
            </div>
          )}
          <label htmlFor="note-title" className="sr-only">
            笔记标题
          </label>
          <input
            id="note-title"
            className="input"
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            placeholder="标题，如：重测间隔的两种偏差"
          />
          <label htmlFor="note-content" className="sr-only">
            笔记正文
          </label>
          <textarea
            id="note-content"
            className="textarea"
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void saveNote();
              }
            }}
            placeholder="用自己的话写下理解或易混点…"
          />
          <div className="row-between" style={{ flexWrap: "nowrap", gap: 8 }}>
            <span
              className="text-xs subtle"
              style={{
                flex: "1 1 auto",
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={`关联：${activeConcept ? activeConcept.title : "通用"}`}
            >
              关联：{activeConcept ? activeConcept.title.replace(/（.*?）$/, "") : "通用"}
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ flexShrink: 0 }}
              disabled={noteBusy || !noteTitle.trim() || !noteContent.trim()}
              onClick={() => void saveNote()}
            >
              {editingNoteId ? "更新笔记" : "保存笔记"}
            </button>
          </div>
          <p className="text-xs subtle" style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <IconLightbulb size={13} />
            按 Ctrl + Enter 快速保存
          </p>
        </div>

        <div className="hairline" />

        {notes.length === 0 ? (
          <EmptyState
            art="notes"
            title="暂无笔记"
            description="随看随记。删除的笔记会留下删除记录，导入旧备份时不会复活。"
          />
        ) : (
          <div className="list">
            {[...conceptNotes, ...otherNotes].map((n) => (
              <article key={n.note_id} className="note-card">
                <div className="row-between" style={{ alignItems: "flex-start", flexWrap: "nowrap", gap: 8 }}>
                  <h4>{n.title}</h4>
                  <div className="row" style={{ gap: 4, flexWrap: "nowrap", flexShrink: 0 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`编辑笔记：${n.title}`}
                      title="原地编辑笔记"
                      disabled={noteBusy}
                      onClick={() => startEditNote(n)}
                    >
                      <IconPen size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn btn-danger"
                      aria-label={`删除笔记：${n.title}`}
                      title="删除笔记（会留下删除记录）"
                      disabled={noteBusy}
                      onClick={() => void deleteNote(n.note_id)}
                    >
                      <IconTrash size={15} />
                    </button>
                  </div>
                </div>
                <p>{n.content}</p>
                <div className="row-between" style={{ marginTop: 4 }}>
                  <span className="text-xs subtle">
                    {n.note_version > 1 ? `第 ${n.note_version} 版 · ` : ""}
                    {activeConcept && n.concept_id === activeConcept.concept_id ? "本考点" : "其他考点"}
                  </span>
                  <Link
                    href={`/study/notes?note_id=${encodeURIComponent(n.note_id)}`}
                    className="link text-xs"
                  >
                    拿去生题
                    <IconArrowRight size={11} />
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </aside>

      <Toast message={toast.message} />
    </div>
  );
}
