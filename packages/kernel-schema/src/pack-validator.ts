import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ContentPackBundle,
  ContentPackCounts,
  ContentPackManifest,
} from "./types";

export const SUPPORTED_SCHEMA_VERSION = "1.0.0";

export class PackValidationError extends Error {
  constructor(
    message: string,
    public readonly issues: string[] = [],
  ) {
    super(message);
    this.name = "PackValidationError";
  }
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => stableStringify(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
      .join(",") +
    "}"
  );
}

export function computePackCounts(
  bundle: Omit<ContentPackBundle, "manifest">,
): ContentPackCounts {
  const familyIds = new Set<string>();
  for (const c of bundle.concepts) {
    for (const f of c.family_ids) familyIds.add(f);
  }
  for (const q of bundle.questions) {
    familyIds.add(q.family_id);
  }
  const initial_questions = bundle.questions.filter(
    (q) => q.role === "initial",
  ).length;
  const sealed_variants = bundle.questions.filter(
    (q) => q.role === "sealed_variant",
  ).length;
  const micro_checks = bundle.questions.filter(
    (q) => q.role === "micro_check",
  ).length;
  return {
    exam_scopes: bundle.examScopes.length,
    concepts: bundle.concepts.length,
    question_families: familyIds.size,
    initial_questions,
    sealed_variants,
    micro_checks,
    total_questions: bundle.questions.length,
    rubric_points: bundle.rubrics.length,
  };
}

