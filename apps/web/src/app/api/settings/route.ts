import { NextResponse } from "next/server";
import { SettingsPatchSchema } from "@kaoyan-open/kernel-schema";
import { getDb, updateAppSettings, type AppRuntimeSettings } from "@kaoyan-open/app-core";
import { guardWriteRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guarded = await guardWriteRequest(request, SettingsPatchSchema);
  if (!guarded.ok) return guarded.response;
  try {
    const updated = updateAppSettings(
      getDb(),
      guarded.data as Partial<AppRuntimeSettings>,
    );
    return NextResponse.json({ ok: true, settings: updated });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "设置保存失败" },
      { status: 400 },
    );
  }
}
