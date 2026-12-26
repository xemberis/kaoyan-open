import { NextResponse } from "next/server";
import { getDb, getPointTitleMap } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getDb();
  return NextResponse.json({ titles: getPointTitleMap(db) });
}
