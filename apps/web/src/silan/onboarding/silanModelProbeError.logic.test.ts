import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "../../i18n/messages";
import {
  classifySilanModelProbeFailure,
  describeSilanModelProbeFailure,
} from "./silanModelProbeError.logic";

const identity: MessageResolver = ((message: unknown) =>
  typeof message === "string" ? message : "") as MessageResolver;

describe("classifySilanModelProbeFailure", () => {
  it.each([
    ["api.openai.com rejected the API key: Incorrect API key provided", "apiKeyRejected"],
    ["api.example.com returned HTTP 403.", "apiKeyRejected"],
    ["api.openai.com couldn't find model gpt-x: The model does not exist", "modelNotFound"],
    ["api.openai.com doesn't offer model gpt-x. Pick one from its model list", "modelNotFound"],
    ["openrouter.ai is rate-limiting requests.", "rateLimited"],
    ["localhost:11434 took too long to respond.", "timeout"],
    ["Couldn't reach localhost:1234. Check the base URL and your connection.", "unreachable"],
    ["The environment request failed.", "unreachable"],
    ["api.example.com returned a reply Silan couldn't read.", "unreadableReply"],
    ["Your organization's provider policy turns off custom Silan model endpoints.", "policy"],
    ["api.example.com failed the model probe: weird upstream text", "generic"],
  ] as const)("classifies %j as %s", (raw, kind) => {
    expect(classifySilanModelProbeFailure(raw)).toBe(kind);
  });

  it("never echoes provider text into the message", () => {
    const text = describeSilanModelProbeFailure(
      "api.example.com failed the model probe: secret upstream detail",
      { modelId: "gpt-x" },
      identity,
    );
    expect(text).not.toContain("secret upstream detail");
    expect(text).not.toContain("api.example.com");
  });
});
