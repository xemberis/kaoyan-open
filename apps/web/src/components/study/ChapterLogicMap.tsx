"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Tag } from "@/components/ui/Primitives";
import { IconArrowRight, IconBook, IconTarget } from "@/components/ui/Icons";

type LogicRelation = "前提" | "推导" | "对照" | "贯穿";

interface LogicPointNode {
  id: string;
  conceptId: string;
  title: string;
  formula?: string;
  summary: string;
  pitfall: string;
}

interface LogicBranchNode {
  id: string;
  relation: LogicRelation;
  title: string;
  thesis: string;
  points: LogicPointNode[];
}

const RELIABILITY_LOGIC = {
  coreQuestion: "如何科学衡量一次心理测验结果的稳定与一致？",
  tensions: [
    {
      title: "信度高 ≠ 效度高",
      detail: "系统误差稳定混入真分数，不降低信度，但会系统性偏离构想效度。",
    },
    {
      title: "内部一致性高 ≠ 跨时间稳定",
      detail: "Cronbach α 只用单次施测检验题目同质性，无法替代重测信度。",
    },
    {
      title: "测量标准误 ≠ 抽样标准误",
      detail: "前者刻画同一被试实得分数围绕真分数的波动，后者刻画统计量的抽样分布波动。",
    },
  ],
  branches: [
    {
      id: "br-premise",
      relation: "前提" as LogicRelation,
      title: "真分数模型与误差分离",
      thesis: "先用 X = T + E 把实得分数拆成真分数与随机误差，才谈得上量化稳定性。",
      points: [
        {
          id: "pt-ctt",
          conceptId: "rel.ctt_model",
          title: "真分数模型与随机/系统误差",
          formula: "X = T + E",
          summary: "三条基本假设推出方差分解 S²_X = S²_T + S²_E；随机误差同时损信效度，系统误差不降信度但损效度。",
          pitfall: "易把恒定系统偏差当成随机误差，误判为降低信度。",
        },
        {
          id: "pt-def",
          conceptId: "rel.definition_variance",
          title: "信度的统计学定义与边界",
          formula: "r_xx = S²_T / S²_X",
          summary: "信度系数是真分数方差占实得分数总方差的比例，属于群体样本特征而非测验固有常数。",
          pitfall: "易误将 r_xx 再平方解释变异比例，或以为换同质样本后信度不变。",
        },
      ],
    },
    {
      id: "br-time",
      relation: "对照" as LogicRelation,
      title: "跨时间与跨形式估计",
      thesis: "用两次施测抓时间波动或题目抽样误差，注意误差来源是否混叠。",
      points: [
        {
          id: "pt-retest",
          conceptId: "rel.retest",
          title: "重测信度与时间间隔边界",
          summary: "同一批被试按个体配对计算两次相关；间隔过短易受记忆/练习效应高估，过长易受真实变化低估。",
          pitfall: "易把高重测相关误解为每个人前后分数绝对不变。",
        },
        {
          id: "pt-parallel",
          conceptId: "rel.parallel_forms",
          title: "复本信度：同时 vs 间隔",
          summary: "两套严格平行复本同时施测抓内容抽样误差；间隔施测（延迟复本）同时纳入时间与内容两类误差。",
          pitfall: "易混淆同时复本与延迟复本所控制的误差源差异。",
        },
      ],
    },
    {
      id: "br-internal",
      relation: "推导" as LogicRelation,
      title: "单次施测与评分一致",
      thesis: "无法重测或涉及主观评卷时，从题目内部或评分者间检验一致性。",
      points: [
        {
          id: "pt-split",
          conceptId: "rel.split_half",
          title: "分半信度与 S-B 校正",
          formula: "2r_hh / (1+r_hh)",
          summary: "按奇偶等值分半后须校正回全长；速度测验严禁使用分半信度。",
          pitfall: "易忘记校正半长相关，或在前松后紧测验中误用前后分半。",
        },
        {
          id: "pt-alpha",
          conceptId: "rel.internal_consistency",
          title: "同质性信度（α / KR-20）",
          summary: "α 反映所有可能分半的平均一致性，KR-20 适用于 0/1 二分计分测验。",
          pitfall: "易把高 α 等同于单维性或跨时间稳定。",
        },
        {
          id: "pt-rater",
          conceptId: "rel.inter_rater",
          title: "评分者信度与肯德尔和谐系数 W",
          summary: "两名评分者可用等级/积差相关，多名评分者对多位被试评等使用肯德尔 W。",
          pitfall: "易在多评场景误用两两平均相关而忽略肯德尔 W。",
        },
      ],
    },
    {
      id: "br-app",
      relation: "贯穿" as LogicRelation,
      title: "个体误差界与提升路径",
      thesis: "把群体信度落回个体分数解释，并反推怎样科学提高测验信度。",
      points: [
        {
          id: "pt-sem",
          conceptId: "rel.sem_and_factors",
          title: "测量标准误 SEM 与影响因素",
          formula: "SE = S_X √(1 - r_xx)",
          summary: "用 SEM 构建个体真分数置信区间；样本异质性、测验长度、难度分布与施测规范共同决定信度。",
          pitfall: "易把测量标准误与抽样标准误混淆，或忽视全距限制压低信度。",
        },
      ],
    },
  ] as LogicBranchNode[],
};

