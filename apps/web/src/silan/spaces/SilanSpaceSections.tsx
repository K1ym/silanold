import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  silanBotRunnerInstanceId,
  type SilanBotId,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, EllipsisIcon, FolderIcon, PlusIcon, XIcon } from "lucide-react";

import { PierreEntryIcon } from "../../components/chat/PierreEntryIcon";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useTheme } from "../../hooks/useTheme";
import { hasSpecificPierreIconForFileName } from "../../pierre-icons";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SpaceLinkPicker } from "./SpaceLinkPicker";
import {
  isNoteEditedBySilan,
  resolveSpaceNoteIconPath,
  shortenSilanDisplayPath,
  type SilanMountShareTarget,
  type SilanSpaceWorkflowStub,
} from "./silanSpaces.logic";

export interface ResolvedSpaceMount {
  readonly mount: SilanSpaceMount;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

function SpaceMountStripItem({
  environmentId,
  item,
  index,
  total,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: ResolvedSpaceMount;
  readonly index: number;
  readonly total: number;
}) {
  const gt = useGT();
  const gitStatus = useEnvironmentQuery(
    item.workspaceRoot && !item.mount.missing
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: item.workspaceRoot, includeRemote: false },
        })
      : null,
  );
  const branchName = gitStatus.data?.isRepo ? gitStatus.data.refName : null;
  const roleLabel = item.mount.isDefault
    ? gt("Primary mount", { $context: "silan space mount strip role" })
    : total > 1 && index === 1
      ? gt("Spec mount", { $context: "silan space mount strip role" })
      : gt("Auxiliary mount", { $context: "silan space mount strip role" });

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="font-medium text-foreground">{item.title}</span>
      <span className="text-muted-foreground">
        ({roleLabel}
        {branchName ? (
          <>
            {" · "}
            <span data-silan-mono="" className="text-xs">
              {branchName}
            </span>
          </>
        ) : null}
        )
      </span>
    </span>
  );
}

export function SilanSpaceMountStrip({
  environmentId,
  resolvedMounts,
  onOpenMountDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly resolvedMounts: ReadonlyArray<ResolvedSpaceMount>;
  readonly onOpenMountDialog: () => void;
}) {
  const gt = useGT();
  return (
    <div
      data-silan-space-mount-strip=""
      aria-label={gt("Mounted workspaces in this space")}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground"
    >
      {resolvedMounts.map((item, index) => (
        <span key={item.mount.id} className="inline-flex items-center gap-2">
          {index > 0 ? (
            <span aria-hidden="true" className="text-muted-foreground/70 select-none">
              ·
            </span>
          ) : null}
          <SpaceMountStripItem
            environmentId={environmentId}
            item={item}
            index={index}
            total={resolvedMounts.length}
          />
        </span>
      ))}
      {resolvedMounts.length > 0 ? (
        <span aria-hidden="true" className="text-muted-foreground/70 select-none">
          ·
        </span>
      ) : null}
      <InlineButton tone="muted" onClick={onOpenMountDialog}>
        <T>Add mount</T>
      </InlineButton>
    </div>
  );
}

