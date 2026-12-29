"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { CommandPalette, type PaletteCommand } from "./CommandPalette";
import { HelpQaModal } from "./HelpQaModal";
import { OnboardingWizard } from "./OnboardingWizard";
import { ShortcutsModal } from "./ShortcutsModal";
import { isTypingTarget } from "@/lib/display";
import {
  IconArrowRight,
  IconBook,
  IconCap,
  IconClock,
  IconClose,
  IconCompass,
  IconHelp,
  IconHome,
  IconMenu,
  IconMoon,
  IconPanelLeft,
  IconPen,
  IconPrinter,
  IconQr,
  IconReview,
  IconSearch,
  IconSettings,
  IconSun,
} from "./ui/Icons";

interface NavChild {
  href: string;
  label: string;
}

interface PrimaryNavItem {
  href: string;
  label: string;
  Icon: typeof IconHome;
  children?: NavChild[];
}

const PRIMARY_NAV: PrimaryNavItem[] = [
  { href: "/", label: "今天", Icon: IconHome },
  {
    href: "/study",
    label: "学习",
    Icon: IconBook,
    children: [
      { href: "/study", label: "考点速查" },
      { href: "/study?view=map", label: "逻辑地图" },
      { href: "/study/notes", label: "主题/笔记生题" },
    ],
  },
  {
    href: "/practice",
    label: "练习",
    Icon: IconPen,
    children: [
      { href: "/practice", label: "练习中心" },
      { href: "/practice/print", label: "导出试卷" },
      { href: "/qr", label: "扫码核对" },
    ],
  },
  {
    href: "/review",
    label: "复盘",
    Icon: IconReview,
    children: [
      { href: "/review", label: "复测与掌握" },
      { href: "/review?tab=ai", label: "AI 精细分析" },
    ],
  },
];

const TOOL_NAV = [
  { href: "/vocab", label: "英语词卡", Icon: IconBook },
  { href: "/tools", label: "设置与工具", Icon: IconSettings },
];

interface RailSummary {
  scopeName: string;
  totalConcepts: number;
  practicedConcepts: number;
  recoveredPoints: number;
  pendingCount: number;
  openRetestCount: number;
  todayTaskCount: number;
  examDaysRemaining: number | null;
  lastQuestionId: string | null;
  onboardingDismissed: boolean;
  hasAttempt: boolean;
}

interface HealthSummary {
  onlyDemoPack: boolean;
  noActivePack: boolean;
  clockOffsetHours: number;
  enabledPackCount: number;
  railSummary?: RailSummary;
}

export const HEALTH_REFRESH_EVENT = "kaoyan:refresh-health";

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  if (href === "/study") return pathname === "/study" || pathname.startsWith("/study/");
  if (href === "/practice")
    return pathname === "/practice" || pathname.startsWith("/practice/") || pathname === "/qr";
  return pathname.startsWith(href);
}

function isChildActive(pathname: string, search: string, href: string) {
  const [cleanHref, queryPart] = href.split("?");
  if (pathname !== cleanHref) return false;
  if (queryPart) {
    const targetParams = new URLSearchParams(queryPart);
    const currentParams = new URLSearchParams(search);
    for (const [k, v] of targetParams.entries()) {
      if (currentParams.get(k) !== v) return false;
    }
    return true;
  }
  // Base path without query: active only when no sibling query tab/view is active
  const currentParams = new URLSearchParams(search);
  if (cleanHref === "/study" && currentParams.get("view") === "map") return false;
  if (cleanHref === "/review" && currentParams.get("tab") === "ai") return false;
  return true;
}

function SearchParamSync({ onChange }: { onChange: (search: string) => void }) {
  const searchParams = useSearchParams();
  const str = searchParams.toString();
  useEffect(() => {
    onChange(str);
  }, [str, onChange]);
  return null;
}

