import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type { SilanBotRosterEntry, SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { CheckIcon, GitBranchIcon } from "lucide-react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import {
  deriveBotAvatarRingState,
  stripBotGuidancePrefix,
  type BotDirectDispatchReadiness,
  type ResolvedBotJoinedSpace,
  type ResolvedBotLaunchTarget,
} from "../botState.logic";
import { SilanBotAvatar } from "../SilanBotAvatar";

export const NEW_THREAD_SENTINEL = "__new_bot_thread__";

type TurnItemLike =
  | { readonly type: "user_message"; readonly id: string; readonly text: string }
  | { readonly type: "assistant_message"; readonly id: string; readonly text: string }
  | {
      readonly type: "checkpoint";
      readonly id: string;
      readonly files: ReadonlyArray<{
        readonly path: string;
        readonly additions: number;
        readonly deletions: number;
      }>;
    }
  | { readonly type: string; readonly id?: string };

export function buildBotAssignmentTurnItems(
  assignment: SilanBotThreadAssignment,
  bot: Pick<SilanBotRosterEntry, "activity">,
): ReadonlyArray<{ readonly item: TurnItemLike }> {
  const items: Array<{ readonly item: TurnItemLike }> = [];
  if (assignment.headline) {
    items.push({
      item: {
        type: "user_message",
        id: `headline:${assignment.threadId}`,
        text: assignment.headline,
      },
    });
  }
  if (bot.activity.threadId === assignment.threadId && bot.activity.headline) {
    items.push({
      item: {
        type: "assistant_message",
        id: `activity:${assignment.threadId}`,
        text: bot.activity.headline,
      },
    });
  }
  return items;
}

