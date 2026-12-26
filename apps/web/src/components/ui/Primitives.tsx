"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconAlert,
  IconCheckCircle,
  IconChevronRight,
  IconInfo,
} from "./Icons";

/* ---------------- Page header ---------------- */
export function PageHeader({
  title,
  description,
  meta,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1>{title}</h1>
        {description ? <p className="page-header-desc">{description}</p> : null}
        {meta ? <div className="page-header-meta">{meta}</div> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </header>
  );
}

/* ---------------- Section ---------------- */
export function Section({
  title,
  meta,
  action,
  children,
  className = "",
  id,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={`section ${className}`.trim()} id={id}>
      {title || meta || action ? (
        <div className="section-head">
          {title ? <h2 className="section-title">{title}</h2> : <span />}
          <div className="row">
            {meta ? <span className="section-meta">{meta}</span> : null}
            {action}
          </div>
        </div>
      ) : null}
      {children}
    </section>
  );
}

/* ---------------- Tag ---------------- */
export type Tone = "neutral" | "primary" | "success" | "warn" | "danger" | "outline";

export function Tag({
  tone = "neutral",
  children,
  dot = false,
  title,
}: {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
  title?: string;
}) {
  return (
    <span className="tag" data-tone={tone === "neutral" ? undefined : tone} title={title}>
      {dot ? <span className="dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/* ---------------- Callout ---------------- */
export type CalloutTone = "neutral" | "info" | "success" | "warn" | "danger";

export function Callout({
  tone = "neutral",
  title,
  children,
  action,
  role,
  icon,
}: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
  icon?: ReactNode;
}) {
  const Icon =
    tone === "success" ? IconCheckCircle : tone === "warn" || tone === "danger" ? IconAlert : IconInfo;
  return (
    <div
      className="callout"
      data-tone={tone === "neutral" ? undefined : tone}
      role={role ?? (tone === "danger" ? "alert" : undefined)}
    >
      <span className="callout-icon">{icon ?? <Icon size={16} />}</span>
      <div className="callout-body">
        {title ? <p className="callout-title">{title}</p> : null}
        {children ? <div className={title ? "muted" : undefined}>{children}</div> : null}
      </div>
      {action ? <div className="callout-action">{action}</div> : null}
    </div>
  );
}

/* ---------------- Underline tabs (role=tablist) ---------------- */
export function Tabs<T extends string>({
  items,
  active,
  onChange,
  ariaLabel,
}: {
  items: Array<{ id: T; label: string; count?: number }>;
  active: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          className="tab"
          aria-selected={active === item.id}
          tabIndex={active === item.id ? 0 : -1}
          onClick={() => onChange(item.id)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            const idx = items.findIndex((i) => i.id === active);
            const next =
              e.key === "ArrowRight"
                ? items[(idx + 1) % items.length]
                : items[(idx - 1 + items.length) % items.length];
            onChange(next.id);
            const parent = e.currentTarget.parentElement;
            requestAnimationFrame(() => {
              (parent?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus();
            });
          }}
        >
          <span>{item.label}</span>
          {item.count !== undefined ? <span className="tab-count">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Segmented ---------------- */
export function Segmented<T extends string | number>({
  items,
  value,
  onChange,
  ariaLabel,
  disabled,
}: {
  items: Array<{ value: T; label: ReactNode; title?: string }>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div className="seg" role="group" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={String(item.value)}
          type="button"
          className="seg-btn"
          aria-pressed={value === item.value}
          title={item.title}
          disabled={disabled}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Disclosure (算法与版本依据) ---------------- */
export function Disclosure({
  summary,
  children,
  className = "",
  defaultOpen = false,
}: {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  return (
    <details className={`disclosure ${className}`.trim()} open={defaultOpen || undefined}>
      <summary>
        <IconChevronRight size={13} className="chev" />
        {summary}
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

/* ---------------- Empty state with line art ---------------- */
export function EmptyArt({ variant = "tray" }: { variant?: "tray" | "calendar" | "notes" | "ledger" }) {
  return (
    <svg
      className="empty-art"
      width="64"
      height="48"
      viewBox="0 0 64 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {variant === "calendar" && (
        <>
          <rect x="14" y="9" width="36" height="32" rx="4" />
          <path d="M14 18h36M23 5v8M41 5v8" />
          <path d="M22 26h4M30 26h4M38 26h4M22 33h4M30 33h4" opacity="0.6" />
        </>
      )}
      {variant === "notes" && (
        <>
          <rect x="16" y="6" width="28" height="36" rx="3" />
          <path d="M22 15h16M22 21h16M22 27h10" opacity="0.7" />
          <path d="m40 34 8-8 4 4-8 8h-4z" />
        </>
      )}
      {variant === "ledger" && (
        <>
          <rect x="10" y="10" width="44" height="30" rx="3" />
          <path d="M10 19h44M24 19v21M38 19v21" opacity="0.7" />
          <path d="M15 14.5h8" />
        </>
      )}
      {variant === "tray" && (
        <>
          <path d="M10 28 17 12h30l7 16v10a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3z" />
          <path d="M10 28h12l3 5h14l3-5h12" />
        </>
      )}
    </svg>
  );
}

export function EmptyState({
  title,
  description,
  action,
  art = "tray",
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  art?: "tray" | "calendar" | "notes" | "ledger";
}) {
  return (
    <div className="empty">
      <EmptyArt variant={art} />
      <p className="empty-title">{title}</p>
      {description ? <p className="empty-desc">{description}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

/* ---------------- Metric band ---------------- */
export function MetricBand({ children }: { children: ReactNode }) {
  return <div className="metric-band">{children}</div>;
}

export function Metric({
  label,
  value,
  unit,
  hint,
  icon,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="metric">
      <span className="metric-label">
        {icon}
        {label}
      </span>
      <span className="metric-value">
        {value}
        {unit ? <span className="metric-unit">{unit}</span> : null}
      </span>
      {hint ? <span className="metric-hint">{hint}</span> : null}
    </div>
  );
}

/* ---------------- Mini bar ---------------- */
export function MiniBar({
  value,
  tone,
  label,
}: {
  value: number;
  tone?: "primary" | "warn" | "success";
  label?: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div
      className="minibar"
      data-tone={tone}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ---------------- Progress ring ---------------- */
export function Ring({
  value,
  size = 132,
  stroke = 9,
  color = "#ffffff",
  trackClass = "ring-track",
  children,
}: {
  value: number;
  size?: number;
  stroke?: number;
  color?: string;
  trackClass?: string;
  children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, value));
  return (
    <div className="hero-ring">
      <svg width="100%" height="100%" viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          className={trackClass}
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
        />
        <circle
          className="ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      {children ? <div className="hero-ring-center">{children}</div> : null}
    </div>
  );
}

/* ---------------- Toast (role=status, polite) ---------------- */
export function useToast(timeoutMs = 3600) {
  const [message, setMessage] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function show(msg: string) {
    setMessage(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), timeoutMs);
  }
  return { message, show };
}

export function Toast({ message }: { message: string }) {
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {message ? (
        <span className="toast" key={message}>
          <IconCheckCircle size={15} />
          <span>{message}</span>
        </span>
      ) : null}
    </div>
  );
}

/* ---------------- Skeleton loader ---------------- */
export function PageSkeleton({ label }: { label: string }) {
  return (
    <div className="page" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="skeleton" style={{ height: 28, width: 220 }} />
      <div className="skeleton" style={{ height: 14, width: 360, maxWidth: "80%" }} />
      <div className="skeleton" style={{ height: 180, borderRadius: 16 }} />
      <div className="skeleton" style={{ height: 72 }} />
    </div>
  );
}
