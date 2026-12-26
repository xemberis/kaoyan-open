import type { Metadata, Viewport } from "next";
import "katex/dist/katex.min.css";
import { NavShell } from "@/components/NavShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "心理学考研开源版 · 本地学习工作台",
  description:
    "一份资料进入一条学习路径：本地离线闭卷练习、逐点核对、换题复测、A4 分印与二维码定位。",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

const BOOT_SCRIPT = `(function(){try{var d=document.documentElement;var t=localStorage.getItem('kaoyan-open-theme');var dark=t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches);d.classList.toggle('dark',!!dark);if(localStorage.getItem('kaoyan-open-rail')==='collapsed'){d.setAttribute('data-rail','collapsed');}if(localStorage.getItem('kaoyan-open-notes')==='hidden'){d.setAttribute('data-notes','hidden');}}catch(e){}})()`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
        <a href="#main-content" className="skip-link">
          跳到主要内容
        </a>
        <NavShell />
        <main id="main-content" tabIndex={-1} className="app-main">
          {children}
        </main>
      </body>
    </html>
  );
}
