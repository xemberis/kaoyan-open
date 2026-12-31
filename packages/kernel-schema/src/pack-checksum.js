import { createHash } from "node:crypto";

export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return (
    "{" +
    keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",") +
    "}"
  );
}

export function computePackChecksum({ manifest, examScopes, concepts, questions, rubrics }) {
  const { checksum_sha256, ...metadata } = manifest;
  // JSON manifests omit absent properties, including an unset demo_placeholder.
  const manifestWithoutHash = Object.fromEntries(
    Object.entries(metadata).filter(([, value]) => value !== undefined),
  );
  const payload = stableStringify({ manifest: manifestWithoutHash, examScopes, concepts, questions, rubrics });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}
