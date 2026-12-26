import { NextResponse } from "next/server";
import { getDb, getReviewSnapshot } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getReviewSnapshot(getDb()));
}
