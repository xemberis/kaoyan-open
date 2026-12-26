import { NextResponse } from "next/server";
import type { ZodType } from "zod";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function verifyLocalOrigin(request: Request): NextResponse | null {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return NextResponse.json(
      { ok: false, error: "拒绝跨站写请求（Sec-Fetch-Site 校验未通过）" },
      { status: 403 },
    );
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const reqUrl = new URL(request.url);
      const hostHeader = request.headers.get("host");
      const expectedHost = hostHeader || reqUrl.host;
      if (
        !LOCAL_HOSTS.has(originUrl.hostname.toLowerCase()) ||
        originUrl.host !== expectedHost
      ) {
        return NextResponse.json(
          { ok: false, error: "拒绝跨站写请求（Origin 校验未通过）" },
          { status: 403 },
        );
      }
    } catch {
      return NextResponse.json(
        { ok: false, error: "拒绝非法 Origin 头" },
        { status: 403 },
      );
    }
  }

  return null;
}

export async function guardWriteRequest<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const csrfErr = verifyLocalOrigin(request);
  if (csrfErr) {
    return { ok: false, response: csrfErr };
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "请求体不是合法 JSON" },
        { status: 400 },
      ),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const pathStr = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return {
      ok: false,
      response: NextResponse.json(
        {
          ok: false,
          error: `参数校验失败（${pathStr}${first?.message ?? "格式无效"}）`,
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      ),
    };
  }

  return { ok: true, data: parsed.data };
}
