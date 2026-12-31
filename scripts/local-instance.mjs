import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function getDirectoryInstanceId(directory) {
  try {
    const stats = fs.statSync(directory, { bigint: true });
    if (!stats.isDirectory()) return null;
    // The native directory identity is stable across aliases and differs for a copied installation.
    const nativeIdentity = stats.ino === 0n
      ? fs.realpathSync.native(directory)
      : `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;
    return createHash("sha256").update("kaoyan-open-directory\0").update(nativeIdentity).digest("hex");
  } catch {
    return null;
  }
}

export function getLocalInstanceId(directory, databasePath, databaseCwd = process.cwd()) {
  const directoryId = getDirectoryInstanceId(directory);
  if (!directoryId) return null;

  // Keep the default in sync with getDefaultDbPath in kernel-schema. Relative overrides use the server cwd.
  const selectedPath = (databasePath || path.join(directory, "data-local", "kaoyan-open.sqlite")).trim();
  let dataTarget = selectedPath;
  if (selectedPath && selectedPath !== ":memory:") {
    dataTarget = path.resolve(databaseCwd, selectedPath);
    try {
      dataTarget = fs.realpathSync.native(dataTarget);
    } catch {
      // A selected database may not exist before first launch.
    }
  }

  return createHash("sha256")
    .update("kaoyan-open-instance\0")
    .update(JSON.stringify([directoryId, dataTarget]))
    .digest("hex");
}
