import { getDb, getNoteStudioSnapshot } from "@kaoyan-open/app-core";
import { NoteStudioClient } from "./NoteStudioClient";

export const dynamic = "force-dynamic";

export default async function StudyNotesPage({
  searchParams,
}: {
  searchParams: Promise<{ note_id?: string; mode?: string }>;
}) {
  const sp = await searchParams;
  const db = getDb();
  const initialData = getNoteStudioSnapshot(db);
  const initialMode = sp.mode === "topic" ? "topic" : "note";
  return (
    <NoteStudioClient
      initialData={initialData as never}
      initialNoteId={sp.note_id ?? null}
      initialMode={initialMode}
    />
  );
}
