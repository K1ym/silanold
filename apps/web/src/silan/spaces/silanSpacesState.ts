import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanSpaceId,
  type SilanConversationId,
  type SilanRevision,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanMountableProject, SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Atom } from "effect/reactivity";

import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  applyProposalReceiptToPrefs,
  applySpaceCreationMounts,
  buildSilanSpacesView,
  computeMountSharingMap,
  EMPTY_SILAN_SPACE_PREFS,
  type SilanLocalMountDraft,
  type SilanSpaceCreateOutcome,
  type SilanSpaceLocalPrefs,
  type SilanSpaceMutationOutcome,
  type SilanSpaceProgress,
  type SilanSpaceStatus,
} from "./silanSpaces.logic";

const PREFS_STORAGE_PREFIX = "silan_space_prefs_v2:";

function readPersistedPrefs(environmentId: EnvironmentId): SilanSpaceLocalPrefs {
  if (typeof window === "undefined") return EMPTY_SILAN_SPACE_PREFS;
  try {
    const raw = window.localStorage.getItem(`${PREFS_STORAGE_PREFIX}${environmentId}`);
    if (!raw) return EMPTY_SILAN_SPACE_PREFS;
    const parsed = JSON.parse(raw) as Partial<SilanSpaceLocalPrefs>;
    return {
      pinnedSpaceIds: Array.isArray(parsed.pinnedSpaceIds) ? parsed.pinnedSpaceIds : [],
      spaceBotIds:
        parsed.spaceBotIds && typeof parsed.spaceBotIds === "object" ? parsed.spaceBotIds : {},
      proposalReceipts:
        parsed.proposalReceipts && typeof parsed.proposalReceipts === "object"
          ? parsed.proposalReceipts
          : {},
    };
  } catch {
    return EMPTY_SILAN_SPACE_PREFS;
  }
}

