import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";

import { SilanBotAvatar } from "../../../silan/bots/SilanBotAvatar";
import { SilanSpaceSeal } from "../../../silan/spaces/SilanSpaceSeal";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import type { GroupBoundSpaceSummary, GroupSpaceConflictPlan } from "./groupDetails.types";

export function GroupSpaceConflictDialog({
  plan,
  boundSpace,
  spacesById,
  pendingMode,
  errorMessage,
  onDismiss,
  onRemoveTemporaryAndSwitch,
  onKeepPermanentAndSwitch,
}: {
  readonly plan: GroupSpaceConflictPlan | null;
  readonly boundSpace: GroupBoundSpaceSummary | null;
  readonly spacesById: ReadonlyMap<SilanSpaceId, GroupBoundSpaceSummary>;
  readonly pendingMode: "keep" | "remove" | null;
  readonly errorMessage: string | null;
  readonly onDismiss: () => void;
  readonly onRemoveTemporaryAndSwitch: () => void;
  readonly onKeepPermanentAndSwitch: () => void;
}) {
  const gt = useGT();
  const conflictTargetSpace =
    plan && plan.nextSpaceId !== null ? (spacesById.get(plan.nextSpaceId) ?? null) : null;
  const firstConflictEntry = plan?.conflictingBots[0] ?? null;
  const firstConflictLockedTitle = firstConflictEntry
    ? (spacesById.get(firstConflictEntry.lockedSpaceId)?.title ?? firstConflictEntry.lockedSpaceId)
    : "";

  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDismiss();
      }}
    >
      <DialogPopup
        data-silan-dialog-popup=""
        className="max-w-115"
        data-testid="group-temp-bot-space-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">
              {conflictTargetSpace
                ? gt('Move Group to "{space}"?', { space: conflictTargetSpace.title })
                : gt('Remove Group from "{space}"?', {
                    space: boundSpace?.title ?? firstConflictLockedTitle,
                  })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {plan && plan.conflictingBots.length === 1 && firstConflictEntry
              ? gt(
                  '{bot} is a temporary Bot locked to "{lockedSpace}" and cannot follow this Group while temporary.',
                  {
                    bot: firstConflictEntry.bot.name,
                    lockedSpace: firstConflictLockedTitle,
                  },
                )
              : gt(
                  "{bots} are temporary Bots locked to their original space and cannot follow this Group while temporary.",
                  {
                    bots: plan?.conflictingBots.map((entry) => entry.bot.name).join("、") ?? "",
                  },
                )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-2.5">
            {plan ? (
              <div
                data-silan-bot-mist=""
                className="flex flex-col gap-2 rounded-xl px-3.5 py-2.5 text-xs"
              >
                {plan.conflictingBots.map((entry) => {
                  const lockedSpace = spacesById.get(entry.lockedSpaceId);
                  const lockedTitle = lockedSpace?.title ?? entry.lockedSpaceId;
                  return (
                    <div key={entry.bot.id} className="flex items-center gap-2">
                      <SilanBotAvatar seed={entry.bot.avatar.seed} size={22} />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {entry.bot.name}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                        <SilanSpaceSeal
                          space={{ id: entry.lockedSpaceId, title: lockedTitle }}
                          size="2xs"
                        />
                        <span>{gt("Locked to {space}", { space: lockedTitle })}</span>
                      </span>
                    </div>
                  );
                })}
                <p className="leading-relaxed text-muted-foreground">
                  {plan.canRemoveConflictingBots
                    ? gt(
                        "Keep it as permanent to bring it along, or remove it from this Group in one step.",
                      )
                    : gt(
                        "This Bot is the only member in the Group; keep it as permanent before switching spaces.",
                      )}
                  {plan.replacementLead && plan.canRemoveConflictingBots
                    ? ` ${gt("Removing it will also hand Group lead back to Silan.")}`
                    : ""}
                </p>
              </div>
            ) : null}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pendingMode !== null} onClick={onDismiss}>
            {gt("Cancel")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            data-testid="group-space-conflict-remove-bot"
            disabled={pendingMode !== null || !plan?.canRemoveConflictingBots}
            onClick={onRemoveTemporaryAndSwitch}
          >
            {pendingMode === "remove" ? gt("Removing & switching…") : gt("Remove from Group first")}
          </Button>
          <Button
            type="button"
            variant="default"
            data-testid="group-space-conflict-keep-permanent"
            disabled={pendingMode !== null}
            onClick={onKeepPermanentAndSwitch}
          >
            {pendingMode === "keep" ? gt("Keeping & switching…") : gt("Keep as permanent")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
