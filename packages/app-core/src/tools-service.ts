import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { getLocalInstanceId } from "../../../scripts/local-instance.mjs";
import {
  BYOK_PRESETS,
  auditAiAnalysisOutput,
  clearByokSecret,
  evaluateOutboundConsent,
  executeSingleTurnByok,
  loadByokSecret,
  maskSecret,
  saveByokSecret,
  testByokConnection,
  validateByokEndpoint,
} from "@kaoyan-open/byok-client";
import {
  SUPPORTED_SCHEMA_VERSION,
  applyRestoreBundle,
  computePackChecksum,
  computePackCounts,
  exportUserBundle,
  exportUserMarkdown,
  importContentPackFromBundle,
  listInstalledPacks,
  loadPackBundleFromDir,
  previewPackUpgradeDiff,
  previewRestoreBundle,
  rebuildContentFts,
  rebuildNotesFts,
  scanAndImportContentPacks,
  setContentPackEnabled,
  validateContentPack,
  type ContentPackBundle,
  type ExportBundle,
} from "@kaoyan-open/kernel-schema";
import {
  DEFAULT_USER_ALIAS,
  getAppSettings,
  getEffectiveNow,
  parseExamDateMs,
  resolveRepoRoot,
  syncMasteryLedger,
  updateAppSettings,
} from "./runtime";
import { DAY_MS, evaluateWindowState, resolveLatestJudgments } from "@kaoyan-open/scheduler-engine";

