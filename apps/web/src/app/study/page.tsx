import { getDb, getStudySnapshot } from "@kaoyan-open/app-core";
import { StudyClient } from "./StudyClient";

export const dynamic = "force-dynamic";

export default async function StudyPage({
  searchParams,
}: {
  searchParams: Promise<{ concept_id?: string; view?: string; focus?: string; from?: string; return_qid?: string }>;
}) {
  const sp = await searchParams;
  const db = getDb();
  const initialData = getStudySnapshot(db);

  return (
    <StudyClient
      initialData={initialData as never}
      initialConceptId={sp.concept_id ?? sp.focus ?? null}
      initialView={sp.view === "map" ? "map" : "study"}
      initialFrom={sp.from ?? null}
      initialReturnQid={sp.return_qid ?? null}
    />
  );
}