export function NavShell() {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [qaOpen, setQaOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [health, setHealth] = useState<HealthSummary | null>(null);

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
    setCollapsed(document.documentElement.getAttribute("data-rail") === "collapsed");
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  }, []);

  const loadHealth = useCallback(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setHealth({
          onlyDemoPack: Boolean(d.onlyDemoPack),
          noActivePack: Boolean(d.noActivePack),
          clockOffsetHours: Number(d.clockOffsetHours || 0),
          enabledPackCount: Number(d.enabledPackCount || 0),
          railSummary: d.railSummary,
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadHealth();
  }, [pathname, loadHealth]);

  useEffect(() => {
    const onRefresh = () => loadHealth();
    window.addEventListener(HEALTH_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(HEALTH_REFRESH_EVENT, onRefresh);
  }, [loadHealth]);

  // 全局快捷键：Ctrl/⌘ + K 打开命令面板；? 打开快捷键说明；Esc 关闭抽屉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        setShortcutsOpen(false);
        setDrawerOpen(false);
        return;
      }
      if (e.key === "?" && !isTypingTarget(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        setPaletteOpen(false);
        return;
      }
      if (e.key === "Escape" && drawerOpen) setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  const toggleTheme = useCallback(() => {
    const next = !document.documentElement.classList.contains("dark");
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("kaoyan-open-theme", next ? "dark" : "light");
    } catch {
      // ignore storage failure
    }
  }, []);

  const toggleRail = useCallback(() => {
    const next = document.documentElement.getAttribute("data-rail") !== "collapsed";
    setCollapsed(next);
    if (next) document.documentElement.setAttribute("data-rail", "collapsed");
    else document.documentElement.removeAttribute("data-rail");
    try {
      localStorage.setItem("kaoyan-open-rail", next ? "collapsed" : "expanded");
    } catch {
      // ignore storage failure
    }
  }, []);

  const isPrint = pathname.startsWith("/practice/print");

  const allItems: PrimaryNavItem[] = [...PRIMARY_NAV, ...TOOL_NAV];
  const activeGroup = allItems.find((item) => isActive(pathname, item.href)) ?? PRIMARY_NAV[0];
  const activeChild = activeGroup.children?.find((ch) => isChildActive(pathname, search, ch.href));
  const currentLabel = activeChild?.label ?? activeGroup.label;

  const packTone = health?.noActivePack ? "warn" : health?.onlyDemoPack ? "muted" : undefined;
  const packLabel = health?.noActivePack
    ? "未挂载内容包"
    : health?.onlyDemoPack
      ? "示例内容包"
      : `已挂载 ${health?.enabledPackCount ?? 1} 个内容包`;

  const commands: PaletteCommand[] = [
    ...PRIMARY_NAV.map((n) => ({
      id: `go-${n.href}`,
      group: "跳转",
      label: n.label,
      hint: n.href === "/" ? "首页" : n.href,
      Icon: n.Icon,
      keywords: n.href,
      run: () => router.push(n.href),
    })),
    {
      id: "go-topic-gen",
      group: "快速开始",
      label: "免笔记按主题/考点直接出题",
      hint: "/study/notes?mode=topic",
      Icon: IconBook,
      keywords: "topic generate 免笔记 主题 考点 出题 生题 312",
      run: () => router.push("/study/notes?mode=topic"),
    },
    {
      id: "go-note-studio",
      group: "快速开始",
      label: "上传笔记生成标准化笔记与习题",
      hint: "/study/notes",
      Icon: IconBook,
      keywords: "notes upload generate 笔记 上传 生题 标准化 习题",
      run: () => router.push("/study/notes"),
    },
    {
      id: "go-first-question",
      group: "快速开始",
      label: "直接开始闭卷练习",
      hint: "跳入第一道题",
      Icon: IconPen,
      keywords: "practice question 题 练习 首练",
      run: () => router.push("/practice"),
    },
    {
      id: "go-print",
      group: "快速开始",
      label: "打开 A4 分印",
      hint: "题册 / 答案册",
      Icon: IconPrinter,
      keywords: "print a4 打印 分印",
      run: () => router.push("/practice/print"),
    },
    ...TOOL_NAV.map((n) => ({
      id: `go-${n.href}`,
      group: "工具",
      label: n.label,
      hint: n.href,
      Icon: n.Icon,
      keywords: n.href,
      run: () => router.push(n.href),
    })),
    {
      id: "toggle-theme",
      group: "偏好",
      label: dark ? "切换为浅色主题" : "切换为深色主题",
      hint: "明暗",
      Icon: dark ? IconSun : IconMoon,
      keywords: "theme dark light 主题 暗色 亮色",
      run: toggleTheme,
    },
    {
      id: "toggle-rail",
      group: "偏好",
      label: collapsed ? "展开侧栏" : "收起侧栏",
      hint: "侧栏",
      Icon: IconPanelLeft,
      keywords: "sidebar rail 侧栏 折叠",
      run: toggleRail,
    },
    {
      id: "open-onboarding",
      group: "偏好",
      label: "打开新手上手引导",
      hint: "3 步向导",
      Icon: IconCompass,
      keywords: "guide onboarding 新手 引导 教程 帮助",
      run: () => setGuideOpen(true),
    },
    {
      id: "open-qa",
      group: "偏好",
      label: "打开功能解答与使用问答（Q&A）",
      hint: "Q&A",
      Icon: IconHelp,
      keywords: "qa faq help 问答 帮助 怎么用 说明",
      run: () => setQaOpen(true),
    },
    {
      id: "open-shortcuts",
      group: "偏好",
      label: "查看键盘快捷键指南",
      hint: "?",
      Icon: IconHelp,
      keywords: "shortcut key 快捷键 键盘",
      run: () => setShortcutsOpen(true),
    },
  ];

  if (isPrint) {
    return paletteOpen ? (
      <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} isMac={isMac} />
    ) : null;
  }

  return (
    <>
      <Suspense fallback={null}>
        <SearchParamSync onChange={setSearch} />
      </Suspense>
      <header className="mobile-topbar" data-testid="mobile-topbar">
        <button
          type="button"
          className="icon-btn"
          aria-label="打开导航菜单"
          aria-expanded={drawerOpen}
          aria-controls="primary-navigation"
          onClick={() => setDrawerOpen(true)}
        >
          <IconMenu size={20} />
        </button>
        <div className="mobile-title">
          <strong>心理学考研</strong>
          <span aria-hidden="true">/</span>
          <span>{currentLabel}</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="打开快速跳转"
          onClick={() => setPaletteOpen(true)}
        >
          <IconSearch size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={dark ? "切换浅色主题" : "切换深色主题"}
          onClick={toggleTheme}
        >
          {dark ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>
      </header>

      {drawerOpen && (
        <div className="drawer-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
      )}

      <aside
        id="primary-navigation"
        data-testid="primary-navigation"
        data-open={drawerOpen ? "true" : "false"}
        aria-label="主导航"
        className="sidebar-rail"
      >
        <div className="rail-brand">
          <span className="brand-mark">
            <IconCap size={17} />
          </span>
          <div className="brand-copy">
            <strong>心理学考研</strong>
            <span>开源版 · 本地离线</span>
          </div>
          <button
            type="button"
            className="icon-btn rail-collapse"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={toggleRail}
          >
            <IconPanelLeft size={17} />
          </button>
          <button
            type="button"
            className="icon-btn mobile-only"
            style={{ marginLeft: "auto" }}
            aria-label="关闭导航菜单"
            onClick={() => setDrawerOpen(false)}
          >
            <IconClose size={18} />
          </button>
        </div>

        <button
          type="button"
          className="rail-search"
          onClick={() => {
            setDrawerOpen(false);
            setPaletteOpen(true);
          }}
          aria-label="快速跳转（Ctrl+K）"
          title="快速跳转"
        >
          <IconSearch size={15} />
          <span className="rail-search-text">快速跳转</span>
          <span className="kbd">{isMac ? "⌘K" : "Ctrl K"}</span>
        </button>

        <nav className="rail-nav" aria-label="学习主路径">
          <p className="rail-heading">学习流程</p>
          {PRIMARY_NAV.map(({ href, label, Icon, children }) => {
            const rs = health?.railSummary;
            let badge: string | null = null;
            let badgeTone: "warn" | "neutral" = "neutral";
            if (href === "/" && rs && rs.todayTaskCount > 0) {
              badge = String(rs.todayTaskCount);
            } else if (href === "/review" && rs) {
              const alerts = rs.pendingCount + rs.openRetestCount;
              if (alerts > 0) {
                badge = String(alerts);
                badgeTone = "warn";
              }
            }
            const groupActive = isActive(pathname, href);
            return (
              <div key={href} className="nav-group">
                <Link
                  href={href}
                  className="nav-item"
                  aria-current={groupActive ? "page" : undefined}
                  title={collapsed ? label : undefined}
                >
                  <Icon size={17} />
                  <span className="rail-label">{label}</span>
                  {badge && (
                    <span className="rail-badge" data-tone={badgeTone}>
                      {badge}
                    </span>
                  )}
                </Link>
                {children && groupActive && !collapsed && (
                  <div className="nav-sub-list" aria-label={`${label}子页面`}>
                    {children.map((ch) => (
                      <Link
                        key={ch.href}
                        href={ch.href}
                        className="nav-sub-item"
                        aria-current={isChildActive(pathname, search, ch.href) ? "page" : undefined}
                      >
                        {ch.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {health?.railSummary && !health.noActivePack && (
          <div className="rail-progress-card" aria-label="当前专题进度">
            <div className="row-between" style={{ gap: 6 }}>
              <span className="rail-progress-title">
                {health.railSummary.scopeName.replace(/（.*?）/, "")}
              </span>
              {health.railSummary.examDaysRemaining !== null && (
                <span className="rail-progress-days">
                  距考 {health.railSummary.examDaysRemaining} 天
                </span>
              )}
            </div>
            <div className="rail-progress-bar" aria-hidden="true">
              <span
                style={{
                  width: `${
                    health.railSummary.totalConcepts > 0
                      ? Math.round(
                          (health.railSummary.practicedConcepts /
                            health.railSummary.totalConcepts) *
                            100,
                        )
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="rail-progress-meta">
              <span>
                已闭卷 {health.railSummary.practicedConcepts}/{health.railSummary.totalConcepts} 节
              </span>
              <span>已补回 {health.railSummary.recoveredPoints} 点</span>
            </div>
            <Link
              href={
                pathname === "/study"
                  ? "/practice"
                  : health.railSummary.hasAttempt
                    ? health.railSummary.lastQuestionId
                      ? `/practice?question_id=${encodeURIComponent(health.railSummary.lastQuestionId)}`
                      : "/practice"
                    : "/study"
              }
              className="rail-quick-link"
            >
              <span>
                {pathname === "/study"
                  ? "去闭卷练一题"
                  : health.railSummary.hasAttempt
                    ? "继续闭卷练习"
                    : "从第 1 节速查开始"}
              </span>
              <IconArrowRight size={13} />
            </Link>
          </div>
        )}

        <nav className="rail-nav" aria-label="系统与帮助">
          <p className="rail-heading">系统与帮助</p>
          {TOOL_NAV.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              className="nav-item"
              aria-current={isActive(pathname, href) ? "page" : undefined}
              title={collapsed ? label : undefined}
            >
              <Icon size={17} />
              <span className="rail-label">{label}</span>
            </Link>
          ))}
          <button
            type="button"
            className="nav-item"
            title={collapsed ? "新手引导" : undefined}
            onClick={() => {
              setDrawerOpen(false);
              setGuideOpen(true);
            }}
          >
            <IconCompass size={17} />
            <span className="rail-label">新手引导</span>
          </button>
          <button
            type="button"
            className="nav-item"
            title={collapsed ? "使用问答 Q&A" : undefined}
            onClick={() => {
              setDrawerOpen(false);
              setQaOpen(true);
            }}
          >
            <IconHelp size={17} />
            <span className="rail-label">使用问答 (Q&A)</span>
          </button>
        </nav>

        <div className="rail-spacer" />

        <div className="rail-footer">
          {health && health.clockOffsetHours !== 0 && (
            <Link href="/tools?section=clock" className="rail-clock" title="演练时钟偏移中">
              <IconClock size={12} />
              演练时钟 +{health.clockOffsetHours}h
            </Link>
          )}
          <div className="rail-footer-row">
            <Link href="/tools" className="rail-status" title={packLabel}>
              <span className="status-dot" data-tone={packTone} aria-hidden="true" />
              <span className="rail-status-text">{health ? packLabel : "正在检查内容包…"}</span>
            </Link>
            <button
              type="button"
              className="icon-btn"
              aria-label="快捷键指南"
              title="快捷键指南（?）"
              onClick={() => setShortcutsOpen(true)}
            >
              <IconHelp size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              data-testid="theme-toggle"
              aria-label={dark ? "切换浅色主题" : "切换深色主题"}
              title={dark ? "切换浅色主题" : "切换深色主题"}
              onClick={toggleTheme}
            >
              {dark ? <IconSun size={17} /> : <IconMoon size={17} />}
            </button>
          </div>
        </div>
      </aside>

      {paletteOpen && (
        <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} isMac={isMac} />
      )}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
      {guideOpen && (
        <OnboardingWizard
          mode="modal"
          onDismiss={() => setGuideOpen(false)}
          onSaved={() => loadHealth()}
        />
      )}
      {qaOpen && (
        <HelpQaModal
          onClose={() => setQaOpen(false)}
          onOpenOnboarding={() => setGuideOpen(true)}
        />
      )}
    </>
  );
}
