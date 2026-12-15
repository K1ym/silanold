import type {
  SilanSidebarBotRow,
  SilanSidebarGroupRow,
  SilanSidebarHelpingItem,
} from "@t3tools/client-runtime/state/silan";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { describe, expect, it } from "vite-plus/test";

import {
  collectSilanSidebarPinnedItems,
  deriveSilanSidebarNotes,
  MAX_SIDEBAR_SPACE_NOTES,
  mergeSilanSidebarCompanions,
  partitionSilanSidebarCompanions,
} from "./silanSidebarSections.logic";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner:local");
const AUTHOR = { principalId: SilanPrincipalId.make("owner-1"), actor: "client" as const };

function makeBot(
  id: string,
  name: string,
  overrides: Partial<SilanSidebarBotRow> = {},
): SilanSidebarBotRow {
  return {
    id: SilanBotId.make(id),
    revision: SilanRevision.make(1),
    name,
    summary: "",
    avatar: { seed: id },
    tenancy: "temporary",
    lifecycle: "active",
    pinned: false,
    categoryId: null,
    sortOrder: 0,
    runnerLabel: "Codex",
    ringState: "idle",
    isBusy: false,
    subtitle: null,
    ...overrides,
  };
}

function makeGroupRow(
  id: string,
  title: string,
  overrides: Partial<SilanSidebarGroupRow> = {},
): SilanSidebarGroupRow {
  return {
    id: SilanBotGroupId.make(id),
    revision: SilanRevision.make(1),
    title,
    goal: null,
    conversationId: null,
    frontAvatar: { kind: "silan" },
    backAvatar: { kind: "silan" },
    ringState: "idle",
    runningBotIds: [],
    subtitle: {
      kind: "leadSummary",
      leadKind: "silan",
      leadBotName: null,
      memberCount: 2,
      goal: null,
    },
    ...overrides,
  };
}

function makeNoteSummary(input: {
  readonly id: string;
  readonly title: string;
  readonly spaceId?: string | null;
  readonly lifecycle?: SilanNotePage["lifecycle"];
  readonly kind?: "document" | "database";
  readonly parentId?: string | null;
  readonly pinned?: boolean;
  readonly favorite?: boolean;
  readonly updatedAt?: string;
}): SilanNotePage {
  const objectId = SilanWorkObjectId.make(input.id);
  return {
    id: objectId,
    kind: "note",
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    ...(input.spaceId === undefined
      ? {}
      : { spaceId: input.spaceId === null ? null : SilanSpaceId.make(input.spaceId) }),
    revision: SilanRevision.make(1),
    lifecycle: input.lifecycle ?? "active",
    readOnly: false,
    title: input.title,
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: input.updatedAt ?? "2026-11-24T12:00:00.000Z",
    createdBy: AUTHOR,
    updatedBy: AUTHOR,
    participants: [AUTHOR],
    fields: {
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.parentId !== undefined
        ? { parent_id: input.parentId === null ? null : SilanWorkObjectId.make(input.parentId) }
        : {}),
      ...(input.favorite !== undefined ? { favorite: input.favorite } : {}),
      ...(input.pinned ? { properties: { silan_pinned: "true" } } : {}),
    },
  };
}

function makeConversation(
  id: string,
  title: string,
  lifecycle: SilanConversation["lifecycle"] = "active",
): SilanConversation {
  return {
    id: SilanConversationId.make(id),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    createdByPrincipalId: AUTHOR.principalId,
    spaceId: null,
    title,
    messageCount: 1,
    lastMessageAt: "2026-11-24T14:00:00.000Z",
    createdAt: "2026-11-24T14:00:00.000Z",
    updatedAt: "2026-11-24T14:00:00.000Z",
    revision: SilanRevision.make(1),
    lifecycle,
  };
}

