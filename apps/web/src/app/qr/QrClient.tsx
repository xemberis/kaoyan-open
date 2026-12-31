"use client";

import jsQR from "jsqr";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Callout,
  Disclosure,
  EmptyState,
  PageHeader,
  Section,
  Toast,
  useToast,
} from "@/components/ui/Primitives";
import { WorkspaceTabs } from "@/components/ui/WorkspaceTabs";
import { IconArrowRight, IconLock, IconPrinter, IconScan } from "@/components/ui/Icons";
import { InlineMathText } from "@/components/MathFormula";
import { cleanText } from "@/lib/display";

interface QrRubricItem {
  stable_point_id: string;
  title: string;
  rule_text: string;
  evidence_locator: string;
}

interface QrQuestionItem {
  pack_id: string;
  pack_version: string;
  question_id: string;
  question_version?: string;
  rubric_version: string;
  stem: string;
  reference_answer: string;
}

interface QrResult {
  mode?: "single" | "batch";
  status: string;
  message: string;
  fallbackRequired: boolean;
  question: QrQuestionItem | null;
  rubrics?: QrRubricItem[];
  batchItems?: Array<{
    question: QrQuestionItem;
    rubrics: QrRubricItem[];
  }>;
  fallbackQuestions?: Array<{
    pack_id: string;
    pack_version: string;
    question_id: string;
    rubric_version: string;
    stem_preview: string;
  }>;
}

const SAMPLE_OK =
  "KYOPEN1|psych-312-reliability|0.1.0|Q-REL-03|rubric-rel-v1|pt.retest.same_tool,pt.retest.pairing";
const SAMPLE_BATCH =
  "KYOPEN1B|psych-312-reliability|0.1.0|rubric-rel-v1|Q-REL-01,Q-REL-02,Q-REL-03";
const SAMPLE_STALE =
  "KYOPEN1|psych-312-reliability|9.9.9|Q-REL-03|rubric-rel-v1|pt.retest.pairing";
const SAMPLE_SEALED =
  "KYOPEN1|psych-312-reliability|0.1.0|Q-REL-03-V2|rubric-rel-v1|pt.retest.pairing";

function statusInfo(status: string): { label: string; tone: "success" | "warn" | "danger" } {
  if (status === "resolved" || status === "partial_sealed") return { label: "已定位", tone: "success" };
  if (status === "sealed_locked") return { label: "密封保护中", tone: "danger" };
  return { label: "需本地手查", tone: "warn" };
}