function SpaceMountItemRow({
  environmentId,
  projectId,
  title,
  workspaceRoot,
  isDefault,
  canMakeDefault,
  missing,
  siblingSpaces,
  onNavigateSpace,
  onSetDefault,
  onUnmount,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly isDefault: boolean;
  readonly canMakeDefault: boolean;
  readonly missing: boolean;
  readonly siblingSpaces: ReadonlyArray<SilanMountShareTarget>;
  readonly onNavigateSpace: (spaceId: string) => void;
  readonly onSetDefault?: (() => void) | undefined;
  readonly onUnmount: () => void;
}) {
  const gt = useGT();
  const gitStatus = useEnvironmentQuery(
    workspaceRoot && !missing
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: workspaceRoot, includeRemote: false },
        })
      : null,
  );
  const branchName = gitStatus.data?.isRepo ? gitStatus.data.refName : null;
  const shortenedPath = shortenSilanDisplayPath(workspaceRoot);

  return (
    <div
      data-silan-space-mount-row={projectId}
      data-silan-space-mount-primary={isDefault ? "true" : "false"}
      className="flex items-center justify-between gap-3 py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <FolderIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-medium text-foreground">{title}</span>
            {isDefault ? (
              <span
                data-silan-space-mount-default=""
                className="shrink-0 text-xs text-muted-foreground"
              >
                · <T context="silan space mount row">Primary mount</T>
              </span>
            ) : null}
            {branchName ? (
              <span
                data-silan-mono=""
                className="shrink-0 text-xs font-normal text-muted-foreground"
              >
                {branchName}
              </span>
            ) : null}
            {missing ? (
              <span className="rounded-sm bg-silan-ochre-surface px-1.5 py-0.5 text-2xs text-silan-ochre-foreground">
                <T>Path unavailable</T>
              </span>
            ) : null}
            {siblingSpaces.map((sibling) => (
              <button
                key={sibling.spaceId}
                type="button"
                onClick={() => onNavigateSpace(sibling.spaceId)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <span aria-hidden="true">·</span>
                <span>{gt("Also mounted in “{space}”", { space: sibling.spaceTitle })}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-2.5" />
              </button>
            ))}
          </div>
          {shortenedPath ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-silan-mono=""
                    className="block max-w-full truncate text-2xs font-normal text-muted-foreground"
                  />
                }
              >
                {shortenedPath}
              </TooltipTrigger>
              <TooltipPopup side="bottom">{workspaceRoot}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {!isDefault && canMakeDefault && onSetDefault ? (
          <InlineButton
            tone="muted"
            data-silan-space-set-default-mount={projectId}
            onClick={onSetDefault}
          >
            <T>Set as primary mount</T>
          </InlineButton>
        ) : null}
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Mount options for {name}", { name: title })}
              />
            }
          >
            <EllipsisIcon strokeWidth={1.5} />
          </MenuTrigger>
          <MenuPopup align="end">
            {!isDefault && canMakeDefault && onSetDefault ? (
              <>
                <MenuItem onClick={onSetDefault}>
                  <T>Set as primary mount</T>
                </MenuItem>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem variant="destructive" onClick={onUnmount}>
              <T>Unmount from this space</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

export function SpaceTopicsSection({
  spaceId,
  spaceTopics,
  looseTopics,
  limit,
  onFocusComposer,
  onOpenTopic,
  onAssignConversation,
}: {
  readonly spaceId: SilanSpaceId;
  readonly spaceTopics: ReadonlyArray<SilanConversation>;
  readonly looseTopics: ReadonlyArray<SilanConversation>;
  readonly limit?: number | undefined;
  readonly onFocusComposer: () => void;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onAssignConversation: (
    conversationId: SilanConversationId,
    targetSpaceId: SilanSpaceId | null,
  ) => void;
}) {
  const gt = useGT();
  const shownTopics = limit ? spaceTopics.slice(0, limit) : spaceTopics;
  const renderLinkTopicPicker = (align: "start" | "end") => (
    <SpaceLinkPicker
      items={looseTopics}
      getId={(topic) => topic.id}
      getLabel={(topic) => topic.title || gt("Untitled topic")}
      triggerLabel={gt("Add existing")}
      triggerAriaLabel={gt("Move existing topic into space")}
      searchPlaceholder={gt("Search topics…")}
      emptyLabel={gt("No unlinked topics available.")}
      noMatchLabel={gt("No matching topics.")}
      align={align}
      onSelect={(topic) => onAssignConversation(topic.id, spaceId)}
    />
  );

  return (
    <section className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 border-b border-border/75 pb-1.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xs font-medium text-foreground">
            <T>Topics</T>
          </h2>
          {spaceTopics.length > 0 ? (
            <span className="text-2xs font-normal text-muted-foreground tabular-nums">
              {spaceTopics.length}
            </span>
          ) : null}
        </div>
        {shownTopics.length > 0 ? (
          <div className="flex items-center gap-1">
            {looseTopics.length > 0 ? renderLinkTopicPicker("end") : null}
            <Button size="xs" variant="ghost" onClick={onFocusComposer}>
              <PlusIcon />
              <T>New topic</T>
            </Button>
          </div>
        ) : null}
      </div>

      {shownTopics.length === 0 ? (
        <div
          data-silan-space-empty-topics=""
          className="space-y-2 py-2.5 text-xs text-muted-foreground"
        >
          <p>
            <T>No topics in this space yet. Start a new one below or pull in an existing topic.</T>
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="secondary" onClick={onFocusComposer}>
              <PlusIcon />
              <T>New topic</T>
            </Button>
            {renderLinkTopicPicker("start")}
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {shownTopics.map((topic) => (
            <div
              key={topic.id}
              className="group/topic flex items-center justify-between gap-2.5 py-2.5 transition-colors duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none"
            >
              <button
                type="button"
                onClick={() => onOpenTopic(topic.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-baseline justify-between gap-3 text-start outline-none"
              >
                <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-foreground group-hover/topic:text-primary">
                  {topic.title || gt("Untitled topic")}
                </span>
                <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                  {formatDayAwareTimestamp(topic.lastMessageAt ?? topic.updatedAt, "locale")}
                </span>
              </button>
              <span className="opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-hover/topic:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Topic options")}
                      />
                    }
                  >
                    <EllipsisIcon strokeWidth={1.5} />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => onOpenTopic(topic.id)}>
                      <T>Open topic</T>
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem onClick={() => onAssignConversation(topic.id, null)}>
                      <T>Move to Other topics</T>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function SpaceNotesSection({
  spaceId,
  spaceNotes,
  unlinkedNotes,
  limit,
  onCreateNote,
  onOpenNote,
  onLinkNote,
}: {
  readonly spaceId: SilanSpaceId;
  readonly spaceNotes: ReadonlyArray<SilanNotePage>;
  readonly unlinkedNotes: ReadonlyArray<SilanNotePage>;
  readonly limit?: number | undefined;
  readonly onCreateNote: () => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId) => void;
  readonly onLinkNote: (page: SilanNotePage, targetSpaceId: SilanSpaceId | null) => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const shownNotes = limit ? spaceNotes.slice(0, limit) : spaceNotes;
  const renderLinkNotePicker = (align: "start" | "end") => (
    <SpaceLinkPicker
      items={unlinkedNotes}
      getId={(page) => page.id}
      getLabel={(page) => page.title.trim() || gt("Untitled note")}
      triggerLabel={gt("Link note")}
      triggerAriaLabel={gt("Link existing note")}
      searchPlaceholder={gt("Search notes…")}
      emptyLabel={gt("No other notes to link.")}
      noMatchLabel={gt("No matching notes.")}
      align={align}
      onSelect={(page) => onLinkNote(page, spaceId)}
    />
  );

  return (
    <section className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 border-b border-border/75 pb-1.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xs font-medium text-foreground">
            <T>Notes</T>
          </h2>
          {spaceNotes.length > 0 ? (
            <span className="text-2xs font-normal text-muted-foreground tabular-nums">
              {spaceNotes.length}
            </span>
          ) : null}
        </div>
        {shownNotes.length > 0 ? (
          <div className="flex items-center gap-1">
            {unlinkedNotes.length > 0 ? renderLinkNotePicker("end") : null}
            <Button size="xs" variant="ghost" onClick={onCreateNote}>
              <PlusIcon />
              <T>New note</T>
            </Button>
          </div>
        ) : null}
      </div>

      {shownNotes.length === 0 ? (
        <div
          data-silan-space-empty-notes=""
          className="space-y-2 py-2.5 text-xs text-muted-foreground"
        >
          <p>
            <T>No notes in this space yet. Create a new note or link an existing one.</T>
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="secondary" onClick={onCreateNote}>
              <PlusIcon />
              <T>New note</T>
            </Button>
            {renderLinkNotePicker("start")}
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {shownNotes.map((page) => {
            const editedBySilan = isNoteEditedBySilan(page);
            const cleanTitle = page.title.trim() || gt("Untitled note");
            const iconPath = resolveSpaceNoteIconPath(
              cleanTitle,
              page.fields?.kind,
              hasSpecificPierreIconForFileName,
            );
            return (
              <div
                key={page.id}
                className="group/note flex items-center justify-between gap-2 py-2.5 transition-colors duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none"
              >
                <button
                  type="button"
                  onClick={() => onOpenNote(page.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-start outline-none"
                >
                  <PierreEntryIcon
                    pathValue={iconPath}
                    kind="file"
                    theme={resolvedTheme}
                    className="size-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-foreground group-hover/note:text-primary">
                    {cleanTitle}
                  </span>
                  {editedBySilan ? (
                    <span className="shrink-0 text-2xs font-normal text-muted-foreground">
                      Silan
                    </span>
                  ) : null}
                </button>
                <span className="opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-hover/note:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Unlink note from space")}
                    onClick={() => onLinkNote(page, null)}
                  >
                    <XIcon strokeWidth={1.5} />
                  </Button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function SpaceCompanionsAndMountsSection({
  environmentId,
  spaceId,
  spaceBots,
  availableBots,
  resolvedMounts,
  mountSharingMap,
  onToggleSpaceBot,
  onOpenBotHub,
  onOpenBot,
  onOpenMountDialog,
  onNavigateSpace,
  onSetDefaultMount,
  onUnmount,
}: {
  readonly environmentId: EnvironmentId;
  readonly spaceId: SilanSpaceId;
  readonly spaceBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly availableBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly resolvedMounts: ReadonlyArray<ResolvedSpaceMount>;
  readonly mountSharingMap: ReadonlyMap<ProjectId, ReadonlyArray<SilanMountShareTarget>>;
  readonly onToggleSpaceBot: (botId: SilanBotId) => void;
  readonly onOpenBotHub: (flow: "create" | "draft") => void;
  readonly onOpenBot: (botId: SilanBotId) => void;
  readonly onOpenMountDialog: () => void;
  readonly onNavigateSpace: (targetSpaceId: string) => void;
  readonly onSetDefaultMount?: ((mountId: SilanSpaceMountId) => void) | undefined;
  readonly onUnmount: (projectId: ProjectId) => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <div className="flex items-baseline justify-between gap-2 border-b border-border/75 pb-1.5">
          <h2 className="text-xs font-medium text-foreground">
            <T>Companions</T>
          </h2>
          <Menu>
            <MenuTrigger render={<Button size="xs" variant="ghost" />}>
              <PlusIcon />
              <T>Add bot</T>
            </MenuTrigger>
            <MenuPopup align="end">
              {availableBots.map((bot) => (
                <MenuItem key={bot.id} onClick={() => onToggleSpaceBot(bot.id)}>
                  {bot.name}
                </MenuItem>
              ))}
              {availableBots.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onClick={() => onOpenBotHub("create")}>
                <T context="silan space companions menu">Create a Bot…</T>
              </MenuItem>
              <MenuItem onClick={() => onOpenBotHub("draft")}>
                <T context="silan space companions menu">Draft a Bot…</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>

        {spaceBots.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs text-muted-foreground">
            <span>
              <T>Only Silan is in this space right now. Add a Bot when work splits cleanly.</T>
            </span>
            <InlineButton onClick={() => onOpenBotHub("create")}>
              <T context="silan space companions menu">Create a Bot…</T>
            </InlineButton>
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {spaceBots.map((bot) => (
              <div
                key={bot.id}
                className="group/bot flex items-center justify-between gap-3 py-2.5"
              >
                <button
                  type="button"
                  onClick={() => onOpenBot(bot.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-start outline-none"
                >
                  <SilanCompanionAvatar
                    avatar={{
                      seed: bot.avatar.seed,
                      title: bot.name,
                      summary: bot.summary,
                      runnerInstanceId: silanBotRunnerInstanceId(bot.defaultRunner),
                    }}
                    diameterPx={24}
                    state={
                      bot.activity.state === "needsYou"
                        ? "wait"
                        : bot.activity.state === "working" || bot.activity.state === "thinking"
                          ? "work"
                          : bot.activity.state === "failed"
                            ? "err"
                            : "idle"
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm leading-5 font-medium text-foreground group-hover/bot:text-primary">
                      {bot.name}
                    </span>
                    <span className="block truncate text-xs font-normal text-muted-foreground">
                      {bot.activity.headline ?? bot.summary}
                    </span>
                  </span>
                </button>
                <span className="opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-hover/bot:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Remove bot from space")}
                    onClick={() => onToggleSpaceBot(bot.id)}
                  >
                    <XIcon strokeWidth={1.5} />
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-1">
        <div className="flex items-baseline justify-between gap-2 border-b border-border/75 pb-1.5">
          <h2 className="text-xs font-medium text-foreground">
            <T>Mounts</T>
          </h2>
          <Button size="xs" variant="ghost" onClick={onOpenMountDialog}>
            <PlusIcon />
            <T>Mount…</T>
          </Button>
        </div>

        {resolvedMounts.length === 0 ? (
          <div
            data-silan-space-zero-mounts=""
            className="py-2.5 text-xs leading-5 text-muted-foreground"
          >
            <span>
              <T>
                No code repository mounted. Topics and notes work normally, and you can mount one
                whenever a companion needs to inspect or edit files.
              </T>
            </span>
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {resolvedMounts.map((item) => {
              const siblingSpaces = (mountSharingMap.get(item.projectId) ?? []).filter(
                (s) => s.spaceId !== spaceId,
              );
              return (
                <SpaceMountItemRow
                  key={item.mount.id}
                  environmentId={environmentId}
                  projectId={item.projectId}
                  title={item.title}
                  workspaceRoot={item.workspaceRoot}
                  isDefault={
                    item.mount.isDefault || (resolvedMounts.length === 1 && !item.mount.missing)
                  }
                  canMakeDefault={resolvedMounts.length > 1 && !item.mount.missing}
                  missing={item.mount.missing}
                  siblingSpaces={siblingSpaces}
                  onNavigateSpace={onNavigateSpace}
                  onSetDefault={
                    onSetDefaultMount ? () => onSetDefaultMount(item.mount.id) : undefined
                  }
                  onUnmount={() => onUnmount(item.projectId)}
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function SpaceCredentialsSummaryRow({
  spaceDedicatedCount,
  spaceCredentialNames = [],
  expiringSoonCount = 0,
  pendingRequestCount,
  onOpenCredentials,
  onOpenPendingRequests,
}: {
  readonly spaceDedicatedCount: number;
  readonly spaceCredentialNames?: ReadonlyArray<string>;
  readonly expiringSoonCount?: number;
  readonly pendingRequestCount: number;
  readonly onOpenCredentials: () => void;
  readonly onOpenPendingRequests: () => void;
}) {
  const gt = useGT();
  const namedPreview =
    spaceCredentialNames.length > 0
      ? spaceCredentialNames.length <= 2
        ? spaceCredentialNames.join(", ")
        : `${spaceCredentialNames.slice(0, 2).join(", ")} +${spaceCredentialNames.length - 2}`
      : null;

  const sentence =
    spaceDedicatedCount === 0
      ? gt("No dedicated credentials bound to this space.")
      : namedPreview
        ? gt("Dedicated credentials · {names}", { names: namedPreview })
        : gt(
            "{count, plural, one {# dedicated credential bound to this space.} other {# dedicated credentials bound to this space.}}",
            { count: spaceDedicatedCount },
          );

  const hasGentlePrompt = pendingRequestCount > 0 || expiringSoonCount > 0;

  return (
    <div
      data-silan-space-credentials-summary=""
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground"
    >
      <p className="flex flex-wrap items-center gap-1.5 leading-relaxed">
        {hasGentlePrompt ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
        ) : null}
        <span>{sentence}</span>
        {pendingRequestCount > 0 ? (
          <span className="text-silan-ochre-foreground">
            ·{" "}
            {gt(
              "{count, plural, one {# request awaiting confirmation} other {# requests awaiting confirmation}}",
              { count: pendingRequestCount },
            )}
          </span>
        ) : expiringSoonCount > 0 ? (
          <span className="text-silan-ochre-foreground">
            · {gt("{count} expiring soon", { count: expiringSoonCount })}
          </span>
        ) : null}
      </p>
      <div className="flex shrink-0 items-center gap-3">
        {pendingRequestCount > 0 ? (
          <InlineButton tone="default" onClick={onOpenPendingRequests}>
            <T>Answer in Pending</T>
          </InlineButton>
        ) : null}
        <InlineButton tone="muted" onClick={onOpenCredentials}>
          <T>Manage credentials</T>
        </InlineButton>
      </div>
    </div>
  );
}

export function SpaceWorkflowsSection({
  workflows,
}: {
  readonly workflows: ReadonlyArray<SilanSpaceWorkflowStub>;
}) {
  return (
    <section className="space-y-1">
      <div className="flex items-baseline justify-between border-b border-border/75 pb-1.5">
        <h2 className="text-xs font-medium text-foreground">
          <T>Workflows</T>
        </h2>
      </div>
      {workflows.length === 0 ? (
        <div className="py-2.5 text-xs text-muted-foreground">
          <T>No workflows configured in this space yet.</T>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {workflows.map((wf) => (
            <div key={wf.id} className="flex items-center justify-between py-2.5 text-xs">
              <span className="font-medium text-foreground">{wf.title}</span>
              <span className="text-muted-foreground tabular-nums">{wf.scheduleLabel}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
