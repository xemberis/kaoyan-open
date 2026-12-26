"use client";

import katex from "katex";
import { useMemo } from "react";

function asciiToLatex(raw: string): { latex: string; note: string | null } {
  const m = raw.match(/^(.*?)（([^）]+)）\s*$/);
  const expr = (m ? m[1] : raw).trim();
  const note = m ? m[2].trim() : null;

  let latex = expr
    .replace(/\balpha\b/g, "\\alpha")
    .replace(/\bKR-20\b/g, "\\text{KR-20}")
    .replace(/\bKR-21\b/g, "\\text{KR-21}")
    .replace(/\bSE\b/g, "\\text{SE}")
    .replace(/sqrt\(([^)]+)\)/g, "\\sqrt{$1}")
    .replace(/sum\(([^)]+)\)\^2/g, "\\sum ($1)^2")
    .replace(/\(sum\s+([^)]+)\)/g, "\\sum $1")
    .replace(/\bsum\s+/g, "\\sum ")
    .replace(/R_bar/g, "\\bar{R}")
    .replace(/r_xx/g, "r_{xx}")
    .replace(/r_tt/g, "r_{tt}")
    .replace(/r_ab/g, "r_{ab}")
    .replace(/r_hh/g, "r_{hh}")
    .replace(/r_kk/g, "r_{kk}")
    .replace(/S_X\^2/g, "S_X^2")
    .replace(/S_T\^2/g, "S_T^2")
    .replace(/S_E\^2/g, "S_E^2")
    .replace(/S_a\^2/g, "S_a^2")
    .replace(/S_b\^2/g, "S_b^2")
    .replace(/S_i\^2/g, "S_i^2")
    .replace(/<=/g, "\\le ")
    .replace(/\*/g, "\\cdot ");

  // Convert simple fraction A / B when clean
  if (latex.includes(" / ") && !latex.includes("\\frac")) {
    const parts = latex.split(" = ");
    latex = parts
      .map((seg) => {
        if (!seg.includes(" / ")) return seg;
        const [num, den] = seg.split(" / ");
        if (!den || seg.split(" / ").length > 2) return seg;
        return `\\frac{${num.replace(/^\[|\]$/g, "").trim()}}{${den.replace(/^\[|\]$/g, "").trim()}}`;
      })
      .join(" = ");
  }

  return { latex, note };
}

export function MathFormula({
  formula,
  displayMode = false,
}: {
  formula: string;
  displayMode?: boolean;
}) {
  const rendered = useMemo(() => {
    const { latex, note } = asciiToLatex(formula);
    try {
      const html = katex.renderToString(latex, {
        displayMode,
        throwOnError: false,
        strict: "ignore",
      });
      return { html, note };
    } catch {
      return { html: null, note };
    }
  }, [formula, displayMode]);

  if (!rendered.html) {
    return <div className="formula">{formula}</div>;
  }

  return (
    <div className="formula math-formula">
      <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
      {rendered.note && <span className="math-note">（{rendered.note}）</span>}
    </div>
  );
}

const INLINE_MATH_PATTERN =
  /(E\(E\)\s*=\s*0|r\(T,\s*E\)\s*=\s*0|r\(E_?1,\s*E_?2\)\s*=\s*0|X\s*=\s*T\s*\+\s*E|r_xy\s*<=\s*sqrt\(r_xx\)|sqrt\(r_xx\)|S_[XTEabi]\^2|S_[XTE]|r_(?:xx|tt|ab|hh|kk|xy)|r\^2)/g;

export function InlineMathText({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: Array<{ type: "text" | "math"; value: string; html?: string }> = [];
    let lastIdx = 0;
    for (const match of text.matchAll(INLINE_MATH_PATTERN)) {
      const idx = match.index ?? 0;
      if (idx > lastIdx) {
        out.push({ type: "text", value: text.slice(lastIdx, idx) });
      }
      const rawToken = match[0];
      const latex = rawToken
        .replace(/r_xx/g, "r_{xx}")
        .replace(/r_tt/g, "r_{tt}")
        .replace(/r_ab/g, "r_{ab}")
        .replace(/r_hh/g, "r_{hh}")
        .replace(/r_kk/g, "r_{kk}")
        .replace(/r_xy/g, "r_{xy}")
        .replace(/E1/g, "E_1")
        .replace(/E2/g, "E_2")
        .replace(/sqrt\(([^)]+)\)/g, "\\sqrt{$1}")
        .replace(/<=/g, "\\le ");
      try {
        const html = katex.renderToString(latex, {
          displayMode: false,
          throwOnError: false,
          strict: "ignore",
        });
        out.push({ type: "math", value: rawToken, html });
      } catch {
        out.push({ type: "text", value: rawToken });
      }
      lastIdx = idx + rawToken.length;
    }
    if (lastIdx < text.length) {
      out.push({ type: "text", value: text.slice(lastIdx) });
    }
    return out;
  }, [text]);

  return (
    <>
      {parts.map((p, i) =>
        p.type === "math" && p.html ? (
          <span
            key={i}
            className="inline-math"
            dangerouslySetInnerHTML={{ __html: p.html }}
          />
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </>
  );
}
