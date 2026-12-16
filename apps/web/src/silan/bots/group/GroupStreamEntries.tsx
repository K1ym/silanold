import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotGroupId,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
  SilanBotThreadRole,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, GitBranchIcon } from "lucide-react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { stripBotGuidancePrefix } from "../botState.logic";
import {
  tokenizeGroupMentionText,
  type BotAvatarRingState,
  type GroupSilanTimelineEntry,
} from "../groupState.logic";
import { SilanBotAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";

function formatGroupRoleTag(
  role: SilanBotThreadRole | "helper" | "reviewer",
  gt: (text: string) => string,
): { readonly label: string; readonly variant: "" | "lead" | "rev" } {
  if (role === "lead") {
    return { label: gt("Lead"), variant: "lead" };
  }
  if (role === "reviewer") {
    return { label: gt("Reviewing · Strictly read-only"), variant: "rev" };
  }
  return { label: gt("Helping"), variant: "" };
}

function GroupUserBubble({
  text,
  knownNames,
  landed,
}: {
  readonly text: string;
  readonly knownNames: ReadonlyArray<string>;
  readonly landed?: boolean | undefined;
}) {
  const tokens = tokenizeGroupMentionText(text, knownNames);
  return (
    <div
      data-silan-grp-ubub=""
      data-silan-cloud-landed={landed ? "true" : undefined}
      className="whitespace-pre-wrap wrap-anywhere"
    >
      {tokens.map((token) =>
        token.kind === "mention" ? (
          <span key={token.offset} data-silan-mention-chip="" className="me-0.5">
            {token.value}
          </span>
        ) : (
          <span key={token.offset}>{token.value}</span>
        ),
      )}
    </div>
  );
}

export interface GroupInlineNotice {
  readonly id: string;
  readonly groupId: SilanBotGroupId;
  readonly createdAt: string;
  readonly sortMs: number;
  readonly userText: string;
  readonly speakerKind: "bot" | "silan";
  readonly botName?: string;
  readonly avatarSeed?: string;
  readonly role?: SilanBotThreadRole | "helper" | "reviewer";
  readonly reason:
    | "unauthenticated"
    | "notInstalled"
    | "disabled"
    | "unavailable"
    | "silanUnconfigured"
    | "failed";
  readonly providerLabel?: string;
  readonly detail?: string;
}

export function createGroupInlineNotice(
  groupId: SilanBotGroupId,
  notice: Omit<GroupInlineNotice, "id" | "groupId" | "createdAt" | "sortMs">,
): GroupInlineNotice {
  const nowMs = Date.now();
  return {
    ...notice,
    id: randomUUID(),
    groupId,
    createdAt: new Date(nowMs).toISOString(),
    sortMs: nowMs,
  };
}

function GroupInlineNoticeRow({
  environmentId,
  notice,
  knownMentionNames,
}: {
  readonly environmentId: EnvironmentId;
  readonly notice: GroupInlineNotice;
  readonly knownMentionNames: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const roleTag = notice.role ? formatGroupRoleTag(notice.role, gt) : null;
  const speakerName = notice.speakerKind === "silan" ? "Silan" : (notice.botName ?? gt("Bot"));
  const provider = notice.providerLabel ?? gt("provider");

  const body = (() => {
    switch (notice.reason) {
      case "unauthenticated":
        return {
          text: gt("{bot} hasn't signed in to {provider} yet and can't reply.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Sign in in Settings"),
        };
      case "notInstalled":
        return {
          text: gt("{bot} can't reply because {provider} isn't installed on this computer.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "disabled":
        return {
          text: gt("{bot} can't reply because {provider} is turned off in Settings.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "unavailable":
        return {
          text: gt("{bot} can't reply because {provider} is currently unavailable.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "silanUnconfigured":
        return {
          text: gt("Silan doesn't have a model configured yet and can't reply."),
          linkLabel: gt("Open Settings"),
        };
      case "failed":
        return {
          text: notice.detail ?? gt("Couldn't send this message. Please try again."),
          linkLabel: null,
        };
    }
  })();

  return (
    <div className="flex flex-col gap-4" data-testid="group-inline-notice">
      <GroupUserBubble text={notice.userText} knownNames={knownMentionNames} />
      <div data-silan-grp-msg="" role="alert">
        {notice.speakerKind === "silan" ? (
          <SilanMonogramAvatar size={28} label="Silan" />
        ) : (
          <SilanBotAvatar
            seed={notice.avatarSeed ?? "eng"}
            state="failed"
            size={28}
            alt={speakerName}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">{speakerName}</span>
            {roleTag ? (
              <span data-silan-grp-role-tag={roleTag.variant}>{roleTag.label}</span>
            ) : null}
            <span data-silan-grp-status="wait">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
              <span>{gt("Can't reply")}</span>
            </span>
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {formatDayAwareTimestamp(notice.createdAt, timestampFormat)}
            </span>
          </div>
          <div
            data-silan-grp-mtx=""
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground"
          >
            <span>{body.text}</span>
            {body.linkLabel ? (
              <Link
                to="/settings/providers"
                data-silan-txt-act=""
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-4"
              >
                <span>{body.linkLabel}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function GroupSilanAssistantRow({
  environmentId,
  conversationId,
  run,
  createdAt,
  showLeadTag,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly run: SilanRunSummary;
  readonly createdAt: string;
  readonly showLeadTag: boolean;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const text = useAtomValue(silan.runText(environmentId)(conversationId)(run.id));
  const hasText = text.trim().length > 0;
  const isQueued = run.status === "queued";
  const isRunning = run.status === "running";
  const isInFlight = isQueued || isRunning;
  const isFailed = run.status === "failed";
  const isInterrupted = run.status === "interrupted";

  if (!hasText && !isInFlight && !isFailed && !isInterrupted) return null;

  const failureNote = (() => {
    if (isInterrupted) {
      return {
        text: gt("Silan stopped before finishing this reply."),
        showSettings: false,
      };
    }
    if (!isFailed) return null;
    switch (run.failure) {
      case "modelTimeout":
        return {
          text: gt(
            "Silan's model timed out before replying. Check your model settings or try again.",
          ),
          showSettings: true,
        };
      case "rateLimited":
        return {
          text: gt("Silan's model provider hit a rate limit or quota limit."),
          showSettings: true,
        };
      case "modelUnavailable":
        return {
          text: gt("Silan's selected model is currently unavailable."),
          showSettings: true,
        };
      case "visionUnsupported":
        return {
          text: gt("Silan's selected model doesn't support images. Switch models in Settings."),
          showSettings: true,
        };
      case "modelOverloaded":
        return {
          text: gt("The model provider is overloaded at the moment. Wait a little and retry."),
          showSettings: false,
        };
      case "modelAuthFailed":
        return {
          text: gt("The provider rejected the API key. Update the key in Settings, then retry."),
          showSettings: true,
        };
      case "networkError":
        return {
          text: gt(
            "Silan couldn't reach the model provider. Check your network or proxy, then retry.",
          ),
          showSettings: false,
        };
      case "modelNotFound":
        return {
          text: gt(
            "The provider doesn't recognize this model. Pick another model or check the model ID.",
          ),
          showSettings: true,
        };
      case "budgetExceeded":
        return {
          text: gt("Silan stopped after reaching the run limit."),
          showSettings: true,
        };
      case "invalidResponse":
        return {
          text: gt("Silan received an unreadable response from the model provider."),
          showSettings: false,
        };
      case "accessChanged":
        return {
          text: gt("Permissions or settings changed while Silan was replying."),
          showSettings: true,
        };
      default:
        return {
          text: gt("Silan's model provider returned an error and couldn't reply."),
          showSettings: true,
        };
    }
  })();
  const failedStatusLabel = gt("Failed", { $context: "silan status label" });
  return (
    <div data-silan-grp-msg="" data-testid={`group-silan-run-${run.id}`}>
      <SilanMonogramAvatar size={28} label="Silan" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-foreground">Silan</span>
          {showLeadTag ? (
            <span data-silan-grp-role-tag="lead">
              {gt("Lead", { $context: "silan group lead badge" })}
            </span>
          ) : null}
          {isRunning ? <span data-silan-grp-status="">{gt("Replying…")}</span> : null}
          {isQueued ? <span data-silan-grp-status="">{gt("Queued")}</span> : null}
          {failureNote ? (
            <span data-silan-grp-status="wait">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
              <span>{failedStatusLabel}</span>
            </span>
          ) : null}
          <span data-silan-mono="" className="text-2xs text-muted-foreground">
            {formatDayAwareTimestamp(createdAt, timestampFormat)}
          </span>
        </div>
        {hasText ? (
          <div data-silan-grp-mtx="">
            <ChatMarkdown text={text} cwd={cwd} />
          </div>
        ) : isRunning ? (
          <p className="text-sm text-muted-foreground">{gt("Thinking…")}</p>
        ) : isQueued ? (
          <p className="text-sm text-muted-foreground">
            {gt("Waiting for the current reply to finish…")}
          </p>
        ) : null}
        {failureNote ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground"
          >
            <span>{failureNote.text}</span>
            {failureNote.showSettings ? (
              <Link
                to="/settings/providers"
                data-silan-txt-act=""
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-4"
              >
                <span>{gt("Open Settings")}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type GroupTurnItemLike =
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

export function GroupBotStreamEntryView({
  environmentId,
  assignment,
  turnItems,
  bot,
  ringState,
  branch,
  running,
  waiting,
  cwd,
  knownMentionNames,
  silanUserTexts,
  onOpenDiffInPanel,
  onExpandInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly assignment: SilanBotThreadAssignment;
  readonly turnItems: ReadonlyArray<{ readonly item: GroupTurnItemLike }>;
  readonly bot: SilanBotRosterEntry | undefined;
  readonly ringState: BotAvatarRingState;
  readonly branch: string | null;
  readonly running: boolean;
  readonly waiting: boolean;
  readonly cwd: string | undefined;
  readonly knownMentionNames: ReadonlyArray<string>;
  readonly silanUserTexts: ReadonlySet<string>;
  readonly onOpenDiffInPanel: () => void;
  readonly onExpandInPanel: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const roleTag = formatGroupRoleTag(assignment.roleInTask, gt);
  const botName = bot?.name ?? assignment.botId;

  const assistantMessages = turnItems.flatMap((projected) =>
    projected.item.type === "assistant_message" && "text" in projected.item ? [projected.item] : [],
  );
  const directUserMessages = turnItems.flatMap((projected) => {
    if (projected.item.type !== "user_message" || !("text" in projected.item)) return [];
    const cleaned = stripBotGuidancePrefix(projected.item.text).trim();
    if (!cleaned || silanUserTexts.has(cleaned)) return [];
    return [{ id: projected.item.id, text: cleaned }];
  });
  const latestCheckpoint = [...turnItems]
    .reverse()
    .find(
      (projected) =>
        projected.item.type === "checkpoint" &&
        "files" in projected.item &&
        projected.item.files.length > 0,
    );
  const checkpointFiles =
    latestCheckpoint &&
    latestCheckpoint.item.type === "checkpoint" &&
    "files" in latestCheckpoint.item
      ? latestCheckpoint.item.files
      : [];

  const statusHeadline =
    bot?.activity.threadId === assignment.threadId ? bot.activity.headline?.trim() : undefined;
  const statusChip = waiting
    ? { label: statusHeadline || gt("Needs approval"), variant: "wait" as const }
    : running || ringState === "working" || ringState === "thinking"
      ? { label: statusHeadline || gt("Working…"), variant: "work" as const }
      : null;

  const showWorkTrack =
    assignment.effectiveAccess !== "readOnly" && (Boolean(branch) || checkpointFiles.length > 0);

  return (
    <div className="flex flex-col gap-4">
      {assignment.groupPrompt && !silanUserTexts.has(assignment.groupPrompt) ? (
        <GroupUserBubble text={assignment.groupPrompt} knownNames={knownMentionNames} />
      ) : null}
      {directUserMessages.length > 1
        ? directUserMessages
            .slice(1)
            .map((uMsg) => (
              <GroupUserBubble key={uMsg.id} text={uMsg.text} knownNames={knownMentionNames} />
            ))
        : null}

      <div data-silan-grp-msg="">
        <SilanBotAvatar
          seed={bot?.avatar.seed ?? "eng"}
          state={ringState}
          size={28}
          alt={botName}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">{botName}</span>
            <span data-silan-grp-role-tag={roleTag.variant}>{roleTag.label}</span>
            {statusChip ? (
              <span data-silan-grp-status={statusChip.variant === "wait" ? "wait" : ""}>
                {statusChip.variant === "wait" ? (
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
                  />
                ) : null}
                <span>{statusChip.label}</span>
              </span>
            ) : null}
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {formatDayAwareTimestamp(assignment.updatedAt, timestampFormat)}
            </span>
          </div>

          {assignment.groupReply ? (
            <ChatMarkdown text={assignment.groupReply} cwd={undefined} />
          ) : assignment.groupPrompt ? (
            <p className="text-sm text-muted-foreground">
              {running ? gt("Working…") : gt("No reply. Send the message again to retry.")}
            </p>
          ) : assistantMessages.length > 0 ? (
            <div data-silan-grp-mtx="" className="flex flex-col gap-2">
              {assistantMessages.slice(-2).map((msgItem) => (
                <div key={msgItem.id}>
                  <ChatMarkdown text={msgItem.text} cwd={cwd} />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {assignment.headline ??
                (running
                  ? gt("Starting task…")
                  : gt("Task recorded. Expand to inspect full tool output."))}
            </p>
          )}

          {showWorkTrack ? (
            <div data-silan-work-track="">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {branch ? (
                  <span data-silan-grp-fchip="" data-silan-mono="">
                    <GitBranchIcon className="size-3 shrink-0" />
                    <span>{branch}</span>
                  </span>
                ) : null}
                {checkpointFiles.slice(0, 3).map((file) => {
                  const shortPath = file.path.split("/").at(-1) ?? file.path;
                  return (
                    <span key={file.path} data-silan-grp-fchip="" data-silan-mono="">
                      <span className="text-foreground">{shortPath}</span>
                      {file.additions > 0 ? (
                        <span className="text-silan-ok">+{file.additions}</span>
                      ) : null}
                      {file.deletions > 0 ? (
                        <span className="text-destructive">−{file.deletions}</span>
                      ) : null}
                    </span>
                  );
                })}
                <button type="button" data-silan-txt-act="" onClick={onOpenDiffInPanel}>
                  {gt("View diff in panel")}
                </button>
                <button
                  type="button"
                  data-silan-txt-act=""
                  data-tone="muted"
                  onClick={onExpandInPanel}
                  className="inline-flex items-center gap-0.5"
                >
                  <span>{gt("Expand")}</span>
                  <ArrowUpRightIcon className="size-3" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export type GroupTimelineItem =
  | GroupSilanTimelineEntry
  | {
      readonly key: string;
      readonly sortMs: number;
      readonly kind: "botAssignment";
      readonly assignment: SilanBotThreadAssignment;
    }
  | {
      readonly key: string;
      readonly sortMs: number;
      readonly kind: "notice";
      readonly notice: GroupInlineNotice;
    };

export function GroupTimelineList({
  environmentId,
  conversationId,
  isSilanLead,
  groupGoal,
  cwd,
  timelineItems,
  knownMentionNames,
  lastLandedGroupContent,
  renderBotAssignment,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly isSilanLead: boolean;
  readonly groupGoal: string | null | undefined;
  readonly cwd: string | undefined;
  readonly timelineItems: ReadonlyArray<GroupTimelineItem>;
  readonly knownMentionNames: ReadonlyArray<string>;
  readonly lastLandedGroupContent: string | null;
  readonly renderBotAssignment: (
    assignment: SilanBotThreadAssignment,
    key: string,
  ) => React.ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      {timelineItems.map((entry, entryIndex) => {
        if (entry.kind === "silanUser") {
          return (
            <GroupUserBubble
              key={entry.key}
              text={entry.message.content}
              knownNames={knownMentionNames}
              landed={
                entryIndex === timelineItems.length - 1 &&
                lastLandedGroupContent === entry.message.content
              }
            />
          );
        }
        if (entry.kind === "silanSteeringPending") {
          return (
            <p
              key={entry.key}
              role="status"
              className="-mt-3 text-end text-xs text-muted-foreground"
            >
              {gt("Silan will read this next.")}
            </p>
          );
        }
        if (entry.kind === "silanAssistant") {
          if (!conversationId) return null;
          return (
            <GroupSilanAssistantRow
              key={entry.key}
              environmentId={environmentId}
              conversationId={conversationId}
              run={entry.run}
              createdAt={entry.createdAt}
              showLeadTag={isSilanLead}
              cwd={cwd}
            />
          );
        }
        if (entry.kind === "notice") {
          return (
            <GroupInlineNoticeRow
              key={entry.key}
              environmentId={environmentId}
              notice={entry.notice}
              knownMentionNames={knownMentionNames}
            />
          );
        }
        return renderBotAssignment(entry.assignment, entry.key);
      })}

      {timelineItems.length === 0 && groupGoal ? (
        <div className="flex flex-col gap-2 py-8">
          <div data-silan-grp-msg="">
            <SilanMonogramAvatar size={28} label="Silan" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-foreground">Silan</span>
                {isSilanLead ? (
                  <span data-silan-grp-role-tag="lead">
                    {gt("Lead", { $context: "silan group lead badge" })}
                  </span>
                ) : null}
              </div>
              <p data-silan-grp-mtx="" className="text-muted-foreground">
                {groupGoal}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