function readDiskBuildId(): string {
  try {
    const root = resolveRepoRoot();
    const candidates = [
      path.join(process.cwd(), ".next", "BUILD_ID"),
      path.join(root, "apps", "web", ".next", "BUILD_ID"),
      path.join(root, "app", "apps", "web", ".next", "BUILD_ID"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return fs.readFileSync(p, "utf8").trim() || "dev";
    }
  } catch {
    // ignore
  }
  return "dev";
}

// Captured once when the server process starts so stale servers are detectable after rebuilds
const SERVER_BUILD_ID = readDiskBuildId();

export function getHealthSummary(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const root = resolveRepoRoot();
  const packs = listInstalledPacks(db);
  const enabledPacks = packs.filter((p) => p.enabled === 1);
  const onlyDemoPack =
    enabledPacks.length > 0 &&
    enabledPacks.every((p) => p.demo_placeholder === 1);
  const noActivePack = enabledPacks.length === 0;
  const clock = getEffectiveNow(db);
  const settings = getAppSettings(db);

  // Lightweight sidebar rail summary (zero heavy recompute)
  const totalConcepts = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM concepts c
           JOIN content_packs p ON p.pack_id = c.pack_id
           WHERE p.enabled = 1`,
        )
        .get() as { c: number }
    )?.c ?? 0,
  );
  const practicedConcepts = Number(
    (
      db
        .prepare(
          `SELECT COUNT(DISTINCT a.concept_id) AS c
           FROM practice_attempts a
           JOIN concepts c ON c.concept_id = a.concept_id
           JOIN content_packs p ON p.pack_id = c.pack_id
           WHERE a.user_alias = ? AND p.enabled = 1`,
        )
        .get(userAlias) as { c: number }
    )?.c ?? 0,
  );
  const recoveredPoints = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM mastery_ledger l
           JOIN concepts c ON c.concept_id = l.concept_id
           JOIN content_packs p ON p.pack_id = c.pack_id
           WHERE l.user_alias = ? AND l.recovered_count > 0 AND p.enabled = 1`,
        )
        .get(userAlias) as { c: number }
    )?.c ?? 0,
  );
  const hasAttempt =
    Number(
      (
        db
          .prepare("SELECT COUNT(*) AS c FROM practice_attempts WHERE user_alias = ?")
          .get(userAlias) as { c: number }
      )?.c ?? 0,
    ) > 0;

  const schedRows = db
    .prepare(
      `SELECT s.window_start_at, s.window_end_at, s.status, s.sources_json
       FROM retest_schedules s
       JOIN concepts c ON c.concept_id = s.concept_id
       JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE s.user_alias = ? AND s.status IN ('scheduled','dispatched') AND p.enabled = 1`,
    )
    .all(userAlias) as Array<{
    window_start_at: number;
    window_end_at: number;
    status: string;
    sources_json: string;
  }>;
  let openRetestCount = 0;
  for (const s of schedRows) {
    const sources: string[] = JSON.parse(s.sources_json || "[]");
    if (!sources.includes("evidence_retest")) continue;
    const ws = evaluateWindowState(clock.now, Number(s.window_start_at), Number(s.window_end_at), s.status);
    if (ws === "open") openRetestCount += 1;
  }

  const rawJudgments = db
    .prepare(
      `SELECT j.judgment_id, j.attempt_id, j.stable_point_id, j.verdict,
              j.judge_source, j.supersedes_judgment_id, j.created_at
       FROM point_judgments j
       JOIN practice_attempts a ON a.attempt_id = j.attempt_id
       WHERE a.user_alias = ?`,
    )
    .all(userAlias) as Array<{
    judgment_id: string;
    attempt_id: string;
    stable_point_id: string;
    verdict: "hit" | "missed" | "pending";
    judge_source: "self_eval" | "verified_rubric" | "ocr_fix" | "regrade_override";
    supersedes_judgment_id: string | null;
    created_at: number;
  }>;
  const latestJudgments = resolveLatestJudgments(rawJudgments);
  const pendingCount = [...latestJudgments.values()].filter((j) => j.verdict === "pending").length;

  const activeScopeRow = db
    .prepare(
      `SELECT e.school_name FROM exam_scopes e
       JOIN content_packs p ON p.pack_id = e.pack_id
       WHERE p.enabled = 1 AND e.exam_scope_id = ? LIMIT 1`,
    )
    .get(settings.active_exam_scope_id) as { school_name: string } | undefined;
  const fallbackScopeRow = !activeScopeRow
    ? (db
        .prepare(
          `SELECT e.school_name FROM exam_scopes e
           JOIN content_packs p ON p.pack_id = e.pack_id
           WHERE p.enabled = 1 ORDER BY e.exam_scope_id ASC LIMIT 1`,
        )
        .get() as { school_name: string } | undefined)
    : undefined;

  const examDateMs = parseExamDateMs(settings.exam_date);
  const examDaysRemaining =
    examDateMs && Number.isFinite(examDateMs)
      ? Math.max(0, Math.ceil((examDateMs - clock.now) / DAY_MS))
      : null;

  const unpracticedConceptCount = Math.max(0, totalConcepts - practicedConcepts);
  const todayTaskCount = noActivePack
    ? 0
    : Math.min(settings.deload_max_items ?? 3, openRetestCount + unpracticedConceptCount);

  return {
    ok: true,
    app: "kaoyan-open",
    dbReady: true,
    portableMode: fs.existsSync(path.join(root, "PORTABLE_MANIFEST.json")),
    instanceId: getLocalInstanceId(root, db.name),
    buildId: SERVER_BUILD_ID,
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    dbUserVersion: Number(db.pragma("user_version", { simple: true }) || 0),
    packCount: packs.length,
    enabledPackCount: enabledPacks.length,
    onlyDemoPack,
    noActivePack,
    clockOffsetHours: clock.clockOffsetHours,
    now: clock.now,
    railSummary: {
      scopeName: activeScopeRow?.school_name ?? fallbackScopeRow?.school_name ?? "312 心理学统考",
      packTitles: enabledPacks.map((p) => p.title),
      totalConcepts,
      practicedConcepts,
      recoveredPoints,
      pendingCount,
      openRetestCount,
      todayTaskCount,
      examDaysRemaining,
      lastQuestionId: settings.last_question_id,
      onboardingDismissed: settings.onboarding_dismissed,
      hasAttempt,
    },
  };
}

