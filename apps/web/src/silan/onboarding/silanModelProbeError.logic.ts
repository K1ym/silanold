import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export type SilanModelProbeFailureKind =
  | "apiKeyRejected"
  | "modelNotFound"
  | "rateLimited"
  | "timeout"
  | "unreachable"
  | "unreadableReply"
  | "policy"
  | "generic";

// The server sends English detail text; match its wording and common HTTP/network terms so the
// UI can show a localized sentence instead of raw provider text.
const PATTERNS: ReadonlyArray<readonly [SilanModelProbeFailureKind, RegExp]> = [
  ["policy", /organization's provider policy|\bis off\. Turn it on\b/i],
  [
    "apiKeyRejected",
    /rejected the API key|\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|credentials/i,
  ],
  [
    "modelNotFound",
    /couldn't find model|doesn't offer model|couldn't find that model|model_not_found|no such model|\b404\b|not found/i,
  ],
  ["rateLimited", /rate-limit|rate limit|\b429\b|too many requests|quota/i],
  ["timeout", /took too long|timed? ?out|timeout|deadline/i],
  [
    "unreachable",
    /couldn't reach|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|getaddrinfo|fetch failed|network|socket|certificate|\bTLS\b|environment request failed/i,
  ],
  ["unreadableReply", /couldn't read|invalid streaming|returned no text|output limit|unexpected/i],
];

export function classifySilanModelProbeFailure(rawError: string): SilanModelProbeFailureKind {
  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(rawError)) return kind;
  }
  return "generic";
}

/** A localized, plain sentence for a failed model probe or model-list fetch; never raw provider text. */
export function describeSilanModelProbeFailure(
  rawError: string,
  input: { readonly modelId?: string },
  resolve: MessageResolver,
): string {
  const modelId = input.modelId?.trim();
  switch (classifySilanModelProbeFailure(rawError)) {
    case "policy":
      return resolve(msg("Your organization's settings don't allow this model endpoint."));
    case "apiKeyRejected":
      return resolve(msg("The service rejected this API key. Check the key and try again."));
    case "modelNotFound":
      return modelId
        ? resolve(
            msg(
              "This service doesn't offer the model {model}. Pick one from its model list or check the spelling.",
              { model: modelId },
            ),
          )
        : resolve(msg("This service couldn't find that model or address. Check the base URL."));
    case "rateLimited":
      return resolve(
        msg("The service is limiting requests right now. Wait a moment and try again."),
      );
    case "timeout":
      return resolve(msg("The model took too long to respond. Try again, or pick a faster model."));
    case "unreachable":
      return resolve(
        msg("Couldn't reach the service. Check the base URL and your network, then try again."),
      );
    case "unreadableReply":
      return resolve(
        msg(
          "The service replied in a format Silan couldn't read. Check the protocol and base URL.",
        ),
      );
    case "generic":
      return resolve(
        msg(
          "The model test didn't pass. Check the base URL, API key, and model ID, then try again.",
        ),
      );
  }
}