export function computePackChecksum(bundle: ContentPackBundle): string {
  const manifestWithoutHash: Omit<ContentPackManifest, "checksum_sha256"> = {
    pack_id: bundle.manifest.pack_id,
    pack_version: bundle.manifest.pack_version,
    schema_version: bundle.manifest.schema_version,
    subject_group: bundle.manifest.subject_group,
    title: bundle.manifest.title,
    optional_flag: bundle.manifest.optional_flag,
    ...(bundle.manifest.demo_placeholder !== undefined
      ? { demo_placeholder: bundle.manifest.demo_placeholder }
      : {}),
    license: bundle.manifest.license,
    source_note: bundle.manifest.source_note,
    counts: bundle.manifest.counts,
    rights: bundle.manifest.rights,
  };
  const payload = stableStringify({
    manifest: manifestWithoutHash,
    examScopes: bundle.examScopes,
    concepts: bundle.concepts,
    questions: bundle.questions,
    rubrics: bundle.rubrics,
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function loadPackBundleFromDir(packDir: string): ContentPackBundle {
  const readJson = <T>(fileName: string): T => {
    const filePath = path.join(packDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new PackValidationError(`内容包缺少必要文件: ${fileName}`, [
        `missing:${fileName}`,
      ]);
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  };
  return {
    manifest: readJson<ContentPackManifest>("manifest.json"),
    examScopes: readJson("exam-scopes.json"),
    concepts: readJson("concepts.json"),
    questions: readJson("questions.json"),
    rubrics: readJson("rubrics.json"),
  };
}

export function validateContentPack(
  bundle: ContentPackBundle,
  options: { verifyChecksum?: boolean } = {},
): { ok: true; checksum: string; counts: ContentPackCounts } {
  const verifyChecksum = options.verifyChecksum !== false;
  const issues: string[] = [];
  const m = bundle.manifest;

  if (!m || typeof m !== "object") {
    throw new PackValidationError("manifest 缺失或格式无效", ["manifest_invalid"]);
  }
  if (!m.pack_id || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(m.pack_id)) {
    issues.push("pack_id 格式无效");
  }
  if (!m.pack_version || !/^\d+\.\d+\.\d+/.test(m.pack_version)) {
    issues.push("pack_version 必须符合语义化版本");
  }
  if (m.schema_version !== SUPPORTED_SCHEMA_VERSION) {
    issues.push(
      `schema_version 不兼容：期望 ${SUPPORTED_SCHEMA_VERSION}，实际 ${String(m.schema_version)}`,
    );
  }
  if (!m.license || m.license.trim().length < 2) {
    issues.push("缺少明确的内容许可 (license)");
  }
  if (!m.source_note || m.source_note.trim().length < 4) {
    issues.push("缺少来源说明 (source_note)");
  }
  if (
    !m.rights ||
    typeof m.rights.allow_display !== "boolean" ||
    typeof m.rights.allow_in_app_forward !== "boolean" ||
    typeof m.rights.allow_external_processing !== "boolean" ||
    typeof m.rights.allow_training !== "boolean"
  ) {
    issues.push("分项权限 rights 字段不完整");
  }
  if (m.subject_group !== "psychology" && m.subject_group !== "english") {
    issues.push(`不支持的 subject_group: ${String(m.subject_group)}`);
  }

  const conceptIds = new Set<string>();
  for (const c of bundle.concepts) {
    if (!c.concept_id || conceptIds.has(c.concept_id)) {
      issues.push(`重复或空 concept_id: ${c.concept_id}`);
    }
    conceptIds.add(c.concept_id);
    if (!c.chapter || !c.title) {
      issues.push(`考点 ${c.concept_id} 缺少章节或标题定位`);
    }
    if (!c.quick_card?.evidence_locator) {
      issues.push(`考点 ${c.concept_id} 缺少证据定位`);
    }
  }

  const questionIds = new Set<string>();
  const stems = new Set<string>();
  for (const q of bundle.questions) {
    if (!q.question_id || questionIds.has(q.question_id)) {
      issues.push(`重复或空 question_id: ${q.question_id}`);
    }
    questionIds.add(q.question_id);
    if (!conceptIds.has(q.concept_id)) {
      issues.push(`题目 ${q.question_id} 引用了未知考点 ${q.concept_id}`);
    }
    if (!q.stem || !q.reference_answer) {
      issues.push(`题目 ${q.question_id} 题面或参考答案缺失`);
    }
    // Check stem/answer separation and deduplication
    const normalizedStem = q.stem.replace(/\s+/g, "").trim();
    if (stems.has(normalizedStem)) {
      issues.push(`检测到重复题面: ${q.question_id}`);
    }
    stems.add(normalizedStem);
    if (
      q.reference_answer.length > 20 &&
      q.stem.includes(q.reference_answer.slice(0, 20))
    ) {
      issues.push(`题目 ${q.question_id} 存在题答未分离风险`);
    }
    if (!q.provenance_type || !q.provenance_version) {
      issues.push(`题目 ${q.question_id} 缺少来源类型或版本`);
    }
  }

  for (const r of bundle.rubrics) {
    if (!questionIds.has(r.question_id)) {
      issues.push(`采分点 ${r.stable_point_id} 引用了未知题目 ${r.question_id}`);
    }
    if (!r.stable_point_id || !r.evidence_locator) {
      issues.push(`采分点 ${r.stable_point_id} 缺少稳定标识或依据定位`);
    }
    if (r.weight !== null && (typeof r.weight !== "number" || r.weight <= 0)) {
      issues.push(`采分点 ${r.stable_point_id} 权重必须为正数或 null`);
    }
  }

  const computedCounts = computePackCounts(bundle);
  for (const key of Object.keys(computedCounts) as Array<
    keyof ContentPackCounts
  >) {
    if (m.counts?.[key] !== computedCounts[key]) {
      issues.push(
        `manifest.counts.${key} 与实际条目不一致（声明 ${m.counts?.[key]}，实际 ${computedCounts[key]}）`,
      );
    }
  }

  const computedChecksum = computePackChecksum(bundle);
  if (verifyChecksum && m.checksum_sha256 !== computedChecksum) {
    issues.push(
      `内容包 SHA-256 校验失败（期望 ${computedChecksum.slice(0, 12)}...，实际 ${String(m.checksum_sha256).slice(0, 12)}...）`,
    );
  }

  if (issues.length > 0) {
    throw new PackValidationError(
      `内容包校验失败 (${issues.length} 项): ${issues[0]}`,
      issues,
    );
  }

  return { ok: true, checksum: computedChecksum, counts: computedCounts };
}
