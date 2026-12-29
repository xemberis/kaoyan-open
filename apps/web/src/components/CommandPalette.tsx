"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ComponentType, type SVGProps } from "react";
import { IconBook, IconNotebook, IconPen, IconSearch } from "./ui/Icons";

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  Icon: ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;
  run: () => void;
}

interface SearchResults {
  concepts: Array<{
    concept_id: string;
    title: string;
    chapter: string;
    pack_id?: string;
    pack_title?: string;
  }>;
  notes: Array<{ note_id: string; concept_id: string | null; title: string; snippet: string }>;
  questions: Array<{
    question_id: string;
    stem: string;
    role: string;
    pack_id?: string;
    pack_title?: string;
  }>;
}

type PaletteCategory = "all" | "concepts" | "questions" | "notes";

function highlightMatch(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="search-hit">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

export function CommandPalette({
  commands,
  onClose,
  isMac,
}: {
  commands: PaletteCommand[];
  onClose: () => void;
  isMac: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PaletteCategory>("all");
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<SearchResults | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restoreFocus.current = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      restoreFocus.current?.focus?.();
    };
  }, []);

  // Offline FTS5 live search (sealed variants strictly isolated)
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setRemote(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (alive && d) {
            setRemote({
              concepts: d.concepts ?? [],
              notes: d.notes ?? [],
              questions: d.questions ?? [],
            });
          }
        })
        .catch(() => {});
    }, 100);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = !q
      ? commands
      : commands.filter((c) =>
          `${c.label} ${c.hint ?? ""} ${c.keywords ?? ""} ${c.group}`.toLowerCase().includes(q),
        );

    if (!q || !remote) return base;

    const distinctPacks = new Set(
      [...remote.concepts.map((c) => c.pack_id), ...remote.questions.map((q) => q.pack_id)].filter(Boolean),
    );
    const showPackPrefix = distinctPacks.size > 1;

    const conceptsList: PaletteCommand[] = remote.concepts.map((c) => ({
      id: `fts-concept-${c.concept_id}`,
      group: "考点速查（离线全文检索）",
      label: c.title,
      hint: showPackPrefix && c.pack_title ? `${c.pack_title} · ${c.chapter}` : c.chapter,
      Icon: IconBook,
      run: () => router.push(`/study?concept_id=${encodeURIComponent(c.concept_id)}`),
    }));
    const notesList: PaletteCommand[] = remote.notes.map((n) => ({
      id: `fts-note-${n.note_id}`,
      group: "个人笔记",
      label: n.title,
      hint: n.snippet.slice(0, 28),
      Icon: IconNotebook,
      run: () =>
        router.push(
          n.concept_id
            ? `/study?concept_id=${encodeURIComponent(n.concept_id)}`
            : "/study",
        ),
    }));
    const questionsList: PaletteCommand[] = remote.questions.map((item) => ({
      id: `fts-q-${item.question_id}`,
      group: "可见题目",
      label: item.stem.slice(0, 46) + (item.stem.length > 46 ? "…" : ""),
      hint:
        item.role === "sealed_variant"
          ? "已解锁复测题"
          : showPackPrefix && item.pack_title
            ? `${item.pack_title} · ${item.question_id}`
            : item.question_id,
      Icon: IconPen,
      run: () => router.push(`/practice?question_id=${encodeURIComponent(item.question_id)}`),
    }));

    if (category === "concepts") return conceptsList;
    if (category === "questions") return questionsList;
    if (category === "notes") return notesList;
    return [...base, ...conceptsList, ...notesList, ...questionsList];
  }, [commands, query, remote, router, category]);

  useEffect(() => {
    setActive(0);
  }, [query, remote]);

  useEffect(() => {
    const el = listRef.current?.querySelector('[data-active="true"]') as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function runAt(index: number) {
    const cmd = filtered[index];
    if (!cmd) return;
    onClose();
    cmd.run();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runAt(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  }

  let lastGroup = "";

  return (
    <div
      className="palette-backdrop palette-backdrop--instant"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="palette palette--instant"
        role="dialog"
        aria-modal="true"
        aria-label="快速跳转命令面板"
        onKeyDown={onKeyDown}
      >
        <div className="palette-input-row">
          <IconSearch size={17} />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="搜索页面、考点速查、个人笔记或可见题目…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={filtered[active] ? `cmd-${filtered[active].id}` : undefined}
            aria-label="搜索命令与离线全文"
          />
          <span className="kbd">Esc</span>
        </div>
        {query.trim().length > 0 && remote && (
          <div className="palette-filter-row" role="group" aria-label="检索分类筛选">
            {(
              [
                { id: "all", label: "全部", count: remote.concepts.length + remote.questions.length + remote.notes.length },
                { id: "concepts", label: "考点", count: remote.concepts.length },
                { id: "questions", label: "题目", count: remote.questions.length },
                { id: "notes", label: "笔记", count: remote.notes.length },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                className="tag-pill"
                aria-pressed={category === item.id}
                onClick={() => setCategory(item.id)}
              >
                {item.label} <span className="num">{item.count}</span>
              </button>
            ))}
          </div>
        )}
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {filtered.length === 0 && (
            <p className="palette-group" style={{ padding: "18px 12px" }}>
              没有匹配的页面、考点、笔记或可见题目（未到期密封变式自动隔离）
            </p>
          )}
          {filtered.map((cmd, idx) => {
            const header = cmd.group !== lastGroup ? cmd.group : null;
            lastGroup = cmd.group;
            return (
              <div key={cmd.id}>
                {header && <p className="palette-group">{header}</p>}
                <button
                  type="button"
                  id={`cmd-${cmd.id}`}
                  role="option"
                  aria-selected={idx === active}
                  className="palette-item"
                  data-active={idx === active ? "true" : undefined}
                  onMouseMove={() => setActive(idx)}
                  onClick={() => runAt(idx)}
                >
                  <cmd.Icon size={16} />
                  <span>{highlightMatch(cmd.label, query)}</span>
                  {cmd.hint && <span className="palette-item-hint">{highlightMatch(cmd.hint, query)}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-foot">
          <span>
            <span className="kbd">↑</span>
            <span className="kbd">↓</span>
            选择
          </span>
          <span>
            <span className="kbd">Enter</span>
            打开
          </span>
          <span style={{ marginLeft: "auto" }}>
            <span className="kbd">{isMac ? "⌘K" : "Ctrl K"}</span>
            离线全文检索
          </span>
        </div>
      </div>
    </div>
  );
}
