export interface QuestionQrPayload {
  v: 1;
  packId: string;
  packVersion: string;
  questionId: string;
  rubricVersion: string;
  pointIds: string[];
}

export interface BatchQrPayload {
  v: 1;
  packId: string;
  packVersion: string;
  rubricVersion: string;
  questionIds: string[];
}

export interface BatchQrResolveResult {
  status:
    | "resolved"
    | "partial_sealed"
    | "sealed_locked"
    | "invalid_payload"
    | "pack_not_installed"
    | "version_mismatch"
    | "question_not_found";
  message: string;
  payload: BatchQrPayload | null;
  questions: Array<{
    pack_id: string;
    pack_version: string;
    question_id: string;
    rubric_version: string;
    stem: string;
    reference_answer: string;
  }>;
  blockedSealedCount: number;
  fallbackRequired: boolean;
}

export interface LocalQuestionIndexItem {
  pack_id: string;
  pack_version: string;
  question_id: string;
  rubric_version: string;
  role: "initial" | "sealed_variant" | "micro_check";
  stem: string;
  reference_answer: string;
  unlocked: boolean;
}

export interface QrResolveResult {
  status:
    | "resolved"
    | "sealed_locked"
    | "invalid_payload"
    | "pack_not_installed"
    | "version_mismatch"
    | "question_not_found";
  message: string;
  payload: QuestionQrPayload | null;
  question: {
    pack_id: string;
    pack_version: string;
    question_id: string;
    rubric_version: string;
    stem: string;
    reference_answer: string;
  } | null;
  fallbackRequired: boolean;
}

const PREFIX = "KYOPEN1";
const BATCH_PREFIX = "KYOPEN1B";

export function encodeBatchQrPayload(payload: BatchQrPayload): string {
  const safeFields = [
    payload.packId,
    payload.packVersion,
    payload.rubricVersion,
    ...payload.questionIds,
  ];
  for (const field of safeFields) {
    if (!field || /[|\r\n]/.test(field)) {
      throw new Error("批次二维码定位字段包含非法分隔符");
    }
    const lower = field.toLowerCase();
    if (lower.includes("answer") || lower.includes("user_id") || lower.includes("secret")) {
      throw new Error("二维码载荷禁止编码答案文本、用户身份或敏感字段");
    }
  }
  if (payload.questionIds.length === 0) {
    throw new Error("批次二维码至少需要包含一道题号");
  }
  return [
    BATCH_PREFIX,
    payload.packId,
    payload.packVersion,
    payload.rubricVersion,
    payload.questionIds.join(","),
  ].join("|");
}

export function decodeBatchQrPayload(raw: string): BatchQrPayload | null {
  const trimmed = raw.trim();
  const parts = trimmed.split("|");
  if (parts.length !== 5 || parts[0] !== BATCH_PREFIX) return null;
  const [, packId, packVersion, rubricVersion, qCsv] = parts;
  if (!packId || !packVersion || !rubricVersion) return null;
  const questionIds = qCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (questionIds.length === 0) return null;
  return {
    v: 1,
    packId,
    packVersion,
    rubricVersion,
    questionIds,
  };
}

export function resolveBatchQrLocally(
  rawPayload: string,
  installedPacks: Array<{ pack_id: string; pack_version: string; enabled: boolean }>,
  questionsIndex: LocalQuestionIndexItem[],
): BatchQrResolveResult {
  const parsed = decodeBatchQrPayload(rawPayload);
  if (!parsed) {
    return {
      status: "invalid_payload",
      message: "整卷二维码格式无法识别，请从下方选择本地题号手动核对。",
      payload: null,
      questions: [],
      blockedSealedCount: 0,
      fallbackRequired: true,
    };
  }

  const pack = installedPacks.find((p) => p.pack_id === parsed.packId && p.enabled);
  if (!pack) {
    return {
      status: "pack_not_installed",
      message: `本地尚未安装或未启用内容包「${parsed.packId}」，请先在全局工具挂载该包。`,
      payload: parsed,
      questions: [],
      blockedSealedCount: 0,
      fallbackRequired: true,
    };
  }

  if (pack.pack_version !== parsed.packVersion) {
    return {
      status: "version_mismatch",
      message: `卷面二维码指向版本 ${parsed.packVersion}，当前本地版本为 ${pack.pack_version}，已阻止错版定位；请从本地列表手动核对。`,
      payload: parsed,
      questions: [],
      blockedSealedCount: 0,
      fallbackRequired: true,
    };
  }

  const resolved: BatchQrResolveResult["questions"] = [];
  let blockedSealedCount = 0;
  for (const qid of parsed.questionIds) {
    const item = questionsIndex.find(
      (q) => q.pack_id === parsed.packId && q.question_id === qid,
    );
    if (!item) continue;
    if (item.role === "sealed_variant" && !item.unlocked) {
      blockedSealedCount += 1;
      continue;
    }
    resolved.push({
      pack_id: item.pack_id,
      pack_version: item.pack_version,
      question_id: item.question_id,
      rubric_version: item.rubric_version,
      stem: item.stem,
      reference_answer: item.reference_answer,
    });
  }

  if (resolved.length === 0 && blockedSealedCount > 0) {
    return {
      status: "sealed_locked",
      message: "本批二维码指向的题目均处于未到期密封保护状态，到达复测窗口前禁止提前查看。",
      payload: parsed,
      questions: [],
      blockedSealedCount,
      fallbackRequired: false,
    };
  }

  if (resolved.length === 0) {
    return {
      status: "question_not_found",
      message: `在内容包 ${parsed.packId} 中未找到本批题号，请改用本地列表手动核对。`,
      payload: parsed,
      questions: [],
      blockedSealedCount: 0,
      fallbackRequired: true,
    };
  }

  return {
    status: blockedSealedCount > 0 ? "partial_sealed" : "resolved",
    message:
      blockedSealedCount > 0
        ? `已离线定位本批 ${resolved.length} 道可见题（另有 ${blockedSealedCount} 道未到期密封题已自动屏蔽）。`
        : `已一次定位本卷全部 ${resolved.length} 道题与采分点，可直接逐题核对入账。`,
    payload: parsed,
    questions: resolved,
    blockedSealedCount,
    fallbackRequired: false,
  };
}

