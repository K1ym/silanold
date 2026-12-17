import type { SilanRunFailure } from "@t3tools/contracts/silan/protocol";

// Raw provider/runner text never reaches the UI as-is; these patterns only decide which plain
// sentence and recovery action to show.
const NETWORK_ERROR_PATTERN =
  /network[_ ]?unreachable|\boffline\b|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed|failed to fetch|\b50[234]\b|timed? ?out|connection (?:refused|lost|reset|closed|dropped)|socket hang up|network ?error|couldn't reach|could not reach/iu;

// Loopback hosts with an optional scheme and port: 127.x.x.x, localhost, [::1], 0.0.0.0.
const LOCAL_ADDRESS_PATTERN =
  /(?:https?:\/\/)?(?:127(?:\.\d{1,3}){3}|localhost|\[::1\]|0\.0\.0\.0)(?::\d{1,5})?(?:\/[^\s"'`)]*)?/giu;

export function isSilanNetworkErrorText(text: string | null | undefined): boolean {
  return typeof text === "string" && NETWORK_ERROR_PATTERN.test(text);
}

/** Replaces loopback addresses (`127.0.0.1:18080`, `localhost:3000`, `[::1]:8080`) with a plain label. */
export function scrubSilanLocalAddresses(text: string, replacement: string): string {
  return text.replace(LOCAL_ADDRESS_PATTERN, replacement);
}

// Failures the server may report for a dropped connection before it can tell them apart.
const OFFLINE_RECLASSIFIABLE: ReadonlySet<SilanRunFailure> = new Set([
  "modelFailed",
  "modelTimeout",
  "modelUnavailable",
  "modelOverloaded",
  "invalidResponse",
]);

/**
 * When this device has no network, a generic model failure is a connection problem; showing it
 * as a model error would send the user to settings for nothing.
 */
export function resolveSilanRunFailureKind(
  kind: SilanRunFailure,
  input: { readonly offline: boolean },
): SilanRunFailure {
  return input.offline && OFFLINE_RECLASSIFIABLE.has(kind) ? "networkError" : kind;
}