export function listPacksFormatted(db: Database.Database) {
  return listInstalledPacks(db).map((p) => ({
    ...p,
    optional_flag: Boolean(p.optional_flag),
    demo_placeholder: Boolean(p.demo_placeholder),
    enabled: Boolean(p.enabled),
    counts: JSON.parse(p.counts_json),
    rights: JSON.parse(p.rights_json),
  }));
}

export function handlePackAction(
  db: Database.Database,
  body: {
    action: "scan" | "toggle" | "preview_diff" | "import";
    pack_id?: string;
    enabled?: boolean;
    bundle?: ContentPackBundle;
    autoComputeChecksum?: boolean;
  },
  repoRoot = resolveRepoRoot(),
) {
  if (body.action === "scan") {
    const result = scanAndImportContentPacks(db, path.join(repoRoot, "content-packs"));
    return {
      ok: true,
      ...result,
      packs: listPacksFormatted(db),
    };
  }

  if (body.action === "toggle" && body.pack_id) {
    const updated = setContentPackEnabled(db, body.pack_id, Boolean(body.enabled));
    return { ok: updated, pack_id: body.pack_id };
  }

  if (body.action === "preview_diff" && body.bundle) {
    const diff = previewPackUpgradeDiff(db, body.bundle);
    return { ok: true, diff };
  }

  if (body.action === "import" && body.bundle) {
    const bundle = body.bundle;
    if (body.autoComputeChecksum) {
      bundle.manifest.counts = computePackCounts(bundle);
      bundle.manifest.checksum_sha256 = computePackChecksum(bundle);
    }
    const diff = previewPackUpgradeDiff(db, bundle);
    const res = importContentPackFromBundle(db, bundle, {
      verifyChecksum: true,
      enabled: true,
    });
    return { ok: true, imported: res, diff };
  }

  throw new Error("未知的内容包管理操作");
}

export function exportUserBackupJson(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const clock = getEffectiveNow(db);
  const bundle = exportUserBundle(db, userAlias, clock.now);
  updateAppSettings(db, { last_backup_at: clock.now });
  return bundle;
}

export function exportUserBackupMarkdown(db: Database.Database, userAlias = DEFAULT_USER_ALIAS) {
  const clock = getEffectiveNow(db);
  return exportUserMarkdown(db, userAlias, clock.now);
}

export function handleRestoreAction(
  db: Database.Database,
  body: {
    action: "preview" | "apply";
    bundle: ExportBundle;
    excludeNoteIds?: string[];
    overwriteNewerNoteIds?: string[];
  },
  userAlias = DEFAULT_USER_ALIAS,
) {
  if (body.action === "apply") {
    const result = applyRestoreBundle(db, body.bundle, {
      userAlias,
      excludeNoteIds: body.excludeNoteIds,
      overwriteNewerNoteIds: body.overwriteNewerNoteIds,
    });
    if (result.applied) {
      const clock = getEffectiveNow(db);
      syncMasteryLedger(db, userAlias, clock.now);
    }
    return { ok: result.valid, ...result };
  }
  const preview = previewRestoreBundle(db, body.bundle, userAlias, body);
  return { ok: preview.valid, ...preview };
}

