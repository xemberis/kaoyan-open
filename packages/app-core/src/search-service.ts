import type Database from "better-sqlite3";
import { searchVisibleContent } from "@kaoyan-open/kernel-schema";
import { DEFAULT_USER_ALIAS, getEffectiveNow } from "./runtime";

export function searchWorkspace(
  db: Database.Database,
  query: string,
  userAlias = DEFAULT_USER_ALIAS,
) {
  const clock = getEffectiveNow(db);
  const result = searchVisibleContent(db, query, {
    userAlias,
    now: clock.now,
    limit: 12,
  });
  return {
    query: query.trim(),
    now: clock.now,
    ...result,
  };
}

/**
 * Lightweight single-SQL point title map replacing usePointTitles() -> /api/print/bundle.
 * Prefers initial-question rubric titles for readability.
 */
export function getPointTitleMap(db: Database.Database): Record<string, string> {
  const rows = db
    .prepare(
      `SELECT rp.stable_point_id, rp.title,
              CASE WHEN q.role = 'initial' THEN 0 ELSE 1 END AS role_rank
       FROM rubric_points rp
       JOIN question_items q ON q.question_id = rp.question_id
       JOIN content_packs p ON p.pack_id = q.pack_id
       WHERE p.enabled = 1
       ORDER BY role_rank ASC, rp.order_index ASC`,
    )
    .all() as Array<{ stable_point_id: string; title: string }>;

  const map: Record<string, string> = {};
  for (const r of rows) {
    if (!map[r.stable_point_id]) {
      map[r.stable_point_id] = r.title;
    }
  }
  return map;
}