const RELATION_TONE: Record<LogicRelation, "warn" | "primary" | "success" | undefined> = {
  前提: "warn",
  推导: "primary",
  对照: undefined,
  贯穿: "success",
};

const MAP_W = 860;
const ROOT_X = 8;
const ROOT_W = 204;
const ROOT_TOP = 24;
const ROOT_H = 132;
const BRANCH_X = 258;
const BRANCH_W = 196;
const POINT_X = 500;
const POINT_W = 348;
const BRANCH_H = 84;
const POINT_H = 82;
const POINT_GAP = 12;
const BLOCK_GAP = 26;
const SCALES = [0.75, 0.85, 1, 1.15];

function edgePath(x1: number, y1: number, x2: number, y2: number) {
  const dx = Math.max(32, (x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function ChapterLogicMap({
  conceptQuestionMap,
  focusConceptId,
  onSelectConcept,
}: {
  conceptQuestionMap: Record<string, string | null>;
  focusConceptId?: string | null;
  onSelectConcept: (conceptId: string) => void;
}) {
  const [scale, setScale] = useState(0.85);
  const initialSelected = useMemo(() => {
    if (focusConceptId) {
      for (const b of RELIABILITY_LOGIC.branches) {
        const hit = b.points.find((p) => p.conceptId === focusConceptId);
        if (hit) return { kind: "point" as const, id: hit.id };
      }
    }
    return { kind: "branch" as const, id: RELIABILITY_LOGIC.branches[0].id };
  }, [focusConceptId]);

  const [selected, setSelected] = useState<{ kind: "branch" | "point"; id: string }>(initialSelected);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setScale((c) => SCALES[Math.min(SCALES.length - 1, Math.max(0, SCALES.indexOf(c)) + 1)]);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setScale((c) => SCALES[Math.max(0, (SCALES.indexOf(c) < 0 ? 1 : SCALES.indexOf(c)) - 1)]);
      } else if (e.key === "0") {
        e.preventDefault();
        setScale(0.85);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const layout = useMemo(() => {
    let cursor = 20;
    const branches = RELIABILITY_LOGIC.branches.map((branch) => {
      const ptsH = branch.points.length * POINT_H + Math.max(0, branch.points.length - 1) * POINT_GAP;
      const blockH = Math.max(BRANCH_H, ptsH);
      const y = cursor;
      const centerY = y + BRANCH_H / 2;
      const points = branch.points.map((point, idx) => {
        const py = y + idx * (POINT_H + POINT_GAP);
        return { point, y: py, centerY: py + POINT_H / 2 };
      });
      cursor += blockH + BLOCK_GAP;
      return { branch, y, centerY, points };
    });
    return { height: Math.max(cursor + 12, ROOT_TOP + ROOT_H + 220), rootY: ROOT_TOP + ROOT_H / 2, branches };
  }, []);

  const selectedBranch =
    selected.kind === "branch"
      ? RELIABILITY_LOGIC.branches.find((b) => b.id === selected.id) ?? null
      : null;

  const selectedPointWrap = useMemo(() => {
    if (selected.kind !== "point") return null;
    for (const b of RELIABILITY_LOGIC.branches) {
      const p = b.points.find((item) => item.id === selected.id);
      if (p) return { branch: b, point: p };
    }
    return null;
  }, [selected]);

  const activeBranchId = selectedBranch?.id ?? selectedPointWrap?.branch.id ?? null;
  const activePointId = selectedPointWrap?.point.id ?? null;

  return (
    <div className="logic-map-layout" data-testid="chapter-logic-map">
      {/* 桌面交互式 SVG 逻辑图 */}
      <section className="logic-map-desktop surface" aria-label="信度学科逻辑骨架图">
        <header className="row-between" style={{ padding: "12px 16px", borderBottom: "1px solid var(--line-subtle)" }}>
          <div className="stack-xs" style={{ gap: 2 }}>
            <strong className="text-sm">心理测量学 · 信度逻辑骨架</strong>
            <span className="text-xs subtle">点任意节点查看它在整条推导链上的位置；按 + / - / 0 可缩放</span>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="缩小逻辑图"
              onClick={() =>
                setScale((c) => SCALES[Math.max(0, (SCALES.indexOf(c) < 0 ? 1 : SCALES.indexOf(c)) - 1)])
              }
            >
              −
            </button>
            <span className="text-xs num subtle" style={{ minWidth: 42, textAlign: "center" }}>
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="放大逻辑图"
              onClick={() =>
                setScale((c) => SCALES[Math.min(SCALES.length - 1, Math.max(0, SCALES.indexOf(c)) + 1)])
              }
            >
              +
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setScale(0.85)}
            >
              重置
            </button>
          </div>
        </header>

        <div className="map-canvas">
          <div style={{ width: MAP_W * scale, height: layout.height * scale }}>
            <div
              className="map-stage"
              style={{
                width: MAP_W,
                height: layout.height,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            >
              <svg aria-hidden="true" className="map-svg" width={MAP_W} height={layout.height}>
                {layout.branches.map(({ branch, centerY }) => {
                  const active = activeBranchId === branch.id;
                  return (
                    <path
                      key={branch.id}
                      d={edgePath(ROOT_X + ROOT_W, layout.rootY, BRANCH_X, centerY)}
                      fill="none"
                      stroke={active ? "var(--primary)" : "var(--line-strong)"}
                      strokeWidth={active ? 2.2 : 1.5}
                      strokeLinecap="round"
                    />
                  );
                })}
                {layout.branches.flatMap(({ branch, centerY, points }) =>
                  points.map(({ point, centerY: py }) => {
                    const active = activePointId === point.id;
                    return (
                      <path
                        key={`${branch.id}-${point.id}`}
                        d={edgePath(BRANCH_X + BRANCH_W, centerY, POINT_X, py)}
                        fill="none"
                        stroke={active ? "var(--primary)" : "var(--line)"}
                        strokeWidth={active ? 2 : 1.5}
                        strokeLinecap="round"
                      />
                    );
                  }),
                )}
              </svg>

              {/* 核心问题根节点 */}
              <div
                className="map-root-node"
                style={{ left: ROOT_X, top: ROOT_TOP, width: ROOT_W, height: ROOT_H }}
              >
                <span className="row text-xs strong" style={{ color: "var(--primary-ink)", gap: 5 }}>
                  <IconTarget size={13} />
                  核心问题
                </span>
                <p className="text-sm strong" style={{ marginTop: 6, lineHeight: 1.55 }}>
                  {RELIABILITY_LOGIC.coreQuestion}
                </p>
              </div>

              {/* 读图顺序说明 */}
              <div
                className="map-guide-card"
                style={{ left: ROOT_X, top: ROOT_TOP + ROOT_H + 16, width: ROOT_W }}
              >
                <span className="text-xs strong subtle">读图顺序</span>
                <ol className="stack-xs" style={{ marginTop: 8, listStyle: "none" }}>
                  <li className="text-xs"><strong>① 核心问题</strong> · 本章要解决什么</li>
                  <li className="text-xs"><strong>② 母概念</strong> · 前提 / 对照 / 推导 / 贯穿</li>
                  <li className="text-xs"><strong>③ 推导要点</strong> · 点任一考点直达速查或闭卷练</li>
                </ol>
              </div>

              {/* 母概念与推导要点节点 */}
              {layout.branches.map(({ branch, y, points }) => {
                const branchActive = activeBranchId === branch.id;
                return (
                  <div key={branch.id}>
                    <button
                      type="button"
                      className="map-branch-node"
                      data-relation={branch.relation}
                      data-active={branchActive ? "true" : undefined}
                      aria-pressed={branchActive}
                      style={{ left: BRANCH_X, top: y, width: BRANCH_W, height: BRANCH_H }}
                      onClick={() => setSelected({ kind: "branch", id: branch.id })}
                    >
                      <Tag tone={RELATION_TONE[branch.relation]}>{branch.relation}</Tag>
                      <strong className="text-sm" style={{ marginTop: 4 }}>{branch.title}</strong>
                    </button>

                    {points.map(({ point, y: py }) => {
                      const ptActive = activePointId === point.id;
                      return (
                        <button
                          key={point.id}
                          type="button"
                          className="map-point-node"
                          data-active={ptActive ? "true" : undefined}
                          aria-pressed={ptActive}
                          style={{ left: POINT_X, top: py, width: POINT_W, height: POINT_H }}
                          onClick={() => setSelected({ kind: "point", id: point.id })}
                        >
                          <div className="row-between" style={{ width: "100%", gap: 6, flexWrap: "nowrap" }}>
                            <strong className="text-sm" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{point.title}</strong>
                            {point.formula && <span className="text-xs mono subtle" style={{ whiteSpace: "nowrap", flexShrink: 0 }}>{point.formula}</span>}
                          </div>
                          <span className="text-xs subtle map-point-desc">{point.summary}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 移动端折叠大纲降级视图 */}
      <section className="logic-map-mobile stack" aria-label="信度章节逻辑大纲">
        <div className="surface surface-pad stack-xs">
          <span className="text-xs strong" style={{ color: "var(--primary-ink)" }}>核心问题</span>
          <strong className="text-sm">{RELIABILITY_LOGIC.coreQuestion}</strong>
        </div>
        {RELIABILITY_LOGIC.branches.map((b) => (
          <details key={b.id} className="surface surface-pad" open>
            <summary className="row-between" style={{ cursor: "pointer" }}>
              <div className="row" style={{ gap: 8 }}>
                <Tag tone={RELATION_TONE[b.relation]}>{b.relation}</Tag>
                <strong className="text-sm">{b.title}</strong>
              </div>
            </summary>
            <p className="text-xs subtle" style={{ marginTop: 8 }}>{b.thesis}</p>
            <div className="directory-list" style={{ marginTop: 10 }}>
              {b.points.map((pt) => (
                <div key={pt.id} className="directory-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                  <div className="row-between">
                    <strong className="text-sm">{pt.title}</strong>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onSelectConcept(pt.conceptId)}
                    >
                      看速查
                    </button>
                  </div>
                  <p className="text-xs subtle">{pt.summary}</p>
                </div>
              ))}
            </div>
          </details>
        ))}
      </section>

      {/* 右侧详情与易混张力栏 */}
      <aside className="stack" aria-label="节点详情与易混张力">
        <div className="surface surface-pad stack-sm">
          {selectedPointWrap ? (
            <>
              <div className="row" style={{ gap: 6 }}>
                <Tag tone={RELATION_TONE[selectedPointWrap.branch.relation]}>
                  {selectedPointWrap.branch.relation} · {selectedPointWrap.branch.title}
                </Tag>
              </div>
              <strong style={{ fontSize: 15 }}>{selectedPointWrap.point.title}</strong>
              <p className="text-sm muted">{selectedPointWrap.point.summary}</p>
              <div className="feedback-missed">
                <span className="text-xs strong" style={{ color: "var(--warn)" }}>最容易想反</span>
                <p className="text-xs muted" style={{ marginTop: 2 }}>{selectedPointWrap.point.pitfall}</p>
              </div>
              <div className="row" style={{ gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onSelectConcept(selectedPointWrap.point.conceptId)}
                >
                  <IconBook size={13} />
                  打开本节速查
                </button>
                {conceptQuestionMap[selectedPointWrap.point.conceptId] && (
                  <Link
                    href={`/practice?question_id=${encodeURIComponent(conceptQuestionMap[selectedPointWrap.point.conceptId]!)}`}
                    className="btn btn-sm"
                  >
                    去练一题
                    <IconArrowRight size={13} />
                  </Link>
                )}
              </div>
            </>
          ) : selectedBranch ? (
            <>
              <Tag tone={RELATION_TONE[selectedBranch.relation]}>{selectedBranch.relation}</Tag>
              <strong style={{ fontSize: 15 }}>{selectedBranch.title}</strong>
              <p className="text-sm muted">{selectedBranch.thesis}</p>
              <div className="stack-xs" style={{ marginTop: 4 }}>
                <span className="text-xs subtle">包含 {selectedBranch.points.length} 个核心考点：</span>
                {selectedBranch.points.map((pt) => (
                  <button
                    key={pt.id}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ justifyContent: "flex-start" }}
                    onClick={() => setSelected({ kind: "point", id: pt.id })}
                  >
                    <IconArrowRight size={12} />
                    {pt.title}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>

        <div className="surface surface-pad stack-sm">
          <strong className="text-sm">本章最易想反的三组张力</strong>
          <div className="stack-sm">
            {RELIABILITY_LOGIC.tensions.map((t) => (
              <div key={t.title} className="stack-xs" style={{ paddingTop: 6, borderTop: "1px solid var(--line-subtle)" }}>
                <strong className="text-xs" style={{ color: "var(--primary-ink)" }}>{t.title}</strong>
                <span className="text-xs subtle">{t.detail}</span>
              </div>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
