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

export interface MultiPackBatchQrGroup {
  packId: string;
  packVersion: string;
  questionIds: string[];
}

export interface MultiPackBatchQrPayload {
  v: 2;
  groups: MultiPackBatchQrGroup[];
}

export interface BatchQrResolveResult {
  status:
    | "resolved"
    | "partial_sealed"
    | "partial_missing"
    | "sealed_locked"
    | "invalid_payload"
    | "pack_not_installed"
    | "version_mismatch"
    | "question_not_found";
  message: string;
  payload: BatchQrPayload | null;
  multiPackPayload?: MultiPackBatchQrPayload | null;
  warnings?: string[];
  missingQuestionIds?: string[];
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
const MULTI_BATCH_PREFIX = "KYOPEN2B";

function assertSafeQrToken(field: string, label: string, extraForbidden?: RegExp): void {
  if (!field || /[|\r\n]/.test(field) || (extraForbidden && extraForbidden.test(field))) {
    throw new Error(`${label}包含非法分隔符`);
  }
  const lower = field.toLowerCase();
  if (lower.includes("answer") || lower.includes("user_id") || lower.includes("secret")) {
    throw new Error("二维码载荷禁止编码答案文本、用户身份或敏感字段");
  }
}

export function encodeMultiPackBatchQrPayload(payload: MultiPackBatchQrPayload): string {
  if (!payload.groups || payload.groups.length === 0) {
    throw new Error("跨包批次二维码至少需要包含一个内容包分组");
  }
  const segments: string[] = [];
  for (const g of payload.groups) {
    assertSafeQrToken(g.packId, "跨包二维码包标识", /[;:@,]/);
    assertSafeQrToken(g.packVersion, "跨包二维码版本号", /[;:@,]/);
    if (!g.questionIds || g.questionIds.length === 0) {
      throw new Error("跨包二维码分组至少需要包含一道题号");
    }
    for (const qid of g.questionIds) {
      assertSafeQrToken(qid, "跨包二维码题号", /[;:@,]/);
    }
    segments.push(`${g.packId}@${g.packVersion}:${g.questionIds.join(",")}`);
  }
  return `${MULTI_BATCH_PREFIX}|${segments.join(";")}`;
}

export function decodeMultiPackBatchQrPayload(raw: string): MultiPackBatchQrPayload | null {
  const trimmed = raw.trim();
  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx < 0) return null;
  const prefix = trimmed.slice(0, pipeIdx);
  if (prefix !== MULTI_BATCH_PREFIX) return null;
  const body = trimmed.slice(pipeIdx + 1);
  if (!body || body.includes("|")) return null;

