import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanConversationTitle,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanMessageId,
  SilanSpaceId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
  filterAndGroupSilanTopics,
  resolveSilanRightPanelOpenAction,
  resolveSilanTopicMemories,
  summarizeSilanTopicUsage,
  togglePinnedTopicId,
  toggleSilanTopicDetailsItem,
} from "./SilanRightPanel.logic";

function makeConversation(id: string, title: string | null, updatedAt: string): SilanConversation {
  return {
    id: SilanConversationId.make(id),
    environmentId: EnvironmentId.make("env-1"),
    ownerScope: SilanScopeId.make("owner"),
    createdByPrincipalId: SilanPrincipalId.make("user-1"),
    lifecycle: "active",
    revision: SilanRevision.make(1),
    title: title ? SilanConversationTitle.make(title) : null,
    messageCount: NonNegativeInt.make(2),
    lastMessageAt: IsoDateTime.make(updatedAt),
    createdAt: IsoDateTime.make("2026-11-24T08:00:00.000Z"),
    updatedAt: IsoDateTime.make(updatedAt),
  };
}

function makeProposedWork(id: string, conversationId: string, title: string): SilanWork {
  return {
    id: SilanWorkId.make(id),
    environmentId: EnvironmentId.make("env-1"),
    conversationId: SilanConversationId.make(conversationId),
    ownerScope: SilanScopeId.make("owner"),
    principalId: SilanPrincipalId.make("silan"),
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make(title),
    goal: `${title} goal`,
    categories: ["write"],
    budget: 2,
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/work" },
    inputs: [],
    status: "proposed",
    expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
  };
}

