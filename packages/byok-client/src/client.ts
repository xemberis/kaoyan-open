import {
  buildByokMessages,
  evaluateOutboundConsent,
  validateByokEndpoint,
  type OutboundConsentRequest,
} from "./consent";
import { loadByokSecret, redactSecrets } from "./secret-store";

export interface ByokRunResult {
  executed: boolean;
  fallbackToLocal: boolean;
  outputText: string | null;
  degradedPlainText: boolean;
  sourceAnchor: string;
  error: string | null;
  reasons: string[];
  disclosure: ReturnType<typeof evaluateOutboundConsent>["disclosure"];
}

export interface ByokConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  endpointUrl: string;
  isLocalLoopback: boolean;
  modelsSample: string[];
  error: string | null;
}

export async function testByokConnection(
  endpointUrl: string,
  options: { repoRoot?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<ByokConnectionTestResult> {
  const ep = validateByokEndpoint(endpointUrl);
  if (!ep.valid) {
    return {
      ok: false,
      latencyMs: 0,
      endpointUrl,
      isLocalLoopback: false,
      modelsSample: [],
      error: ep.reason ?? "端点校验未通过",
    };
  }

  const secretRecord = loadByokSecret(options.repoRoot);
  if (!secretRecord?.apiKey && !ep.isLocalLoopback) {
    return {
      ok: false,
      latencyMs: 0,
      endpointUrl: ep.normalizedUrl,
      isLocalLoopback: false,
      modelsSample: [],
      error: "尚未配置 API Key，无法测试远端接口连通性。",
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const started = Date.now();
  const headers: Record<string, string> = {};
  if (secretRecord?.apiKey) {
    headers.Authorization = `Bearer ${secretRecord.apiKey}`;
  }

  try {
    const res = await fetchFn(`${ep.normalizedUrl}/models`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(options.timeoutMs ?? 8_000),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        latencyMs,
        endpointUrl: ep.normalizedUrl,
        isLocalLoopback: ep.isLocalLoopback,
        modelsSample: [],
        error: redactSecrets(`HTTP ${res.status}: ${text.slice(0, 160)}`, secretRecord?.apiKey),
      };
    }
    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{ id?: string }>;
    };
    const modelsSample = (json.data ?? [])
      .map((m) => String(m.id ?? ""))
      .filter(Boolean)
      .slice(0, 8);
    return {
      ok: true,
      latencyMs,
      endpointUrl: ep.normalizedUrl,
      isLocalLoopback: ep.isLocalLoopback,
      modelsSample,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      endpointUrl: ep.normalizedUrl,
      isLocalLoopback: ep.isLocalLoopback,
      modelsSample: [],
      error: redactSecrets(
        err instanceof Error ? err.message : String(err),
        secretRecord?.apiKey,
      ),
    };
  }
}

export async function executeSingleTurnByok(
  req: Omit<OutboundConsentRequest, "hasConfiguredKey">,
  options: {
    repoRoot?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    customMessages?: Array<{ role: "system" | "user"; content: string }>;
  } = {},
): Promise<ByokRunResult> {
  const secretRecord = loadByokSecret(options.repoRoot);
  const decision = evaluateOutboundConsent({
    ...req,
    hasConfiguredKey: Boolean(secretRecord?.apiKey),
  });

  const sourceAnchor =
    req.conceptIds.length > 0
      ? `[来源: ${req.sourceLabel} · ${req.conceptIds.join(", ")}]`
      : `[来源: ${req.sourceLabel}]`;

  if (!decision.allowed) {
    return {
      executed: false,
      fallbackToLocal: true,
      outputText: null,
      degradedPlainText: false,
      sourceAnchor,
      error: null,
      reasons: decision.reasons,
      disclosure: decision.disclosure,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = `${decision.disclosure.endpointUrl}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (secretRecord?.apiKey) {
    headers.Authorization = `Bearer ${secretRecord.apiKey}`;
  } else if (decision.disclosure.isLocalLoopback) {
    headers.Authorization = "Bearer local-ollama";
  }

  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: req.model,
        temperature: 0.2,
        messages: options.customMessages ?? buildByokMessages(req),
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      return {
        executed: false,
        fallbackToLocal: true,
        outputText: null,
        degradedPlainText: false,
        sourceAnchor,
        error: redactSecrets(
          `外部接口返回 HTTP ${response.status}: ${errBody.slice(0, 200)}`,
          secretRecord?.apiKey,
        ),
        reasons: ["外部模型调用失败，已自动回落至本地学习路径。"],
        disclosure: decision.disclosure,
      };
    }

    const rawText = await response.text();
    let content = "";
    let degradedPlainText = false;
    try {
      const json = JSON.parse(rawText) as {
        choices?: Array<{ message?: { content?: string }; text?: string }>;
        response?: string;
      };
      content =
        json.choices?.[0]?.message?.content ??
        json.choices?.[0]?.text ??
        json.response ??
        "";
    } catch {
      // Graceful plain-text degradation for small/non-standard local models
      content = rawText.trim();
      degradedPlainText = true;
    }

    const cleaned = redactSecrets(content.trim(), secretRecord?.apiKey);
    const withAnchor = cleaned.includes("[来源:")
      ? cleaned
      : `${cleaned}\n\n${sourceAnchor}`;

    return {
      executed: true,
      fallbackToLocal: false,
      outputText: withAnchor,
      degradedPlainText,
      sourceAnchor,
      error: null,
      reasons: [],
      disclosure: decision.disclosure,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      executed: false,
      fallbackToLocal: true,
      outputText: null,
      degradedPlainText: false,
      sourceAnchor,
      error: redactSecrets(rawMsg, secretRecord?.apiKey),
      reasons: ["网络不可达或请求超时，已自动回落至本地离线路径。"],
      disclosure: decision.disclosure,
    };
  }
}