export function BotDirectThreadMessagesView({
  environmentId: _environmentId,
  threadId: _threadId,
  turnItems,
  bot,
  spaceTitle,
  mountLabel,
  branch,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly turnItems: ReadonlyArray<{ readonly item: TurnItemLike }>;
  readonly bot: SilanBotRosterEntry;
  readonly spaceTitle: string | null;
  readonly mountLabel: string | null;
  readonly branch: string | null;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();

  return (
    <div className="flex flex-col gap-4">
      {turnItems.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {gt("Waiting for first turn output…")}
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {turnItems.map((projected) => {
            const item = projected.item;
            if (item.type === "user_message" && "text" in item) {
              return (
                <div
                  key={item.id}
                  data-silan-bot-mist=""
                  data-silan-prose=""
                  className="ml-auto max-w-130 rounded-xl px-3.5 py-2 text-foreground"
                >
                  <p className="whitespace-pre-wrap">{stripBotGuidancePrefix(item.text)}</p>
                </div>
              );
            }
            if (item.type === "assistant_message" && "text" in item) {
              return (
                <div key={item.id} className="flex max-w-160 items-start gap-2.5">
                  <SilanBotAvatar
                    seed={bot.avatar.seed}
                    state={deriveBotAvatarRingState(bot)}
                    size={24}
                    alt={bot.name}
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div data-silan-prose="" className="text-foreground">
                      <ChatMarkdown text={item.text} cwd={cwd} />
                    </div>
                  </div>
                </div>
              );
            }
            if (item.type === "checkpoint" && "files" in item && item.files.length > 0) {
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-2 ps-10">
                  {item.files.slice(0, 4).map((file) => {
                    const shortPath = file.path.split("/").at(-1) ?? file.path;
                    return (
                      <span
                        key={file.path}
                        data-silan-fchip=""
                        className="inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground"
                      >
                        <CheckIcon className="size-3 text-silan-ok" />
                        <span data-silan-mono="" className="text-foreground">
                          {shortPath}
                        </span>
                        {file.additions > 0 ? (
                          <span data-silan-mono="" className="text-silan-ok">
                            +{file.additions}
                          </span>
                        ) : null}
                        {file.deletions > 0 ? (
                          <span data-silan-mono="" className="text-destructive">
                            −{file.deletions}
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                  {item.files.length > 4 ? (
                    <span data-silan-mono="" className="text-xs text-muted-foreground">
                      +{item.files.length - 4}
                    </span>
                  ) : null}
                </div>
              );
            }
            return null;
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 ps-10 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          {spaceTitle ? <span>{spaceTitle}</span> : null}
          {mountLabel ? (
            <span data-silan-mono="">
              {spaceTitle ? "· " : ""}
              {gt("Mount {repo}", { repo: mountLabel })}
            </span>
          ) : null}
          {branch ? (
            <span data-silan-mono="" className="inline-flex items-center gap-1">
              <span>·</span>
              <GitBranchIcon className="size-3" />
              {branch}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function BotDirectChatTab({
  botName,
  isLightBot,
  directAssignments,
  effectiveThreadKey,
  activeDirectAssignment,
  mountedJoinedSpaces,
  launchTarget,
  dispatchReadiness,
  shellsByThreadId,
  onSelectThreadKey,
  onSelectPreferredSpaceId,
  messagesNode,
}: {
  readonly botName: string;
  readonly isLightBot?: boolean;
  readonly directAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly effectiveThreadKey: string;
  readonly activeDirectAssignment: SilanBotThreadAssignment | null;
  readonly mountedJoinedSpaces: ReadonlyArray<ResolvedBotJoinedSpace>;
  readonly launchTarget: ResolvedBotLaunchTarget;
  readonly dispatchReadiness: BotDirectDispatchReadiness;
  readonly shellsByThreadId: ReadonlyMap<
    ThreadId,
    { readonly title?: string | null; readonly branch?: string | null }
  >;
  readonly onSelectThreadKey: (key: string) => void;
  readonly onSelectPreferredSpaceId: (spaceId: SilanSpaceId) => void;
  readonly messagesNode: React.ReactNode;
}) {
  const gt = useGT();
  const showControls =
    !isLightBot &&
    (directAssignments.length > 1 ||
      (directAssignments.length > 0 && effectiveThreadKey === NEW_THREAD_SENTINEL) ||
      (!activeDirectAssignment && mountedJoinedSpaces.length > 1));

  return (
    <section aria-label={gt("Direct chat")} className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
        <h2 className="text-sm leading-5.5 font-medium tracking-tight text-foreground">
          {gt("Direct chat")}
        </h2>
        {showControls ? (
          <div className="flex flex-wrap items-center gap-2">
            {directAssignments.length > 1 ||
            (directAssignments.length > 0 && effectiveThreadKey === NEW_THREAD_SENTINEL) ? (
              <div className="min-w-44">
                <Select
                  value={effectiveThreadKey}
                  onValueChange={(nextKey) => {
                    if (nextKey) onSelectThreadKey(nextKey);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Select Bot thread")}>
                    <SelectValue>
                      {effectiveThreadKey === NEW_THREAD_SENTINEL
                        ? gt("+ Start a new task")
                        : (shellsByThreadId.get(effectiveThreadKey as ThreadId)?.title ??
                          activeDirectAssignment?.headline ??
                          effectiveThreadKey)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NEW_THREAD_SENTINEL}>{gt("+ Start a new task")}</SelectItem>
                    {directAssignments.map((assignment) => {
                      const shell = shellsByThreadId.get(assignment.threadId);
                      return (
                        <SelectItem key={assignment.threadId} value={assignment.threadId}>
                          {shell?.title ?? assignment.headline ?? assignment.threadId}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            {!activeDirectAssignment &&
            mountedJoinedSpaces.length > 1 &&
            launchTarget.kind === "spaceMount" ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{gt("Target space")}</span>
                <Select
                  value={launchTarget.spaceId}
                  onValueChange={(nextSpaceId) => {
                    if (nextSpaceId) {
                      onSelectPreferredSpaceId(nextSpaceId as SilanSpaceId);
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Target space")}>
                    <SelectValue>{launchTarget.spaceTitle}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {mountedJoinedSpaces.map((sp) => (
                      <SelectItem key={sp.spaceId} value={sp.spaceId}>
                        {sp.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {isLightBot ? (
        messagesNode
      ) : activeDirectAssignment ? (
        messagesNode
      ) : dispatchReadiness.kind === "ready" ? (
        <p className="py-1 text-xs leading-5 text-muted-foreground">
          {launchTarget.kind === "spaceMount"
            ? gt('Send a message below to assign a direct task to {name} in "{space}".', {
                name: botName,
                space: launchTarget.spaceTitle,
              })
            : gt("Send a message below to assign a direct task to {name}.", {
                name: botName,
              })}
        </p>
      ) : null}
    </section>
  );
}
