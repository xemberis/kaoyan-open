import { getDb, getPrintBundle } from "@kaoyan-open/app-core";
import { PrintClient } from "./PrintClient";

export const dynamic = "force-dynamic";

export default async function PrintBookletPage({
  searchParams,
}: {
  searchParams: Promise<{
    filter?: string;
    pack_id?: string;
    error_tag?: string;
    max_minutes?: string;
    ids?: string;
  }>;
}) {
  const sp = await searchParams;
  const filter =
    sp.filter === "rewrite" ||
    sp.filter === "error_tag" ||
    sp.filter === "ids" ||
    sp.filter === "custom"
      ? sp.filter
      : "all";
  const packId = sp.pack_id || "all";
  const maxMinutes = sp.max_minutes ? Number(sp.max_minutes) : null;
  const ids = sp.ids ? sp.ids.split(",").map((s) => s.trim()).filter(Boolean) : undefined;

  const db = getDb();
  const initialData = getPrintBundle(db, {
    filter,
    packId: packId !== "all" ? packId : null,
    errorTag: sp.error_tag ?? null,
    ids,
    maxMinutes: Number.isFinite(maxMinutes) && (maxMinutes ?? 0) > 0 ? maxMinutes : null,
  });

  return (
    <PrintClient
      initialItems={initialData.items as never}
      initialBatchQrSvg={initialData.batchQrSvg ?? null}
      initialBatchQrMultiPack={Boolean(initialData.batchQrMultiPack)}
      initialAvailablePacks={initialData.availablePacks ?? []}
      initialPackId={packId}
      initialFilter={filter}
      initialErrorTag={sp.error_tag ?? ""}
      initialMaxMinutes={maxMinutes ?? 0}
    />
  );
}