/**
 * Encode offline QR payload locating ONLY pack, version, question, rubric version and stable point IDs.
 * Explicitly NEVER encodes sealed answers or user identity.
 */
export function encodeQuestionQrPayload(payload: QuestionQrPayload): string {
  const safeFields = [
    payload.packId,
    payload.packVersion,
    payload.questionId,
    payload.rubricVersion,
    ...payload.pointIds,
  ];
  for (const field of safeFields) {
    if (!field || /[|\r\n]/.test(field)) {
      throw new Error("二维码定位字段包含非法分隔符");
    }
    const lower = field.toLowerCase();
    if (lower.includes("answer") || lower.includes("user_id") || lower.includes("secret")) {
      throw new Error("二维码载荷禁止编码答案文本、用户身份或敏感字段");
    }
  }
  return [
    PREFIX,
    payload.packId,
    payload.packVersion,
    payload.questionId,
    payload.rubricVersion,
    payload.pointIds.join(","),
  ].join("|");
}

export function decodeQuestionQrPayload(raw: string): QuestionQrPayload | null {
  const trimmed = raw.trim();
  const parts = trimmed.split("|");
  if (parts.length !== 6 || parts[0] !== PREFIX) return null;
  const [, packId, packVersion, questionId, rubricVersion, pointsCsv] = parts;
  if (!packId || !packVersion || !questionId || !rubricVersion) return null;
  const pointIds = pointsCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    v: 1,
    packId,
    packVersion,
    questionId,
    rubricVersion,
    pointIds,
  };
}

export function resolveQrLocally(
  rawPayload: string,
  installedPacks: Array<{ pack_id: string; pack_version: string; enabled: boolean }>,
  questionsIndex: LocalQuestionIndexItem[],
): QrResolveResult {
  const parsed = decodeQuestionQrPayload(rawPayload);
  if (!parsed) {
    return {
      status: "invalid_payload",
      message: "二维码格式无法识别或已损坏，请从下方选择本地已安装包与题号手动核对。",
      payload: null,
      question: null,
      fallbackRequired: true,
    };
  }

  const pack = installedPacks.find((p) => p.pack_id === parsed.packId && p.enabled);
  if (!pack) {
    return {
      status: "pack_not_installed",
      message: `本地尚未安装或未启用内容包「${parsed.packId}」，请先在全局工具挂载该包或从本地已安装包手查。`,
      payload: parsed,
      question: null,
      fallbackRequired: true,
    };
  }

  if (pack.pack_version !== parsed.packVersion) {
    return {
      status: "version_mismatch",
      message: `二维码指向版本 ${parsed.packVersion}，当前本地安装版本为 ${pack.pack_version}，已阻止错版定位；请从本地列表手动核对题号。`,
      payload: parsed,
      question: null,
      fallbackRequired: true,
    };
  }

  const item = questionsIndex.find(
    (q) => q.pack_id === parsed.packId && q.question_id === parsed.questionId,
  );
  if (!item) {
    return {
      status: "question_not_found",
      message: `在包 ${parsed.packId} 中未找到题号 ${parsed.questionId}，请改用本地题号选择。`,
      payload: parsed,
      question: null,
      fallbackRequired: true,
    };
  }

  if (item.role === "sealed_variant" && !item.unlocked) {
    return {
      status: "sealed_locked",
      message: "该题为未到期密封复测变式，在到达复测窗口前受离线保护，禁止提前查看题面与答案。",
      payload: parsed,
      question: null,
      fallbackRequired: false,
    };
  }

  return {
    status: "resolved",
    message: "已离线定位到本地题目与采分点。",
    payload: parsed,
    question: {
      pack_id: item.pack_id,
      pack_version: item.pack_version,
      question_id: item.question_id,
      rubric_version: item.rubric_version,
      stem: item.stem,
      reference_answer: item.reference_answer,
    },
    fallbackRequired: false,
  };
}