export function getByokStatus(
  db: Database.Database,
  repoRoot = resolveRepoRoot(),
  userAlias = DEFAULT_USER_ALIAS,
) {
  const settings = getAppSettings(db);
  const secret = loadByokSecret(repoRoot);
  const endpointCheck = validateByokEndpoint(settings.byok_endpoint_url);
  const concepts = db
    .prepare(
      `SELECT c.concept_id, c.title, c.chapter
       FROM concepts c JOIN content_packs p ON p.pack_id = c.pack_id
       WHERE p.enabled = 1 ORDER BY c.concept_id ASC`,
    )
    .all() as Array<{ concept_id: string; title: string; chapter: string }>;
  const notes = db
    .prepare(
      "SELECT note_id, concept_id, title, content FROM user_notes WHERE user_alias = ? ORDER BY updated_at DESC",
    )
    .all(userAlias) as Array<{
    note_id: string;
    concept_id: string | null;
    title: string;
    content: string;
  }>;

  return {
    enabled: settings.byok_enabled,
    offlineMode: settings.byok_offline_mode,
    provider: settings.byok_provider,
    endpointUrl: settings.byok_endpoint_url,
    endpointValid: endpointCheck.valid,
    isLocalLoopback: endpointCheck.isLocalLoopback,
    model: settings.byok_model,
    hasConfiguredKey: Boolean(secret?.apiKey),
    maskedKey: maskSecret(secret?.apiKey),
    presets: BYOK_PRESETS,
    concepts,
    notes,
  };
}

export async function handleByokAction(
  db: Database.Database,
  body: {
    action: "config" | "save_key" | "clear_key" | "test_connection" | "preview" | "run";
    enabled?: boolean;
    offlineMode?: boolean;
    provider?: string;
    endpointUrl?: string;
    model?: string;
    apiKey?: string;
    sourceType?: "content_pack" | "user_note";
    packId?: string;
    conceptIds?: string[];
    fields?: string[];
    payloadText?: string;
    userConfirmed?: boolean;
  },
  repoRoot = resolveRepoRoot(),
) {
  if (body.action === "config") {
    if (body.endpointUrl !== undefined) {
      const check = validateByokEndpoint(body.endpointUrl);
      if (!check.valid) {
        throw new Error(`端点安全校验未通过：${check.reason}`);
      }
    }
    const updated = updateAppSettings(db, {
      byok_enabled: body.enabled,
      byok_offline_mode: body.offlineMode,
      byok_provider: body.provider,
      byok_endpoint_url: body.endpointUrl,
      byok_model: body.model,
    });
    return { ok: true, enabled: updated.byok_enabled };
  }

  if (body.action === "save_key") {
    saveByokSecret(body.apiKey ?? "", repoRoot);
    const saved = loadByokSecret(repoRoot);
    return { ok: true, maskedKey: maskSecret(saved?.apiKey) };
  }

  if (body.action === "clear_key") {
    clearByokSecret(repoRoot);
    return { ok: true, maskedKey: "未配置" };
  }

  const settings = getAppSettings(db);

  if (body.action === "test_connection") {
    const ep = body.endpointUrl ?? settings.byok_endpoint_url;
    return await testByokConnection(ep, { repoRoot });
  }

  let packAllowExternal = body.sourceType === "user_note";
  let sourceLabel = "用户自有笔记";

  if (body.sourceType === "content_pack" && body.packId) {
    const pack = db
      .prepare("SELECT title, rights_json FROM content_packs WHERE pack_id = ?")
      .get(body.packId) as { title: string; rights_json: string } | undefined;
    if (pack) {
      sourceLabel = pack.title;
      const rights = JSON.parse(pack.rights_json) as {
        allow_external_processing?: boolean;
      };
      packAllowExternal = Boolean(rights.allow_external_processing);
    }
  }

  const commonReq = {
    byokEnabled: settings.byok_enabled,
    offlineMode: settings.byok_offline_mode,
    userConfirmed: Boolean(body.userConfirmed),
    contentPackAllowExternal: packAllowExternal,
    sourceLabel,
    conceptIds: body.conceptIds ?? [],
    selectedScope: settings.active_exam_scope_id,
    fields: body.fields ?? ["notes_text"],
    payloadText: body.payloadText ?? "",
    provider: settings.byok_provider,
    endpointUrl: settings.byok_endpoint_url,
    model: settings.byok_model,
  };

  if (body.action === "preview") {
    const secret = loadByokSecret(repoRoot);
    const decision = evaluateOutboundConsent({
      ...commonReq,
      hasConfiguredKey: Boolean(secret?.apiKey),
    });
    return { ok: true, ...decision };
  }

  if (body.action === "run") {
    const res = await executeSingleTurnByok(commonReq, { repoRoot });
    const guardAudit =
      res.executed && res.outputText ? auditAiAnalysisOutput(res.outputText) : null;
    return { ok: true, ...res, guardAudit };
  }

  throw new Error("未知 BYOK 操作");
}

