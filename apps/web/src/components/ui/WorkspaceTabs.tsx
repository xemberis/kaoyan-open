"use client";

import Link from "next/link";
import type { ReactNode } from "react";

export interface WorkspaceTabItem {
  id: string;
  label: string;
  href?: string;
  badge?: string | number;
  icon?: ReactNode;
}

/**
 * 统一实体胶囊式页内分区切换器：
 * - 外层凹陷底槽 + 选中项白色实体圆角卡片（对齐原版视觉与人体工学）
 * - 支持路由切换（href）与受控状态切换（onChange）两种模式
 */
export function WorkspaceTabs({
  tabs,
  activeId,
  onChange,
  ariaLabel = "页面分区",
  asTablist = false,
}: {
  tabs: WorkspaceTabItem[];
  activeId: string;
  onChange?: (id: string) => void;
  ariaLabel?: string;
  asTablist?: boolean;
}) {
  if (tabs.length <= 1) return null;

  return (
    <nav
      aria-label={ariaLabel}
      role={asTablist ? "tablist" : undefined}
      className="workspace-tabs"
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeId;
        const inner = (
          <>
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== null && (
              <span className="workspace-tab-badge num">{tab.badge}</span>
            )}
          </>
        );

        if (tab.href) {
          return (
            <Link
              key={tab.id}
              href={tab.href}
              className="workspace-tab"
              aria-current={isActive ? "page" : undefined}
            >
              {inner}
            </Link>
          );
        }

        return (
          <button
            key={tab.id}
            type="button"
            role={asTablist ? "tab" : undefined}
            className="workspace-tab"
            aria-selected={asTablist ? isActive : undefined}
            aria-pressed={asTablist ? undefined : isActive}
            aria-current={isActive ? "page" : undefined}
            onClick={() => onChange?.(tab.id)}
          >
            {inner}
          </button>
        );
      })}
    </nav>
  );
}
