import {
  getAppSettings,
  getByokStatus,
  getDb,
  getDiagnosticsSnapshot,
  getHealthSummary,
  listOptionalVocabPacks,
  listPacksFormatted,
} from "@kaoyan-open/app-core";
import { ToolsClient } from "./ToolsClient";

export const dynamic = "force-dynamic";

export default async function ToolsPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string }>;
}) {
  const sp = await searchParams;
  const db = getDb();
  const initialPacks = listPacksFormatted(db);
  const initialOptionalVocabPacks = listOptionalVocabPacks(db);
  const initialHealth = getHealthSummary(db);
  const initialByok = getByokStatus(db);
  const initialDiagnostics = getDiagnosticsSnapshot(db);
  const initialLastBackupAt = getAppSettings(db).last_backup_at ?? null;

  return (
    <ToolsClient
      initialSection={sp.section ?? null}
      initialPacks={initialPacks as never}
      initialOptionalVocabPacks={initialOptionalVocabPacks as never}
      initialClockOffset={initialHealth.clockOffsetHours}
      initialByok={initialByok as never}
      initialDiagnostics={initialDiagnostics as never}
      initialLastBackupAt={initialLastBackupAt}
    />
  );
}