export function getDiagnosticsSnapshot(
  db: Database.Database,
  repoRoot = resolveRepoRoot(),
) {
  const userVersion = Number(db.pragma("user_version", { simple: true }) || 0);
  const journalMode = String(db.pragma("journal_mode", { simple: true }) || "");
  const foreignKeys = Boolean(db.pragma("foreign_keys", { simple: true }));
  const migrations = db
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: number; name: string; applied_at: number }>;

  const count = (tbl: string) =>
    Number((db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number }).c);

  const dbPath = (db as unknown as { name?: string }).name || "";
  let dbSizeBytes = 0;
  if (dbPath && dbPath !== ":memory:" && fs.existsSync(dbPath)) {
    dbSizeBytes = fs.statSync(dbPath).size;
  }

  // Live SHA-256 verification of installed packs on disk
  const packsDir = path.join(repoRoot, "content-packs");
  const packVerifications: Array<{ pack_id: string; ok: boolean; detail: string }> = [];
  if (fs.existsSync(packsDir)) {
    for (const ent of fs.readdirSync(packsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(packsDir, ent.name);
      if (!fs.existsSync(path.join(dir, "manifest.json"))) continue;
      try {
        const bundle = loadPackBundleFromDir(dir);
        const res = validateContentPack(bundle, { verifyChecksum: true });
        packVerifications.push({
          pack_id: bundle.manifest.pack_id,
          ok: true,
          detail: `SHA-256 校验通过 (${res.checksum.slice(0, 12)}…)`,
        });
      } catch (err) {
        packVerifications.push({
          pack_id: ent.name,
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return {
    userVersion,
    journalMode,
    foreignKeys,
    dbSizeBytes,
    migrations,
    counts: {
      concepts: count("concepts"),
      questions: count("question_items"),
      rubrics: count("rubric_points"),
      attempts: count("practice_attempts"),
      judgments: count("point_judgments"),
      notes: count("user_notes"),
      reminders: count("point_reminders"),
      drafts: count("attempt_drafts"),
      tombstones: count("deletion_tombstones"),
      content_fts: count("content_fts"),
      notes_fts: count("notes_fts"),
    },
    packVerifications,
  };
}

export function runSafeCacheCleanFromTools(repoRoot = resolveRepoRoot()): {
  ok: boolean;
  removed: string[];
  skipped: string[];
} {
  const realRoot = fs.realpathSync(repoRoot);
  const targets = [path.join("tmp-test", "cache")];
  const removed: string[] = [];
  const skipped: string[] = [];

  for (const rel of targets) {
    const candidate = path.resolve(realRoot, rel);
    if (!fs.existsSync(candidate)) {
      skipped.push(rel);
      continue;
    }
    const lst = fs.lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      throw new Error(`拒绝清理符号链接目标: ${rel}`);
    }
    const realCand = fs.realpathSync(candidate);
    const relCheck = path.relative(realRoot, realCand);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error(`拒绝清理越界路径: ${rel}`);
    }
    fs.rmSync(realCand, { recursive: true, force: true });
    removed.push(rel);
  }
  return { ok: true, removed, skipped };
}

export function rebuildAllFtsIndexes(db: Database.Database) {
  rebuildContentFts(db);
  rebuildNotesFts(db);
  return { ok: true, message: "已重建 FTS5 全文检索索引（未到期密封变式保持严格隔离）。" };
}
