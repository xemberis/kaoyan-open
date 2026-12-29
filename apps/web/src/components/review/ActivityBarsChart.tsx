"use client";

export interface RhythmDayPoint {
  day: string;
  attempts: number;
  minutes: number;
}

export function ActivityBarsChart({ days }: { days: RhythmDayPoint[] }) {
  const list = days.slice(-14);
  if (list.length === 0) return null;
  const hasAnyActivity = list.some((d) => d.attempts > 0 || d.minutes > 0);
  const maxVal = Math.max(3, ...list.map((d) => Math.max(d.attempts, Math.ceil(d.minutes / 8))));
  const width = 420;
  const height = 54;
  const padX = 6;
  const padBottom = 14;
  const plotH = height - padBottom - 4;
  const slotW = (width - padX * 2) / list.length;
  const barW = Math.max(10, Math.min(20, slotW - 6));

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="activity-bars-svg"
      role="img"
      aria-label="近 14 天练习频次柱状图"
    >
      <line
        x1={padX}
        y1={height - padBottom}
        x2={width - padX}
        y2={height - padBottom}
        stroke="var(--line)"
        strokeWidth={1}
        strokeDasharray={hasAnyActivity ? undefined : "3 3"}
      />
      {!hasAnyActivity && (
        <text
          x={width / 2}
          y={Math.round((height - padBottom) / 2) + 2}
          textAnchor="middle"
          fontSize={10}
          fill="var(--ink-3)"
        >
          完成首次闭卷练习后自动绘制频次
        </text>
      )}
      {list.map((d, idx) => {
        const score = Math.max(d.attempts, Math.ceil(d.minutes / 8));
        const h = score > 0 ? Math.max(5, Math.round((score / maxVal) * plotH)) : hasAnyActivity ? 2 : 0;
        const x = padX + idx * slotW + (slotW - barW) / 2;
        const y = height - padBottom - h;
        const showTick = idx === 0 || idx === list.length - 1 || idx === Math.floor(list.length / 2);
        return (
          <g key={d.day}>
            {h > 0 && (
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={3}
                fill={score > 0 ? "var(--chart-1)" : "var(--line)"}
                fillOpacity={score > 0 ? 0.85 : 0.6}
              >
                <title>{`${d.day}：${d.attempts} 次作答 · ${d.minutes} 分钟`}</title>
              </rect>
            )}
            {showTick && (
              <text
                x={x + barW / 2}
                y={height - 2}
                textAnchor="middle"
                fontSize={9}
                fill="var(--ink-3)"
              >
                {d.day.slice(5)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