export function QrClient({
  initialFallbackQuestions,
}: {
  initialFallbackQuestions: Array<{
    pack_id: string;
    pack_version: string;
    question_id: string;
    rubric_version: string;
    stem_preview: string;
  }>;
}) {
  const [qrTab, setQrTab] = useState<"scan" | "manual">("scan");
  const [manualQuery, setManualQuery] = useState("");
  const [payload, setPayload] = useState("");
  const [result, setResult] = useState<QrResult | null>(null);
  const [busy, setBusy] = useState(false);

  // Offline camera state (DEFAULT OFF)
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Direct paper_self_check state (supports single & multi-question batch QR!)
  const [activeBatchIdx, setActiveBatchIdx] = useState(0);
  const [selfVerdicts, setSelfVerdicts] = useState<Record<string, "hit" | "missed" | "pending">>({});
  const [selfSummary, setSelfSummary] = useState("");
  const [selfSavedIds, setSelfSavedIds] = useState<string[]>([]);
  const [selfCheckFailure, setSelfCheckFailure] = useState<string | null>(null);
  const paperSubmissionIds = useRef(new Map<string, string>());
  const paperSubmitInFlight = useRef(false);
  const resolveGeneration = useRef(0);

  const toast = useToast();

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setCameraOn(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const resolve = useCallback(async (target: string) => {
    if (paperSubmitInFlight.current) return;
    const generation = ++resolveGeneration.current;
    setBusy(true);
    try {
      const res = await fetch("/api/qr/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload: target }),
      });
      if (res.ok) {
        const d = (await res.json()) as QrResult;
        if (generation !== resolveGeneration.current) return;
        setResult(d);
        paperSubmissionIds.current.clear();
        setSelfSavedIds([]);
        setSelfCheckFailure(null);
        setActiveBatchIdx(0);
        const initV: Record<string, "hit" | "missed" | "pending"> = {};
        const allItems = d.batchItems && d.batchItems.length > 0
          ? d.batchItems
          : d.question
            ? [{ question: d.question, rubrics: d.rubrics ?? [] }]
            : [];
        for (const it of allItems) {
          for (const r of it.rubrics) {
            initV[`${it.question.question_id}::${r.stable_point_id}`] = "hit";
          }
        }
        setSelfVerdicts(initV);
      }
    } finally {
      if (generation === resolveGeneration.current) setBusy(false);
    }
  }, []);

  async function startCamera() {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("当前浏览器不支持摄像头接口，请改用「选择本地照片扫码」或手工粘贴卷面码。");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOn(true);

      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });

      const hasNativeDetector = typeof (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector === "function";
      const detector = hasNativeDetector
        ? new (window as unknown as {
            BarcodeDetector: new (opts: { formats: string[] }) => {
              detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
            };
          }).BarcodeDetector({ formats: ["qr_code"] })
        : null;

      scanTimerRef.current = setInterval(async () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2) return;
        const w = video.videoWidth || 320;
        const h = video.videoHeight || 240;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, w, h);

        let decoded: string | null = null;
        if (detector) {
          try {
            const hits = await detector.detect(canvas);
            decoded = hits[0]?.rawValue ?? null;
          } catch {
            decoded = null;
          }
        }
        if (!decoded) {
          const img = ctx.getImageData(0, 0, w, h);
          const qr = jsQR(img.data, w, h);
          decoded = qr?.data ?? null;
        }
        if (decoded) {
          stopCamera();
          setPayload(decoded);
          toast.show("已离线识别卷面二维码");
          void resolve(decoded);
        }
      }, 280);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `无法开启摄像头：${err.message}`
          : "未获得摄像头权限，可改用本地照片扫码或手查。",
      );
      stopCamera();
    }
  }

  async function decodeImageFile(file: File | null) {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("图片读取失败"));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = jsQR(imageData.data, canvas.width, canvas.height);
      if (hit?.data) {
        setPayload(hit.data);
        toast.show("已从本地图片离线识别二维码");
        await resolve(hit.data);
      } else {
        toast.show("未在图片中识别到有效二维码，请尝试更清晰照片或下方手查");
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function submitPaperSelfCheck() {
    const itemsToSubmit =
      result?.batchItems && result.batchItems.length > 0
        ? result.batchItems
        : result?.question
          ? [{ question: result.question, rubrics: result.rubrics ?? [] }]
          : [];
    const pending = itemsToSubmit.filter(({ question, rubrics }) =>
      rubrics.length > 0 && !selfSavedIds.includes(question.question_id));
    if (pending.length === 0 || busy || paperSubmitInFlight.current) return;
    paperSubmitInFlight.current = true;
    setBusy(true);
    setSelfCheckFailure(null);
    try {
      let okCount = 0;
      const failures = new Set<string>();
      for (const { question, rubrics } of pending) {
        const questionId = question.question_id;
        try {
          const submissionId = paperSubmissionIds.current.get(questionId) ?? crypto.randomUUID();
          paperSubmissionIds.current.set(questionId, submissionId);
          const res = await fetch("/api/qr/self-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              question_id: questionId,
              question_version: question.question_version,
              pack_version: question.pack_version,
              rubric_version: question.rubric_version,
              submission_id: submissionId,
              answer_summary: selfSummary,
              points: rubrics.map((r) => ({
                stable_point_id: r.stable_point_id,
                verdict: selfVerdicts[`${questionId}::${r.stable_point_id}`] ?? "hit",
              })),
            }),
          });
          if (res.ok) {
            okCount += 1;
            setSelfSavedIds((prev) => [...prev, questionId]);
          } else {
            const data = await res.json().catch(() => null);
            failures.add(data?.error || "暂时无法保存纸笔自核，请重试。");
          }
        } catch {
          failures.add("无法连接本机服务，请重试。");
        }
      }
      if (failures.size > 0) {
        setSelfCheckFailure(`本次有 ${pending.length - okCount} 道题未保存。${[...failures].join(" ")}`);
      } else if (okCount > 0) {
        toast.show(
          okCount > 1
            ? `已一次提交本卷 ${okCount} 道题的纸笔自核记录`
            : "纸笔自核已入账（记入自主复习，不改写闭卷正式掌握度）",
        );
      }
    } finally {
      paperSubmitInFlight.current = false;
      setBusy(false);
    }
  }

  const info = result ? statusInfo(result.status) : null;

  return (
    <div className="page page-narrow">
      <PageHeader
        title="扫码核对"
        description="卷面二维码只定位题目和采分点，不含答案和个人信息；支持完全离线的本机摄像头/图片扫码与纸笔自核入账。"
        actions={
          <Link href="/practice/print" className="btn btn-sm">
            <IconPrinter size={14} />
            导出试卷
          </Link>
        }
      />

      <WorkspaceTabs
        ariaLabel="核对方式"
        asTablist
        activeId={qrTab}
        onChange={(id) => setQrTab(id as "scan" | "manual")}
        tabs={[
          { id: "scan", label: "扫码 / 传图核对" },
          { id: "manual", label: "无码选题核对", badge: initialFallbackQuestions.length },
        ]}
      />

      {qrTab === "scan" && (
        <Section title="离线扫码或粘贴卷面码">
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className={cameraOn ? "btn btn-soft btn-sm" : "btn btn-primary btn-sm"}
            onClick={() => (cameraOn ? stopCamera() : void startCamera())}
          >
            <IconScan size={14} />
            {cameraOn ? "关闭摄像头" : "开启本机摄像头扫码"}
          </button>
          <label className="btn btn-sm" style={{ cursor: "pointer" }}>
            选择本地照片扫码
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => void decodeImageFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        {cameraError && <Callout tone="warn">{cameraError}</Callout>}

        {cameraOn && (
          <div className="camera-box">
            <video ref={videoRef} muted playsInline />
            <canvas ref={canvasRef} style={{ display: "none" }} />
          </div>
        )}

        <form
          className="qr-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!payload.trim()) return;
            void resolve(payload);
          }}
        >
          <label htmlFor="qr-input" className="sr-only">
            卷面二维码内容
          </label>
          <input
            id="qr-input"
            className="input"
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            placeholder="扫码后自动填入，或手动粘贴卷面定位码（KYOPEN1|...）"
            spellCheck={false}
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !payload.trim()}>
            <IconScan size={15} />
            离线定位
          </button>
        </form>
        <Disclosure summary="功能演示与异常场景试测">
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPayload(SAMPLE_OK)}
            >
              填入示例卷面码
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setPayload(SAMPLE_BATCH);
                void resolve(SAMPLE_BATCH);
              }}
            >
              试扫整卷统一码（3 题）
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setPayload(SAMPLE_STALE);
                void resolve(SAMPLE_STALE);
              }}
            >
              模拟跨版本失效码
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setPayload(SAMPLE_SEALED);
                void resolve(SAMPLE_SEALED);
              }}
            >
              <IconLock size={13} />
              模拟未到期密封题码
            </button>
          </div>
        </Disclosure>
      </Section>
      )}

      {qrTab === "manual" && (
        <Section title="无码选题核对" meta={`共 ${initialFallbackQuestions.length} 道可见题`}>
          <input
            type="text"
            className="input"
            aria-label="按题干关键词筛选题目"
            value={manualQuery}
            onChange={(e) => setManualQuery(e.target.value)}
            placeholder="输入题干关键词快速筛选（例如：重测、系统误差、效度）…"
          />
          {(() => {
            const matched = initialFallbackQuestions.filter(
              (fq) =>
                !manualQuery.trim() ||
                fq.stem_preview.includes(manualQuery.trim()) ||
                fq.question_id.toLowerCase().includes(manualQuery.trim().toLowerCase()),
            );
            if (matched.length === 0) {
              return (
                <div className="surface surface-pad">
                  <EmptyState
                    art="tray"
                    title="没有找到匹配的题目"
                    description="换一个更短的关键词试试，或清空搜索框查看全部可见题。"
                    action={
                      manualQuery.trim() ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setManualQuery("")}
                        >
                          清空筛选
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              );
            }
            return (
              <div className="directory-list">
                {matched.map((fq, i) => (
                  <div key={fq.question_id} className="directory-list-row">
                    <span className="rubric-num">{i + 1}</span>
                    <span className="text-sm grow" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                      <InlineMathText text={cleanText(fq.stem_preview)} />…
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const quickPayload = `KYOPEN1|${fq.pack_id}|${fq.pack_version}|${fq.question_id}|${fq.rubric_version}|`;
                        setPayload(quickPayload);
                        setQrTab("scan");
                        void resolve(quickPayload);
                      }}
                    >
                      核对此题
                    </button>
                  </div>
                ))}
              </div>
            );
          })()}
        </Section>
      )}

      {qrTab === "scan" && result && info && (
        <section className="stack-lg reveal" aria-label="定位结果">
          <Callout
            tone={info.tone === "success" ? "success" : info.tone === "danger" ? "danger" : "warn"}
            title={info.label}
          >
            {result.message}
          </Callout>

          {(() => {
            const resolvedList =
              result.batchItems && result.batchItems.length > 0
                ? result.batchItems
                : result.question
                  ? [{ question: result.question, rubrics: result.rubrics ?? [] }]
                  : [];
            const activeItem = resolvedList[activeBatchIdx] ?? resolvedList[0] ?? null;
            if (!activeItem) return null;
            const activeQ = activeItem.question;
            const activeRubrics = activeItem.rubrics;
            const remainingCount = resolvedList.filter(({ question, rubrics }) =>
              rubrics.length > 0 && !selfSavedIds.includes(question.question_id)).length;
            const selfSaved = remainingCount === 0 && selfSavedIds.length > 0;
            return (
              <Section
                title={
                  resolvedList.length > 1
                    ? `整卷核对（共 ${resolvedList.length} 题 · 当前第 ${activeBatchIdx + 1} 题）`
                    : "题目与参考答案"
                }
                action={
                  <Link
                    href={`/practice?question_id=${encodeURIComponent(activeQ.question_id)}`}
                    className="btn btn-primary btn-sm"
                  >
                    打开本题在线作答
                    <IconArrowRight size={14} />
                  </Link>
                }
              >
                {resolvedList.length > 1 && (
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {resolvedList.map((bi, bIdx) => (
                      <button
                        key={bi.question.question_id}
                        type="button"
                        className="tag-pill"
                        aria-pressed={activeBatchIdx === bIdx}
                        onClick={() => setActiveBatchIdx(bIdx)}
                      >
                        第 {bIdx + 1} 题 · {bi.question.question_id}
                      </button>
                    ))}
                  </div>
                )}
                <p className="prose-study">{cleanText(activeQ.stem)}</p>
                <div className="reference">
                  <p className="prose-study" style={{ fontSize: 15 }}>
                    <strong>参考答案：</strong>
                    {cleanText(activeQ.reference_answer)}
                  </p>
                </div>
                {activeRubrics.length > 0 && (
                  <div className="stack">
                    <div className="list">
                      {activeRubrics.map((r, i) => {
                        const vKey = `${activeQ.question_id}::${r.stable_point_id}`;
                        const v = selfVerdicts[vKey] ?? "hit";
                        return (
                          <div key={r.stable_point_id} className="list-row" style={{ alignItems: "flex-start" }}>
                            <span className="rubric-num">{i + 1}</span>
                            <div className="grow stack-sm">
                              <strong className="text-sm">{r.title}</strong>
                              <span className="text-sm muted">{r.rule_text}</span>
                              <span className="text-xs subtle">依据：{r.evidence_locator}</span>
                            </div>
                            <div className="verdict-seg" role="group" aria-label={`纸笔自核 ${r.title}`}>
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
                                  disabled={busy || selfSavedIds.includes(activeQ.question_id)}
                                  onClick={() =>
                                    setSelfVerdicts((prev) => ({ ...prev, [vKey]: opt.id }))
                                  }
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="surface surface-pad stack-sm">
                      <label htmlFor="paper-selfcheck-note" className="text-xs subtle">
                        可选：记录纸上默写心得或错因摘要
                      </label>
                      <input
                        id="paper-selfcheck-note"
                        className="input"
                        value={selfSummary}
                        disabled={busy || selfSaved}
                        onChange={(e) => setSelfSummary(e.target.value)}
                        placeholder="例如：纸上写漏了时间间隔过长的真实变化效应"
                      />
                      <div className="row-between">
                        <span className="text-xs subtle">
                          纸笔自核会同步到「复盘 → 自主复习」，不会篡改闭卷正式掌握度。
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy || remainingCount === 0}
                          onClick={() => void submitPaperSelfCheck()}
                        >
                          {selfSaved
                            ? "已提交纸笔自核"
                            : resolvedList.length > 1
                              ? `提交本批 ${remainingCount} 题纸笔自核`
                              : "提交纸笔自核记录"}
                        </button>
                      </div>
                      {selfCheckFailure && <Callout tone="danger">{selfCheckFailure}</Callout>}
                    </div>
                  </div>
                )}
              </Section>
            );
          })()}

          {result.fallbackRequired && result.fallbackQuestions && (
            <Section title="本地手查列表" meta="已自动过滤未到期的密封题">
              <div className="list">
                {result.fallbackQuestions.map((fq, i) => (
                  <div key={fq.question_id} className="list-row">
                    <span className="rubric-num">{i + 1}</span>
                    <div className="grow stack-sm">
                      <span className="text-sm">
                        <InlineMathText text={cleanText(fq.stem_preview)} />…
                      </span>
                      <span className="text-xs subtle mono">
                        {fq.question_id} · v{fq.pack_version}
                      </span>
                    </div>
                    <Link
                      href={`/practice?question_id=${encodeURIComponent(fq.question_id)}`}
                      className="btn btn-sm"
                    >
                      打开
                    </Link>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </section>
      )}

      <Toast message={toast.message} />
    </div>
  );
}
