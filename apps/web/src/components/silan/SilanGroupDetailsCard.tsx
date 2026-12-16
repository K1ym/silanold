import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { formatBotRunnerKey } from "../../silan/bots/botState.logic";
import { BotProviderUnavailableAlert } from "../../silan/bots/SilanBotAvatar";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import { validateSilanSearch } from "./SilanConversation.logic";
import type { SilanGroupDetailsCardProps } from "./groupDetails/groupDetails.types";
import { GroupLeadAndMembersSection } from "./groupDetails/GroupLeadAndMembersSection";
import { GroupMetaAndSpaceSection } from "./groupDetails/GroupMetaAndSpaceSection";
import { GroupSpaceConflictDialog } from "./groupDetails/GroupSpaceConflictDialog";
import { useGroupDetailsMutations } from "./groupDetails/useGroupDetailsMutations";

export function SilanGroupDetailsCard({
  hostRef,
  anchor,
  handle,
  environmentId,
  explicitEnvironmentId,
  group,
  bots,
  spaces = [],
  boundSpace = null,
  spaceTileState = "idle",
  providerEntries = [],
  runnerOverrides,
  providerLabelsByInstanceId,
  runningBotIds,
  waitingBotIds,
  onRequestDissolve,
  onRequestCreateBot,
}: SilanGroupDetailsCardProps) {
  const gt = useGT();
  const urlEnvironmentId = useLocation({
    select: (location) =>
      validateSilanSearch(location.search as Record<string, unknown>).environmentId,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const envSearch = silanEnvironmentSearch(
    explicitEnvironmentId ??
      urlEnvironmentId ??
      (primaryEnvironmentId !== null && environmentId !== primaryEnvironmentId
        ? environmentId
        : undefined),
  );

  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const spacesById = new Map(spaces.map((space) => [space.id, space] as const));

  const handleCloseCard = () => {
    const store = useRightPanelStore.getState();
    store.setThreadPanelOpen(hostRef, "inline", false);
    store.setThreadPanelOpen(hostRef, "popover", false);
  };

  const mutations = useGroupDetailsMutations({
    environmentId,
    envSearch,
    group,
    botsById,
    providerEntries,
    onCloseCard: handleCloseCard,
  });

  const groupOverrideSignature = (runnerOverrides ?? [])
    .filter(
      (item) =>
        (item.scope.kind === "group" && item.scope.groupId === group.id) ||
        (group.conversationId !== null &&
          item.scope.kind === "conversation" &&
          item.scope.conversationId === group.conversationId),
    )
    .map((item) => `${item.botId}:${formatBotRunnerKey(item.runner)}`)
    .join(",");

  const contentKey = [
    group.id,
    group.revision,
    mutations.editingMeta ? "edit" : "view",
    group.members.length,
    boundSpace?.id ?? "unbound",
    spaces.length,
    runningBotIds?.size ?? 0,
    waitingBotIds?.size ?? 0,
    groupOverrideSignature,
  ].join(":");

  return (
    <>
      <ThreadDetailsCard
        threadRef={hostRef}
        anchor={anchor}
        handle={handle}
        contentKey={contentKey}
      >
        {() => (
          <div data-testid="group-management-panel">
            <GroupMetaAndSpaceSection
              group={group}
              envSearch={envSearch}
              spaces={spaces}
              boundSpace={boundSpace}
              spaceTileState={spaceTileState}
              editingMeta={mutations.editingMeta}
              draftTitle={mutations.draftTitle}
              draftGoal={mutations.draftGoal}
              busy={mutations.busy}
              onDraftTitleChange={mutations.setDraftTitle}
              onDraftGoalChange={mutations.setDraftGoal}
              onStartEditMeta={mutations.startEditMeta}
              onCancelEditMeta={mutations.cancelEditMeta}
              onSaveMeta={() => void mutations.handleSaveMeta()}
              onCloseCard={handleCloseCard}
              onRequestSpaceSwitch={(nextSpaceId) =>
                void mutations.handleRequestSpaceSwitch(nextSpaceId)
              }
            />

            <GroupLeadAndMembersSection
              group={group}
              bots={bots}
              botsById={botsById}
              envSearch={envSearch}
              providerEntries={providerEntries}
              runnerOverrides={runnerOverrides}
              providerLabelsByInstanceId={providerLabelsByInstanceId}
              runningBotIds={runningBotIds}
              waitingBotIds={waitingBotIds}
              busy={mutations.busy}
              onChangeLead={(nextLead) => void mutations.handleChangeLead(nextLead)}
              onSetMemberRole={(botId, role) => void mutations.handleSetMemberRole(botId, role)}
              onRemoveMember={(botId) => void mutations.handleRemoveMember(botId)}
              onInviteBot={(botId) => void mutations.handleInviteBot(botId)}
              onSetMemberRunnerOverride={(botId, scope, runner) =>
                void mutations.handleSetMemberRunnerOverride(botId, scope, runner)
              }
              onRequestCreateBot={onRequestCreateBot}
            />

            {mutations.unavailableError ? (
              <BotProviderUnavailableAlert
                notice={mutations.unavailableError}
                className="px-4 pb-2"
              />
            ) : mutations.errorMessage ? (
              <p role="alert" className="px-4 pb-2 text-xs text-destructive">
                {mutations.errorMessage}
              </p>
            ) : null}

            {group.lifecycle === "active" ? (
              <ThreadDetailsSection
                headingId="silan-group-actions-heading"
                title={gt("Actions")}
                showHeading={false}
              >
                <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={mutations.busy}
                    onClick={() => void mutations.handleArchiveGroup()}
                  >
                    {gt("Archive Group")}
                  </Button>
                  <button
                    type="button"
                    disabled={mutations.busy}
                    onClick={onRequestDissolve}
                    className="cursor-pointer rounded-sm px-1.5 py-1 text-xs font-medium text-destructive hover:underline disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {gt("Dissolve Group")}
                  </button>
                </div>
              </ThreadDetailsSection>
            ) : null}
          </div>
        )}
      </ThreadDetailsCard>

      <GroupSpaceConflictDialog
        plan={mutations.spaceConflictPlan}
        boundSpace={boundSpace}
        spacesById={spacesById}
        pendingMode={mutations.conflictPendingMode}
        errorMessage={mutations.conflictErrorMessage}
        onDismiss={mutations.dismissSpaceConflict}
        onRemoveTemporaryAndSwitch={() => void mutations.handleRemoveTemporaryAndSwitch()}
        onKeepPermanentAndSwitch={() => void mutations.handleKeepPermanentAndSwitch()}
      />
    </>
  );
}
