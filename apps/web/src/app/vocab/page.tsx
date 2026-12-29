import { getDb, getVocabSnapshot } from "@kaoyan-open/app-core";
import { VocabClient } from "./VocabClient";

export const dynamic = "force-dynamic";

export default async function VocabPage() {
  const db = getDb();
  const initialData = getVocabSnapshot(db);
  return <VocabClient initialData={initialData as never} />;
}
