import { getDb, getPointTitleMap, getReviewSnapshot } from "@kaoyan-open/app-core";
import { ReviewClient } from "./ReviewClient";

export const dynamic = "force-dynamic";

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const sp = await searchParams;
  const db = getDb();
  const initialData = getReviewSnapshot(db);
  const initialPointTitles = getPointTitleMap(db);
  const validTabs = new Set(["queues", "wrongbook", "ledger", "checklist", "ai"]);
  const initialTab = sp.tab && validTabs.has(sp.tab) ? sp.tab : "queues";

  return (
    <ReviewClient
      initialData={initialData as never}
      initialPointTitles={initialPointTitles}
      initialTab={initialTab as "queues" | "wrongbook" | "ledger" | "checklist" | "ai"}
    />
  );
}
