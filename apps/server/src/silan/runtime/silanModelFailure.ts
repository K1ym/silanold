import type { SilanModelError, SilanRunFailure } from "@t3tools/contracts/silan/protocol";

/**
 * Maps a provider error to the run failure the user sees. The four human categories
 * (overloaded, bad key, network, unknown model) get their own failures so the client can
 * explain them plainly instead of a generic "model error".
 */
export function classifySilanModelFailure(
  error: Pick<SilanModelError, "reason" | "status">,
): SilanRunFailure {
  switch (error.reason) {
    case "unconfigured":
      return "modelUnavailable";
    case "authenticationFailed":
      return "modelAuthFailed";
    case "modelNotFound":
      return "modelNotFound";
    case "rateLimited":
      // Anthropic reports "overloaded" as 529, which drivers group with rate limits.
      return error.status === 529 ? "modelOverloaded" : "rateLimited";
    case "protocolError":
    case "invalidToolCallArguments":
      return "invalidResponse";
    case "modelTimeout":
      return "modelTimeout";
    case "visionUnsupported":
      return "visionUnsupported";
    case "network_unreachable":
      return "networkError";
    case "transportError":
      if (error.status === undefined) return "networkError";
      if (error.status === 408) return "networkError";
      return error.status >= 500 ? "modelOverloaded" : "modelFailed";
    case "prematureEof":
      return "networkError";
    default:
      return "modelFailed";
  }
}

export type SilanModelErrorCode =
  | "network_unreachable"
  | "auth_failed"
  | "model_not_found"
  | "rate_limited"
  | "provider_error";

/**
 * Deterministic diagnostic error code for server logs, probes, and run errors,
 * keeping network/offline failures strictly distinct from auth, missing model,
 * rate-limit, and generic provider errors (NEW-05 / SILAN-032).
 */
export function classifySilanModelErrorCode(error: {
  readonly reason: SilanModelError["reason"];
  readonly status?: number | undefined;
}): SilanModelErrorCode {
  switch (error.reason) {
    case "network_unreachable":
    case "modelTimeout":
    case "prematureEof":
      return "network_unreachable";
    case "authenticationFailed":
      return "auth_failed";
    case "modelNotFound":
      return "model_not_found";
    case "rateLimited":
      return "rate_limited";
    case "transportError":
      return error.status === undefined || error.status === 408
        ? "network_unreachable"
        : "provider_error";
    default:
      return "provider_error";
  }
}
