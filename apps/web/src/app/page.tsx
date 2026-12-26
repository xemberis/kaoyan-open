import {
  getDb,
  getPointTitleMap,
  getReviewSnapshot,
  getTodaySnapshot,
} from "@kaoyan-open/app-core";
import { TodayClient } from "./TodayClient";

export const dynamic = "force-dynamic";

export default function TodayPage() {
  const db = getDb();
  const initialData = getTodaySnapshot(db);
  const initialReview = getReviewSnapshot(db);
  const initialPointTitles = getPointTitleMap(db);

  return (
    <TodayClient
      initialData={initialData as never}
      initialReview={initialReview as never}
      initialPointTitles={initialPointTitles}
    />
  );
}
