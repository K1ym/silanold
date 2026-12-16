import { type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import { Link } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { InfoIcon, PanelRightIcon, ScaleIcon } from "lucide-react";

import { Button } from "../../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../../components/ui/empty";
import { PopoverCreateHandle, PopoverTrigger } from "../../../components/ui/popover";
import { SidebarInset } from "../../../components/ui/sidebar";
import { Toggle } from "../../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../../components/WorkspacePageHeader";
import { isElectron } from "../../../env";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import {
  deriveBotAvatarRingState,
  type GroupMemberPresenceSummary,
  type ResolvedGroupBoundSpace,
} from "../groupState.logic";
import { SilanBotAvatar, SilanGroupAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";

export function GroupEmptyShell({
  headerTitle,
  emptyTitle,
  backAction,
}: {
  readonly headerTitle: string;
  readonly emptyTitle: string;
  readonly backAction?: { readonly label: string; readonly onClick: () => void };
}) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <h1 data-silan-display="" className="text-sm font-medium">
          {headerTitle}
        </h1>
      </WorkspacePageHeader>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>{emptyTitle}</EmptyTitle>
        </EmptyHeader>
        {backAction ? (
          <Button size="sm" variant="secondary" onClick={backAction.onClick}>
            {backAction.label}
          </Button>
        ) : null}
      </Empty>
    </SidebarInset>
  );
}

const BLIND_REVIEW_HEADER_LABELS = {
  zh: { active: "盲评进行中", start: "发起双轮盲评" },
  en: { active: "Review active", start: "Start blind review" },
} as const;

export function GroupPageHeader({
  anchorRef,
  environmentId,
  group,
  boundSpaceResolved,
  spaceSealState,
  botsById,
  presence,
  leadName,
  participantCount,
  presenceSummaryText,
  detailsCardMode,
  groupDetailsOpen,
  groupDetailsPopoverHandle,
  rightPanelOpen,
  canStartBlindReview,
  blindReviewActive,
  onStartBlindReview,
  onToggleGroupDetails,
  onToggleInlineGroupDetails,
  onToggleRightPanel,
}: {
  readonly anchorRef: React.RefObject<HTMLElement | null>;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly boundSpaceResolved: ResolvedGroupBoundSpace | null;
  readonly spaceSealState: "idle" | "work" | "wait";
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly presence: GroupMemberPresenceSummary;
  readonly leadName: string;
  readonly participantCount: number;
  readonly presenceSummaryText: string;
  readonly detailsCardMode: "inline" | "popover";
  readonly groupDetailsOpen: boolean;
  readonly groupDetailsPopoverHandle: ReturnType<typeof PopoverCreateHandle>;
  readonly rightPanelOpen: boolean;
  readonly canStartBlindReview: boolean;
  readonly blindReviewActive: boolean;
  readonly onStartBlindReview: () => void;
  readonly onToggleGroupDetails: () => void;
  readonly onToggleInlineGroupDetails: () => void;
  readonly onToggleRightPanel: () => void;
}) {
  const gt = useGT();
  const isZh = useLocale()?.toLowerCase().startsWith("zh") ?? false;
  const blindReviewBtnLabel = isZh
    ? blindReviewActive
      ? BLIND_REVIEW_HEADER_LABELS.zh.active
      : BLIND_REVIEW_HEADER_LABELS.zh.start
    : blindReviewActive
      ? BLIND_REVIEW_HEADER_LABELS.en.active
      : BLIND_REVIEW_HEADER_LABELS.en.start;
  return (
    <WorkspacePageHeader ref={anchorRef} electron={isElectron}>
      <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {boundSpaceResolved ? (
            <>
              <SilanSpaceSeal space={boundSpaceResolved.space} state={spaceSealState} size="sm" />
              <Link
                to="/spaces/$spaceId"
                params={{ spaceId: boundSpaceResolved.space.id }}
                search={{ environmentId }}
                className="max-w-44 truncate rounded-sm text-sm text-muted-foreground hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {boundSpaceResolved.space.title}
              </Link>
              <span className="text-muted-foreground/70" aria-hidden="true">
                /
              </span>
            </>
          ) : (
            <SilanGroupAvatar
              lead={group.lead}
              members={group.members}
              botsById={botsById}
              size={24}
            />
          )}
          <h1 data-silan-display="" className="truncate text-sm font-medium text-foreground">
            {group.title}
          </h1>
          <span data-silan-grp-role-tag="lead" className="tabular-nums">
            {gt("{lead} leads · {count}", {
              lead: leadName,
              count: participantCount,
            })}
          </span>
          {group.lifecycle === "archived" ? (
            <span data-silan-grp-role-tag="">{gt("Archived")}</span>
          ) : null}
        </div>

        <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-1.5">
          {group.lifecycle === "active" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canStartBlindReview || blindReviewActive}
              data-testid="group-start-blind-review-btn"
              onClick={onStartBlindReview}
            >
              <ScaleIcon className="size-3.5" />
              <span>{blindReviewBtnLabel}</span>
            </Button>
          ) : null}

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-silan-grp-ppl-pill=""
                  data-testid="group-presence-pill"
                  aria-label={gt("Live member status: {summary}", {
                    summary: presenceSummaryText,
                  })}
                  onClick={onToggleGroupDetails}
                />
              }
            >
              <span data-silan-grp-ppl-avs="" aria-hidden="true">
                {group.lead.kind === "silan" ? <SilanMonogramAvatar size={21} /> : null}
                {group.members.slice(0, 4).map((member) => {
                  const memberBot = botsById.get(member.botId);
                  const ring =
                    presence.ringByBotId.get(member.botId) ??
                    (memberBot ? deriveBotAvatarRingState(memberBot) : "idle");
                  return (
                    <SilanBotAvatar
                      key={member.botId}
                      seed={memberBot?.avatar.seed ?? "eng"}
                      state={ring}
                      size={21}
                    />
                  );
                })}
              </span>
              <span className="tabular-nums">{presenceSummaryText}</span>
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Live member status")}</TooltipPopup>
          </Tooltip>

          <Tooltip>
            {detailsCardMode === "popover" ? (
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    handle={groupDetailsPopoverHandle}
                    render={
                      <Toggle
                        size="sm"
                        variant="ghost"
                        pressed={groupDetailsOpen}
                        aria-label={gt("This group")}
                      >
                        <InfoIcon className="size-4" />
                      </Toggle>
                    }
                  />
                }
              />
            ) : (
              <TooltipTrigger
                render={
                  <Toggle
                    size="sm"
                    variant="ghost"
                    pressed={groupDetailsOpen}
                    onPressedChange={onToggleInlineGroupDetails}
                    aria-label={gt("This group")}
                  >
                    <InfoIcon className="size-4" />
                  </Toggle>
                }
              />
            )}
            <TooltipPopup side="bottom">{gt("This group")}</TooltipPopup>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Toggle
                  size="sm"
                  variant="ghost"
                  pressed={rightPanelOpen}
                  onPressedChange={onToggleRightPanel}
                  aria-label={gt("View changes or notes in side panel")}
                >
                  <PanelRightIcon className="size-4" />
                </Toggle>
              }
            />
            <TooltipPopup side="bottom">{gt("View changes or notes in side panel")}</TooltipPopup>
          </Tooltip>
        </div>
      </div>
    </WorkspacePageHeader>
  );
}
