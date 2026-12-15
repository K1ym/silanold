import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { SilanSidebarBotRow, SilanSidebarGroupRow } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import type { ArchivedSpaceRow } from "../../components/settings/archivedItems.logic";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { m as resolveMessage } from "~/i18n/messages";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { shouldRedirectAfterCompanionArchive } from "./silanNavigation";
import { silanEnvironmentSearch } from "./silanSearch";
import type { SidebarBotMutationKind } from "./SidebarCompanionRows";

const noPermissionAtom = Atom.make(false);

export function useSidebarActions({
  environmentId,
  explicitEnvironmentId,
  closeMobile,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly closeMobile: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();

  const canMutateSpace = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateSpace.permissionAtom(environmentId),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBot.permissionAtom(environmentId),
  );
  const canMutateGroup = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBotGroup.permissionAtom(environmentId),
  );
  const canStopBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.stopBot.permissionAtom(environmentId),
  );

  const mutateSpace = useAtomCommand(silan.mutateSpace, { reportFailure: false });
  const mutateBot = useAtomCommand(silan.mutateBot, { reportFailure: false });
  const mutateGroup = useAtomCommand(silan.mutateBotGroup, { reportFailure: false });
  const stopBot = useAtomCommand(silan.stopBot, { reportFailure: false });

  const pendingSpaceRestoreRef = useRef(new Set<string>());
  const [pendingSpaceRestoreKeys, setPendingSpaceRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedSpaceRestoreKeys, setCollapsedSpaceRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retainedSetAsideSpaces, setRetainedSetAsideSpaces] = useState<
    ReadonlyMap<string, ArchivedSpaceRow>
  >(() => new Map());
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);

  const reportSidebarFailure = (
    result: AtomCommandResult<unknown, unknown> | null,
    title: string,
  ) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("An error occurred."),
      }),
    );
  };

  const setSpaceRestoreCollapsed = (key: string, collapsed: boolean) => {
    setCollapsedSpaceRestoreKeys((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleBotMutation = async (
    key: string,
    bot: SilanSidebarBotRow,
    kind: SidebarBotMutationKind,
  ) => {
    if (environmentId === null || pendingActionKey !== null) return;
    setPendingActionKey(key);
    const commandId = CommandId.make(randomUUID());
    if (kind.type === "stop") {
      await stopBot({
        environmentId,
        input: { commandId, botId: bot.id },
      });
    } else if (kind.type === "pin") {
      await mutateBot({
        environmentId,
        input: {
          commandId,
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: bot.revision,
            pinned: !bot.pinned,
          },
        },
      });
    } else if (kind.type === "pauseResume") {
      await mutateBot({
        environmentId,
        input: {
          commandId,
          change: {
            action: bot.lifecycle === "paused" ? "resume" : "pause",
            botId: bot.id,
            expectedRevision: bot.revision,
          },
        },
      });
    } else {
      const targetEnvironmentId = environmentId;
      const outcome = await mutateBot({
        environmentId: targetEnvironmentId,
        input: {
          commandId,
          change: {
            action: "archive",
            botId: bot.id,
            expectedRevision: bot.revision,
          },
        },
      });
      if (!AsyncResult.isSuccess(outcome)) {
        reportSidebarFailure(outcome, gt("Failed to archive Bot"));
      } else {
        const wasViewingArchived = shouldRedirectAfterCompanionArchive({
          pathname: router.state.location.pathname,
          archived: { kind: "bot", botId: bot.id },
        });
        if (wasViewingArchived) {
          closeMobile();
          void navigate({
            to: "/bots",
            search: silanEnvironmentSearch(explicitEnvironmentId),
            replace: true,
          });
        }
        const archivedRevision = outcome.value.bot.revision;
        showSilanUndoToast({
          message: gt('Archived Bot "{name}"', { name: bot.name }),
          undoErrorTitle: gt("Failed to restore Bot"),
          onUndo: async () => {
            const undoResult = await mutateBot({
              environmentId: targetEnvironmentId,
              input: {
                commandId: CommandId.make(randomUUID()),
                change: {
                  action: "unarchive",
                  botId: bot.id,
                  expectedRevision: archivedRevision,
                },
              },
            });
            if (!AsyncResult.isSuccess(undoResult)) {
              throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to restore Bot");
            }
            if (wasViewingArchived) {
              void navigate({
                to: "/bots/$botId",
                params: { botId: bot.id },
                search: silanEnvironmentSearch(explicitEnvironmentId),
              });
            }
          },
        });
      }
    }
    setPendingActionKey(null);
  };

  const handleRestoreSetAsideSpace = async (row: ArchivedSpaceRow) => {
    const pending = pendingSpaceRestoreRef.current;
    if (!canMutateSpace || pending.has(row.key)) return;
    pending.add(row.key);
    setPendingSpaceRestoreKeys(new Set(pending));
    const result = await mutateSpace({
      environmentId: row.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "reopen",
          spaceId: row.space.id,
          expectedRevision: row.space.revision,
        },
      },
    }).finally(() => {
      pending.delete(row.key);
      setPendingSpaceRestoreKeys(new Set(pending));
    });

    if (!AsyncResult.isSuccess(result)) {
      reportSidebarFailure(result, gt("Failed to restore space"));
      return;
    }

    const nextRevision = result.value.space.revision;
    setRetainedSetAsideSpaces((prev) => new Map(prev).set(row.key, row));
    setSpaceRestoreCollapsed(row.key, true);
    appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));

    showSilanUndoToast({
      message: gt('Restored space "{title}"', { title: row.space.title }),
      undoErrorTitle: gt("Failed to set space aside again"),
      onUndo: async () => {
        const undoResult = await mutateSpace({
          environmentId: row.environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "abandon",
              spaceId: row.space.id,
              expectedRevision: nextRevision,
            },
          },
        });
        if (!AsyncResult.isSuccess(undoResult)) {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to set space aside");
        }
        setSpaceRestoreCollapsed(row.key, false);
        setRetainedSetAsideSpaces((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));
      },
      onCommit: () => {
        setRetainedSetAsideSpaces((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        setSpaceRestoreCollapsed(row.key, false);
      },
    });
  };

  const handleStopGroupTasks = async (group: SilanSidebarGroupRow) => {
    if (environmentId === null || !canStopBot || pendingActionKey !== null) return;
    setPendingActionKey(`stop-group:${group.id}`);
    await Promise.all(
      group.runningBotIds.map((botId) =>
        stopBot({
          environmentId,
          input: { commandId: CommandId.make(randomUUID()), botId },
        }),
      ),
    );
    setPendingActionKey(null);
  };

  const handleArchiveGroup = async (group: SilanSidebarGroupRow) => {
    if (environmentId === null || !canMutateGroup || pendingActionKey !== null) return;
    const targetEnvironmentId = environmentId;
    setPendingActionKey(`archive-group:${group.id}`);
    const outcome = await mutateGroup({
      environmentId: targetEnvironmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setPendingActionKey(null);
    if (!AsyncResult.isSuccess(outcome)) {
      reportSidebarFailure(outcome, gt("Failed to archive Group"));
      return;
    }
    const wasViewingArchived = shouldRedirectAfterCompanionArchive({
      pathname: router.state.location.pathname,
      archived: { kind: "group", groupId: group.id },
    });
    if (wasViewingArchived) {
      closeMobile();
      void navigate({
        to: "/bots",
        search: silanEnvironmentSearch(explicitEnvironmentId),
        replace: true,
      });
    }
    const archivedRevision = outcome.value.group.revision;
    showSilanUndoToast({
      message: gt('Archived Group "{title}"', { title: group.title }),
      undoErrorTitle: gt("Failed to restore Group"),
      onUndo: async () => {
        const undoResult = await mutateGroup({
          environmentId: targetEnvironmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "unarchive",
              groupId: group.id,
              expectedRevision: archivedRevision,
            },
          },
        });
        if (!AsyncResult.isSuccess(undoResult)) {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to restore Group");
        }
        if (wasViewingArchived) {
          void navigate({
            to: "/groups/$groupId",
            params: { groupId: group.id },
            search: silanEnvironmentSearch(explicitEnvironmentId),
          });
        }
      },
    });
  };

  return {
    canMutateSpace,
    canMutateBot,
    canMutateGroup,
    canStopBot,
    pendingSpaceRestoreKeys,
    collapsedSpaceRestoreKeys,
    retainedSetAsideSpaces,
    pendingActionKey,
    handleBotMutation,
    handleRestoreSetAsideSpace,
    handleStopGroupTasks,
    handleArchiveGroup,
  };
}
