import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page page-narrow">
      <div className="surface surface-pad stack">
        <p className="eyebrow">未找到页面</p>
        <h1 style={{ fontSize: 22, fontWeight: 680 }}>这个页面不存在或已移动</h1>
        <p className="muted">可以通过左侧导航或按 Ctrl/⌘ + K 快速检索考点与笔记。</p>
        <div className="row">
          <Link href="/" className="btn btn-primary">
            回到今日学习
          </Link>
          <Link href="/study" className="btn">
            去考点速查
          </Link>
        </div>
      </div>
    </div>
  );
}
