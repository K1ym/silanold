import type {
  EditorId,
  EnvironmentId,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, GitBranchIcon, PlusIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { SilanSpaceSeal, type useSilanSpacesState } from "../../../silan/spaces";
import { OpenInPicker } from "../../chat/OpenInPicker";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import GitActionsControl from "../../GitActionsControl";
import type { resolveChangesTotals } from "../../GitActionsControl.logic";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import type { TopicMountSelectorOption } from "./topicContextAndMounts.logic";

type TopicSpace = ReturnType<typeof useSilanSpacesState>["spaces"][number];

export function TopicSpaceAndGitSection({
  environmentId,
  explicitEnvironmentId,
  editable,
  topicSpace,
  candidateSpaces,
  mountOptions,
  switchingMountId,
  mountSwitchError,
  mountDisplayTitle,
  branchName,
  gitCwd,
  isGitRepo,
  gitThreadRef,
  gitChanges,
  gitActionsOpen,
  keybindings,
  availableEditors,
  onToggleGitActions,
  onOpenGitChanges,
  onAssignSpace,
  onSelectMount,
  onOpenCreateSpace,
  onRememberSelection,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly editable: boolean;
  readonly topicSpace: TopicSpace | null;
  readonly candidateSpaces: ReadonlyArray<TopicSpace>;
  readonly mountOptions: ReadonlyArray<TopicMountSelectorOption>;
  readonly switchingMountId: SilanSpaceMountId | null;
  readonly mountSwitchError: string | null;
  readonly mountDisplayTitle: string | null;
  readonly branchName: string | null;
  readonly gitCwd: string | null;
  readonly isGitRepo: boolean;
  readonly gitThreadRef: ScopedThreadRef | null;
  readonly gitChanges: ReturnType<typeof resolveChangesTotals>;
  readonly gitActionsOpen: boolean;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly onToggleGitActions: () => void;
  readonly onOpenGitChanges: () => void;
  readonly onAssignSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onSelectMount: (mountId: SilanSpaceMountId) => void;
  readonly onOpenCreateSpace: () => void;
  readonly onRememberSelection: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  return (
    <ThreadDetailsSection
      headingId="silan-topic-space-heading"
      title={gt("Space")}
      separated={false}
      actions={
        topicSpace ? (
          editable ? (
            <button
              type="button"
              onClick={() => onAssignSpace(null)}
              className="cursor-pointer rounded-md px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {gt("Remove from space")}
            </button>
          ) : null
        ) : (
          <span className="text-2xs text-muted-foreground">{gt("In “Other topics”")}</span>
        )
      }
    >
      <div className="flex flex-col gap-0.5">
        {topicSpace ? (
          <div className="flex min-h-8 items-center gap-2 rounded-lg px-2.5 py-1 text-xs hover:bg-silan-row">
            <button
              type="button"
              onClick={() => {
                onRememberSelection();
                void navigate({
                  to: "/spaces/$spaceId",
                  params: { spaceId: topicSpace.id },
                  ...(explicitEnvironmentId
                    ? { search: { environmentId: explicitEnvironmentId } }
                    : {}),
                });
              }}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-md"
            >
              <SilanSpaceSeal space={topicSpace} size="sm" />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                {topicSpace.title}
              </span>
            </button>
            {editable ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-mist px-2 text-2xs text-muted-foreground hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    />
                  }
                >
                  <span>{gt("Switch space")}</span>
                  <ChevronDownIcon aria-hidden="true" className="size-3" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {candidateSpaces.map((sp) => (
                    <MenuItem key={sp.id} onClick={() => onAssignSpace(sp.id)}>
                      <SilanSpaceSeal space={sp} size="xs" />
                      <span className="truncate">{sp.title}</span>
                    </MenuItem>
                  ))}
                  {candidateSpaces.length > 0 ? <MenuSeparator /> : null}
                  <MenuItem onClick={onOpenCreateSpace}>
                    <PlusIcon className="size-3.5 text-primary" />
                    <span>{gt("Create a space…")}</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        ) : (
          <div className="flex min-h-8 items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-xs hover:bg-silan-row">
            <span className="min-w-0 truncate text-muted-foreground">{gt("Not in any space")}</span>
            {editable ? (
              candidateSpaces.length > 0 ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-accent-surface px-2 text-2xs font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      />
                    }
                  >
                    <span>{gt("Move to space…")}</span>
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {candidateSpaces.map((sp) => (
                      <MenuItem key={sp.id} onClick={() => onAssignSpace(sp.id)}>
                        <SilanSpaceSeal space={sp} size="xs" />
                        <span className="truncate">{sp.title}</span>
                      </MenuItem>
                    ))}
                    <MenuSeparator />
                    <MenuItem onClick={onOpenCreateSpace}>
                      <PlusIcon className="size-3.5 text-primary" />
                      <span>{gt("Create a space…")}</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : (
                <button
                  type="button"
                  onClick={onOpenCreateSpace}
                  className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-accent-surface px-2 text-2xs font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span>{gt("Move to space…")}</span>
                </button>
              )
            ) : null}
          </div>
        )}

        {mountOptions.length > 1 ? (
          <div
            data-testid="topic-mount-switcher"
            className="mt-1.5 flex flex-col gap-1.5 px-2 pb-1"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-1.5 text-2xs text-muted-foreground">
              <span className="font-medium text-foreground">
                <T>Target mount for new tasks</T>
              </span>
              <span>
                <T>In-flight tasks stay on their current branch</T>
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label={gt("Target mount for new tasks")}
              className="flex flex-col gap-1"
            >
              {mountOptions.map((option) => (
                <button
                  key={option.mountId}
                  type="button"
                  role="radio"
                  aria-checked={option.isSelected}
                  disabled={!editable || switchingMountId !== null || option.missing}
                  data-testid={`topic-mount-option-${option.mountId}`}
                  onClick={() => {
                    if (!option.isSelected) onSelectMount(option.mountId);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-55",
                    option.isSelected
                      ? "border-foreground bg-silan-mist"
                      : "border-border/70 bg-transparent hover:bg-silan-row",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">{option.title}</span>
                      {option.isDefault ? (
                        <span className="shrink-0 text-2xs text-muted-foreground">
                          <T>Primary</T>
                        </span>
                      ) : null}
                    </div>
                    <div
                      data-silan-mono=""
                      className="mt-0.5 truncate text-2xs text-muted-foreground"
                    >
                      {option.workspaceRoot}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 text-2xs whitespace-nowrap",
                      option.isSelected ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {switchingMountId === option.mountId ? (
                      <T>Switching…</T>
                    ) : option.isSelected ? (
                      <T>Bound</T>
                    ) : (
                      <T>Switch</T>
                    )}
                  </span>
                </button>
              ))}
            </div>

            {mountSwitchError ? (
              <p role="alert" className="text-2xs text-destructive">
                {mountSwitchError}
              </p>
            ) : null}
          </div>
        ) : null}

        {mountDisplayTitle || branchName ? (
          <button
            type="button"
            aria-expanded={gitCwd ? gitActionsOpen : undefined}
            onClick={onToggleGitActions}
            className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 text-start text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <Tooltip>
              <TooltipTrigger
                render={<span data-silan-mono="" className="min-w-0 flex-1 truncate" />}
              >
                {mountDisplayTitle && branchName
                  ? `${mountDisplayTitle} · ${branchName}`
                  : (branchName ?? mountDisplayTitle)}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {mountDisplayTitle && branchName
                  ? `${mountDisplayTitle} · ${branchName}`
                  : (branchName ?? mountDisplayTitle)}
              </TooltipPopup>
            </Tooltip>
            {gitChanges && (gitChanges.insertions > 0 || gitChanges.deletions > 0) ? (
              <span
                data-silan-mono=""
                className="ms-auto inline-flex shrink-0 items-center gap-1 text-2xs tabular-nums"
              >
                <span className="text-silan-ok">{`+${gitChanges.insertions}`}</span>
                <span className="text-silan-danger">{`-${gitChanges.deletions}`}</span>
              </span>
            ) : null}
          </button>
        ) : null}

        {gitActionsOpen && gitCwd ? (
          <div className="mt-0.5 flex flex-col gap-0.5">
            <OpenInPicker
              environmentId={environmentId}
              keybindings={keybindings}
              availableEditors={availableEditors}
              openInCwd={gitCwd}
              enableShortcut={false}
              displayMode="panel"
            />
            {isGitRepo ? (
              <GitActionsControl
                gitCwd={gitCwd}
                activeThreadRef={gitThreadRef}
                showActions
                showChanges
                onOpenChanges={onOpenGitChanges}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
