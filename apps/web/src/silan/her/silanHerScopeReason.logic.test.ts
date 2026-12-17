import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  describeSilanMemoryExpiry,
  resolveSilanMemoryScopeReason,
} from "./silanHerScopeReason.logic";

const base = {
  scope: { kind: "global" },
  status: "active",
  origin: "userStated",
  kind: "fact",
  sensitivity: "standard",
} as const;

describe("resolveSilanMemoryScopeReason", () => {
  it.each([
    ["stored server reason", { ...base, scopeReason: "space_scoped" }, "space_scoped"],
    ["derived when the host omits it", base, "global_user_stated"],
    [
      "derived for an inferred candidate",
      { ...base, status: "candidate", origin: "silanInferred" },
      "candidate_inferred",
    ],
    [
      "space scope",
      { ...base, scope: { kind: "space", spaceId: SilanSpaceId.make("a".repeat(32)) } },
      "space_scoped",
    ],
    ["fictional tag", { ...base, tags: ["fictional"] }, "fictional_conversation_only"],
    ["unknown stored code hidden", { ...base, scopeReason: "internal_debug_code" }, null],
  ] as const)("%s", (_label, entry, expected) => {
    expect(resolveSilanMemoryScopeReason(entry as never)).toBe(expected);
  });
});

describe("describeSilanMemoryExpiry", () => {
  const now = Date.parse("2026-12-17T12:00:00.000Z");
  it.each([
    [null, null],
    ["not a date", null],
    ["2026-12-20T00:00:00.000Z", { kind: "expires", at: "2026-12-20T00:00:00.000Z" }],
    ["2026-12-01T00:00:00.000Z", { kind: "expired", at: "2026-12-01T00:00:00.000Z" }],
  ] as const)("%s", (expiresAt, expected) => {
    expect(describeSilanMemoryExpiry(expiresAt, now)).toEqual(expected);
  });
});