  const rawSegments = body.split(";").filter(Boolean);
  if (rawSegments.length === 0) return null;
  const groups: MultiPackBatchQrGroup[] = [];
  for (const seg of rawSegments) {
    const colonIdx = seg.indexOf(":");
    if (colonIdx <= 0) return null;
    const header = seg.slice(0, colonIdx);
    const qCsv = seg.slice(colonIdx + 1);
    const atIdx = header.indexOf("@");
    if (atIdx <= 0 || atIdx === header.length - 1) return null;
    const packId = header.slice(0, atIdx).trim();
    const packVersion = header.slice(atIdx + 1).trim();
    const questionIds = qCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!packId || !packVersion || questionIds.length === 0) return null;
    groups.push({ packId, packVersion, questionIds });
  }
  return { v: 2, groups };
}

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
  const multiParsed = decodeMultiPackBatchQrPayload(rawPayload);
  if (multiParsed) {
    const resolved: BatchQrResolveResult["questions"] = [];
    const warnings: string[] = [];
    const missingPacks: string[] = [];
    const mismatchPacks: string[] = [];
    const missingQuestionIds: string[] = [];
    let blockedSealedCount = 0;

    for (const group of multiParsed.groups) {
      const pack = installedPacks.find((p) => p.pack_id === group.packId && p.enabled);
      if (!pack) {
        missingPacks.push(group.packId);
        warnings.push(`内容包「${group.packId}」尚未安装或未启用`);
        continue;
      }
      if (pack.pack_version !== group.packVersion) {
        mismatchPacks.push(group.packId);
        warnings.push(
          `内容包「${group.packId}」版本不一致（卷面 ${group.packVersion}，本地 ${pack.pack_version}）`,
        );
        continue;
      }
      for (const qid of group.questionIds) {
        const item = questionsIndex.find(
          (q) => q.pack_id === group.packId && q.question_id === qid,
        );
        if (!item) {
          missingQuestionIds.push(qid);
          continue;
        }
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
    }

    if (resolved.length === 0) {
      if (blockedSealedCount > 0) {
        return {
          status: "sealed_locked",
          message: "本批跨包二维码指向的题目均处于未到期密封保护状态，到达复测窗口前禁止提前查看。",
          payload: null,
          multiPackPayload: multiParsed,
          warnings,
          questions: [],
          blockedSealedCount,
          fallbackRequired: false,
        };
      }
      if (mismatchPacks.length > 0) {
        return {
          status: "version_mismatch",
          message: `跨包二维码版本不匹配：${warnings.join("；")}；请改用本地列表手动核对。`,
          payload: null,
          multiPackPayload: multiParsed,
          warnings,
          questions: [],
          blockedSealedCount: 0,
          fallbackRequired: true,
        };
      }
      if (missingPacks.length > 0) {
        return {
          status: "pack_not_installed",
          message: `本地尚未安装或未启用跨包二维码对应的内容包：${warnings.join("；")}。`,
          payload: null,
          multiPackPayload: multiParsed,
          warnings,
          questions: [],
          blockedSealedCount: 0,
          fallbackRequired: true,
        };
      }
      return {
        status: "question_not_found",
        message: "在已启用内容包中未找到本批跨包题号，请改用本地列表手动核对。",
        payload: null,
        multiPackPayload: multiParsed,
        warnings,
        questions: [],
        blockedSealedCount: 0,
        fallbackRequired: true,
      };
    }

    const extraParts: string[] = [];
    if (blockedSealedCount > 0) {
      extraParts.push(`另有 ${blockedSealedCount} 道未到期密封题已自动屏蔽`);
    }
    if (missingQuestionIds.length > 0) {
      const missMsg = `另有 ${missingQuestionIds.length} 道题未在本地找到（${missingQuestionIds.join(", ")}）`;
      warnings.push(missMsg);
      extraParts.push(missMsg);
    }
    if (warnings.length > 0 && missingQuestionIds.length === 0) {
      extraParts.push(`部分内容包跳过：${warnings.join("；")}`);
    }
    const status =
      blockedSealedCount > 0
        ? "partial_sealed"
        : missingQuestionIds.length > 0 || warnings.length > 0
          ? "partial_missing"
          : "resolved";
    return {
      status,
      message:
        extraParts.length > 0
          ? `已离线定位跨包 ${resolved.length} 道可见题（${extraParts.join("；")}）。`
          : `已一次离线定位跨包整卷全部 ${resolved.length} 道题与采分点，可直接逐题核对入账。`,
      payload: null,
      multiPackPayload: multiParsed,
      warnings,
      missingQuestionIds,
      questions: resolved,
      blockedSealedCount,
      fallbackRequired: false,
    };
  }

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

  // KYOPEN1B records the first question's rubric. Later questions can use other rubrics.
  const first = questionsIndex.find(
    (q) => q.pack_id === parsed.packId && q.question_id === parsed.questionIds[0],
  );
  if (first && (first.role !== "sealed_variant" || first.unlocked) &&
      first.rubric_version !== parsed.rubricVersion) {
    return {
      status: "version_mismatch",
      message: "卷面首题的采分规则版本与本机不同，请从本地列表核对当前版本。",
      payload: parsed,
      questions: [],
      blockedSealedCount: 0,
      fallbackRequired: true,
    };
  }

  const resolved: BatchQrResolveResult["questions"] = [];
  const missingQuestionIds: string[] = [];
  let blockedSealedCount = 0;
  for (const qid of parsed.questionIds) {
    const item = questionsIndex.find(
      (q) => q.pack_id === parsed.packId && q.question_id === qid,
    );
    if (!item) {
      missingQuestionIds.push(qid);
      continue;
    }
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

  const extraNotes: string[] = [];
  const warnings: string[] = [];
  if (blockedSealedCount > 0) {
    extraNotes.push(`另有 ${blockedSealedCount} 道未到期密封题已自动屏蔽`);
  }
  if (missingQuestionIds.length > 0) {
    const missMsg = `另有 ${missingQuestionIds.length} 道题未在本地找到（${missingQuestionIds.join(", ")}）`;
    warnings.push(missMsg);
    extraNotes.push(missMsg);
  }
  const status =
    blockedSealedCount > 0
      ? "partial_sealed"
      : missingQuestionIds.length > 0
        ? "partial_missing"
        : "resolved";

  return {
    status,
    message:
      extraNotes.length > 0
        ? `已离线定位本批 ${resolved.length} 道可见题（${extraNotes.join("；")}）。`
        : `已一次定位本卷全部 ${resolved.length} 道题与采分点，可直接逐题核对入账。`,
    payload: parsed,
    warnings,
    missingQuestionIds,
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

  if (item.rubric_version !== parsed.rubricVersion) {
    return {
      status: "version_mismatch",
      message: "这张卷面的采分规则版本与本机不同，请从本地列表核对当前版本。",
      payload: parsed,
      question: null,
      fallbackRequired: true,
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
