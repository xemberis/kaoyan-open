import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const repoRoot = process.cwd();
const tmpDir = path.join(repoRoot, "tmp-test", `e2e-${crypto.randomBytes(6).toString("hex")}`);
fs.mkdirSync(tmpDir, { recursive: true });
const dbPath = path.join(tmpDir, "e2e.sqlite");
const port = 34000 + crypto.randomInt(4000);
const baseUrl = `http://127.0.0.1:${port}`;

function findEdgeExecutable() {
  const candidates = [
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env["PROGRAMFILES"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

async function waitHealthy(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.ok) {
        await r.body?.cancel();
        return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

/** 前台可见文本中不应出现的工程 / 测试术语（收进折叠的「依据」区域不算）。 */
const FORBIDDEN_VISIBLE = [
  "reading_flag",
  "note_diff",
  "优先值 P=",
  "rubric-demo-v1",
  "【演示",
  "deletion_tombstones",
  "mastery_ledger",
  "409",
  "n/m",
  "提交号",
];

async function assertNoJargon(page, route) {
  const visible = await page.evaluate(() => document.body.innerText);
  for (const word of FORBIDDEN_VISIBLE) {
    assert.equal(visible.includes(word), false, `Engineering jargon "${word}" is visible on ${route}`);
  }
}

const nextBin = path.join(repoRoot, "node_modules", "next", "dist", "bin", "next");

const server = spawn(
  process.execPath,
  [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
  {
    cwd: path.join(repoRoot, "apps", "web"),
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      KAOYAN_OPEN_TEST_MODE: "1",
      KAOYAN_OPEN_DB_PATH: dbPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

let serverLogs = "";
server.stdout.on("data", (d) => (serverLogs += d.toString()));
server.stderr.on("data", (d) => (serverLogs += d.toString()));

let browser;
try {
  await waitHealthy(`${baseUrl}/api/health`, 30_000);
  const edgePath = findEdgeExecutable();
  browser = await chromium.launch({
    ...(edgePath ? { executablePath: edgePath } : { channel: "msedge" }),
    headless: true,
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  // 1. RSC zero-skeleton Today, onboarding dismiss, theme/rail toggle, Ctrl+K FTS5 search & ? shortcuts
  const ssrHtml = await (await fetch(baseUrl)).text();
  assert.ok(ssrHtml.includes("今日学习"), "SSR HTML should contain real Today content (zero skeleton)");

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("h1");
  await page.waitForSelector('[data-testid="primary-navigation"]');
  await page.waitForSelector('section.hero[aria-label="下一步建议"]');
  await assertNoJargon(page, "/");

  // Dismiss cold-start onboarding
  const skipBtn = page.getByRole("button", { name: "跳过引导" });
  if (await skipBtn.isVisible()) await skipBtn.click();

  await page.click('[data-testid="theme-toggle"]');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), true);
  await page.click('[data-testid="theme-toggle"]');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false);

  await page.getByRole("button", { name: "收起侧栏" }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.rail), "collapsed");
  await page.getByRole("button", { name: "展开侧栏" }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.rail ?? null), null);

  // ? keyboard shortcut modal + Left Sidebar Q&A modal
  await page.keyboard.press("Shift+?");
  await page.waitForSelector('[role="dialog"][aria-label="键盘快捷键指南"]');
  await page.keyboard.press("Escape");

  await page.locator(".sidebar-rail button", { hasText: "使用问答" }).click();
  await page.waitForSelector('[role="dialog"][aria-label="功能解答与使用问答"]');
  await page.keyboard.press("Escape");

  // Ctrl+K FTS5 offline search
  await page.keyboard.press("Control+K");
  await page.waitForSelector('[role="dialog"][aria-label="快速跳转命令面板"]');
  await page.keyboard.type("重测信度");
  await page.waitForSelector("text=考点速查（离线全文检索）");
  await page.keyboard.press("Escape");
  console.log("[E2E] 1. RSC Today, onboarding, theme/rail, ? shortcuts & Ctrl+K FTS5 PASS");

  // 2. Study: KaTeX formula, high-freq filter, blurting toggle, note create + in-place edit + tombstone delete
  await page.goto(`${baseUrl}/study`, { waitUntil: "networkidle" });
  await page.waitForSelector(".katex");
  await page.getByRole("button", { name: "合书回忆" }).click();
  await page.waitForSelector("text=展开速查");
  await page.getByRole("button", { name: "退出回忆模式" }).click();

  await page.getByRole("button", { name: "标记卡壳" }).click();
  await page.waitForSelector('[role="status"]:has-text("已标记卡壳")');
  await assertNoJargon(page, "/study");

  await page.fill("#note-title", "E2E测试笔记");
  await page.fill("#note-content", "用于验证墓碑导出与旧备份拦截");
  await page.getByRole("button", { name: "保存笔记" }).click();
  await page.waitForSelector("text=E2E测试笔记");

  // In-place edit note (version increments to 2)
  await page.getByRole("button", { name: /编辑笔记：E2E测试笔记/ }).click();
  await page.fill("#note-content", "原地编辑后的第2版笔记内容");
  await page.getByRole("button", { name: "更新笔记" }).click();
  await page.waitForSelector("text=第 2 版");

  const earlyBackup = await (await fetch(`${baseUrl}/api/tools/export`)).json();
  assert.equal(earlyBackup.data.user_notes.length, 1);

  await page.getByRole("button", { name: /删除笔记/ }).click();
  await page.waitForSelector("text=暂无笔记");
  const notesState = await (await fetch(`${baseUrl}/api/notes`)).json();
  assert.equal(notesState.notes.length, 0);
  assert.ok(notesState.tombstones.length >= 1, "expected a deletion tombstone");
  console.log("[E2E] 2. Study KaTeX, blurting, note create/edit(v2)/tombstone PASS");

  // 3. Practice: 3-phase Practice Center (select -> objective -> result) + subjective lossless draft reload, boundary pin, Ctrl+Enter, 2-col, 1/2/3 keys, E1-E5, assisted_append
  await page.goto(`${baseUrl}/practice`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="practice-select"]');
  await assertNoJargon(page, "/practice");
  await page.locator(".type-pick-card", { hasText: "客观选择题" }).click();
  await page.getByRole("button", { name: "3 题", exact: true }).click();
  await page.getByRole("button", { name: /开始练习（3 题）/ }).click();
  await page.waitForSelector('[aria-label="客观选择题练习"]');
  await page.keyboard.press("B");
  await page.waitForSelector("text=回答正确");

  await page.goto(`${baseUrl}/practice?question_id=Q-REL-03`, { waitUntil: "networkidle" });
  await page.waitForSelector('[aria-label="本题核心考查边界"]');
  const draftSample = "两次都用同一份量表，相关很高说明相对位置稳定，但间隔过短会有记忆效应。";
  await page.fill("#answer-textarea", draftSample);
  await page.waitForTimeout(600); // allow debounced PUT /api/practice/draft
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await page.inputValue("#answer-textarea"), draftSample, "Draft must survive reload!");

  await page.locator("#answer-textarea").press("Control+Enter");
  await page.waitForSelector('[aria-label="我的原答对照"]');
  await page.waitForSelector('[aria-label="采分点 个体配对 判定"]');

  // Keyboard 1/2/3 verdicts
  await page.locator(".rubric-row").first().focus();
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("3");
  await page.locator('[aria-label="采分点 个体配对 判定"] button', { hasText: "遗漏" }).click();
  // Select lightweight E1-E5 error tag on missed point
  await page.locator('[aria-label="采分点 个体配对 失因标签"] button').first().click();

  await page.getByRole("button", { name: /核定提交并安排换题复测/ }).click();
  await page.waitForSelector("text=保守模拟区间 6–8");
  await page.waitForSelector("text=本次复盘三问总结");

  // Assisted append rewrite
  await page.fill("#assisted-append-textarea", "补写：按学号将同一被试前后两次分数一一配对算相关。");
  await page.getByRole("button", { name: "保存当场补写" }).click();
  await page.waitForSelector("text=已保存当场补写");
  console.log("[E2E] 3. Practice draft persistence, 2-col, 1/2/3 keys, E1-E5 & assisted_append PASS");

  // Focus mode
  await page.getByRole("button", { name: /专注模式/ }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.focus), "on");
  await page.getByRole("button", { name: /退出专注/ }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.focus ?? null), null);

  // 4. Review: 14-day gentle rhythm, 8-module bars, in-place pending resolution, history drawer & checklist A4 link
  await page.goto(`${baseUrl}/review`, { waitUntil: "networkidle" });
  await assertNoJargon(page, "/review");
  await page.waitForSelector('[aria-label="近 14 天事实节律点阵"]');
  assert.ok((await page.textContent("body")).includes("密封保护中"));

  // Resolve pending item in-place
  await page.getByRole("button", { name: "核定为命中" }).first().click();
  await page.waitForSelector('[role="status"]:has-text("已就地核定")');

  await page.getByRole("tab", { name: /掌握账本/ }).click();
  await page.waitForSelector("text=本章 8 大模块掌握分布");
  assert.ok((await page.textContent("body")).includes("0.6667"));
  // Click ledger row -> opens causal trace drawer
  await page.locator(".ledger-row-btn").first().click();
  await page.waitForSelector('[role="dialog"][aria-label="原答全链路追溯"]');
  await page.getByRole("button", { name: "关闭追溯抽屉" }).click();

  // Manual AI deep analysis tab
  await page.getByRole("tab", { name: /AI 精细分析/ }).click();
  await page.waitForSelector("text=一键复制给 DeepSeek");
  console.log("[E2E] 4. Review rhythm, in-place pending resolve, 8-module bars, trace drawer & AI tab PASS");

  // 5. Dual-version draft conflict Diff resolver on /review (zero raw "409" visible)
  const conflictSid = crypto.randomUUID();
  await fetch(`${baseUrl}/api/practice/attempt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question_id: "Q-REL-01", answer_text: "版本甲原答", submission_id: conflictSid }),
  });
  const confRes = await fetch(`${baseUrl}/api/practice/attempt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question_id: "Q-REL-01", answer_text: "版本乙新稿", submission_id: conflictSid }),
  });
  assert.equal(confRes.status, 409);

  await page.goto(`${baseUrl}/review`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: /掌握账本/ }).click();
  await page.waitForSelector("text=双版本草稿裁决");
  await assertNoJargon(page, "/review#conflicts");
  await page.getByRole("button", { name: "采纳新稿并留痕" }).first().click();
  await page.waitForSelector("text=已裁决：采纳新稿并留痕");
  console.log("[E2E] 5. Dual-version draft conflict Diff resolver PASS");

  // 6. +168h sealed variant unlock -> retest -> M = 0.5000 (2/4)
  await page.goto(`${baseUrl}/tools`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "隔周复测体验" }).click();
  await page.getByRole("button", { name: /模拟 7 天后/ }).click();
  await page.waitForSelector("text=+168 小时");

  await page.goto(`${baseUrl}/review`, { waitUntil: "networkidle" });
  await page.waitForSelector("text=开始换题复测");
  await page.getByRole("link", { name: /开始换题复测/ }).first().click();
  await page.waitForSelector("text=正在执行第 6–9 天换题复测");

  await page.fill(
    "#answer-textarea",
    "对同一批新生使用同一量表按学号一一配对计算相关；均分上升与高相关并存说明相对位置稳定；工作坊引入真实变化且间隔需防记忆效应。",
  );
  await page.getByRole("button", { name: "交卷并核对" }).click();
  await page.waitForSelector("text=逐点核对");
  await page.getByRole("button", { name: /核定提交并安排换题复测/ }).click();
  await page.waitForSelector("text=本次复盘三问总结");

  await page.goto(`${baseUrl}/review`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: /掌握账本/ }).click();
  assert.ok((await page.textContent("body")).includes("0.5000"), "expected M to update to 0.5000 (2/4)");
  console.log("[E2E] 6. +168h sealed variant retest & M=2/3 -> 2/4 PASS");

  // 7. Booklet export (single unified Batch QR + real DOCX/PDF download) & /qr batch + single self-check
  await page.goto(`${baseUrl}/practice/print`, { waitUntil: "networkidle" });
  await page.waitForSelector(".qr-frame svg");
  assert.equal(await page.locator(".qr-frame svg").count(), 1, "Booklet must have ONE unified Batch QR in header");
  await page.waitForSelector('[aria-label="纸面自核勾选框"]');
  assert.equal((await page.textContent("body")).includes("参考答案："), false);
  await page.getByRole("button", { name: /答案与量规册/ }).click();
  await page.waitForSelector("text=参考答案：");

  // Verify real DOCX & PDF export APIs
  const docxRes = await fetch(`${baseUrl}/api/print/export?format=docx&mode=questions`);
  assert.equal(docxRes.status, 200);
  const docxBuf = Buffer.from(await docxRes.arrayBuffer());
  assert.equal(docxBuf[0], 0x50);
  assert.equal(docxBuf[1], 0x4b);

  const pdfRes = await fetch(`${baseUrl}/api/print/export?format=pdf&mode=questions`);
  assert.equal(pdfRes.status, 200);
  const pdfCt = pdfRes.headers.get("content-type") || "";
  if (pdfCt.includes("application/pdf")) {
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString("ascii"), "%PDF-");
  }

  await page.goto(`${baseUrl}/qr`, { waitUntil: "networkidle" });
  await page.locator("summary", { hasText: "功能演示与异常场景试测" }).click();
  await page.getByRole("button", { name: /试扫整卷统一码/ }).click();
  await page.waitForSelector("text=整卷核对");
  await page.getByRole("button", { name: "填入示例卷面码" }).click();
  await page.getByRole("button", { name: /离线定位/ }).click();
  await page.waitForSelector("text=提交纸笔自核记录");
  await page.getByRole("button", { name: "提交纸笔自核记录" }).click();
  await page.waitForSelector("text=已提交纸笔自核");

  await page.getByRole("button", { name: /模拟跨版本失效码/ }).click();
  await page.waitForSelector("text=本地手查列表");
  await page.getByRole("button", { name: /模拟未到期密封题码/ }).click();
  await page.waitForSelector(".callout-title:has-text('密封保护中')");
  console.log("[E2E] 7. A4 print separation, paper self-check box & /qr self-check PASS");

  // 8. Stale backup tombstone warning + Markdown export
  const previewRes = await (
    await fetch(`${baseUrl}/api/tools/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview", bundle: earlyBackup }),
    })
  ).json();
  assert.equal(previewRes.valid, true);
  assert.equal(previewRes.staleBackupWarning, true);
  assert.equal(previewRes.filteredByTombstone.length, 1);

  const mdRes = await fetch(`${baseUrl}/api/tools/export?format=markdown`);
  assert.equal(mdRes.status, 200);
  const mdText = await mdRes.text();
  assert.ok(mdText.includes("考前止血清单"));
  console.log("[E2E] 8. Stale backup tombstone warning & Markdown export PASS");

  // 9. Tools: humanized AI setup, diagnostics & pack hot-swap empty state + re-enable
  await page.goto(`${baseUrl}/tools?section=byok`, { waitUntil: "networkidle" });
  await page.waitForSelector("text=AI 助手设置");
  await page.locator("summary", { hasText: "高级：测试单轮整理与核对发送权限" }).click();
  await page.getByRole("button", { name: "核对发送内容与权限" }).click();
  await page.waitForSelector("text=已拦截外发");

  await page.getByRole("button", { name: "本机自检与清理" }).click();
  await page.locator("summary", { hasText: "技术参数详情" }).click();
  await page.waitForSelector("text=user_version = v2");

  await page.getByRole("button", { name: "题库与资料" }).click();
  await page.getByRole("button", { name: "停用此包" }).click();
  await page.waitForSelector("text=已停用");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("text=当前未挂载已启用的内容包");
  await page.goto(`${baseUrl}/tools`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "重新启用" }).click();
  await page.waitForSelector("text=已启用");
  console.log("[E2E] 9. Tools humanized AI setup, diagnostics & pack hot-swap PASS");

  // 10. API security headers & cross-origin CSRF 403 + Zod 400
  const homeRes = await fetch(baseUrl);
  const cspHeader = homeRes.headers.get("content-security-policy") || "";
  assert.equal(cspHeader.includes("'unsafe-eval'"), false, "Prod CSP must NOT contain unsafe-eval");
  assert.equal(homeRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(homeRes.headers.get("x-frame-options"), "DENY");

  const csrfRes = await fetch(`${baseUrl}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ daily_budget_minutes: 15 }),
  });
  assert.equal(csrfRes.status, 403);

  const badSettingRes = await fetch(`${baseUrl}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret_api_key: "sk-bad" }),
  });
  assert.equal(badSettingRes.status, 400);
  console.log("[E2E] 10. Production CSP headers, CSRF 403 & Zod whitelist 400 PASS");

  // 11. Today deload reschedule + Undo
  const deloadRes = await (
    await fetch(`${baseUrl}/api/today/deload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reschedule" }),
    })
  ).json();
  assert.equal(deloadRes.ok, true);
  const undoRes = await (
    await fetch(`${baseUrl}/api/today/deload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo_reschedule" }),
    })
  ).json();
  assert.equal(undoRes.ok, true);
  console.log("[E2E] 11. Today deload reschedule & Undo PASS");

  // 12. Note Studio (/study/notes): upload/sample note -> extract -> coverage -> save -> jump to /practice
  await page.goto(`${baseUrl}/study/notes`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="note-studio"]');
  await assertNoJargon(page, "/study/notes");
  await page.getByRole("button", { name: "填入示例笔记试体验" }).click();
  await page.waitForSelector("text=已勾选 3 / 3 个概念");
  await page.locator(".concept-check-item").nth(2).click();
  await page.getByRole("button", { name: "纯离线本地快速提炼" }).click();
  await page.waitForSelector("text=已出题覆盖");
  await page.waitForSelector("text=尚未覆盖");
  await page.getByRole("button", { name: "保存到我的笔记与练习题库" }).click();
  await page.waitForSelector("text=立即闭卷练第 1 题");
  await page.getByRole("link", { name: /立即闭卷练第 1 题/ }).click();
  await page.waitForSelector("#answer-textarea");
  assert.ok((await page.textContent("body")).includes("效度与信度的关系"));
  console.log("[E2E] 12. Note Studio (/study/notes) extract, coverage, save & jump to /practice PASS");

  // 13. Responsive audit across ALL 8 routes: 6 viewports + touch 1024x768 -> 0 overflow, desktop 24-40px, touch/narrow >=44px
  const viewports = [
    { name: "1440x900", width: 1440, height: 900 },
    { name: "1440@200%(720px)", width: 720, height: 450 },
    { name: "768x1024", width: 768, height: 1024 },
    { name: "1024x768", width: 1024, height: 768 },
    { name: "390x844", width: 390, height: 844 },
    { name: "320x568", width: 320, height: 568 },
  ];
  const routes = ["/", "/study", "/study/notes", "/practice", "/review", "/tools", "/qr", "/practice/print"];

  async function auditPage(p, label, route) {
    const metrics = await p.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const narrow = window.matchMedia("(max-width: 768px)").matches;
      const measure = (selector) =>
        Array.from(document.querySelectorAll(selector))
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return {
              text: (el.textContent || el.getAttribute("aria-label") || el.className || "")
                .toString()
                .trim()
                .slice(0, 24),
              w: Math.round(rect.width),
              h: Math.round(rect.height),
            };
          })
          .filter((r) => r.w > 0 && r.h > 0);
      const touchTargets = measure("button, a.btn, a.nav-item, a.icon-btn, a.task-row, select, input.input");
      const small = touchTargets.filter((r) => r.h < 44 || r.w < 44);
      const dense = measure(".btn, .nav-item, .seg-btn, .icon-btn, .tab, .settings-link, .verdict-btn, select");
      const bulky = dense.filter((r) => r.h > 40 || r.h < 24);
      const proseTooWide = measure(".prose-study, .paper-stem").filter((r) => r.w > 800);
      return { overflow, coarse, narrow, small, bulky, proseTooWide };
    });
    assert.equal(metrics.overflow, false, `Horizontal overflow at ${label} on ${route}`);
    if (metrics.coarse || metrics.narrow) {
      assert.equal(
        metrics.small.length,
        0,
        `Touch targets < 44px at ${label} on ${route}: ${JSON.stringify(metrics.small)}`,
      );
    } else {
      assert.equal(
        metrics.bulky.length,
        0,
        `Desktop controls outside 24–40px at ${label} on ${route}: ${JSON.stringify(metrics.bulky)}`,
      );
      assert.equal(
        metrics.proseTooWide.length,
        0,
        `Reading column wider than 800px at ${label} on ${route}`,
      );
    }
    return metrics;
  }

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of routes) {
      await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle" });
      await auditPage(page, vp.name, route);
    }
  }

  const touchContext = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
    isMobile: true,
  });
  const touchPage = await touchContext.newPage();
  for (const route of routes) {
    await touchPage.goto(`${baseUrl}${route}`, { waitUntil: "networkidle" });
    const m = await auditPage(touchPage, "touch-1024x768", route);
    assert.equal(m.coarse || m.narrow, true, "touch context should match pointer: coarse");
  }
  await touchContext.close();
  console.log("[E2E] 13. Responsive (all 8 routes): 0 overflow, desktop 24–40px density, touch/narrow >=44px PASS");

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join(" | ")}`);
  console.log("[E2E] ALL 13 CHECKS PASSED");
} catch (err) {
  console.error("[E2E] FAILED:", err);
  console.error("[E2E] Server logs:\n", serverLogs);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
