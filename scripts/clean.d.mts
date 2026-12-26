export declare const WHITELIST_CACHES: string[];
export declare function safeCleanCaches(
  repoRoot?: string,
  targets?: string[],
): { removed: string[]; skipped: string[] };