function writePersistedPrefs(environmentId: EnvironmentId, prefs: SilanSpaceLocalPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${PREFS_STORAGE_PREFIX}${environmentId}`, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in restricted sandboxes.
  }
}

export const silanSpacePrefsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<SilanSpaceLocalPrefs>(readPersistedPrefs(environmentId)).pipe(
    Atom.keepAlive,
    Atom.withLabel(`silan-space-prefs:${environmentId}`),
  ),
);

const emptySpacePrefsAtom = Atom.make<SilanSpaceLocalPrefs>(EMPTY_SILAN_SPACE_PREFS);
const noCapabilityAtom = Atom.make(false);

function updateSilanSpacePrefs(
  environmentId: EnvironmentId,
  updater: (current: SilanSpaceLocalPrefs) => SilanSpaceLocalPrefs,
): SilanSpaceLocalPrefs {
  const atom = silanSpacePrefsAtom(environmentId);
  const current = appAtomRegistry.get(atom);
  const next = updater(current);
  writePersistedPrefs(environmentId, next);
  appAtomRegistry.set(atom, next);
  return next;
}

function toBoundedGoal(goal: string | undefined, fallbackTitle: string): string {
  const cleanGoal = (goal ?? "").trim().slice(0, 400);
  if (cleanGoal.length > 0) return cleanGoal;
  return fallbackTitle.trim().slice(0, 400) || "推进空间事项";
}

function toOptionalText(value: string | null | undefined, max: number): string | null {
  const trimmed = (value ?? "").trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : null;
}

export function useSilanSpacesState(environmentId: EnvironmentId | null) {
  const prefs = useAtomValue(
    environmentId === null ? emptySpacePrefsAtom : silanSpacePrefsAtom(environmentId),
  );
  const spacesSupported = useAtomValue(
    environmentId === null ? noCapabilityAtom : silan.spacesCapability(environmentId),
  );
  const canMutateSpace = useAtomValue(
    environmentId === null ? noCapabilityAtom : silan.mutateSpace.permissionAtom(environmentId),
  );
  const canMutateSpaceMount = useAtomValue(
    environmentId === null
      ? noCapabilityAtom
      : silan.mutateSpaceMount.permissionAtom(environmentId),
  );
  const canSetConversationSpace = useAtomValue(
    environmentId === null
      ? noCapabilityAtom
      : silan.setConversationSpace.permissionAtom(environmentId),
  );

  const spacesQuery = useEnvironmentQuery(
    environmentId !== null && spacesSupported ? silan.spacesAtom(environmentId, null) : null,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    environmentId !== null && spacesSupported
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );

  const mutateSpace = useAtomCommand(silan.mutateSpace, { reportFailure: false });
  const mutateSpaceMount = useAtomCommand(silan.mutateSpaceMount, { reportFailure: false });
  const setConversationSpace = useAtomCommand(silan.setConversationSpace, { reportFailure: false });
  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });

  const entries: ReadonlyArray<SilanSpaceEntry> = spacesQuery.data?.entries ?? [];
  const mountableProjects: ReadonlyArray<SilanMountableProject> =
    mountableProjectsQuery.data?.projects ?? [];
  const isPending =
    environmentId !== null &&
    spacesSupported &&
    !spacesQuery.isSuccess &&
    (spacesQuery.isPending || spacesQuery.error === null);
  const spaces = buildSilanSpacesView({ entries, prefs });
  const mountSharingMap = computeMountSharingMap(spaces);

  const resolveConversationRevision = (
    conversationId: SilanConversationId,
  ): SilanRevision | null => {
    if (environmentId === null) return null;
    const state = appAtomRegistry.get(silan.stateAtom(environmentId));
    return (
      state.details.get(conversationId)?.conversation?.revision ??
      state.conversations.find((item) => item.id === conversationId)?.revision ??
      null
    );
  };

  const createSpace = async (input: {
    readonly title: string;
    readonly goal?: string;
    readonly conversationIds?: ReadonlyArray<SilanConversationId>;
    readonly botIds?: ReadonlyArray<SilanBotId>;
    readonly mountProjectIds?: ReadonlyArray<ProjectId>;
    readonly localMounts?: ReadonlyArray<SilanLocalMountDraft>;
    readonly whereWeAre?: string;
  }): Promise<SilanSpaceCreateOutcome> => {
    if (environmentId === null || !canMutateSpace) return { ok: false };
    const cleanTitle = input.title.trim().slice(0, 256) || "未命名空间";
    const cleanGoal = toBoundedGoal(input.goal, cleanTitle);
    const seedConvId = input.conversationIds?.[0];
    const requestedSpaceId = SilanSpaceId.make(
      `space_${randomUUID().replace(/-/gu, "").slice(0, 16)}`,
    );

    const created = await mutateSpace({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        ...(seedConvId ? { conversationId: seedConvId } : {}),
        change: {
          action: "create",
          spaceId: requestedSpaceId,
          title: cleanTitle,
          goal: cleanGoal,
          ...(input.whereWeAre ? { progressSummary: toOptionalText(input.whereWeAre, 1_000) } : {}),
          ...(seedConvId ? { bindOriginConversation: true } : {}),
        },
      },
    });

    if (created._tag !== "Success") {
      return { ok: false, failure: created };
    }
    const spaceId = created.value.space.id;

    if (input.botIds && input.botIds.length > 0) {
      updateSilanSpacePrefs(environmentId, (current) => ({
        ...current,
        spaceBotIds: {
          ...current.spaceBotIds,
          [spaceId]: [...input.botIds!],
        },
      }));
    }

    if (canSetConversationSpace && input.conversationIds && input.conversationIds.length > 1) {
      for (const extraConvId of input.conversationIds.slice(1)) {
        const expectedRevision = resolveConversationRevision(extraConvId);
        if (expectedRevision === null) continue;
        await setConversationSpace({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            conversationId: extraConvId,
            expectedRevision,
            spaceId,
          },
        });
      }
    }

    const mountOutcome = await applySpaceCreationMounts({
      spaceId,
      canMutateSpaceMount,
      mountProjectIds: input.mountProjectIds,
      localMounts: input.localMounts,
      attachProject: (args) =>
        mutateSpaceMount({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "attachProject",
              ...args,
            },
          },
        }),
      createAndAttachProject: (args) =>
        mutateSpaceMount({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "createAndAttachProject",
              ...args,
            },
          },
        }),
    });

    spacesQuery.refresh();
    mountableProjectsQuery.refresh();
    if (!mountOutcome.ok) {
      return { ...mountOutcome, spaceId };
    }
    return { ok: true, spaceId };
  };

  const assignConversationToSpace = async (
    conversationId: SilanConversationId,
    targetSpaceId: string | null,
  ) => {
    if (environmentId === null || !canSetConversationSpace) return;
    const expectedRevision = resolveConversationRevision(conversationId);
    if (expectedRevision === null) return;
    await setConversationSpace({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId,
        expectedRevision,
        spaceId: targetSpaceId === null ? null : SilanSpaceId.make(targetSpaceId),
      },
    });
  };

  const setSpaceStatus = async (spaceIdRaw: string, nextStatus: SilanSpaceStatus) => {
    if (environmentId === null || !canMutateSpace) return;
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const entry = entries.find((item) => item.id === spaceId);
    if (!entry || entry.status === nextStatus) return;

    const change =
      nextStatus === "active"
        ? entry.status === "candidate"
          ? {
              action: "confirm" as const,
              spaceId,
              expectedRevision: entry.revision,
            }
          : {
              action: "reopen" as const,
              spaceId,
              expectedRevision: entry.revision,
            }
        : {
            action:
              nextStatus === "paused"
                ? ("pause" as const)
                : nextStatus === "completed"
                  ? ("complete" as const)
                  : ("abandon" as const),
            spaceId,
            expectedRevision: entry.revision,
          };

    await mutateSpace({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change,
      },
    });
    spacesQuery.refresh();
  };

  const updateSpaceMeta = async (
    spaceIdRaw: string,
    patch: {
      readonly title?: string;
      readonly goal?: string;
      readonly pinned?: boolean;
    },
  ): Promise<SilanSpaceMutationOutcome> => {
    if (environmentId === null) return { ok: false };
    const spaceId = SilanSpaceId.make(spaceIdRaw);

    if (patch.pinned !== undefined) {
      updateSilanSpacePrefs(environmentId, (current) => {
        const set = new Set(current.pinnedSpaceIds);
        if (patch.pinned) set.add(spaceId);
        else set.delete(spaceId);
        return { ...current, pinnedSpaceIds: [...set] };
      });
    }

    if (patch.title !== undefined || patch.goal !== undefined) {
      if (!canMutateSpace) return { ok: false };
      const entry = entries.find((item) => item.id === spaceId);
      if (!entry) return { ok: false };
      const nextTitle =
        patch.title !== undefined ? patch.title.trim().slice(0, 256) || entry.title : entry.title;
      const nextGoal = patch.goal !== undefined ? toBoundedGoal(patch.goal, nextTitle) : entry.goal;

      const outcome = await mutateSpace({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action: "revise",
            spaceId,
            expectedRevision: entry.revision,
            title: nextTitle,
            goal: nextGoal,
          },
        },
      });
      if (outcome._tag === "Failure") {
        return { ok: false, failure: outcome };
      }
      spacesQuery.refresh();
    }

    return { ok: true };
  };

  const updateSpaceProgress = async (
    spaceIdRaw: string,
    patch: Partial<Pick<SilanSpaceProgress, "whereWeAre" | "blockedOn" | "nextStep">>,
  ) => {
    if (environmentId === null || !canMutateSpace) return;
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const entry = entries.find((item) => item.id === spaceId);
    if (!entry) return;

    const progressSummary =
      patch.whereWeAre !== undefined
        ? toOptionalText(patch.whereWeAre, 1_000)
        : entry.progressSummary;
    const blocker =
      patch.blockedOn !== undefined ? toOptionalText(patch.blockedOn, 400) : entry.blocker;
    const nextStep =
      patch.nextStep !== undefined ? toOptionalText(patch.nextStep, 400) : entry.nextStep;

    await mutateSpace({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "revise",
          spaceId,
          expectedRevision: entry.revision,
          progressSummary,
          blocker,
          nextStep,
        },
      },
    });
    spacesQuery.refresh();
  };

  const setSpaceMounts = async (
    spaceIdRaw: string,
    nextProjectIds: ReadonlyArray<ProjectId>,
  ): Promise<SilanSpaceMutationOutcome> => {
    if (environmentId === null) return { ok: false };
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const entry = entries.find((item) => item.id === spaceId);
    if (!entry) return { ok: false };

    const desired = new Set(nextProjectIds);
    const currentByProject = new Map(entry.mounts.map((mount) => [mount.projectId, mount]));
    const toDetach = entry.mounts.filter((mount) => !desired.has(mount.projectId));
    const toAttach = [...desired].filter((projectId) => !currentByProject.has(projectId));

    if (toDetach.length === 0 && toAttach.length === 0) {
      return { ok: true };
    }
    if (!canMutateSpaceMount) {
      return { ok: false };
    }

    for (const mount of toDetach) {
      const outcome = await mutateSpaceMount({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action: "detachMount",
            spaceId,
            mountId: mount.id,
            expectedRevision: mount.revision,
          },
        },
      });
      if (outcome._tag === "Failure") {
        spacesQuery.refresh();
        mountableProjectsQuery.refresh();
        return { ok: false, failure: outcome };
      }
    }

    for (const [index, projectId] of [...desired].entries()) {
      if (!currentByProject.has(projectId)) {
        const outcome = await mutateSpaceMount({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "attachProject",
              spaceId,
              projectId,
              isDefault: entry.mounts.length === 0 && index === 0,
              sortOrder: index,
            },
          },
        });
        if (outcome._tag === "Failure") {
          spacesQuery.refresh();
          mountableProjectsQuery.refresh();
          return { ok: false, failure: outcome };
        }
      }
    }

    spacesQuery.refresh();
    mountableProjectsQuery.refresh();
    return { ok: true };
  };

  const createAndAttachLocalMount = async (
    spaceIdRaw: string,
    input: { readonly workspaceRoot: string; readonly title?: string },
  ) => {
    if (environmentId === null || !canMutateSpaceMount) {
      return { ok: false as const };
    }
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const outcome = await mutateSpaceMount({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "createAndAttachProject",
          spaceId,
          workspaceRoot: input.workspaceRoot.trim().slice(0, 1_024),
          ...(input.title?.trim() ? { title: input.title.trim().slice(0, 256) } : {}),
        },
      },
    });
    if (outcome._tag === "Failure") {
      return { ok: false as const, failure: outcome };
    }
    spacesQuery.refresh();
    mountableProjectsQuery.refresh();
    return { ok: true as const };
  };

  const unmountFromSpace = async (spaceIdRaw: string, projectId: ProjectId) => {
    if (environmentId === null || !canMutateSpaceMount) return;
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const entry = entries.find((item) => item.id === spaceId);
    const mount = entry?.mounts.find((m) => m.projectId === projectId);
    if (!mount) return;

    await mutateSpaceMount({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "detachMount",
          spaceId,
          mountId: mount.id,
          expectedRevision: mount.revision,
        },
      },
    });
    spacesQuery.refresh();
    mountableProjectsQuery.refresh();
  };

  const setDefaultSpaceMount = async (
    spaceIdRaw: string,
    mountId: SilanSpaceMountId,
  ): Promise<SilanSpaceMutationOutcome> => {
    if (environmentId === null || !canMutateSpaceMount) return { ok: false };
    const spaceId = SilanSpaceId.make(spaceIdRaw);
    const entry = entries.find((item) => item.id === spaceId);
    const mount = entry?.mounts.find((m) => m.id === mountId);
    if (!mount || mount.isDefault) return { ok: true };

    const outcome = await mutateSpaceMount({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "updateMount",
          spaceId,
          mountId: mount.id,
          expectedRevision: mount.revision,
          isDefault: true,
        },
      },
    });
    if (outcome._tag === "Failure") {
      return { ok: false, failure: outcome };
    }
    spacesQuery.refresh();
    return { ok: true };
  };

  const setNoteSpace = async (
    note: Pick<SilanNotePage, "id" | "revision">,
    targetSpaceId: SilanSpaceId | null,
  ) => {
    if (environmentId === null) return;
    await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [
          {
            action: "edit",
            objectId: note.id,
            expectedRevision: note.revision,
            spaceId: targetSpaceId,
          },
        ],
      },
    });
  };

  const toggleSpaceBot = (spaceIdRaw: string, botId: SilanBotId) => {
    if (environmentId === null) return;
    updateSilanSpacePrefs(environmentId, (current) => {
      const existing = current.spaceBotIds[spaceIdRaw] ?? [];
      const nextList = existing.includes(botId)
        ? existing.filter((id) => id !== botId)
        : [...existing, botId];
      return {
        ...current,
        spaceBotIds: {
          ...current.spaceBotIds,
          [spaceIdRaw]: nextList,
        },
      };
    });
  };

  const acceptProposal = async (input: {
    readonly proposalKey: string;
    readonly candidateSpace?: SilanSpaceEntry;
    readonly title: string;
    readonly goal: string;
    readonly includeConversationId?: SilanConversationId;
    readonly notesToLink: ReadonlyArray<{
      readonly id: SilanWorkObjectId;
      readonly revision: SilanRevision;
    }>;
    readonly mountProjectIds: ReadonlyArray<ProjectId>;
    readonly localMounts?: ReadonlyArray<SilanLocalMountDraft>;
  }): Promise<SilanSpaceCreateOutcome> => {
    if (environmentId === null || !canMutateSpace) return { ok: false };
    const cleanTitle = input.title.trim().slice(0, 256) || "未命名空间";
    const cleanGoal = toBoundedGoal(input.goal, cleanTitle);
    const nowIso = new Date().toISOString();

    let resolvedSpaceId: SilanSpaceId | null = null;
    let spaceFailure: unknown;

    if (input.candidateSpace) {
      const latestEntry =
        entries.find((item) => item.id === input.candidateSpace!.id) ?? input.candidateSpace;

      if (latestEntry.status === "candidate") {
        const confirmed = await mutateSpace({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            ...(input.includeConversationId ? { conversationId: input.includeConversationId } : {}),
            change: {
              action: "confirm",
              spaceId: latestEntry.id,
              expectedRevision: latestEntry.revision,
              title: cleanTitle,
              goal: cleanGoal,
              bindOriginConversation: Boolean(input.includeConversationId),
            },
          },
        });
        if (confirmed._tag === "Success") {
          resolvedSpaceId = confirmed.value.space.id;
        } else {
          spaceFailure = confirmed;
        }
      } else {
        const reopened = await mutateSpace({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "reopen",
              spaceId: latestEntry.id,
              expectedRevision: latestEntry.revision,
            },
          },
        });
        if (reopened._tag === "Success") {
          resolvedSpaceId = reopened.value.space.id;
          await mutateSpace({
            environmentId,
            input: {
              commandId: CommandId.make(randomUUID()),
              change: {
                action: "revise",
                spaceId: resolvedSpaceId,
                expectedRevision: reopened.value.space.revision,
                title: cleanTitle,
                goal: cleanGoal,
              },
            },
          });
          if (input.includeConversationId && canSetConversationSpace) {
            const expectedRevision = resolveConversationRevision(input.includeConversationId);
            if (expectedRevision !== null) {
              await setConversationSpace({
                environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  conversationId: input.includeConversationId,
                  expectedRevision,
                  spaceId: resolvedSpaceId,
                },
              });
            }
          }
        } else {
          spaceFailure = reopened;
        }
      }
    } else {
      const createdOutcome = await createSpace({
        title: cleanTitle,
        goal: cleanGoal,
        ...(input.includeConversationId ? { conversationIds: [input.includeConversationId] } : {}),
      });
      if (!createdOutcome.ok) return createdOutcome;
      resolvedSpaceId = createdOutcome.spaceId;
    }

    if (!resolvedSpaceId) {
      return spaceFailure !== undefined ? { ok: false, failure: spaceFailure } : { ok: false };
    }

    const mountOutcome = await applySpaceCreationMounts({
      spaceId: resolvedSpaceId,
      canMutateSpaceMount,
      mountProjectIds: input.mountProjectIds,
      localMounts: input.localMounts,
      attachProject: (args) =>
        mutateSpaceMount({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "attachProject",
              ...args,
            },
          },
        }),
      createAndAttachProject: (args) =>
        mutateSpaceMount({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "createAndAttachProject",
              ...args,
            },
          },
        }),
    });
    if (!mountOutcome.ok) {
      spacesQuery.refresh();
      mountableProjectsQuery.refresh();
      return { ...mountOutcome, spaceId: resolvedSpaceId };
    }

    if (input.notesToLink.length > 0) {
      await mutateNotes({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          mutations: [
            {
              action: "edit",
              objectId: input.notesToLink[0]!.id,
              expectedRevision: input.notesToLink[0]!.revision,
              spaceId: resolvedSpaceId,
            },
            ...input.notesToLink.slice(1).map((note) => ({
              action: "edit" as const,
              objectId: note.id,
              expectedRevision: note.revision,
              spaceId: resolvedSpaceId,
            })),
          ],
        },
      });
    }

    updateSilanSpacePrefs(environmentId, (current) =>
      applyProposalReceiptToPrefs(current, input.proposalKey, {
        state: "accepted",
        spaceId: resolvedSpaceId,
        spaceTitle: cleanTitle,
        suggestedGoal: cleanGoal,
        updatedAt: nowIso,
      }),
    );

    spacesQuery.refresh();
    mountableProjectsQuery.refresh();
    return { ok: true, spaceId: resolvedSpaceId };
  };

  const dismissProposal = async (proposalKey: string, candidateSpace?: SilanSpaceEntry) => {
    if (environmentId === null) return;
    const nowIso = new Date().toISOString();
    const latestEntry = candidateSpace
      ? (entries.find((item) => item.id === candidateSpace.id) ?? candidateSpace)
      : undefined;

    if (latestEntry) {
      updateSilanSpacePrefs(environmentId, (current) =>
        applyProposalReceiptToPrefs(current, proposalKey, {
          state: "dismissed",
          spaceId: latestEntry.id,
          spaceTitle: latestEntry.title,
          suggestedGoal: latestEntry.goal,
          updatedAt: nowIso,
        }),
      );
      if (canMutateSpace && latestEntry.status === "candidate") {
        await mutateSpace({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "abandon",
              spaceId: latestEntry.id,
              expectedRevision: latestEntry.revision,
            },
          },
        });
        spacesQuery.refresh();
      }
    }
  };

  const undoDismissProposal = (proposalKey: string) => {
    if (environmentId === null) return;
    const nowIso = new Date().toISOString();
    updateSilanSpacePrefs(environmentId, (current) => {
      const existing = current.proposalReceipts[proposalKey];
      if (!existing) return current;
      return applyProposalReceiptToPrefs(current, proposalKey, {
        ...existing,
        state: "undone",
        updatedAt: nowIso,
      });
    });
  };

  return {
    prefs,
    entries,
    mountableProjects,
    isPending,
    spaces,
    mountSharingMap,
    createSpace,
    assignConversationToSpace,
    setSpaceStatus,
    updateSpaceMeta,
    updateSpaceProgress,
    setSpaceMounts,
    createAndAttachLocalMount,
    unmountFromSpace,
    setDefaultSpaceMount,
    setNoteSpace,
    toggleSpaceBot,
    acceptProposal,
    dismissProposal,
    undoDismissProposal,
  };
}