describe("silanSidebarSections.logic", () => {
  it("separates space-bound groups, permanent standalone groups, and temporary helpers", () => {
    const tmpBot = makeBot("bot-tmp", "Proofreader");
    const spaceGroup = makeGroupRow("grp-space", "Release crew");
    const standaloneGroup = makeGroupRow("grp-perm", "Migration crew");
    const orphanedSpaceGroup = makeGroupRow("grp-hidden-space", "Archived space crew");

    const helpingItems: ReadonlyArray<SilanSidebarHelpingItem> = [
      { kind: "temporaryBot", bot: tmpBot },
      { kind: "group", group: spaceGroup },
      { kind: "group", group: standaloneGroup },
      { kind: "group", group: orphanedSpaceGroup },
    ];

    const result = partitionSilanSidebarCompanions({
      helpingItems,
      groupSpaceIdById: new Map([
        [spaceGroup.id, "space-1"],
        [standaloneGroup.id, null],
        [orphanedSpaceGroup.id, "space-hidden"],
      ]),
      visibleSpaceIds: new Set(["space-1"]),
    });

    expect(result.spaceGroupsBySpaceId.get("space-1")).toEqual([spaceGroup]);
    expect(result.standaloneGroups).toEqual([standaloneGroup, orphanedSpaceGroup]);
    expect(result.temporaryBots).toEqual([tmpBot]);
  });

  it("derives up to 4 active core notes/databases per space, resolves subpage space ancestry, and excludes archived notes", () => {
    const summaries = new Map<SilanWorkObjectId, SilanNotePage>(
      [
        makeNoteSummary({
          id: "note-root-doc",
          title: "Release Spec",
          spaceId: "space-alpha",
          kind: "document",
          pinned: true,
          updatedAt: "2026-11-24T10:00:00.000Z",
        }),
        makeNoteSummary({
          id: "note-db",
          title: "Bug Tracker",
          spaceId: "space-alpha",
          kind: "database",
          updatedAt: "2026-11-24T15:00:00.000Z",
        }),
        makeNoteSummary({
          id: "note-3",
          title: "API Contract",
          spaceId: "space-alpha",
          updatedAt: "2026-11-24T14:00:00.000Z",
        }),
        makeNoteSummary({
          id: "note-4",
          title: "Rollout Checklist",
          spaceId: "space-alpha",
          updatedAt: "2026-11-24T13:00:00.000Z",
        }),
        makeNoteSummary({
          id: "note-subpage",
          title: "Subpage Details",
          spaceId: null,
          parentId: "note-root-doc",
          updatedAt: "2026-11-24T16:00:00.000Z",
        }),
        makeNoteSummary({
          id: "note-archived",
          title: "Old Draft",
          spaceId: "space-alpha",
          lifecycle: "archived",
          pinned: true,
        }),
      ].map((summary) => [summary.id, summary]),
    );

    const { pinnedNotes, bySpaceId } = deriveSilanSidebarNotes({ summaries });

    expect(pinnedNotes.map((n) => n.id)).toEqual(["note-root-doc"]);
    const alphaBucket = bySpaceId.get("space-alpha");
    expect(alphaBucket?.notes).toHaveLength(MAX_SIDEBAR_SPACE_NOTES);
    expect(alphaBucket?.totalCount).toBe(5);
    expect(alphaBucket?.overflowCount).toBe(1);
    expect(alphaBucket?.notes.map((n) => [n.id, n.kind])).toEqual([
      ["note-root-doc", "document"],
      ["note-db", "database"],
      ["note-3", "document"],
      ["note-4", "document"],
    ]);
  });

  it("collects cross-type pinned topics, notes, and companions and stays empty when nothing is pinned", () => {
    const convPinned = makeConversation("conv-1", "Weekly Architecture");
    const convGroup = makeConversation("conv-grp", "Group Thread");
    const convArchived = makeConversation("conv-arch", "Archived", "archived");
    const pinnedBot = makeBot("bot-pin", "Reviewer", { tenancy: "permanent", pinned: true });
    const idleBot = makeBot("bot-idle", "Helper", { tenancy: "permanent", pinned: false });

    expect(
      collectSilanSidebarPinnedItems({
        conversations: [convPinned],
        pinnedTopicIds: [],
        busyConversationIds: new Set(),
        pinnedNotes: [],
        bots: [idleBot],
      }),
    ).toEqual([]);

    const noteSummary = makeNoteSummary({
      id: "note-pin",
      title: "Q4 Metrics",
      kind: "database",
      favorite: true,
    });
    const { pinnedNotes } = deriveSilanSidebarNotes({
      summaries: new Map([[noteSummary.id, noteSummary]]),
    });

    const items = collectSilanSidebarPinnedItems({
      conversations: [convPinned, convGroup, convArchived],
      pinnedTopicIds: ["conv-1", "conv-grp", "conv-arch"],
      busyConversationIds: new Set([convPinned.id]),
      groupConversationIds: new Set([convGroup.id]),
      pinnedNotes,
      bots: [idleBot, pinnedBot],
    });

    expect(items.map((item) => item.key)).toEqual(["topic:conv-1", "note:note-pin", "bot:bot-pin"]);
    expect(items[0]).toMatchObject({ kind: "topic", title: "Weekly Architecture", busy: true });
  });

  it("merges standalone groups and bots into a single prioritized Companions list", () => {
    const idlePerm = makeBot("bot-idle", "Archivist", { tenancy: "permanent", ringState: "idle" });
    const waitingBot = makeBot("bot-wait", "Deployer", { tenancy: "permanent", ringState: "wait" });
    const busyGroup = makeGroupRow("grp-1", "Migration crew", {
      ringState: "work",
      runningBotIds: [waitingBot.id],
    });

    const merged = mergeSilanSidebarCompanions({
      standaloneGroups: [busyGroup],
      temporaryBots: [],
      categoryBots: [idlePerm, waitingBot],
    });

    expect(merged.map((entry) => entry.key)).toEqual([
      "bot:bot-wait",
      "group:grp-1",
      "bot:bot-idle",
    ]);
  });
});
