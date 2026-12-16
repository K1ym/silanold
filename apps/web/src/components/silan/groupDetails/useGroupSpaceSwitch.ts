import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "../../../lib/utils";
import { extractBotCommandErrorMessage, silanBots } from "../../../silan/bots/botOperations";
import { planGroupSpaceSwitch } from "../../../silan/bots/botState.logic";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { GroupSpaceConflictPlan } from "./groupDetails.types";

export function useGroupSpaceSwitch({
  environmentId,
  group,
  botsById,
  onDirectSpaceUpdate,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly onDirectSpaceUpdate: (nextSpaceId: SilanSpaceId | null) => Promise<boolean>;
}) {
  const gt = useGT();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });

  const [spaceConflictPlan, setSpaceConflictPlan] = useState<GroupSpaceConflictPlan | null>(null);
  const [conflictPendingMode, setConflictPendingMode] = useState<"keep" | "remove" | null>(null);
  const [conflictErrorMessage, setConflictErrorMessage] = useState<string | null>(null);

  const handleRequestSpaceSwitch = async (nextSpaceId: SilanSpaceId | null) => {
    const plan = planGroupSpaceSwitch({ group, botsById, nextSpaceId });
    if (plan.kind === "noop") return;
    if (plan.kind === "conflict") {
      setConflictErrorMessage(null);
      setSpaceConflictPlan(plan);
      return;
    }
    await onDirectSpaceUpdate(plan.nextSpaceId);
  };

  const dismissSpaceConflict = () => {
    if (conflictPendingMode !== null) return;
    setSpaceConflictPlan(null);
    setConflictErrorMessage(null);
  };

  const handleKeepPermanentAndSwitch = async () => {
    if (!spaceConflictPlan || conflictPendingMode !== null) return;
    setConflictPendingMode("keep");
    setConflictErrorMessage(null);

    for (const item of spaceConflictPlan.conflictingBots) {
      const keepRes = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "keepTemporary",
            botId: item.bot.id,
            expectedRevision: item.bot.revision,
          },
        },
      });
      const keepErr = extractBotCommandErrorMessage(keepRes, gt);
      if (keepErr !== null) {
        setConflictPendingMode(null);
        setConflictErrorMessage(keepErr);
        return;
      }
    }

    const updateRes = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: spaceConflictPlan.nextSpaceId,
        },
      },
    });
    setConflictPendingMode(null);
    const updateErr = extractBotCommandErrorMessage(updateRes, gt);
    if (updateErr !== null) {
      setConflictErrorMessage(updateErr);
      return;
    }
    setSpaceConflictPlan(null);
  };

  const handleRemoveTemporaryAndSwitch = async () => {
    if (
      !spaceConflictPlan ||
      !spaceConflictPlan.canRemoveConflictingBots ||
      conflictPendingMode !== null
    ) {
      return;
    }
    setConflictPendingMode("remove");
    setConflictErrorMessage(null);

    const updateRes = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: spaceConflictPlan.nextSpaceId,
          members: spaceConflictPlan.remainingMembers,
          ...(spaceConflictPlan.replacementLead ? { lead: spaceConflictPlan.replacementLead } : {}),
        },
      },
    });
    setConflictPendingMode(null);
    const updateErr = extractBotCommandErrorMessage(updateRes, gt);
    if (updateErr !== null) {
      setConflictErrorMessage(updateErr);
      return;
    }
    setSpaceConflictPlan(null);
  };

  return {
    spaceConflictPlan,
    conflictPendingMode,
    conflictErrorMessage,
    dismissSpaceConflict,
    handleRequestSpaceSwitch,
    handleKeepPermanentAndSwitch,
    handleRemoveTemporaryAndSwitch,
  };
}
