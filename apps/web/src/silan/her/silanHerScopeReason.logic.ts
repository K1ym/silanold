import {
  deriveSilanMemoryScopeReason,
  type SilanMemoryEntry,
} from "@t3tools/contracts/silan/memory";

const SILAN_MEMORY_SCOPE_REASON_CODES = [
  "fictional_conversation_only",
  "candidate_third_party_claim",
  "candidate_sensitive_inference",
  "candidate_bot_proposal",
  "candidate_inferred",
  "global_working_rule",
  "global_user_stated",
  "global_cross_space",
  "space_scoped",
  "conversation_local",
  "bot_private",
  "bot_space_scoped",
] as const;

export type SilanMemoryScopeReasonCode = (typeof SILAN_MEMORY_SCOPE_REASON_CODES)[number];

const KNOWN_CODES: ReadonlySet<string> = new Set(SILAN_MEMORY_SCOPE_REASON_CODES);

function isScopeReasonCode(value: string): value is SilanMemoryScopeReasonCode {
  return KNOWN_CODES.has(value);
}

/**
 * The server's stored reason wins; older hosts omit it, so derive the same code locally.
 * Unknown codes return null so raw internal strings never reach the UI.
 */
export function resolveSilanMemoryScopeReason(
  entry: Pick<
    SilanMemoryEntry,
    "scope" | "status" | "origin" | "kind" | "sensitivity" | "tags" | "inferenceCategory"
  > & { readonly scopeReason?: string | undefined },
): SilanMemoryScopeReasonCode | null {
  const raw = entry.scopeReason?.trim() || deriveSilanMemoryScopeReason(entry);
  return isScopeReasonCode(raw) ? raw : null;
}

export type SilanMemoryExpiry =
  | { readonly kind: "expires"; readonly at: string }
  | { readonly kind: "expired"; readonly at: string };

export function describeSilanMemoryExpiry(
  expiresAt: string | null,
  nowMs: number,
): SilanMemoryExpiry | null {
  if (expiresAt === null) return null;
  const atMs = Date.parse(expiresAt);
  if (!Number.isFinite(atMs)) return null;
  return { kind: atMs <= nowMs ? "expired" : "expires", at: expiresAt };
}
