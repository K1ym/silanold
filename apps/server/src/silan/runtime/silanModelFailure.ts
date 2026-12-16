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
