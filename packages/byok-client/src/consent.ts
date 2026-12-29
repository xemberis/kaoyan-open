import { BYOK_PRESETS } from "./presets";

export interface EndpointValidationResult {
  valid: boolean;
  isLocalLoopback: boolean;
  normalizedUrl: string;
  reason: string | null;
}

const PRIVATE_OR_METADATA_IP_RE =
  /^(?:169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.0\.0\.0$|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

/**
 * Security check for BYOK endpoints:
 * - Allows ONLY https:// public endpoints OR explicit local loopback http://127.0.0.1 / http://localhost.
 * - Blocks file://, ftp://, non-local http://, URL credentials, cloud metadata & private LAN IPs.
 */
export function validateByokEndpoint(rawUrl: string): EndpointValidationResult {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) {
    return { valid: false, isLocalLoopback: false, normalizedUrl: "", reason: "端点 URL 不能为空" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, isLocalLoopback: false, normalizedUrl: "", reason: "端点 URL 格式无效" };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      isLocalLoopback: false,
      normalizedUrl: "",
      reason: "端点 URL 禁止内嵌账号或密码",
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      isLocalLoopback: false,
      normalizedUrl: "",
      reason: "端点 URL 禁止附带查询参数或片段（请将密钥填入独立密钥框）",
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === "127.0.0.1" || host === "localhost" || host === "[::1]";

  if (parsed.protocol === "http:") {
    if (!isLocal) {
      return {
        valid: false,
        isLocalLoopback: false,
        normalizedUrl: "",
        reason: "非本机端点必须使用 https://（仅本机 127.0.0.1 / localhost 允许 http://）",
      };
    }
  } else if (parsed.protocol !== "https:") {
    return {
      valid: false,
      isLocalLoopback: false,
      normalizedUrl: "",
      reason: `不支持的协议 ${parsed.protocol}，仅允许 https:// 或本机 http://127.0.0.1`,
    };
  }

  if (!isLocal && PRIVATE_OR_METADATA_IP_RE.test(host)) {
    return {
      valid: false,
      isLocalLoopback: false,
      normalizedUrl: "",
      reason: `已拦截内网或元数据地址 (${host})`,
    };
  }

  return {
    valid: true,
    isLocalLoopback: isLocal,
    normalizedUrl: trimmed.replace(/\/+$/, ""),
    reason: null,
  };
}

export interface TokenCostEstimate {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostLabel: string;
}

export function estimateTokensAndCost(
  payloadText: string,
  endpointUrl: string,
  provider: string,
): TokenCostEstimate {
  const cjkChars = (payloadText.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const otherChars = Math.max(0, payloadText.length - cjkChars);
  const inputTokens = Math.max(1, Math.ceil(cjkChars * 0.7 + otherChars / 4) + 120);
  const outputTokens = Math.min(800, Math.max(200, Math.round(inputTokens * 0.6)));

  const ep = validateByokEndpoint(endpointUrl);
  if (ep.isLocalLoopback) {
    return {
      estimatedInputTokens: inputTokens,
      estimatedOutputTokens: outputTokens,
      estimatedCostLabel: "本机模型 · 约 ¥0.00（仅消耗本机算力）",
    };
  }

  const preset =
    BYOK_PRESETS.find((p) => p.provider.toLowerCase() === provider.toLowerCase()) ??
    BYOK_PRESETS[0];
  const cny =
    (inputTokens / 1000) * preset.estInputCnyPer1kTokens +
    (outputTokens / 1000) * preset.estOutputCnyPer1kTokens;
  return {
    estimatedInputTokens: inputTokens,
    estimatedOutputTokens: outputTokens,
    estimatedCostLabel: `约 ¥${cny.toFixed(4)}（估算仅供参考，以服务商实扣为准）`,
  };
}

export interface OutboundConsentRequest {
  byokEnabled: boolean;
  offlineMode: boolean;
  hasConfiguredKey: boolean;
  userConfirmed: boolean;
  contentPackAllowExternal: boolean;
  sourceLabel: string;
  conceptIds: string[];
  selectedScope: string;
  fields: string[];
  payloadText: string;
  provider: string;
  endpointUrl: string;
  model: string;
}

export function buildByokMessages(req: {
  sourceLabel: string;
  conceptIds: string[];
  selectedScope: string;
  payloadText: string;
}): Array<{ role: "system" | "user"; content: string }> {
  const anchorTag =
    req.conceptIds.length > 0
      ? `[来源: ${req.sourceLabel} | 考点: ${req.conceptIds.join(", ")} | 范围: ${req.selectedScope}]`
      : `[来源: ${req.sourceLabel} | 范围: ${req.selectedScope}]`;
  return [
    {
      role: "system",
      content:
        "你是心理学考研本地工具的单轮辅助助手。只依据用户提供的文本整理核心概念、成立条件、易混点与自检要点，每条结论末尾附行内来源锚点，严禁编造外部真题或贩卖焦虑。",
    },
    {
      role: "user",
      content: `${anchorTag}\n\n${req.payloadText}`,
    },
  ];
}

export interface OutboundConsentDecision {
  allowed: boolean;
  fallbackToLocal: boolean;
  reasons: string[];
  disclosure: {
    conceptIds: string[];
    selectedScope: string;
    fields: string[];
    charCount: number;
    provider: string;
    endpointUrl: string;
    isLocalLoopback: boolean;
    model: string;
    costBearer: string;
    contentPackAllowExternal: boolean;
    userConfirmed: boolean;
    estimate: TokenCostEstimate;
    rawMessages: Array<{ role: "system" | "user"; content: string }>;
  };
}

export function evaluateOutboundConsent(
  req: OutboundConsentRequest,
): OutboundConsentDecision {
  const reasons: string[] = [];
  const ep = validateByokEndpoint(req.endpointUrl);

  if (!req.byokEnabled) {
    reasons.push("BYOK 默认关闭，当前未启用外部模型调用。");
  }
  if (req.offlineMode && !ep.isLocalLoopback) {
    reasons.push("当前处于离线模式，已回落至本地学习路径。");
  }
  if (!ep.valid) {
    reasons.push(`端点安全校验未通过：${ep.reason}`);
  }
  if (!req.contentPackAllowExternal) {
    reasons.push(
      `内容来源「${req.sourceLabel}」的外部处理权限为禁止（allow_external_processing=false），按权利交集拒绝外发。`,
    );
  }
  if (!req.userConfirmed) {
    reasons.push("用户尚未对本次外发概念、字段、字符量与费用承担做出明示确认。");
  }
  if (!req.hasConfiguredKey && !ep.isLocalLoopback) {
    reasons.push("本机受控存储尚未配置自有 API Key。");
  }
  if (req.payloadText.trim().length === 0) {
    reasons.push("待发送内容为空。");
  }

  const estimate = estimateTokensAndCost(req.payloadText, req.endpointUrl, req.provider);
  const rawMessages = buildByokMessages(req);
  const allowed = reasons.length === 0;

  return {
    allowed,
    fallbackToLocal: !allowed,
    reasons,
    disclosure: {
      conceptIds: req.conceptIds,
      selectedScope: req.selectedScope,
      fields: req.fields,
      charCount: req.payloadText.length,
      provider: req.provider,
      endpointUrl: ep.valid ? ep.normalizedUrl : req.endpointUrl,
      isLocalLoopback: ep.isLocalLoopback,
      model: req.model,
      costBearer: ep.isLocalLoopback
        ? "调用本机模型服务，不向第三方付费"
        : "由使用者自有外部模型服务商账户承担费用（本项目不收费）",
      contentPackAllowExternal: req.contentPackAllowExternal,
      userConfirmed: req.userConfirmed,
      estimate,
      rawMessages,
    },
  };
}
