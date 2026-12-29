import { NextResponse } from "next/server";
import { getDb, getPrintBundle } from "@kaoyan-open/app-core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const filterParam = searchParams.get("filter");
  const filter =
    filterParam === "rewrite" ||
    filterParam === "error_tag" ||
    filterParam === "ids" ||
    filterParam === "custom"
      ? filterParam
      : "all";
  const errorTag = searchParams.get("error_tag");
  const packId = searchParams.get("pack_id");
  const idsParam = searchParams.get("ids");
  const ids = idsParam ? idsParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  const maxMinRaw = searchParams.get("max_minutes");
  const maxMinutes = maxMinRaw ? Number(maxMinRaw) : null;

  return NextResponse.json(
    getPrintBundle(getDb(), {
      filter,
      packId,
      errorTag,
      ids,
      maxMinutes: Number.isFinite(maxMinutes) && (maxMinutes ?? 0) > 0 ? maxMinutes : null,
    }),
  );
}
