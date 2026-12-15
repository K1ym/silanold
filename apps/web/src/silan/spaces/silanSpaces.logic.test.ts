import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry, SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyProposalReceiptToPrefs,
  applySpaceCreationMounts,
  buildSilanSpacesView,
  resolveSilanConversationMount,
  computeMountSharingMap,
  EMPTY_SILAN_SPACE_PREFS,
  executeSpaceDialogSubmit,
  filterLinkableSpaceItems,
  filterMountableProjects,
  partitionSilanSidebarSpacesAndTopics,
  patchSpaceRouteSearch,
  resolveConversationSpaceProposal,
  resolveSilanSeedSpaceInitialTitle,
  resolveSilanSpaceSealTone,
  resolveSilanTopicDisplayTitle,
  resolveSpaceActiveTab,
  resolveSpaceDelegationMountState,
  resolveSpaceDialogFromSearch,
  resolveSpaceNoteIconPath,
  resolveSpacePageLoadState,
  shortenSilanDisplayPath,
  shouldSubmitSpaceTitleOnKeyDown,
  SILAN_SPACE_SEAL_TONES,
  SILAN_SPACE_WORKFLOWS_ENABLED,
  stageCreateSpaceLocalFolder,
  validateSpaceRouteSearch,
} from "./silanSpaces.logic";
import { hasSpecificPierreIconForFileName } from "../../pierre-icons";
import { getSilanSpaceMonogram } from "./silanSpacesQuery";

const envId = EnvironmentId.make("env-space-test");
const scopeId = SilanScopeId.make("scope-1");
const principalId = SilanPrincipalId.make("owner-1");

function makeConversation(
  id: string,
  title: string,
  updatedAt: string,
  spaceId: SilanSpaceId | null = null,
): SilanConversation {
  return {
    id: SilanConversationId.make(id),
    environmentId: envId,
    ownerScope: scopeId,
    createdByPrincipalId: principalId,
    spaceId,
    title,
    messageCount: 3,
    lastMessageAt: updatedAt,
    createdAt: updatedAt,
    updatedAt,
    revision: SilanRevision.make(1),
    lifecycle: "active",
  };
}

function makeMount(
  mountId: string,
  spaceId: SilanSpaceId,
  projectId: ProjectId,
  repoTitle: string,
  workspaceRoot: string,
  sortOrder = 0,
): SilanSpaceMount {
  return {
    id: SilanSpaceMountId.make(mountId),
    environmentId: envId,
    ownerScope: scopeId,
    spaceId,
    revision: SilanRevision.make(1),
    kind: "project",
    projectId,
    label: null,
    isDefault: sortOrder === 0,
    sortOrder,
    repoTitle,
    workspaceRoot,
    status: "ready",
    missing: false,
    createdAt: "2026-11-25T08:00:00.000Z",
    updatedAt: "2026-11-25T08:00:00.000Z",
  };
}

function makeSpaceEntry(
  overrides: Partial<SilanSpaceEntry> & { readonly id: SilanSpaceId; readonly title: string },
): SilanSpaceEntry {
  return {
    environmentId: envId,
    ownerScope: scopeId,
    authorPrincipalId: principalId,
    revision: SilanRevision.make(1),
    goal: "默认一句话目标",
    progressSummary: "已完成核心链路验证",
    blocker: null,
    nextStep: "补齐走查截图",
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: "2026-11-25T08:00:00.000Z",
    updatedAt: "2026-11-25T08:00:00.000Z",
    mounts: [],
    ...overrides,
  };
}

