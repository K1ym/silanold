import { describe, expect, it } from "vite-plus/test";

import {
  groupSilanInboxBatches,
  normalizeSilanInboxBatchSelection,
  silanInboxBatchCandidate,
  toggleSilanInboxBatchSelection,
} from "./silanInboxBatch.logic";
import type { SilanInboxCard, SilanInboxCardButton } from "./silanInbox.types";

function card(
  key: string,
  options: {
    readonly bot?: string;
    readonly space?: string;
    readonly resource?: "sandboxDirectory" | "projectWorktree" | "mountedFolder";
    readonly labelKind?: SilanInboxCardButton["labelKind"];
    readonly status?: string;
    readonly category?: SilanInboxCard["category"];
  } = {},
): SilanInboxCard {
  const allow = {
    id: "approve",
    tone: "primary",
    labelKind: options.labelKind ?? "allow",
    mutation: {
      kind: "workDecision",
      action: "approve",
      conversationId: "c1",
      workId: `w-${key}`,
      expectedRevision: 1,
    },
  };
  return {
    key,
    category: options.category ?? "approve",
    actor: options.bot ? { kind: "bot", botId: options.bot, name: options.bot } : { kind: "silan" },
    space: options.space ? { spaceId: options.space, title: options.space } : null,
    work: {
      status: options.status ?? "proposed",
      resource: { kind: options.resource ?? "sandboxDirectory" },
    },
    actions: [allow],
  } as unknown as SilanInboxCard;
}

describe("silan inbox batch approval", () => {
  it.each([
    ["delete requests", card("a", { labelKind: "allowDelete" })],
    ["non-approval categories", card("a", { category: "accept" })],
    ["already approved tasks", card("a", { status: "approved" })],
  ])("never batches %s", (_name, input) => {
    expect(silanInboxBatchCandidate(input)).toBeNull();
  });

  it("groups by source, space, and risk tier, and drops groups of one", () => {
    const groups = groupSilanInboxBatches([
      card("a", { bot: "Ada", space: "S1" }),
      card("b", { bot: "Ada", space: "S1" }),
      card("c", { bot: "Ada", space: "S1", resource: "mountedFolder" }),
      card("d", { bot: "Ben", space: "S1" }),
      card("e", { bot: "Ada", space: "S2" }),
      card("f"),
      card("g"),
    ]);
    expect(groups.map((group) => [group.risk, group.cardKeys])).toEqual([
      ["sandbox", ["a", "b"]],
      ["sandbox", ["f", "g"]],
    ]);
    expect(groups[0]).toMatchObject({ sourceName: "Ada", spaceTitle: "S1" });
    expect(groups[1]).toMatchObject({ sourceName: null, spaceTitle: null });
  });

  it("keeps a selection inside one group and restarts it when another group is picked", () => {
    const groups = groupSilanInboxBatches([
      card("a", { bot: "Ada" }),
      card("b", { bot: "Ada" }),
      card("c", { bot: "Ben" }),
      card("d", { bot: "Ben" }),
    ]);
    const first = toggleSilanInboxBatchSelection([], "a", groups);
    const both = toggleSilanInboxBatchSelection(first, "b", groups);
    expect(both).toEqual(["a", "b"]);
    expect(toggleSilanInboxBatchSelection(both, "c", groups)).toEqual(["c"]);
    expect(toggleSilanInboxBatchSelection(both, "a", groups)).toEqual(["b"]);
    expect(normalizeSilanInboxBatchSelection(["gone", "a"], groups).cardKeys).toEqual(["a"]);
    expect(normalizeSilanInboxBatchSelection(["a", "c"], groups).cardKeys).toEqual(["a"]);
  });
});
