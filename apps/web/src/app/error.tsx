"use client";

import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const msg = error?.message ?? "";
  const isChunkMismatch =
    /ChunkLoadError|Loading chunk|dynamically imported|Failed to fetch|MIME type/i.test(msg);

  return (
    <div className="page page-narrow">
      <div className="surface surface-pad stack">
        <p className="eyebrow">页面恢复</p>
        <h1 style={{ fontSize: 22, fontWeight: 680 }}>
          {isChunkMismatch ? "本地服务刚刚更新，刷新一下即可恢复" : "当前视图加载遇到一点问题"}
        </h1>
        <p className="muted">
          {isChunkMismatch
            ? "浏览器里还缓存着旧版本的页面脚本。你的作答、笔记和记录都安全保存在本机数据库中，点下面按钮刷新即可。"
            : "你的本地作答、笔记和学习记录都保存在本机数据库中，不会丢失。可以点击下方刷新重试，或返回今日学习首页。"}
        </p>
        <div className="row">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (typeof window !== "undefined") window.location.reload();
              else reset();
            }}
          >
            重新加载本页
          </button>
          <Link href="/" className="btn">
            返回今日学习
          </Link>
        </div>
        {msg && (
          <details className="disclosure">
            <summary>查看技术详情</summary>
            <div className="disclosure-body mono">{msg}</div>
          </details>
        )}
      </div>
    </div>
  );
}