describe("SilanRightPanel.logic", () => {
  it("groups pinned and recent topics, searches messages and tasks, and derives wait/work badges", () => {
    const convA = makeConversation("c-a", "Release checklist", "2026-11-24T10:00:00.000Z");
    const convB = makeConversation("c-b", "Auth token rotation", "2026-11-24T11:00:00.000Z");
    const convC = makeConversation("c-c", "Database migration", "2026-11-24T09:00:00.000Z");

    const pinnedIds = togglePinnedTopicId([], convC.id);
    expect(pinnedIds).toEqual(["c-c"]);

    const groupedAll = filterAndGroupSilanTopics({
      sources: [
        {
          conversation: convA,
          projectTitle: "Silan Web",
          messages: [{ content: "Check glibc 2.39 ceiling before tagging" }],
          runBusy: true,
        },
        {
          conversation: convB,
          projectTitle: "Auth Service",
          works: [
            makeProposedWork("00000000000000000000000000000001", "c-b", "Update JWT verifier"),
          ],
        },
        {
          conversation: convC,
          projectTitle: null,
          messages: [{ content: "SQLite WAL tuning notes" }],
        },
      ],
      pinnedIds,
      query: "",
    });

    expect(groupedAll.pinned.map((item) => item.conversation.id)).toEqual(["c-c"]);
    expect(groupedAll.recent.map((item) => [item.conversation.id, item.status])).toEqual([
      ["c-b", "wait"],
      ["c-a", "work"],
    ]);

    const searchedByMessage = filterAndGroupSilanTopics({
      sources: [
        {
          conversation: convA,
          messages: [{ content: "Check glibc 2.39 ceiling before tagging" }],
        },
        {
          conversation: convB,
          messages: [{ content: "Unrelated text" }],
        },
      ],
      pinnedIds: [],
      query: "glibc 2.39",
    });
    expect(searchedByMessage.recent.map((item) => item.conversation.id)).toEqual(["c-a"]);
  });

  it("never coerces missing costUsd to zero when summarizing topic usage", () => {
    const unpricedSilanRun: SilanRunSummary = {
      id: SilanRunId.make("run-1"),
      inputMessageId: SilanMessageId.make("msg-1"),
      status: "completed",
      failure: null,
      materialNames: [],
      usage: {
        modelCalls: NonNegativeInt.make(2),
        inputTokens: NonNegativeInt.make(8_000),
        outputTokens: NonNegativeInt.make(1_500),
        durationMs: NonNegativeInt.make(1_200),
      },
    };

    const delegatedWork: SilanWork = {
      ...makeProposedWork("00000000000000000000000000000002", "c-a", "Audit schema"),
      botId: SilanBotId.make("bot-audit"),
      status: "approved",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-99"),
        sourceRunId: SilanRunId.make("run-1"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4" as never,
        status: "executed",
        requestedAt: IsoDateTime.make("2026-11-24T10:00:00.000Z"),
        events: [],
        usage: {
          snapshot: {
            usedTokens: NonNegativeInt.make(42_000),
            maxTokens: NonNegativeInt.make(200_000),
            autoCompactThreshold: 160_000 as never,
            updatedAt: "2026-11-24T10:02:00.000Z",
          },
        },
      },
    };

    const unpricedSummary = summarizeSilanTopicUsage({
      silanLabel: "Silan",
      runs: [unpricedSilanRun],
      works: [delegatedWork],
      botNameById: new Map([["bot-audit", "Schema Guard"]]),
    });

    expect(unpricedSummary.totalCostUsd).toBeNull();
    expect(unpricedSummary.unpricedRunCount).toBe(2);
    expect(unpricedSummary.totalTokens).toBe(51_500);
    expect(unpricedSummary.contextWindow).toEqual({
      usedTokens: 42_000,
      maxTokens: 200_000,
      remainingTokens: 158_000,
      usedPercentage: 21,
      remainingPercentage: 79,
      autoCompactThreshold: 160_000,
      updatedAt: "2026-11-24T10:02:00.000Z",
    });
    expect(unpricedSummary.actors.map((a) => [a.label, a.costUsd, a.totalTokens])).toEqual([
      ["Silan", null, 9_500],
      ["Schema Guard", null, 42_000],
    ]);

    const pricedSilanRun: SilanRunSummary = {
      ...unpricedSilanRun,
      id: SilanRunId.make("run-2"),
      usage: {
        ...unpricedSilanRun.usage!,
        cachedInputTokens: NonNegativeInt.make(4_000),
        costUsd: 0.14 as never,
      },
    };
    const pricedSummary = summarizeSilanTopicUsage({
      silanLabel: "Silan",
      runs: [pricedSilanRun],
      works: [delegatedWork],
      botNameById: new Map([["bot-audit", "Schema Guard"]]),
    });
    expect(pricedSummary.totalCostUsd).toBeCloseTo(0.14, 5);
    expect(pricedSummary.cacheHitRate).toBeCloseTo(0.5, 5);
    expect(pricedSummary.actors[0]?.costUsd).toBeCloseTo(0.14, 5);
    expect(pricedSummary.actors[1]?.costUsd).toBeNull();
  });

  it("prevents hiding every section in the topic details card", () => {
    let current = DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY;
    current = toggleSilanTopicDetailsItem(current, "workspace");
    current = toggleSilanTopicDetailsItem(current, "deliverables");
    current = toggleSilanTopicDetailsItem(current, "understanding");
    current = toggleSilanTopicDetailsItem(current, "memoriesAndNotes");
    current = toggleSilanTopicDetailsItem(current, "bots");
    expect(current.usage).toBe(true);

    const attemptedAllOff = toggleSilanTopicDetailsItem(current, "usage");
    expect(attemptedAllOff.usage).toBe(true);
  });

  it("resolves right panel open action: restore surfaces, else open topic work, else open empty without auto-opening a note", () => {
    expect(
      resolveSilanRightPanelOpenAction({
        surfaceCount: 2,
        hasAssociatedWork: true,
      }),
    ).toBe("restore");

    expect(
      resolveSilanRightPanelOpenAction({
        surfaceCount: 1,
        hasAssociatedWork: false,
      }),
    ).toBe("restore");

    expect(
      resolveSilanRightPanelOpenAction({
        surfaceCount: 0,
        hasAssociatedWork: true,
      }),
    ).toBe("open-work");

    expect(
      resolveSilanRightPanelOpenAction({
        surfaceCount: 0,
        hasAssociatedWork: false,
      }),
    ).toBe("open-empty");
  });

  it("resolves topic memories from run.memoryUses and degrades gracefully for legacy topics", () => {
    const convId = SilanConversationId.make("c-topic");
    const otherConvId = SilanConversationId.make("c-other");
    const makeMem = (
      id: string,
      conversationId: SilanConversationId,
      body: string,
    ): SilanMemoryEntry => ({
      id: SilanMemoryId.make(id),
      lineageId: SilanMemoryId.make(id),
      environmentId: EnvironmentId.make("env-1"),
      ownerScope: SilanScopeId.make("owner"),
      conversationId,
      scope: { kind: "conversation", conversationId },
      author: { kind: "user", principalId: SilanPrincipalId.make("user-1") },
      revision: SilanRevision.make(1),
      summary: body,
      body,
      kind: "fact",
      origin: "userStated",
      status: "active",
      sensitivity: "standard",
      confirmed: true,
      pinned: false,
      source: null,
      evidenceQuote: null,
      reference: null,
      validFrom: IsoDateTime.make("2026-11-30T10:00:00.000Z"),
      validUntil: null,
      expiresAt: null,
      supersededBy: null,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: NonNegativeInt.make(0),
      lastUsedAt: null,
      createdAt: IsoDateTime.make("2026-11-30T10:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-11-30T10:00:00.000Z"),
    });

    const inTopicMem = makeMem("m-in-topic", convId, "Created in this topic");
    const otherTopicMem = makeMem("m-other", otherConvId, "Created in another topic");

    // New runs with server-recorded memoryUses show only real high-signal memory accesses.
    const fromServerUses = resolveSilanTopicMemories({
      runs: [
        {
          memoryUses: [
            {
              memoryId: SilanMemoryId.make("m-bg-l0"),
              layer: "L0",
              accessKind: "injected",
              summary: "Always reply briefly",
            },
            {
              memoryId: SilanMemoryId.make("m-cross"),
              layer: "L2",
              accessKind: "opened",
              summary: "Billing error E4092",
              quote: "Billing error E4092 means duplicate invoice",
              crossSpace: true,
              sourceSpaceId: SilanSpaceId.make("space-b"),
              sourceSpaceTitle: "Billing",
              createdAt: IsoDateTime.make("2026-11-29T10:00:00.000Z"),
            },
          ],
        },
      ],
      memories: [inTopicMem, otherTopicMem],
      conversationId: convId,
    });
    expect(fromServerUses.map((item) => item.id)).toEqual([SilanMemoryId.make("m-cross")]);
    expect(fromServerUses[0]?.crossSpace).toBe(true);
    expect(fromServerUses[0]?.sourceSpaceTitle).toBe("Billing");

    // Legacy topics without memoryUses fall back only to memories explicitly belonging to this conversation.
    const legacy = resolveSilanTopicMemories({
      runs: [{}],
      memories: [inTopicMem, otherTopicMem],
      conversationId: convId,
    });
    expect(legacy.map((item) => item.id)).toEqual([inTopicMem.id]);
  });
});
