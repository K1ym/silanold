import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { describe, expect, it } from "vite-plus/test";

import { hasRetryableMemorySaveFailure, planSilanMemorySaveRetry } from "./memorySaveRetry.logic";

type Activity = NonNullable<SilanRunSummary["activity"]>[number];
const failedSave = (error: string): Activity => ({ kind: "tool", tool: "saveMemory", error });
const memory = (body: string, status: SilanMemoryEntry["status"] = "active") =>
  ({ body, status }) as unknown as SilanMemoryEntry;

describe("hasRetryableMemorySaveFailure", () => {
  it.each([
    [[failedSave("toolTimeout")], "completed", true],
    [[failedSave("invalidArguments")], "failed", true],
    [[failedSave("SqlError")], "completed", true],
    [[failedSave("toolTimeout")], "running", false],
    [[failedSave("recordingBlocked")], "completed", false],
    [[failedSave("offLimits")], "completed", false],
    [[failedSave("unconfirmedWebContent")], "completed", false],
    [[{ kind: "tool", tool: "searchNotes", error: "toolTimeout" } as Activity], "completed", false],
    [
      [{ kind: "memory", action: "record", memoryKind: "practical" } as Activity],
      "completed",
      false,
    ],
  ] as const)("activity %j in a %s run → %s", (activity, status, expected) => {
    expect(hasRetryableMemorySaveFailure({ status, activity: [...activity] })).toBe(expected);
  });
});

describe("planSilanMemorySaveRetry", () => {
  const spaceId = SilanSpaceId.make("space-home");

  it("records the user's own words as a stated fact in the active space or globally", () => {
    expect(
      planSilanMemorySaveRetry({ userText: "  团团三岁，我不吃香菜 ", spaceId, memories: [] }),
    ).toEqual({
      kind: "record",
      change: {
        action: "record",
        scope: { kind: "space", spaceId },
        kind: "fact",
        body: "团团三岁，我不吃香菜",
      },
    });
    expect(
      planSilanMemorySaveRetry({ userText: "I play badminton", spaceId: null, memories: [] }),
    ).toMatchObject({ kind: "record", change: { scope: { kind: "global" } } });
  });

  it("dedupes against an existing active or paused memory with the same text", () => {
    expect(
      planSilanMemorySaveRetry({
        userText: "I  play Badminton",
        spaceId: null,
        memories: [memory("i play badminton", "paused")],
      }),
    ).toEqual({ kind: "alreadySaved" });
    expect(
      planSilanMemorySaveRetry({
        userText: "I play badminton",
        spaceId: null,
        memories: [memory("I play badminton", "retracted")],
      }).kind,
    ).toBe("record");
  });

  it("offers nothing when there is no text to save", () => {
    expect(planSilanMemorySaveRetry({ userText: "   ", spaceId: null, memories: [] })).toEqual({
      kind: "unavailable",
    });
  });
});
