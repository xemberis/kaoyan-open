"use client";

import Link from "next/link";
import { useEffect } from "react";
import { IconArrowRight, IconClose, IconCompass, IconHelp } from "./ui/Icons";

interface QaGroup {
  category: string;
  items: Array<{
    q: string;
    a: string;
    linkHref?: string;
    linkLabel?: string;
    action?: "onboarding";
  }>;
}

const QA_GROUPS: QaGroup[] = [
  {
    category: "快速上手与笔记生题",
    items: [
      {
        q: "第一次打开应该按什么顺序用？",
        a: "两条路都行：① 跟着内置的 312 信度样章学（看 3 分钟速查 → 去练习中心刷客观/主观题 → 第 6–9 天换题复测）；② 直接上传或粘贴你自己的心理学笔记，一键生成标准化笔记和配套习题，选中一题就能开练。",
        action: "onboarding",
        linkLabel: "重新打开 3 步新手向导",
      },
      {
        q: "怎么把我自己的讲义或读书笔记变成练习题？",
        a: "点左侧「学习 → 上传笔记生题」，上传 .md / .txt 文件或粘贴笔记，勾选想练的概念即可。没接 AI 也能纯离线提炼，或一键复制指令去 DeepSeek / 豆包 / Kimi 网页版生成后再贴回导入；保存后点任意一题直接进入练习页。",
        linkHref: "/study/notes",
        linkLabel: "去上传笔记生题",
      },
      {
        q: "客观选择题和主观大题有什么区别？",
        a: "在「练习中心」可以按章节和题量任选题型：客观题帮你快速排查概念盲区（支持 A/B/C/D 键盘直答和 × 排除干扰项）；主观大题才是考研拉分核心，只有无提示的闭卷主观作答和隔周换题复测会更新正式掌握度。",
        linkHref: "/practice",
        linkLabel: "去练习中心",
      },
    ],
  },
  {
    category: "闭卷核对与隔周复测",
    items: [
      {
        q: "为什么核对出漏点后要等第 6–9 天再换题复测？",
        a: "刚看完答案马上默写出来的往往是短时记忆的「假眼熟」。系统会自动预留一道没见过的同考点变式题，等到第 6–9 天窗口开启后独立写出来，才算真正补回。",
        linkHref: "/review",
        linkLabel: "去复盘看复测窗口",
      },
      {
        q: "复盘里的「遗漏度 M」怎么看？",
        a: "M 介于 0 到 1，数字越小、进度条越短说明掌握越稳（0.00 代表很稳，0.50 以上代表需要重点巩固）。点击掌握账本任意一行还能追溯你当时的原答和演变记录。",
      },
    ],
  },
  {
    category: "PDF / Word 导出与扫码核对",
    items: [
      {
        q: "想打印出来写或者导入 iPad 做题怎么办？",
        a: "在「练习 → 导出试卷」可以直接下载排版好的 PDF 或 Word (.docx) 文件（题册和答案册严格分开，绝不透答案），支持自选题目、留白大小，也支持单独导出你用自己笔记生成的题目。",
        linkHref: "/practice/print",
        linkLabel: "去导出 PDF / Word",
      },
      {
        q: "整份卷子需要每道题都扫一次二维码吗？",
        a: "不需要！同一批导出的题册只在卷头右上角放 1 个统一核对二维码。写完后去「练习 → 扫码核对」扫一次（或传照片），就能一次展开整卷全部题目和采分点，统一勾选提交自核。",
        linkHref: "/qr",
        linkLabel: "去扫码核对",
      },
    ],
  },
  {
    category: "AI 精细分析与数据隐私",
    items: [
      {
        q: "我的作答和笔记会被上传到别人的服务器吗？",
        a: "默认 100% 纯离线运行，所有笔记和作答记录只保存在你自己的电脑里。只有你在「设置与工具 → AI 助手设置」主动开启、且每次手动勾选确认后，才会发送你自己选中的脱敏内容。",
        linkHref: "/review?tab=ai",
        linkLabel: "去复盘体验手动 AI 分析",
      },
      {
        q: "怎么备份学习记录，或者换电脑迁移？",
        a: "在「设置与工具 → 数据备份」可以一键导出完整备份文件，或导出人类可读的 Markdown 笔记与考前清单；恢复旧备份时会自动拦截你已删除的笔记，不会覆盖本机较新版本。",
        linkHref: "/tools?section=backup",
        linkLabel: "去数据备份",
      },
    ],
  },
];

export function HelpQaModal({
  onClose,
  onOpenOnboarding,
}: {
  onClose: () => void;
  onOpenOnboarding: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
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
      <section
        className="onboarding-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="功能解答与使用问答"
      >
        <div className="row-between" style={{ alignItems: "flex-start" }}>
          <div className="stack-sm">
            <div className="row" style={{ gap: 6 }}>
              <IconHelp size={15} style={{ color: "var(--primary)" }} />
              <span className="eyebrow">功能解答与使用向导</span>
            </div>
            <h2 style={{ fontSize: 18, fontWeight: 680 }}>常见使用问答（Q&A）</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭使用问答"
            onClick={onClose}
          >
            <IconClose size={17} />
          </button>
        </div>

        <div className="stack">
          {QA_GROUPS.map((group) => (
            <div key={group.category} className="stack-sm">
              <p className="eyebrow">{group.category}</p>
              <div className="stack-sm">
                {group.items.map((item) => (
                  <details key={item.q} className="qa-item">
                    <summary>{item.q}</summary>
                    <div className="qa-answer">
                      <p>{item.a}</p>
                      {item.action === "onboarding" && (
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          style={{ marginTop: 8 }}
                          onClick={() => {
                            onClose();
                            onOpenOnboarding();
                          }}
                        >
                          <IconCompass size={14} />
                          {item.linkLabel}
                        </button>
                      )}
                      {item.linkHref && item.linkLabel && (
                        <Link
                          href={item.linkHref}
                          className="btn btn-sm"
                          style={{ marginTop: 8 }}
                          onClick={onClose}
                        >
                          {item.linkLabel}
                          <IconArrowRight size={13} />
                        </Link>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