describe("silanSpaces.logic", () => {
  it("hides workflows tab in Silan 1 route validation and partitions Slice A spaces vs loose topics", () => {
    expect(SILAN_SPACE_WORKFLOWS_ENABLED).toBe(false);
    expect(validateSpaceRouteSearch({ tab: "workflows", dialog: "mount" })).toEqual({
      dialog: "mount",
    });
    expect(validateSpaceRouteSearch({ tab: "companions" })).toEqual({
      tab: "companions",
    });
    expect(validateSpaceRouteSearch({ tab: "unknown", dialog: "invalid" })).toEqual({});

    // A27: active tab resolution & URL sync patching
    expect(resolveSpaceActiveTab(undefined)).toBe("overview");
    expect(resolveSpaceActiveTab("topics")).toBe("topics");
    expect(resolveSpaceActiveTab("notes")).toBe("notes");
    expect(resolveSpaceActiveTab("companions")).toBe("companions");
    expect(resolveSpaceActiveTab("workflows")).toBe("overview");

    expect(patchSpaceRouteSearch({ environmentId: envId }, { tab: "notes" })).toEqual({
      environmentId: envId,
      tab: "notes",
    });
    expect(
      patchSpaceRouteSearch({ environmentId: envId, tab: "notes" }, { tab: "overview" }),
    ).toEqual({
      environmentId: envId,
    });
    expect(
      patchSpaceRouteSearch({ environmentId: envId, tab: "topics" }, { tab: "workflows" }),
    ).toEqual({
      environmentId: envId,
    });

    // A09: URL-controlled dialog resolution & clearing while preserving tab and environment
    expect(resolveSpaceDialogFromSearch({})).toBeNull();
    expect(resolveSpaceDialogFromSearch({ dialog: "mount" })).toBe("mount");
    expect(resolveSpaceDialogFromSearch({ dialog: "edit" })).toBe("edit");
    expect(
      patchSpaceRouteSearch({ environmentId: envId, tab: "companions" }, { dialog: "mount" }),
    ).toEqual({
      environmentId: envId,
      tab: "companions",
      dialog: "mount",
    });
    expect(
      patchSpaceRouteSearch(
        { environmentId: envId, tab: "companions", dialog: "mount" },
        { dialog: null },
      ),
    ).toEqual({
      environmentId: envId,
      tab: "companions",
    });

    const firmwareSpaceId = SilanSpaceId.make("space-firmware");
    const convInSpace = makeConversation(
      "conv-1",
      "固件串口协议核对",
      "2026-11-25T08:10:00.000Z",
      firmwareSpaceId,
    );
    const looseConv = makeConversation(
      "conv-2",
      "周末咖啡豆推荐",
      "2026-11-25T08:20:00.000Z",
      null,
    );

    const spaces = buildSilanSpacesView({
      entries: [
        makeSpaceEntry({
          id: firmwareSpaceId,
          title: "桌面机械臂控制器",
          goal: "打通串口闭环与限位保护",
          mounts: [],
        }),
      ],
      prefs: EMPTY_SILAN_SPACE_PREFS,
    });

    expect(spaces).toHaveLength(1);
    expect(spaces[0]?.mountProjectIds).toEqual([]);
    expect(resolveSpaceDelegationMountState(spaces[0]!.mountProjectIds)).toEqual({
      kind: "unmounted",
    });

    const partitioned = partitionSilanSidebarSpacesAndTopics({
      spaces,
      conversations: [convInSpace, looseConv],
      busyConversationIds: new Set([convInSpace.id]),
    });

    expect(partitioned.activeSpaces).toHaveLength(1);
    expect(partitioned.activeSpaces[0]?.title).toBe("桌面机械臂控制器");
    expect(partitioned.activeSpaces[0]?.topicCount).toBe(1);
    expect(partitioned.activeSpaces[0]?.ringState).toBe("work");
    expect(partitioned.otherTopics.map((t) => t.id)).toEqual([looseConv.id]);

    // Group-owned conversations must never leak into Other topics or space topic children.
    const groupConvLoose: SilanConversation = {
      ...looseConv,
      id: SilanConversationId.make("conv-group-loose"),
      title: "不知道",
    };
    const groupConvInSpace: SilanConversation = {
      ...convInSpace,
      id: SilanConversationId.make("conv-group-space"),
      title: "空间里的群",
    };
    const withoutGroupConvs = partitionSilanSidebarSpacesAndTopics({
      spaces,
      conversations: [convInSpace, looseConv, groupConvLoose, groupConvInSpace],
      busyConversationIds: new Set([convInSpace.id]),
      groups: [{ conversationId: groupConvLoose.id }, { conversationId: groupConvInSpace.id }],
    });
    expect(withoutGroupConvs.otherTopics.map((t) => t.id)).toEqual([looseConv.id]);
    expect(withoutGroupConvs.activeSpaces[0]?.topicCount).toBe(1);
    expect(
      withoutGroupConvs.activeSpaces[0]?.activeChildren.some(
        (child) => child.key === `space-conv:${groupConvInSpace.id}`,
      ),
    ).toBe(false);
  });

  it("computes many-to-many repository sharing across spaces and filters mountable repos", () => {
    const sharedRepo = ProjectId.make("proj-shared-core");
    const extraRepo = ProjectId.make("proj-docs");
    const spaceAId = SilanSpaceId.make("space-a");
    const spaceBId = SilanSpaceId.make("space-b");

    const spaces = buildSilanSpacesView({
      entries: [
        makeSpaceEntry({
          id: spaceAId,
          title: "0119 迁移演练",
          updatedAt: "2026-11-25T08:00:00.000Z",
          mounts: [
            makeMount("m-1", spaceAId, sharedRepo, "eremion", "/work/eremion", 0),
            makeMount("m-2", spaceAId, extraRepo, "runbooks", "/work/runbooks", 1),
          ],
        }),
        makeSpaceEntry({
          id: spaceBId,
          title: "计费对账巡检",
          updatedAt: "2026-11-25T08:05:00.000Z",
          mounts: [makeMount("m-3", spaceBId, sharedRepo, "eremion", "/work/eremion", 0)],
        }),
      ],
      prefs: EMPTY_SILAN_SPACE_PREFS,
    });

    const sharing = computeMountSharingMap(spaces);
    expect(sharing.get(sharedRepo)?.map((s) => s.spaceTitle)).toEqual([
      "计费对账巡检",
      "0119 迁移演练",
    ]);
    expect(resolveSpaceDelegationMountState([sharedRepo, extraRepo])).toEqual({
      kind: "multiple",
      projectIds: [sharedRepo, extraRepo],
    });

    const filtered = filterMountableProjects(
      [
        {
          projectId: sharedRepo,
          title: "eremion",
          workspaceRoot: "/work/eremion",
          mountedSpaceIds: [spaceAId, spaceBId],
        },
        {
          projectId: extraRepo,
          title: "runbooks",
          workspaceRoot: "/work/runbooks",
          mountedSpaceIds: [spaceAId],
        },
      ],
      "runbook",
    );
    expect(filtered.map((p) => p.projectId)).toEqual([extraRepo]);
  });

  it("drives candidate SilanSpaceEntry proposal -> dismissed receipt -> undo -> accepted receipt without leaking unadopted spaces to sidebar", () => {
    const convId = SilanConversationId.make("conv-propose");
    const candidateSpaceId = SilanSpaceId.make("space-cand-1");
    const candidateEntry = makeSpaceEntry({
      id: candidateSpaceId,
      title: "发布前走查与门禁",
      goal: "把视觉走查、性能证明与回滚步骤收拢到一个空间持续跟进",
      origin: "silanInferred",
      status: "candidate",
      adopted: false,
      originConversationId: convId,
      source: {
        experienceId: SilanExperienceId.make("exp-1"),
        experienceRevision: SilanRevision.make(1),
      },
    });

    expect(
      buildSilanSpacesView({ entries: [candidateEntry], prefs: EMPTY_SILAN_SPACE_PREFS }),
    ).toEqual([]);

    const initial = resolveConversationSpaceProposal({
      conversationId: convId,
      conversationSpaceId: null,
      entries: [candidateEntry],
      prefs: EMPTY_SILAN_SPACE_PREFS,
    });
    expect(initial?.state).toBe("pending");
    expect(initial?.suggestedTitle).toBe("发布前走查与门禁");

    const abandonedEntry: SilanSpaceEntry = {
      ...candidateEntry,
      status: "abandoned",
      adopted: false,
      revision: SilanRevision.make(2),
    };
    expect(
      buildSilanSpacesView({ entries: [abandonedEntry], prefs: EMPTY_SILAN_SPACE_PREFS }),
    ).toEqual([]);

    const dismissedPrefs = applyProposalReceiptToPrefs(
      EMPTY_SILAN_SPACE_PREFS,
      initial!.proposalKey,
      {
        state: "dismissed",
        spaceId: candidateSpaceId,
        spaceTitle: candidateEntry.title,
        suggestedGoal: candidateEntry.goal,
        updatedAt: "2026-11-25T08:01:00.000Z",
      },
    );
    expect(
      resolveConversationSpaceProposal({
        conversationId: convId,
        conversationSpaceId: null,
        entries: [abandonedEntry],
        prefs: dismissedPrefs,
      })?.state,
    ).toBe("dismissed");

    const undonePrefs = applyProposalReceiptToPrefs(dismissedPrefs, initial!.proposalKey, {
      state: "undone",
      spaceId: candidateSpaceId,
      spaceTitle: candidateEntry.title,
      suggestedGoal: candidateEntry.goal,
      updatedAt: "2026-11-25T08:02:00.000Z",
    });
    expect(
      resolveConversationSpaceProposal({
        conversationId: convId,
        conversationSpaceId: null,
        entries: [abandonedEntry],
        prefs: undonePrefs,
      })?.state,
    ).toBe("pending");

    const confirmedEntry: SilanSpaceEntry = {
      ...candidateEntry,
      title: "发布门禁",
      status: "active",
      adopted: true,
      revision: SilanRevision.make(3),
    };
    const acceptedPrefs = applyProposalReceiptToPrefs(undonePrefs, initial!.proposalKey, {
      state: "accepted",
      spaceId: candidateSpaceId,
      spaceTitle: "发布门禁",
      suggestedGoal: candidateEntry.goal,
      updatedAt: "2026-11-25T08:03:00.000Z",
    });
    const resolvedAccepted = resolveConversationSpaceProposal({
      conversationId: convId,
      conversationSpaceId: candidateSpaceId,
      entries: [confirmedEntry],
      prefs: acceptedPrefs,
    });
    expect(resolvedAccepted?.state).toBe("accepted");
    expect(resolvedAccepted?.acceptedSpaceId).toBe(candidateSpaceId);
    expect(resolvedAccepted?.acceptedSpaceTitle).toBe("发布门禁");
  });

  it("extracts Chinese space seal glyphs, deterministic ring tones, and ~/… mount paths", () => {
    expect(getSilanSpaceMonogram("Silan 1 公开发布")).toBe("公");
    expect(getSilanSpaceMonogram("ESP32 桌面小墨水屏")).toBe("桌");
    expect(getSilanSpaceMonogram("每日竞品与论文早报")).toBe("每");
    expect(getSilanSpaceMonogram("竞品与论文研究")).toBe("竞");
    expect(getSilanSpaceMonogram("Frontend Release")).toBe("F");

    const toneA = resolveSilanSpaceSealTone("space-release-1");
    expect(SILAN_SPACE_SEAL_TONES).toContain(toneA);
    expect(resolveSilanSpaceSealTone("space-release-1")).toBe(toneA);

    expect(shortenSilanDisplayPath("/home/dev/notes/silan-docs")).toBe("~/notes/silan-docs");
    expect(shortenSilanDisplayPath("/Users/dev/code/silan")).toBe("~/code/silan");
    expect(
      shortenSilanDisplayPath("/home/dev/worktrees/silan/frontend-space-motion-184223c467c0028f"),
    ).toBe("~/…/frontend-space-motion-184223c467c0028f");
  });

  it("derives create-space initial title from seed conversation and resolves untitled topic display", () => {
    const namedId = SilanConversationId.make("conv-named");
    const untitledId = SilanConversationId.make("conv-untitled");
    const conversations = [
      { id: namedId, title: "  发布前核对  " },
      { id: untitledId, title: null },
    ];

    expect(resolveSilanSeedSpaceInitialTitle(conversations, namedId)).toBe("发布前核对");
    expect(resolveSilanSeedSpaceInitialTitle(conversations, untitledId)).toBe("");
    expect(resolveSilanSeedSpaceInitialTitle(conversations, null)).toBe("");

    // Explicit title always wins over first message preview and fallback
    expect(
      resolveSilanTopicDisplayTitle({
        title: "发布前核对",
        messages: [{ content: "帮我看下 0119 迁移脚本" }],
        fallback: "New topic",
      }),
    ).toBe("发布前核对");

    // While title is null, falls back to truncated first message when loaded, else fallback label
    expect(
      resolveSilanTopicDisplayTitle({
        title: null,
        messages: [
          {
            content:
              "\n帮我看下 0119 迁移脚本能不能直接跑，顺便让质量核查员盯一下回滚检查。\n第二行",
          },
        ],
        fallback: "New topic",
      }),
    ).toBe("帮我看下 0119 迁移脚本能不能直接跑，顺便让质量核查…");

    expect(
      resolveSilanTopicDisplayTitle({
        title: null,
        messages: [],
        fallback: "New topic",
      }),
    ).toBe("New topic");
  });

  it("distinguishes pending load from space-not-found on refresh and deep link", () => {
    // Environment catalog or connection still loading
    expect(
      resolveSpacePageLoadState({
        selectionStatus: "loading",
        environmentId: null,
        hasSpace: false,
        spacesPending: false,
      }),
    ).toBe("loading");

    // Environment ready, spaces list still fetching
    expect(
      resolveSpacePageLoadState({
        selectionStatus: "ready",
        environmentId: envId,
        hasSpace: false,
        spacesPending: true,
      }),
    ).toBe("loading");

    // Space already loaded stays ready even during a background refresh
    expect(
      resolveSpacePageLoadState({
        selectionStatus: "ready",
        environmentId: envId,
        hasSpace: true,
        spacesPending: true,
      }),
    ).toBe("ready");

    // List resolved and space missing -> not-found
    expect(
      resolveSpacePageLoadState({
        selectionStatus: "ready",
        environmentId: envId,
        hasSpace: false,
        spacesPending: false,
      }),
    ).toBe("not-found");

    // Offline / no environment available -> not-found
    expect(
      resolveSpacePageLoadState({
        selectionStatus: "offline",
        environmentId: null,
        hasSpace: false,
        spacesPending: false,
      }),
    ).toBe("not-found");
  });

  it("awaits space dialog submission before closing and keeps dialog open with error on failure", async () => {
    // B27: await-before-close (never closes while promise is still in flight)
    let resolvePending: ((value: { readonly ok: true }) => void) | null = null;
    const onCloseAwait = vi.fn();
    const pendingSubmit = executeSpaceDialogSubmit({
      submit: () =>
        new Promise<{ readonly ok: true }>((resolve) => {
          resolvePending = resolve;
        }),
      onClose: onCloseAwait,
      fallbackError: "Could not save mounts.",
    });
    expect(onCloseAwait).not.toHaveBeenCalled();
    resolvePending!({ ok: true });
    await expect(pendingSubmit).resolves.toEqual({ ok: true });
    expect(onCloseAwait).toHaveBeenCalledTimes(1);

    // B08: close-on-success for void and boolean true submissions
    const onCloseVoid = vi.fn();
    await expect(
      executeSpaceDialogSubmit({
        submit: async () => undefined,
        onClose: onCloseVoid,
        fallbackError: "Could not create space.",
      }),
    ).resolves.toEqual({ ok: true });
    expect(onCloseVoid).toHaveBeenCalledTimes(1);

    const onCloseTrue = vi.fn();
    await expect(
      executeSpaceDialogSubmit({
        submit: async () => true,
        onClose: onCloseTrue,
        fallbackError: "Could not create space.",
      }),
    ).resolves.toEqual({ ok: true });
    expect(onCloseTrue).toHaveBeenCalledTimes(1);

    // B08 & B27: keep open and surface error on false, structured failure, or rejection
    const onCloseFalse = vi.fn();
    await expect(
      executeSpaceDialogSubmit({
        submit: async () => false,
        onClose: onCloseFalse,
        fallbackError: "Could not create space.",
      }),
    ).resolves.toEqual({ ok: false, error: "Could not create space." });
    expect(onCloseFalse).not.toHaveBeenCalled();

    const onCloseStructured = vi.fn();
    await expect(
      executeSpaceDialogSubmit({
        submit: async () => ({
          ok: false as const,
          failure: { _tag: "Failure", reason: "denied" },
        }),
        onClose: onCloseStructured,
        fallbackError: "Could not save mounts.",
        formatFailure: () => "Mount permission denied.",
      }),
    ).resolves.toEqual({ ok: false, error: "Mount permission denied." });
    expect(onCloseStructured).not.toHaveBeenCalled();

    const onCloseRejected = vi.fn();
    await expect(
      executeSpaceDialogSubmit({
        submit: async () => {
          throw new Error("Space name already exists.");
        },
        onClose: onCloseRejected,
        fallbackError: "Could not create space.",
      }),
    ).resolves.toEqual({ ok: false, error: "Space name already exists." });
    expect(onCloseRejected).not.toHaveBeenCalled();
  });

  it("filters linkable space topics and notes without truncating past 8 items", () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      id: `item-${index + 1}`,
      title:
        index === 9
          ? "Q4 Pricing Notes"
          : index === 10
            ? "固件串口协议排查"
            : index === 11
              ? ""
              : `Topic ${index + 1}`,
    }));
    const getLabel = (item: (typeof items)[number]) => item.title.trim() || "Untitled";

    // Empty / whitespace query returns all 12 items with no 8-item cap.
    expect(filterLinkableSpaceItems(items, "", getLabel)).toHaveLength(12);
    expect(filterLinkableSpaceItems(items, "   ", getLabel)).toHaveLength(12);

    // Matches items past index 8 case-insensitively and with surrounding whitespace.
    expect(filterLinkableSpaceItems(items, "  pricing  ", getLabel).map((item) => item.id)).toEqual(
      ["item-10"],
    );
    expect(filterLinkableSpaceItems(items, "串口", getLabel).map((item) => item.id)).toEqual([
      "item-11",
    ]);
    expect(filterLinkableSpaceItems(items, "untitled", getLabel).map((item) => item.id)).toEqual([
      "item-12",
    ]);
    expect(filterLinkableSpaceItems(items, "nonexistent", getLabel)).toEqual([]);
  });

  it("submits create-space on Enter only when title is non-empty and stages local folders without duplicates", () => {
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        title: "Q4 pricing",
        submitting: false,
      }),
    ).toBe(true);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        title: "   ",
        submitting: false,
      }),
    ).toBe(false);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        isComposing: true,
        title: "固件",
        submitting: false,
      }),
    ).toBe(false);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        keyCode: 229,
        title: "固件",
        submitting: false,
      }),
    ).toBe(false);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        shiftKey: true,
        title: "Q4 pricing",
        submitting: false,
      }),
    ).toBe(false);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Enter",
        title: "Q4 pricing",
        submitting: true,
      }),
    ).toBe(false);
    expect(
      shouldSubmitSpaceTitleOnKeyDown({
        key: "Escape",
        title: "Q4 pricing",
        submitting: false,
      }),
    ).toBe(false);

    const existingId = ProjectId.make("proj-existing");
    const mountableProjects = [{ projectId: existingId, workspaceRoot: "/work/silan" }];

    // Staging an existing mountable project selects it rather than duplicating.
    const matchedExisting = stageCreateSpaceLocalFolder({
      rawPath: " /work/silan/ ",
      inferredTitle: "silan",
      mountableProjects,
      selectedProjectIds: new Set(),
      stagedLocalMounts: [],
    });
    expect([...matchedExisting.selectedProjectIds]).toEqual([existingId]);
    expect(matchedExisting.stagedLocalMounts).toEqual([]);

    // Staging a new local folder adds it once and ignores trailing-slash duplicates.
    const stagedFirst = stageCreateSpaceLocalFolder({
      rawPath: "/work/new-repo/",
      inferredTitle: "new-repo",
      mountableProjects,
      selectedProjectIds: matchedExisting.selectedProjectIds,
      stagedLocalMounts: [],
    });
    expect(stagedFirst.stagedLocalMounts).toEqual([
      { workspaceRoot: "/work/new-repo/", title: "new-repo" },
    ]);

    const stagedDup = stageCreateSpaceLocalFolder({
      rawPath: "/work/new-repo",
      inferredTitle: "new-repo",
      mountableProjects,
      selectedProjectIds: stagedFirst.selectedProjectIds,
      stagedLocalMounts: stagedFirst.stagedLocalMounts,
    });
    expect(stagedDup.stagedLocalMounts).toHaveLength(1);
  });

  it("surfaces mount attachment failures instead of reporting success during space creation", async () => {
    const spaceId = SilanSpaceId.make("space-new");
    const projA = ProjectId.make("proj-a");
    const failure = { _tag: "Failure" as const, cause: new Error("Invalid path") };

    // Missing mount permission when mounts were requested fails instead of silently dropping mounts.
    await expect(
      applySpaceCreationMounts({
        spaceId,
        canMutateSpaceMount: false,
        localMounts: [{ workspaceRoot: "/work/invalid", title: "invalid" }],
        attachProject: async () => ({ _tag: "Success" }),
        createAndAttachProject: async () => ({ _tag: "Success" }),
      }),
    ).resolves.toEqual({ ok: false });

    // Local mount failure stops and returns the failure outcome.
    const createLocalCalls: Array<unknown> = [];
    await expect(
      applySpaceCreationMounts({
        spaceId,
        canMutateSpaceMount: true,
        mountProjectIds: [projA],
        localMounts: [{ workspaceRoot: "/work/missing", title: "missing" }],
        attachProject: async () => ({ _tag: "Success" }),
        createAndAttachProject: async (args) => {
          createLocalCalls.push(args);
          return failure;
        },
      }),
    ).resolves.toEqual({ ok: false, failure });
    expect(createLocalCalls).toEqual([
      {
        spaceId,
        workspaceRoot: "/work/missing",
        title: "missing",
        isDefault: false,
        sortOrder: 1,
      },
    ]);

    // Existing mount failure stops before local mounts run.
    const attachFail = { _tag: "Failure" as const, cause: new Error("Project not found") };
    const createLocalSpy = vi.fn(async () => ({ _tag: "Success" as const }));
    await expect(
      applySpaceCreationMounts({
        spaceId,
        canMutateSpaceMount: true,
        mountProjectIds: [projA],
        localMounts: [{ workspaceRoot: "/work/repo", title: "repo" }],
        attachProject: async () => attachFail,
        createAndAttachProject: createLocalSpy,
      }),
    ).resolves.toEqual({ ok: false, failure: attachFail });
    expect(createLocalSpy).not.toHaveBeenCalled();

    // All mounts succeeding returns ok: true.
    await expect(
      applySpaceCreationMounts({
        spaceId,
        canMutateSpaceMount: true,
        mountProjectIds: [projA],
        localMounts: [{ workspaceRoot: "/work/repo", title: "repo" }],
        attachProject: async () => ({ _tag: "Success" }),
        createAndAttachProject: async () => ({ _tag: "Success" }),
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("resolves conversation.mountId to the matching secondary mount before falling back to isDefault", () => {
    const primaryMount = { id: "mnt-primary", isDefault: true, projectId: "proj-main" };
    const secondaryMount = { id: "mnt-relay", isDefault: false, projectId: "proj-relay" };
    const mounts = [primaryMount, secondaryMount] as const;

    // Topic explicitly bound to the 2nd mount must NOT be misdisplayed as the primary mount.
    expect(resolveSilanConversationMount(mounts, "mnt-relay")).toBe(secondaryMount);
    // Missing or stale mountId falls back to isDefault, then mounts[0].
    expect(resolveSilanConversationMount(mounts, null)).toBe(primaryMount);
    expect(resolveSilanConversationMount(mounts, "mnt-removed")).toBe(primaryMount);
    expect(
      resolveSilanConversationMount(
        [
          { id: "mnt-a", isDefault: false },
          { id: "mnt-b", isDefault: true },
        ],
        undefined,
      )?.id,
    ).toBe("mnt-b");
    expect(resolveSilanConversationMount([{ id: "mnt-only", isDefault: false }], null)?.id).toBe(
      "mnt-only",
    );
    expect(resolveSilanConversationMount([], "mnt-relay")).toBeNull();
  });

  it("maps space notes, tables, and file-named entries to specific colorful file-icon paths", () => {
    expect(
      resolveSpaceNoteIconPath("release-worker.ts", "document", hasSpecificPierreIconForFileName),
    ).toBe("release-worker.ts");
    expect(
      resolveSpaceNoteIconPath("logo-mark.svg", "document", hasSpecificPierreIconForFileName),
    ).toBe("logo-mark.svg");
    expect(
      resolveSpaceNoteIconPath("Release checklist", "document", hasSpecificPierreIconForFileName),
    ).toBe("Release checklist.md");
    expect(
      resolveSpaceNoteIconPath("Silan 1.0", "document", hasSpecificPierreIconForFileName),
    ).toBe("Silan 1.0.md");
    expect(
      resolveSpaceNoteIconPath("Rollout tracker", "database", hasSpecificPierreIconForFileName),
    ).toBe("Rollout tracker.csv");
  });
});
