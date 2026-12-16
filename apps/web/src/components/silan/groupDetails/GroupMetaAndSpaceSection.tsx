import type { SilanBotGroup } from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, PencilIcon, XIcon } from "lucide-react";

import type { silanEnvironmentSearch } from "../../../silan/shell/silanSearch";
import { SilanSpaceSeal } from "../../../silan/spaces/SilanSpaceSeal";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Textarea } from "../../ui/textarea";
import type { GroupBoundSpaceSummary, GroupSpaceTileState } from "./groupDetails.types";

export function GroupMetaAndSpaceSection({
  group,
  envSearch,
  spaces,
  boundSpace,
  spaceTileState,
  editingMeta,
  draftTitle,
  draftGoal,
  busy,
  onDraftTitleChange,
  onDraftGoalChange,
  onStartEditMeta,
  onCancelEditMeta,
  onSaveMeta,
  onCloseCard,
  onRequestSpaceSwitch,
}: {
  readonly group: SilanBotGroup;
  readonly envSearch: ReturnType<typeof silanEnvironmentSearch>;
  readonly spaces: ReadonlyArray<GroupBoundSpaceSummary>;
  readonly boundSpace: GroupBoundSpaceSummary | null;
  readonly spaceTileState: GroupSpaceTileState;
  readonly editingMeta: boolean;
  readonly draftTitle: string;
  readonly draftGoal: string;
  readonly busy: boolean;
  readonly onDraftTitleChange: (value: string) => void;
  readonly onDraftGoalChange: (value: string) => void;
  readonly onStartEditMeta: () => void;
  readonly onCancelEditMeta: () => void;
  readonly onSaveMeta: () => void;
  readonly onCloseCard: () => void;
  readonly onRequestSpaceSwitch: (nextSpaceId: SilanSpaceId | null) => void;
}) {
  const gt = useGT();

  return (
    <>
      <ThreadDetailsSection
        headingId="silan-group-goal-heading"
        title={gt("This group")}
        separated={false}
        actions={
          <div className="flex items-center gap-0.5">
            {group.lifecycle === "active" && !editingMeta ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Edit name and goal")}
                onClick={onStartEditMeta}
              >
                <PencilIcon className="size-3.5" />
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Close This Group")}
              onClick={onCloseCard}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        }
      >
        {editingMeta ? (
          <div className="flex flex-col gap-2 px-2.5 py-1">
            <Input
              size="sm"
              value={draftTitle}
              aria-label={gt("Group name")}
              onChange={(event) => onDraftTitleChange(event.target.value)}
            />
            <Textarea
              rows={2}
              value={draftGoal}
              aria-label={gt("Group goal")}
              placeholder={gt("Add a clear Group goal…")}
              onChange={(event) => onDraftGoalChange(event.target.value)}
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="ghost" disabled={busy} onClick={onCancelEditMeta}>
                {gt("Cancel")}
              </Button>
              <Button size="xs" variant="default" disabled={busy} onClick={onSaveMeta}>
                {gt("Save")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="px-2.5 py-0.5">
            <div className="text-sm font-medium text-foreground">{group.title}</div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              {group.goal ?? gt("No shared goal recorded yet.")}
            </p>
          </div>
        )}
      </ThreadDetailsSection>

      <ThreadDetailsSection
        headingId="silan-group-space-heading"
        title={gt("Bound space")}
        actions={
          boundSpace ? (
            group.lifecycle === "active" ? (
              <button
                type="button"
                disabled={busy}
                data-silan-txt-act=""
                data-testid="group-remove-space-btn"
                onClick={() => onRequestSpaceSwitch(null)}
                className="text-2xs disabled:opacity-50"
              >
                {gt("Remove from space")}
              </button>
            ) : (
              <Link
                to="/spaces/$spaceId"
                params={{ spaceId: boundSpace.id }}
                search={envSearch}
                data-silan-txt-act=""
                className="inline-flex items-center gap-0.5 text-2xs"
              >
                <span>{gt("Open space")}</span>
                <ArrowUpRightIcon className="size-3" />
              </Link>
            )
          ) : null
        }
      >
        {boundSpace ? (
          <div className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row">
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: boundSpace.id }}
              search={envSearch}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <SilanSpaceSeal
                space={boundSpace}
                state={
                  spaceTileState === "needsYou"
                    ? "wait"
                    : spaceTileState === "working"
                      ? "work"
                      : "idle"
                }
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-foreground">{boundSpace.title}</div>
                <div className="truncate text-2xs text-muted-foreground">
                  {boundSpace.isPureResearch
                    ? gt("Shares notes and topics in this space")
                    : gt("Shares mounts and notes in this space")}
                </div>
              </div>
            </Link>

            {group.lifecycle === "active" && spaces.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={gt("Switch space")}
                      data-silan-grp-role-sel=""
                      data-testid="group-switch-space-trigger"
                    />
                  }
                >
                  <span>{gt("Switch space")}</span>
                  <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
                </MenuTrigger>
                <MenuPopup align="end" data-testid="group-switch-space-menu">
                  {spaces.map((space) => {
                    const isCurrent = space.id === boundSpace.id;
                    return (
                      <MenuItem key={space.id} onClick={() => onRequestSpaceSwitch(space.id)}>
                        <SilanSpaceSeal space={space} size="xs" />
                        <span className="flex-1 truncate">{space.title}</span>
                        {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                      </MenuItem>
                    );
                  })}
                  <MenuSeparator />
                  <MenuItem onClick={() => onRequestSpaceSwitch(null)}>
                    <span>{gt("Remove from space (independent Group)")}</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        ) : (
          <div className="flex min-h-9 items-center justify-between gap-2 px-2.5 py-1 text-xs">
            <span className="truncate text-muted-foreground">
              {gt("Independent Group (not in a space)")}
            </span>
            {group.lifecycle === "active" && spaces.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={gt("Move to space")}
                      data-silan-grp-role-sel=""
                      data-testid="group-switch-space-trigger"
                    />
                  }
                >
                  <span>{gt("Move to space")}</span>
                  <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
                </MenuTrigger>
                <MenuPopup align="end" data-testid="group-switch-space-menu">
                  {spaces.map((space) => (
                    <MenuItem key={space.id} onClick={() => onRequestSpaceSwitch(space.id)}>
                      <SilanSpaceSeal space={space} size="xs" />
                      <span className="flex-1 truncate">{space.title}</span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        )}
      </ThreadDetailsSection>
    </>
  );
}
