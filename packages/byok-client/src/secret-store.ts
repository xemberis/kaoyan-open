import fs from "node:fs";
import path from "node:path";

export const BYOK_SECRET_REL_PATH = path.join("data-local", "secrets", "byok.json");

export interface ByokSecretRecord {
  apiKey: string;
  updatedAt: number;
}

export function getByokSecretPath(repoRoot = process.cwd()): string {
  return path.resolve(repoRoot, BYOK_SECRET_REL_PATH);
}

export function loadByokSecret(repoRoot = process.cwd()): ByokSecretRecord | null {
  const filePath = getByokSecretPath(repoRoot);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as ByokSecretRecord;
    if (!raw || typeof raw.apiKey !== "string" || !raw.apiKey.trim()) return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveByokSecret(apiKey: string, repoRoot = process.cwd()): void {
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error("API Key 不能为空");
  const filePath = getByokSecretPath(repoRoot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    JSON.stringify({ apiKey: trimmed, updatedAt: Date.now() }, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
}

export function clearByokSecret(repoRoot = process.cwd()): void {
  const filePath = getByokSecretPath(repoRoot);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export function maskSecret(apiKey: string | null | undefined): string {
  if (!apiKey) return "未配置";
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function redactSecrets(text: string, secret?: string | null): string {
  let out = text;
  if (secret && secret.trim().length >= 4) {
    out = out.split(secret.trim()).join("[REDACTED_KEY]");
  }
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [REDACTED_KEY]");
  return out;
}
