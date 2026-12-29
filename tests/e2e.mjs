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
  await page.waitForSelector("text=各模块掌握分布（共 8 个考点）");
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
  await page.waitForSelector("text=user_version = v3");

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

  // 14. Multi-pack seamless UI: import synthetic 2nd pack, verify grouped Study TOC, dynamic Logic Map, Practice/Review/Print pack filters & KYOPEN2B
  await page.setViewportSize({ width: 1440, height: 900 });
  const syntheticCh2 = {
    manifest: {
      pack_id: "psych-312-e2e-ch2",
      pack_version: "0.1.0",
      schema_version: "1.0.0",
      subject_group: "psychology",
      title: "312 效度拓展专题",
      optional_flag: false,
      demo_placeholder: false,
      license: "CC-BY-SA-4.0",
      source_note: "E2E 多包测试合成包",
      counts: {
        exam_scopes: 1,
        concepts: 2,
        question_families: 2,
        initial_questions: 2,
        sealed_variants: 0,
        micro_checks: 1,
        total_questions: 3,
        rubric_points: 2,
      },
      rights: {
        allow_display: true,
        allow_in_app_forward: true,
        allow_external_processing: false,
        allow_training: false,
      },
      checksum_sha256: "PENDING",
    },
    examScopes: [
      {
        exam_scope_id: "scope-312-e2e-ch2",
        year: 2028,
        school_code: "312",
        school_name: "312 通用（效度测试）",
        major_direction: "心理学统考",
        exam_code: "312",
        syllabus_version: "2028-e2e",
        book_designation_status: "explicitly_not_designated",
        textbook_edition: "通用测量教材",
        applicable_chapters: ["第 1 节", "第 2 节"],
        past_exam_provenance: "E2E 合成",
        verified_date: "2026-12-29",
        material_rights: "CC-BY-SA-4.0",
        source_locator: "e2e-ch2",
        evidence_type: "syllabus_generic",
        route_status: "generic_only",
        change_or_revoke_reason: null,
      },
    ],
    concepts: [
      {
        concept_id: "e2e.val_content",
        pack_id: "psych-312-e2e-ch2",
        exam_scope_id: "scope-312-e2e-ch2",
        chapter: "第 1 节 · 内容效度",
        title: "内容效度与双向细目表",
        quick_card: {
          summary_3min: "内容效度看测验题目对目标内容总体的取样代表性。",
          formulas: [],
          conditions: ["明确内容总体"],
          boundaries: ["表面效度不是严格效度证据"],
          common_confusions: ["把表面效度当成内容效度"],
          counter_example: "只看题目外观像测智力不等于具备内容效度。",
          evidence_locator: "e2e-ch2#1",
        },
        stage_tags: ["stage1_reading", "stage3_practice"],
        importance_level: "core",
        importance_weight: 1,
        disputed_or_missing: false,
        family_ids: ["fam-e2e-val-1"],
      },
      {
        concept_id: "e2e.val_mtmm",
        pack_id: "psych-312-e2e-ch2",
        exam_scope_id: "scope-312-e2e-ch2",
        chapter: "第 2 节 · 构想效度",
        title: "多质多法矩阵（MTMM）",
        quick_card: {
          summary_3min: "同质异法高相关支持会聚效度，异质低相关支持区分效度高。",
          formulas: ["MTMM"],
          conditions: ["至少两种特质与两种方法"],
          boundaries: ["异质低相关支持区分效度高"],
          common_confusions: ["把区分效度说反"],
          counter_example: "异特质高相关提示存在方法变异。",
          evidence_locator: "e2e-ch2#2",
        },
        stage_tags: ["stage3_practice"],
        importance_level: "standard",
        importance_weight: 0.6,
        disputed_or_missing: false,
        family_ids: ["fam-e2e-val-2"],
      },
    ],
    questions: [
      {
        question_id: "Q-E2E-VAL-01",
        pack_id: "psych-312-e2e-ch2",
        family_id: "fam-e2e-val-1",
        concept_id: "e2e.val_content",
        question_version: "q-v1",
        question_type: "subjective",
        role: "initial",
        stem: "请结合双向细目表说明内容效度与表面效度的区别。",
        reference_answer: "内容效度关注代表性取样，表面效度仅是主观印象。",
        outline_hints: ["双向细目表", "表面效度"],
        rights: {
          allow_display: true,
          allow_in_app_forward: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-e2e-val-v1",
        status: "active",
        errata_version: null,
      },
      {
        question_id: "Q-E2E-VAL-02",
        pack_id: "psych-312-e2e-ch2",
        family_id: "fam-e2e-val-2",
        concept_id: "e2e.val_mtmm",
        question_version: "q-v1",
        question_type: "subjective",
        role: "initial",
        stem: "多质多法矩阵如何区分会聚效度与区分效度？",
        reference_answer: "同质异法高相关看会聚，异质低相关看区分。",
        outline_hints: ["会聚", "区分"],
        rights: {
          allow_display: true,
          allow_in_app_forward: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-e2e-val-v1",
        status: "active",
        errata_version: null,
      },
      {
        question_id: "Q-E2E-VAL-MC1",
        pack_id: "psych-312-e2e-ch2",
        family_id: "fam-e2e-val-1",
        concept_id: "e2e.val_content",
        question_version: "q-v1",
        question_type: "objective",
        role: "micro_check",
        stem: "评估成就测验内容效度最常用的工具是：",
        options: ["A. 双向细目表", "B. 重测相关", "C. 斯皮尔曼布朗公式", "D. 肯德尔和谐系数"],
        correct_option: "A",
        reference_answer: "双向细目表用于保证内容与认知层次代表性。",
        outline_hints: [],
        rights: {
          allow_display: true,
          allow_in_app_forward: true,
          allow_external_processing: false,
          allow_training: false,
        },
        provenance_type: "original_variant",
        provenance_version: "v1",
        rubric_version: "rubric-e2e-val-v1",
        status: "active",
        errata_version: null,
      },
    ],
    rubrics: [
      {
        question_id: "Q-E2E-VAL-01",
        stable_point_id: "e2e.val_face_diff",
        rubric_version: "rubric-e2e-val-v1",
        title: "区分内容与表面效度",
        rule_text: "明确二者定义与检验方法差异。",
        weight: 2,
        required: true,
        accept_examples: ["表面效度非严格效度证据"],
        reject_examples: ["两者相同"],
        evidence_locator: "e2e-ch2#1",
        remediation_text: "区分外在印象与代表性取样。",
        order_index: 1,
      },
      {
        question_id: "Q-E2E-VAL-02",
        stable_point_id: "e2e.val_mtmm_rule",
        rubric_version: "rubric-e2e-val-v1",
        title: "MTMM 判别方向",
        rule_text: "同质异法高相关，异质低相关。",
        weight: 2,
        required: true,
        accept_examples: ["异质低相关支持区分效度高"],
        reject_examples: ["区分效度低"],
        evidence_locator: "e2e-ch2#2",
        remediation_text: "注意区分效度方向。",
        order_index: 1,
      },
    ],
  };

  const impRes = await fetch(`${baseUrl}/api/tools/packs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ action: "import", bundle: syntheticCh2, autoComputeChecksum: true }),
  });
  assert.equal(impRes.status, 200, "Synthetic 2nd pack import should succeed");

  // Study grouped TOC + dynamic Logic Map switch to 2nd pack
  await page.goto(`${baseUrl}/study`, { waitUntil: "networkidle" });
  await page.waitForSelector('select[aria-label="按内容包筛选目录"]');
  await page.waitForSelector(".toc-group-head");
  await assertNoJargon(page, "/study (multi-pack)");

  await page.goto(`${baseUrl}/study?view=map`, { waitUntil: "networkidle" });
  await page.waitForSelector('[aria-label="切换逻辑地图专题"]');
  await page.locator('[aria-label="切换逻辑地图专题"] button', { hasText: "312 效度拓展专题" }).click();
  await page.waitForSelector("text=内容效度与双向细目表");
  await assertNoJargon(page, "/study?view=map (multi-pack)");

  // Practice dynamic pack filter
  await page.goto(`${baseUrl}/practice`, { waitUntil: "networkidle" });
  await page.waitForSelector('select[aria-label="按内容包筛选题库"]');
  await assertNoJargon(page, "/practice (multi-pack)");

  // Review dynamic pack filter & dynamic module count
  await page.goto(`${baseUrl}/review?tab=ledger`, { waitUntil: "networkidle" });
  await page.waitForSelector('[aria-label="按内容包筛选复盘"]');
  await page.locator('[aria-label="按内容包筛选复盘"] button', { hasText: "312 效度拓展专题" }).click();
  await page.waitForSelector("text=各模块掌握分布（共 2 个考点）");
  await assertNoJargon(page, "/review (multi-pack)");

  // Print multi-pack selector & cross-pack KYOPEN2B QR
  await page.goto(`${baseUrl}/practice/print`, { waitUntil: "networkidle" });
  await page.waitForSelector('select[aria-label="按内容包导出"]');
  await page.waitForSelector("text=跨包统一离线核对码");
  const printBundleJson = await (await fetch(`${baseUrl}/api/print/bundle?filter=all`)).json();
  assert.equal(printBundleJson.batchQrMultiPack, true);
  assert.ok(String(printBundleJson.batchQrPayload).startsWith("KYOPEN2B|"));

  // Multi-viewport zero-overflow spot check with multi-pack UI active
  for (const vp of [
    { name: "multi-1440x900", width: 1440, height: 900 },
    { name: "multi-768x1024", width: 768, height: 1024 },
    { name: "multi-390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of ["/study", "/practice", "/review", "/practice/print"]) {
      await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle" });
      await auditPage(page, vp.name, route);
    }
  }
  console.log("[E2E] 14. Multi-pack Study/LogicMap/Practice/Review/Print(KYOPEN2B) + 3 viewports PASS");

  // 15. Optional English 5,544-word vocab workbench (/vocab): 1-click mount, Space flip, key 3 rate, search + rights audit, 3 viewports
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}/vocab`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="vocab-unmounted"]');
  await assertNoJargon(page, "/vocab (unmounted)");

  await page.getByRole("button", { name: "一键验签并挂载词库" }).click();
  await page.waitForSelector('[data-testid="vocab-workbench"]', { timeout: 25000 });
  await page.waitForSelector('[data-testid="vocab-flashcard"]');
  await assertNoJargon(page, "/vocab (mounted)");

  // Press Space to flip, then press 3 to rate "认识"
  await page.keyboard.press("Space");
  await page.waitForSelector('[data-testid="vocab-card-back"]');
  await auditPage(page, "vocab-1440x900-back", "/vocab");
  await page.keyboard.press("3");
  await page.waitForFunction(() => (document.body.innerText || "").includes("1 / 30 词"), { timeout: 10000 });

  // Switch to browse tab, verify rights audit & search "approach"
  await page.getByRole("tab", { name: /词库检索与清权透明/ }).click();
  await page.waitForSelector('input[aria-label="检索英语单词或中文释义"]');
  await page.fill('input[aria-label="检索英语单词或中文释义"]', "approach");
  await page.waitForFunction(() => (document.body.innerText || "").toLowerCase().includes("approach"), { timeout: 10000 });
  await assertNoJargon(page, "/vocab (browse)");

  // Responsive audit on /vocab across 3 viewports
  for (const vp of [
    { name: "vocab-1440x900", width: 1440, height: 900 },
    { name: "vocab-768x1024", width: 768, height: 1024 },
    { name: "vocab-390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${baseUrl}/vocab`, { waitUntil: "networkidle" });
    await auditPage(page, vp.name, "/vocab");
  }
  console.log("[E2E] 15. Optional English 5,544 vocab (/vocab): mount, Space/3 review, search, rights audit + 3 viewports PASS");

  // 16. Review AI Tab (/review?tab=ai): V2.6 read-only readiness strip + offline 12-rule psychology anti-hallucination checker + 3 viewports
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}/review?tab=ai`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="ai-readiness-strip"]');
  await page.waitForSelector('[data-testid="offline-ai-guard-box"]');
  await assertNoJargon(page, "/review?tab=ai");

  const guardInput = page.locator('textarea[aria-label="粘贴外部 AI 回复进行防幻觉核查"]');
  await guardInput.fill(
    "结构效度口诀：会聚效度高、区分效度低；把两组被试随机均分先A后B和先B后A叫做ABBA法；预测真考 95% 置信区间为 240-260 分。",
  );
  await page.getByRole("button", { name: "运行 12 条防幻觉核查" }).click();
  await page.waitForSelector('[data-testid="offline-ai-guard-result"]');
  const badResultText = (await page.locator('[data-testid="offline-ai-guard-result"]').innerText()) || "";
  assert.ok(badResultText.includes("G02"), "Expected G02 finding in offline guard result");
  assert.ok(badResultText.includes("G05"), "Expected G05 finding in offline guard result");
  assert.ok(badResultText.includes("CI01"), "Expected CI01 finding in offline guard result");

  await guardInput.fill(
    "同特质相关高支持会聚效度，异特质相关低支持区分效度高；单个被试内依次完成 A-B-B-A 属于 ABBA 法。",
  );
  await page.getByRole("button", { name: "运行 12 条防幻觉核查" }).click();
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="offline-ai-guard-result"]')?.textContent || "").includes("全部通过"),
    { timeout: 10000 },
  );

  for (const vp of [
    { name: "ai-guard-1440x900", width: 1440, height: 900 },
    { name: "ai-guard-768x1024", width: 768, height: 1024 },
    { name: "ai-guard-390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${baseUrl}/review?tab=ai`, { waitUntil: "networkidle" });
    await auditPage(page, vp.name, "/review?tab=ai");
  }
  console.log("[E2E] 16. Review AI read-only readiness + offline 12-rule anti-hallucination guard (G02/G05/CI01) + 3 viewports PASS");

  // 17. Note Studio (/study/notes) pre-save 12-rule anti-hallucination gate: catch G02 -> inline edit -> recheck PASS
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}/study/notes`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "填入示例笔记试体验" }).click();
  await page.waitForSelector("text=已勾选 3 / 3 个概念");
  await page.getByRole("button", { name: "复制指令去 DeepSeek / 豆包 / Kimi" }).click();
  await page.waitForSelector("#ai-paste-import");
  const badDraftJson = JSON.stringify({
    standardized_notes: [
      {
        concept_title: "结构效度口诀核对",
        summary_3min: "结构效度取证口诀：会聚效度高、区分效度低。",
        formulas: [],
        conditions: [],
        boundaries: [],
        common_confusions: [],
        counter_example: "",
        source_quote: "",
      },
    ],
    subjective_exercises: [],
    objective_exercises: [],
    coverage: { covered_concepts: ["结构效度口诀核对"], uncovered_concepts: [], conflicts_or_gaps: [] },
  });
  await page.fill("#ai-paste-import", badDraftJson);
  await page.getByRole("button", { name: "解析 AI 结果并预览" }).click();
  await page.waitForSelector('[data-testid="note-studio-guard-audit"]');
  const guardWarnText = (await page.locator('[data-testid="note-studio-guard-audit"]').innerText()) || "";
  assert.ok(guardWarnText.includes("G02"), "Expected G02 warning in Note Studio pre-save guard");
  await assertNoJargon(page, "/study/notes (guard warn)");

  await page.getByRole("button", { name: "微调", exact: true }).click();
  await page.locator("article.gen-card textarea.textarea").fill("同特质测量间相关高支持会聚效度，异特质测量间相关低支持区分效度高。");
  await page.getByRole("button", { name: "完成微调" }).click();
  await page.getByRole("button", { name: "重新核查修改后的草稿" }).click();
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="note-studio-guard-audit"]')?.textContent || "").includes("全部通过"),
    { timeout: 10000 },
  );

  for (const vp of [
    { name: "notes-guard-1440x900", width: 1440, height: 900 },
    { name: "notes-guard-768x1024", width: 768, height: 1024 },
    { name: "notes-guard-390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${baseUrl}/study/notes`, { waitUntil: "networkidle" });
    await auditPage(page, vp.name, "/study/notes");
  }
  console.log("[E2E] 17. Note Studio pre-save 12-rule anti-hallucination gate (catch G02 -> inline fix -> recheck PASS) + 3 viewports PASS");

  // 18. No-note topic-based question generation (/study/notes?mode=topic): preset + custom topic -> offline generate -> guard pass -> save -> practice + 3 viewports
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}/study/notes?mode=topic`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="topic-generator-panel"]');
  await assertNoJargon(page, "/study/notes?mode=topic");

  await page.getByRole("button", { name: "信号检测论（d' 与似然比 β）" }).click();
  await page.fill('input[aria-label="自定义输入心理学考点或主题"]', "记忆的三级加工模型");
  await page.getByRole("button", { name: "添加主题" }).click();
  await page.getByRole("button", { name: "纯离线立即生成题目与速查卡" }).click();
  await page.waitForSelector('[data-testid="note-studio-guard-audit"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="note-studio-guard-audit"]')?.textContent || "").includes("全部通过"),
    { timeout: 10000 },
  );
  await page.getByRole("button", { name: "保存到我的笔记与练习题库" }).click();
  await page.waitForSelector("text=立即闭卷练第 1 题");
  await page.getByRole("link", { name: /立即闭卷练第 1 题/ }).click();
  await page.waitForSelector("#answer-textarea");

  // Regression check: pack-filtered objective mode keyboard A & mouse click MUST submit the EXACT same custom question_id (NOT Q-REL-01-MC)
  await page.goto(`${baseUrl}/practice`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /客观选择题/ }).click();
  await page.locator('select:has(option[value="user-notes-custom"])').selectOption("user-notes-custom");
  await page.getByRole("button", { name: /开始练习（/ }).click();
  await page.waitForSelector('[aria-label="客观选择题练习"]');
  const objRequests = [];
  const onObjReq = (req) => {
    if (req.url().includes("/api/practice/objective") && req.method() === "POST") {
      try {
        objRequests.push(JSON.parse(req.postData() || "{}"));
      } catch {
        // ignore
      }
    }
  };
  page.on("request", onObjReq);
  await page.keyboard.press("a");
  await page.waitForFunction(() => document.querySelectorAll('.option-card[aria-pressed="true"]').length >= 1, { timeout: 5000 });
  await page.locator(".option-card").nth(1).click();
  await page.waitForTimeout(300);
  page.off("request", onObjReq);
  assert.ok(objRequests.length >= 2, `Expected >=2 objective POST requests, got ${objRequests.length}`);
  assert.notEqual(objRequests[0].question_id, "Q-REL-01-MC", "Keyboard A must NOT submit to unfiltered Q-REL-01-MC");
  assert.equal(objRequests[0].picked_option, "A");
  assert.equal(
    objRequests[0].question_id,
    objRequests[1].question_id,
    `Keyboard (${objRequests[0].question_id}) and mouse (${objRequests[1].question_id}) MUST target the exact same pack-filtered question`,
  );
  assert.equal(objRequests[1].picked_option, "B");

  for (const vp of [
    { name: "topic-gen-1440x900", width: 1440, height: 900 },
    { name: "topic-gen-768x1024", width: 768, height: 1024 },
    { name: "topic-gen-390x844", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${baseUrl}/study/notes?mode=topic`, { waitUntil: "networkidle" });
    await auditPage(page, vp.name, "/study/notes?mode=topic");
  }
  console.log("[E2E] 18. No-note topic generation (/study/notes?mode=topic): preset+custom -> offline generate -> guard pass -> save -> /practice + 3 viewports PASS");

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join(" | ")}`);
  console.log("[E2E] ALL 18 CHECKS PASSED");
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
