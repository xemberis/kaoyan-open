import type { ContentPackBundle } from "./types";

export function stableStringify(value: unknown): string;
export function computePackChecksum(bundle: ContentPackBundle): string;
