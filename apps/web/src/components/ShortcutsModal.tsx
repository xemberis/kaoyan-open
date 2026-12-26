"use client";

import { useEffect } from "react";
import { IconClose } from "./ui/Icons";

const SHORTCUT_GROUPS = [
  {
    title: "全局导航与检索",
    items: [
      { keys: ["Ctrl / ⌘", "K"], desc: "打开离线全文检索与快速跳转（考点 / 笔记 / 可见题）" },
      { keys: ["?"], desc: "打开或关闭快捷键说明" },
      { keys: ["Esc"], desc: "关闭浮层或退出专注模式" },
    ],
  },
  {
    title: "学习页（微检与笔记）",
    items: [
      { keys: ["A / B / C / D"], desc: "键盘快速作答 1 分钟微检选择题" },
      { keys: ["Ctrl / ⌘", "Enter"], desc: "快速保存当前个人笔记" },
    ],
  },
  {
    title: "练习页（闭卷与 Gradescope 键盘流核对）",
    items: [
      { keys: ["Ctrl / ⌘", "Enter"], desc: "提交闭卷作答进入核对" },
      { keys: ["J / K", "或 ↑ / ↓"], desc: "在采分点之间上下切换" },
      { keys: ["1 / 2 / 3"], desc: "依次判定 命中 / 遗漏 / 待核 并自动跳至下一点" },
      { keys: ["E"], desc: "聚焦当前采分点的原答摘录输入框" },
      { keys: ["N"], desc: "聚焦当前采分点的个人复用提醒输入框" },
    ],
  },
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="键盘快捷键指南"
        style={{ padding: 18, maxWidth: 560 }}
      >
        <div className="row-between" style={{ marginBottom: 12 }}>
          <h2 className="section-title">键盘快捷键指南</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭快捷键指南"
            onClick={onClose}
          >
            <IconClose size={17} />
          </button>
        </div>
        <div className="stack">
          {SHORTCUT_GROUPS.map((g) => (
            <div key={g.title} className="stack-sm">
              <p className="text-xs subtle">{g.title}</p>
              <div className="list">
                {g.items.map((it) => (
                  <div key={it.desc} className="list-row" style={{ paddingBlock: 8 }}>
                    <span className="text-sm grow">{it.desc}</span>
                    <span className="row" style={{ gap: 4 }}>
                      {it.keys.map((k) => (
                        <span key={k} className="kbd">
                          {k}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
