import { getDb, getPracticeSnapshot } from "@kaoyan-open/app-core";
import { PracticeClient } from "./PracticeClient";

export const dynamic = "force-dynamic";

export default async function PracticePage({
  searchParams,
}: {
  searchParams: Promise<{ question_id?: string; schedule_id?: string; mode?: string; from?: string }>;
}) {
  const sp = await searchParams;
  const db = getDb();
  const initialData = getPracticeSnapshot(db, {
    questionId: sp.question_id ?? null,
    scheduleId: sp.schedule_id ?? null,
  });

  return (
    <PracticeClient
      initialData={initialData as never}
      initialQuestionId={sp.question_id ?? null}
      initialScheduleId={sp.schedule_id ?? null}
      initialPracticeMode={sp.mode === "objective" ? "objective" : "subjective"}
      initialFrom={sp.from ?? null}
    />
  );
}
