"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Callout, Tag, Toast, useToast } from "@/components/ui/Primitives";
import { IconArrowRight, IconCheck, IconPrinter, IconTimer, IconX } from "@/components/ui/Icons";
import { InlineMathText } from "@/components/MathFormula";
import { cleanText, countChars, fmtDuration } from "@/lib/display";
import { HEALTH_REFRESH_EVENT } from "@/components/NavShell";

export interface MockObjectiveItem {
  question_id: string;
  concept_id: string;
  chapter: string;
  concept_title: string;
  stem: string;
  options: string[];
  correct_option: string;
  reference_answer: string;
}

export interface MockSubjectiveItem {
  question_id: string;
  concept_id: string;
  chapter?: string;
  concept_title?: string;
  stem: string;
}

interface MockRubric {
  stable_point_id: string;
  title: string;
  rule_text: string;
  weight: number | null;
}

interface SubmittedSubjDetail {
  question_id: string;
  attempt_id: string;
  stem: string;
  answer_text: string;
  reference_answer: string;
  rubrics: MockRubric[];
  judged: boolean;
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

export function MockExamRunner({
  presetLabel,
  durationMinutes,
  objectives,
  subjectives,
  onExit,
}: {
  presetLabel: string;
  durationMinutes: number;
  objectives: MockObjectiveItem[];
  subjectives: MockSubjectiveItem[];
  onExit: () => void;
}) {
  const allItems = useMemo(
    () => [
      ...objectives.map((q) => ({ kind: "objective" as const, id: q.question_id, obj: q })),
      ...subjectives.map((q) => ({ kind: "subjective" as const, id: q.question_id, subj: q })),
    ],
    [objectives, subjectives],
  );

  const [currentIdx, setCurrentIdx] = useState(0);
  const [objPicks, setObjPicks] = useState<Record<string, string>>({});
  const [objEliminated, setObjEliminated] = useState<Record<string, string[]>>({});
  const [subjDrafts, setSubjDrafts] = useState<Record<string, string>>({});
  const [elapsedSec, setElapsedSec] = useState(0);
  const [startedAt] = useState(() => Date.now());
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Post-submit subjective grading state
  const [subjDetails, setSubjDetails] = useState<SubmittedSubjDetail[]>([]);
  const [subjVerdicts, setSubjVerdicts] = useState<Record<string, "hit" | "missed" | "pending">>({});
  const [judgingQid, setJudgingQid] = useState<string | null>(null);
  const toast = useToast();

  // Honest active timer: pauses when tab is hidden
  useEffect(() => {
    if (submitted) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        setElapsedSec((s) => s + 1);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [submitted]);

  const isAnswered = (idx: number) => {
    const item = allItems[idx];
    if (!item) return false;
    if (item.kind === "objective") return Boolean(objPicks[item.id]);
    return Boolean(subjDrafts[item.id]?.trim());
  };

  const answeredCount = allItems.reduce((sum, _, idx) => sum + (isAnswered(idx) ? 1 : 0), 0);
  const firstUnansweredIdx = allItems.findIndex((_, idx) => !isAnswered(idx));
  const remainingSec = Math.max(0, durationMinutes * 60 - elapsedSec);
  const currentItem = allItems[currentIdx] ?? allItems[0];

  async function finalizeExam() {
    if (submitting) return;
    setSubmitting(true);
    setConfirmSubmit(false);
    try {
      // 1. Record all answered objective questions
      for (const q of objectives) {
        const picked = objPicks[q.question_id];
        if (!picked) continue;
        await fetch("/api/practice/objective", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question_id: q.question_id, picked_option: picked }),
        }).catch(() => {});
      }

      // 2. Submit answered subjective questions and load rubrics for inline grading
      const details: SubmittedSubjDetail[] = [];
      const initVerdicts: Record<string, "hit" | "missed" | "pending"> = {};

      for (const q of subjectives) {
        const ans = (subjDrafts[q.question_id] ?? "").trim();
        const qRes = await fetch(
          `/api/practice/questions?question_id=${encodeURIComponent(q.question_id)}`,
          { cache: "no-store" },
        );
        const qData = qRes.ok ? await qRes.json() : null;
        const rubrics: MockRubric[] = qData?.rubrics ?? [];
        const refAns: string = qData?.selected?.reference_answer ?? "";

        let attemptId = "";
        if (ans.length > 0) {
          const aRes = await fetch("/api/practice/attempt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              question_id: q.question_id,
              attempt_role: "mock_exam",
              input_mode: "full_text",
              answer_text: ans,
              submission_id: makeUuid(),
              started_at: startedAt,
              first_answer_viewed_at: null,
              hint_used: false,
              seen_before: false,
              status: "submitted",
            }),
          });
          if (aRes.ok) {
            const ad = await aRes.json();
            attemptId = String(ad.attempt_id ?? "");
          }
        }

        for (const r of rubrics) {
          initVerdicts[`${q.question_id}::${r.stable_point_id}`] = ans.length > 0 ? "hit" : "missed";
        }
        details.push({
          question_id: q.question_id,
          attempt_id: attemptId,
          stem: q.stem,
          answer_text: ans,
          reference_answer: refAns,
          rubrics,
          judged: false,
        });
      }

      setSubjDetails(details);
      setSubjVerdicts(initVerdicts);
      setSubmitted(true);
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      toast.show("已统一交卷！客观题已自动判分，下方可逐题核对主观大题");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitSubjectiveGrading(detail: SubmittedSubjDetail) {
    if (!detail.attempt_id || detail.judged) return;
    setJudgingQid(detail.question_id);
    try {
      const res = await fetch("/api/practice/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attempt_id: detail.attempt_id,
          judge_source: "verified_rubric",
          force_counts_only: false,
          points: detail.rubrics.map((r) => ({
            stable_point_id: r.stable_point_id,
            verdict: subjVerdicts[`${detail.question_id}::${r.stable_point_id}`] ?? "pending",
          })),
        }),
      });
      if (res.ok) {
        setSubjDetails((prev) =>
          prev.map((d) => (d.question_id === detail.question_id ? { ...d, judged: true } : d)),
        );
        window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
        toast.show("本题已核定入账，漏掉的要点已自动安排隔周换题复测");
      }
    } finally {
      setJudgingQid(null);
    }
  }

  // --- POST-EXAM SETTLEMENT VIEW ---
  if (submitted) {
    const objCorrect = objectives.filter((q) => objPicks[q.question_id] === q.correct_option).length;
    const objAcc = objectives.length > 0 ? Math.round((objCorrect / objectives.length) * 100) : 0;

    return (
      <div className="page page-narrow" data-testid="mock-exam-result">
        <header className="page-heading row-between" style={{ alignItems: "flex-start" }}>
          <div className="stack-xs">
            <span className="eyebrow">章节小模考 · 考后结算</span>
            <h1 style={{ fontSize: 24, fontWeight: 700 }}>{presetLabel}已交卷</h1>
            <p className="text-sm subtle">
              实际专注用时 {fmtDuration(elapsedSec)} · 客观题答对 {objCorrect} / {objectives.length} 题（{objAcc}%），主观大题请在下方逐点核定。
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={onExit}>
              返回练习中心
            </button>
            <Link href="/practice/print" className="btn btn-sm">
              <IconPrinter size={14} />
              导出试卷
            </Link>
            <Link href="/review" className="btn btn-primary btn-sm">
              去复盘看错因
              <IconArrowRight size={14} />
            </Link>
          </div>
        </header>

        {/* 第一部分：客观题判分回顾 */}
        {objectives.length > 0 && (
          <section className="stack-sm">
            <strong className="text-sm">第一部分：客观选择题（{objCorrect} / {objectives.length} 正确）</strong>
            <div className="directory-list">
              {objectives.map((q, idx) => {
                const picked = objPicks[q.question_id];
                const ok = picked === q.correct_option;
                return (
                  <div key={q.question_id} className="directory-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                    <div className="row-between">
                      <span className="row" style={{ gap: 8 }}>
                        <strong className="text-xs num">第 {idx + 1} 题</strong>
                        <Tag tone={ok ? "success" : "warn"}>
                          {ok ? "答对" : picked ? `选 ${picked} · 应选 ${q.correct_option}` : `未作答 · 应选 ${q.correct_option}`}
                        </Tag>
                      </span>
                      <Link href={`/study?concept_id=${encodeURIComponent(q.concept_id)}`} className="btn btn-ghost btn-sm">
                        看速查
                      </Link>
                    </div>
                    <p className="text-sm">
                      <InlineMathText text={cleanText(q.stem)} />
                    </p>
                    {!ok && (
                      <p className="text-xs subtle">
                        解析：<InlineMathText text={q.reference_answer} />
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 第二部分：主观大题逐点核定入账 */}
        {subjDetails.length > 0 && (
          <section className="stack">
            <strong className="text-sm">第二部分：主观闭卷大题逐点核对（核定后同步写入复盘账本与隔周复测）</strong>
            {subjDetails.map((d, idx) => (
              <article key={d.question_id} className="paper stack">
                <div className="row-between">
                  <strong className="text-sm">主观第 {idx + 1} 题</strong>
                  <Tag tone={d.judged ? "success" : d.attempt_id ? "primary" : undefined}>
                    {d.judged ? "已核定入账" : d.attempt_id ? "待逐点核对" : "交卷时未作答"}
                  </Tag>
                </div>
                <p className="paper-stem">
                  <InlineMathText text={cleanText(d.stem)} />
                </p>
                <div className="feedback-hit">
                  <strong className="text-xs">我的原答</strong>
                  <p className="text-sm" style={{ marginTop: 4 }}>
                    {d.answer_text || "（本题交卷时留空）"}
                  </p>
                </div>
                <div className="reference">
                  <strong className="text-xs">参考答案</strong>
                  <p className="text-sm" style={{ marginTop: 4 }}>
                    <InlineMathText text={cleanText(d.reference_answer)} />
                  </p>
                </div>

                {d.attempt_id && d.rubrics.length > 0 && (
                  <div className="stack-sm">
                    {d.rubrics.map((r) => {
                      const key = `${d.question_id}::${r.stable_point_id}`;
                      const v = subjVerdicts[key] ?? "hit";
                      return (
                        <div key={r.stable_point_id} className="list-row" style={{ alignItems: "flex-start" }}>
                          <div className="grow stack-xs">
                            <strong className="text-sm">{r.title}</strong>
                            <span className="text-xs subtle">
                              <InlineMathText text={r.rule_text} />
                            </span>
                          </div>
                          <div className="verdict-seg" role="group" aria-label={`模考核对 ${r.title}`}>
                            {(
                              [
                                { id: "hit", label: "命中" },
                                { id: "missed", label: "遗漏" },
                                { id: "pending", label: "待核" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                className="verdict-btn"
                                data-active={v === opt.id ? opt.id : undefined}
                                aria-pressed={v === opt.id}
                                disabled={d.judged}
                                onClick={() => setSubjVerdicts((prev) => ({ ...prev, [key]: opt.id }))}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={d.judged || judgingQid === d.question_id}
                        onClick={() => void submitSubjectiveGrading(d)}
                      >
                        {d.judged ? (
                          <>
                            <IconCheck size={13} />
                            已核定入账
                          </>
                        ) : judgingQid === d.question_id ? (
                          "正在保存…"
                        ) : (
                          "核定本题并安排复测"
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </section>
        )}

        <Toast message={toast.message} />
      </div>
    );
  }

  // --- ACTIVE TIMED MOCK EXAM VIEW ---
  return (
    <div className="page page-narrow" data-testid="mock-exam-runner">
      {/* 毛玻璃吸顶考试工具栏 */}
      <div className="exam-toolbar" role="toolbar" aria-label="章节小模考控制栏">
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onExit}>
            <IconArrowRight size={14} style={{ transform: "rotate(180deg)" }} />
            退出模考
          </button>
          <Tag tone="primary">{presetLabel}</Tag>
          <span className="text-xs subtle num">
            已答 {answeredCount} / {allItems.length}
          </span>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <span
            className="text-xs num strong row"
            style={{ gap: 4, color: remainingSec < 120 ? "var(--danger)" : "var(--ink)" }}
            title="切出标签页时自动暂停计时"
          >
            <IconTimer size={14} />
            剩余 {fmtDuration(remainingSec)}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting}
            onClick={() => {
              if (answeredCount < allItems.length) setConfirmSubmit(true);
              else void finalizeExam();
            }}
          >
            {submitting ? "正在交卷…" : "统一交卷"}
          </button>
        </div>
      </div>

      {confirmSubmit && (
        <Callout
          tone="warn"
          title={`还有 ${allItems.length - answeredCount} 道题未作答，确认现在交卷吗？`}
          action={
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmSubmit(false)}>
                继续作答
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void finalizeExam()}>
                确认统一交卷
              </button>
            </div>
          }
        >
          交卷后客观题立即判分，主观大题可逐点核对并同步写入复盘账本。
        </Callout>
      )}

      {/* 当前题作答纸 */}
      {currentItem && (
        <article className="paper stack">
          <div className="paper-header-strip">
            <span className="text-xs subtle">
              {currentItem.kind === "objective"
                ? `第一部分 · 客观选择题（第 ${currentIdx + 1} 题）`
                : `第二部分 · 主观闭卷大题（第 ${currentIdx + 1} 题）`}
            </span>
            <span className="text-xs subtle num">
              {currentIdx + 1} / {allItems.length}
            </span>
          </div>

          {currentItem.kind === "objective" ? (
            <>
              <p className="paper-stem">
                <InlineMathText text={cleanText(currentItem.obj.stem)} />
              </p>
              <div className="stack-sm">
                {currentItem.obj.options.map((opt) => {
                  const letter = opt.slice(0, 1);
                  const bodyText = opt.replace(/^[A-D][.．、]\s*/, "");
                  const isPicked = objPicks[currentItem.id] === letter;
                  const eliminated = (objEliminated[currentItem.id] ?? []).includes(letter);
                  return (
                    <div key={opt} className="obj-option-wrap" data-eliminated={eliminated ? "true" : undefined}>
                      <button
                        type="button"
                        className="option-card"
                        aria-pressed={isPicked}
                        onClick={() => setObjPicks((prev) => ({ ...prev, [currentItem.id]: letter }))}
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
                        onClick={() =>
                          setObjEliminated((prev) => {
                            const cur = prev[currentItem.id] ?? [];
                            return {
                              ...prev,
                              [currentItem.id]: cur.includes(letter)
                                ? cur.filter((x) => x !== letter)
                                : [...cur, letter],
                            };
                          })
                        }
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <p className="paper-stem">
                <InlineMathText text={cleanText(currentItem.subj.stem)} />
              </p>
              <textarea
                className="writing"
                aria-label="模考主观题作答区"
                value={subjDrafts[currentItem.id] ?? ""}
                onChange={(e) =>
                  setSubjDrafts((prev) => ({ ...prev, [currentItem.id]: e.target.value }))
                }
                placeholder="合上资料，按条写出核心观点、成立条件与适用边界…"
              />
              <span className="text-xs subtle num">
                当前已写 {countChars(subjDrafts[currentItem.id] ?? "")} 字
              </span>
            </>
          )}

          <div className="paper-foot">
            <button
              type="button"
              className="btn btn-sm"
              disabled={currentIdx === 0}
              onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            >
              上一题
            </button>
            {currentIdx < allItems.length - 1 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setCurrentIdx((i) => Math.min(allItems.length - 1, i + 1))}
              >
                下一题
                <IconArrowRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  if (answeredCount < allItems.length) setConfirmSubmit(true);
                  else void finalizeExam();
                }}
              >
                <IconCheck size={14} />
                交卷并核对
              </button>
            )}
          </div>
        </article>
      )}

      {/* 分组答题卡（当前/已答/未答三态 + 跳到首个未答） */}
      <section className="surface surface-pad stack-sm" data-testid="exam-answer-sheet" aria-label="模考分组答题卡">
        <div className="row-between">
          <strong className="text-sm">分组答题卡</strong>
          <div className="row" style={{ gap: 8 }}>
            <span className="text-xs subtle num">
              已答 {answeredCount} / {allItems.length}
            </span>
            {firstUnansweredIdx >= 0 && firstUnansweredIdx !== currentIdx && (
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => setCurrentIdx(firstUnansweredIdx)}
              >
                跳到未答（第 {firstUnansweredIdx + 1} 题）
              </button>
            )}
          </div>
        </div>

        {objectives.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs subtle">第一部分：客观选择题（{objectives.length} 题）</span>
            <div className="row" style={{ gap: 6 }}>
              {objectives.map((q, i) => {
                const answered = Boolean(objPicks[q.question_id]);
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    className="exam-sheet-num"
                    data-state={currentIdx === i ? "current" : answered ? "answered" : undefined}
                    aria-current={currentIdx === i ? "step" : undefined}
                    onClick={() => setCurrentIdx(i)}
                  >
                    {i + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {subjectives.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs subtle">第二部分：主观闭卷大题（{subjectives.length} 题）</span>
            <div className="row" style={{ gap: 6 }}>
              {subjectives.map((q, j) => {
                const idx = objectives.length + j;
                const answered = Boolean(subjDrafts[q.question_id]?.trim());
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    className="exam-sheet-num"
                    data-state={currentIdx === idx ? "current" : answered ? "answered" : undefined}
                    aria-current={currentIdx === idx ? "step" : undefined}
                    onClick={() => setCurrentIdx(idx)}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <Toast message={toast.message} />
    </div>
  );
}
