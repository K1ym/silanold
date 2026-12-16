import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerScope,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "../../../lib/utils";
import type { ProviderInstanceEntry } from "../../../providerInstances";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
} from "../../../silan/bots/botOperations";
import {
  describeBotRunnerUnavailable,
  type BotRunnerUnavailableNotice,
} from "../../../silan/bots/SilanBotAvatar";
import type { silanEnvironmentSearch } from "../../../silan/shell/silanSearch";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { showSilanUndoToast } from "../silanUndoToast";
import { useGroupSpaceSwitch } from "./useGroupSpaceSwitch";

export function useGroupDetailsMutations({
  environmentId,
  envSearch,
  group,
  botsById,
  providerEntries,
  onCloseCard,
}: {
  readonly environmentId: EnvironmentId;
  readonly envSearch: ReturnType<typeof silanEnvironmentSearch>;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly onCloseCard: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const setBotRunnerOverride = useAtomCommand(silanBots.setBotRunnerOverride, {
    reportFailure: false,
  });

  const [editingMeta, setEditingMeta] = useState(false);
  const [draftTitle, setDraftTitle] = useState(group.title);
  const [draftGoal, setDraftGoal] = useState(group.goal ?? "");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [unavailableError, setUnavailableError] = useState<BotRunnerUnavailableNotice | null>(null);

  const runUpdate = async (change: {
    readonly action: "update";
    readonly title?: string;
    readonly goal?: string | null;
    readonly spaceId?: SilanSpaceId | null;
    readonly lead?: SilanProjectLead;
    readonly members?: SilanBotGroup["members"];
  }): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setErrorMessage(null);
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          ...change,
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setBusy(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return false;
    }
    return true;
  };

  const spaceSwitch = useGroupSpaceSwitch({
    environmentId,
    group,
    botsById,
    onDirectSpaceUpdate: (nextSpaceId) => runUpdate({ action: "update", spaceId: nextSpaceId }),
  });

  const startEditMeta = () => {
    setDraftTitle(group.title);
    setDraftGoal(group.goal ?? "");
    setEditingMeta(true);
  };

  const cancelEditMeta = () => {
    setEditingMeta(false);
  };

  const handleSaveMeta = async () => {
    const trimmedTitle = draftTitle.trim() || group.title;
    const trimmedGoal = draftGoal.trim();
    const ok = await runUpdate({
      action: "update",
      title: trimmedTitle,
      goal: trimmedGoal.length > 0 ? trimmedGoal : null,
    });
    if (ok) setEditingMeta(false);
  };

  const handleChangeLead = async (nextLead: SilanProjectLead) => {
    const nextMembers =
      nextLead.kind === "bot" && !group.members.some((member) => member.botId === nextLead.botId)
        ? [...group.members, { botId: nextLead.botId, role: "helper" as const }]
        : group.members;
    await runUpdate({ action: "update", lead: nextLead, members: nextMembers });
  };

  const handleSetMemberRole = async (botId: SilanBotId, nextRole: "helper" | "reviewer") => {
    const current = group.members.find((member) => member.botId === botId);
    if (!current || current.role === nextRole) return;
    const nextMembers = group.members.map((member) =>
      member.botId === botId ? { ...member, role: nextRole } : member,
    );
    await runUpdate({ action: "update", members: nextMembers });
  };

  const handleRemoveMember = async (botId: SilanBotId) => {
    if (group.members.length <= 1) return;
    const nextMembers = group.members.filter((member) => member.botId !== botId);
    const nextLead =
      group.lead.kind === "bot" && group.lead.botId === botId
        ? ({ kind: "silan" } as const)
        : group.lead;
    await runUpdate({ action: "update", lead: nextLead, members: nextMembers });
  };

  const handleInviteBot = async (botId: SilanBotId) => {
    await runUpdate({
      action: "update",
      members: [...group.members, { botId, role: "helper" as const }],
    });
  };

  const handleArchiveGroup = async () => {
    if (busy) return;
    const targetEnvironmentId = environmentId;
    const targetEnvSearch = envSearch;
    const targetGroupId = group.id;
    const targetGroupTitle = group.title;
    setBusy(true);
    setErrorMessage(null);

    const result = await mutateBotGroup({
      environmentId: targetEnvironmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: targetGroupId,
          expectedRevision: group.revision,
        },
      },
    });
    setBusy(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null || result._tag !== "Success") {
      setErrorMessage(err ?? gt("Operation could not be completed. Please try again."));
      return;
    }

    const archivedRevision = result.value.group.revision;
    appAtomRegistry.refresh(silan.botRosterAtom(targetEnvironmentId));
    await navigate({ to: "/bots", search: targetEnvSearch });
    onCloseCard();

    showSilanUndoToast({
      message: gt('Archived Group "{title}"', { title: targetGroupTitle }),
      undoErrorTitle: gt("Failed to restore Group"),
      onUndo: async () => {
        const undoResult = await mutateBotGroup({
          environmentId: targetEnvironmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "unarchive",
              groupId: targetGroupId,
              expectedRevision: archivedRevision,
            },
          },
        });
        const undoErr = extractBotCommandErrorMessage(undoResult, gt);
        if (undoErr !== null) throw new Error(undoErr);
        appAtomRegistry.refresh(silan.botRosterAtom(targetEnvironmentId));
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: targetGroupId },
          search: targetEnvSearch,
        });
      },
    });
  };

  const handleSetMemberRunnerOverride = async (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    setUnavailableError(null);
    const result = await setBotRunnerOverride({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        scope,
        botId,
        runner: nextRunner,
      },
    });
    setBusy(false);
    if (nextRunner !== null && isBotProviderUnavailableFailure(result)) {
      setUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) setErrorMessage(err);
  };

  return {
    editingMeta,
    draftTitle,
    setDraftTitle,
    draftGoal,
    setDraftGoal,
    busy,
    errorMessage,
    unavailableError,
    ...spaceSwitch,
    startEditMeta,
    cancelEditMeta,
    handleSaveMeta,
    handleChangeLead,
    handleSetMemberRole,
    handleRemoveMember,
    handleInviteBot,
    handleArchiveGroup,
    handleSetMemberRunnerOverride,
  };
}
