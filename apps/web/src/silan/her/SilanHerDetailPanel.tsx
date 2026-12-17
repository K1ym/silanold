import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryAccessLogItem,
  SilanMemoryEntry,
  SilanMemoryGrantId,
  SilanMemoryGrantItem,
} from "@t3tools/contracts/silan/memory";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { useEnvironmentQuery } from "../../state/query";
import {
  isEntryRestrictedForBotGrants,
  resolveMemoryEntrySpaceId,
  resolveMemoryNoteSource,
  resolveSpaceMemberBotsForEntry,
} from "./silanHer.logic";
import {
  silanMemoryAccessLogQueryAtom,
  silanMemoryGrantsQueryAtom,
  silanMemoryTransitionsQueryAtom,
} from "./silanHerQueries";
import { SilanMemoryNoteSource } from "./SilanMemoryNoteSource";

export interface SilanHerDetailPanelProps {
  readonly environmentId: EnvironmentId;
  readonly entry: SilanMemoryEntry;
  readonly scopeLabel: string;
  readonly scopeReason: string | null;
  readonly expiryLabel: string | null;
  readonly kindLabel: string;
  readonly sensitivityLabel: string;
  readonly originLabel: string;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly botRoster: SilanGetBotRosterResult | null;
  readonly canMutate: boolean;
  readonly canRevokeGrant: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onTogglePin: (entry: SilanMemoryEntry) => void;
  readonly onStartEdit: (entry: SilanMemoryEntry) => void;
  readonly onForget: (entry: SilanMemoryEntry) => void;
  readonly onChangeScope: (entry: SilanMemoryEntry) => void;
  readonly onRevokeGrant: (grant: SilanMemoryGrantItem) => Promise<void>;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
}

export function SilanHerDetailPanel({
  environmentId,
  entry,
  scopeLabel,
  scopeReason,
  expiryLabel,
  kindLabel,
  sensitivityLabel,
  originLabel,
  spacesById,
  conversationTitles,
  botRoster,
  canMutate,
  canRevokeGrant,
  busy,
  onClose,
  onTogglePin,
  onStartEdit,
  onForget,
  onChangeScope,
  onRevokeGrant,
  onOpenTopic,
  onOpenNote,
}: SilanHerDetailPanelProps) {
  const gt = useGT();

  const accessLogQuery = useEnvironmentQuery(
    silanMemoryAccessLogQueryAtom({
      environmentId,
      input: { environmentId, memoryId: entry.id, limit: 30 },
    }),
  );
  const grantsQuery = useEnvironmentQuery(
    silanMemoryGrantsQueryAtom({
      environmentId,
      input: { environmentId, memoryId: entry.id },
    }),
  );
  const transitionsQuery = useEnvironmentQuery(
    silanMemoryTransitionsQueryAtom({
      environmentId,
      input: { environmentId, lineageId: entry.lineageId },
    }),
  );

  const citations = accessLogQuery.data?.entries ?? [];
  const transitions = transitionsQuery.data?.transitions ?? [];
  const showTransitionsSection = entry.revision > 1 || transitions.length > 0;
  const activeGrants = (grantsQuery.data?.grants ?? []).filter((grant) => grant.revokedAt === null);
  const restricted = isEntryRestrictedForBotGrants(entry);
  const entrySpaceId = resolveMemoryEntrySpaceId(entry);
  const entrySpaceTitle = entrySpaceId ? (spacesById.get(entrySpaceId)?.title ?? null) : null;
  const spaceBots = resolveSpaceMemberBotsForEntry(entry, botRoster);
  const sourceTopicTitle = entry.conversationId
    ? (conversationTitles.get(entry.conversationId) ?? null)
    : null;
  const sourceNote = resolveMemoryNoteSource(entry);
  const canEdit = canMutate && entry.kind !== "workingRule" && entry.status !== "candidate";

  const formatAccessKind = (item: SilanMemoryAccessLogItem): string => {
    if (item.accessKind === "grantedToBot") {
      return gt("Granted to Bot", { $context: "silan her citation access kind" });
    }
    if (item.layer === "L2" || item.accessKind === "opened") {
      return gt("Read in full", { $context: "silan her citation access kind" });
    }
    if (item.accessKind === "searched") {
      return gt("Matched", { $context: "silan her citation access kind" });
    }
    if (item.accessKind === "written") {
      return gt("Recorded", { $context: "silan her citation access kind" });
    }
    return gt("Always-on", { $context: "silan her citation access kind" });
  };

  const formatCrossSpaceLabel = (item: SilanMemoryAccessLogItem): string | null => {
    if (!item.crossSpace) return null;
    const sourceSpace =
      item.sourceSpaceTitle ??
      (item.sourceSpaceId ? (spacesById.get(item.sourceSpaceId)?.title ?? null) : null);
    if (sourceSpace) {
      return gt("Cross-space · From space “{space}”", {
        space: sourceSpace,
        $context: "silan her citation cross-space",
      });
    }
    const targetSpace =
      item.targetSpaceTitle ??
      (item.targetSpaceId ? (spacesById.get(item.targetSpaceId)?.title ?? null) : null);
    if (targetSpace) {
      return gt("Cross-space · Used in “{space}”", {
        space: targetSpace,
        $context: "silan her citation cross-space",
      });
    }
    return gt("Cross-space", { $context: "silan her citation cross-space" });
  };

  const formatGrantScope = (grant: SilanMemoryGrantItem): string => {
    if (grant.grantScope === "work") {
      return grant.workTitle
        ? gt("Single task · {title}", {
            title: grant.workTitle,
            $context: "silan her bot grant scope",
          })
        : gt("Single task", { $context: "silan her bot grant scope" });
    }
    return gt("Standing grant", { $context: "silan her bot grant scope" });
  };

  const resolveBotName = (grant: SilanMemoryGrantItem): string => {
    if (grant.botName) return grant.botName;
    const fromRoster = botRoster?.bots.find((bot) => bot.id === grant.botId)?.name;
    return fromRoster ?? grant.botId;
  };

  const handleRevoke = async (grant: SilanMemoryGrantItem) => {
    await onRevokeGrant(grant);
    grantsQuery.refresh();
  };

  return (
    <aside
      data-silan-her-detail-paper=""
      aria-label={gt("Memory details & provenance", { $context: "silan her detail panel" })}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 ps-4.5 pe-3.5">
        <span className="text-sm font-medium text-foreground">
          <T context="silan her detail panel">Details & provenance</T>
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt("Close details", { $context: "silan her detail panel" })}
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-5.5 px-4.5 pt-2 pb-7">
          {/* Body, metadata & quick actions */}
          <div>
            <p className="text-sm leading-5.75 text-foreground break-words">{entry.body}</p>
            <div className="mt-1.5 text-xs text-muted-foreground tabular-nums">
              {`${scopeLabel} · ${kindLabel} · ${sensitivityLabel} · v${entry.revision} · ${formatShortSilanMonthDay(entry.updatedAt)}`}
              {expiryLabel ? ` · ${expiryLabel}` : ""}
            </div>
            {scopeReason ? (
              <p data-silan-her-scope-reason="" className="mt-1 text-xs text-muted-foreground">
                {scopeReason}
              </p>
            ) : null}
            {canMutate ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {entry.status === "active" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    disabled={busy}
                    onClick={() => onTogglePin(entry)}
                  >
                    {entry.pinned ? (
                      <T context="silan her detail action">Unpin</T>
                    ) : (
                      <T context="silan her detail action">Pin</T>
                    )}
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busy}
                    onClick={() => onStartEdit(entry)}
                  >
                    <T context="silan her row action">Revise</T>
                  </Button>
                ) : null}
                {entry.status === "active" ||
                entry.status === "paused" ||
                entry.status === "candidate" ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busy}
                    onClick={() => onChangeScope(entry)}
                  >
                    <T context="silan her row action">Change scope</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="destructive-text"
                  size="compact"
                  disabled={busy}
                  onClick={() => onForget(entry)}
                >
                  <T context="silan her row action">Forget</T>
                </Button>
              </div>
            ) : null}
          </div>

          {/* Index summary */}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              <T context="silan her detail section">Index summary</T>
            </div>
            <div className="rounded-lg bg-silan-mist px-2.75 py-2.25 text-xs leading-4.5 text-foreground/85">
              {entry.summary}
            </div>
          </div>

          {/* Source evidence quote */}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              <T context="silan her detail section">Source quote</T>
            </div>
            {entry.evidenceQuote ? (
              <blockquote data-silan-her-quote="">{`“${entry.evidenceQuote}”`}</blockquote>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail empty quote">No direct quote recorded.</T>
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              {entry.conversationId ? (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenTopic(entry.conversationId!)}
                    className="cursor-pointer text-start text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
                  >
                    {sourceTopicTitle
                      ? gt("From “{topic}”", {
                          topic: sourceTopicTitle,
                          $context: "silan entity hover card source topic",
                        })
                      : gt("Open source topic", { $context: "silan her detail source" })}
                  </button>
                  <span>·</span>
                </>
              ) : null}
              {sourceNote !== null ? (
                <SilanMemoryNoteSource
                  environmentId={environmentId}
                  sourceNote={sourceNote}
                  onOpenNote={onOpenNote}
                  trailingSeparator
                />
              ) : null}
              <span>{originLabel}</span>
            </div>
          </div>

          {/* Memory revision transitions */}
          {showTransitionsSection ? (
            <div data-testid="silan-her-transitions">
              <div className="mb-2 text-xs font-medium text-muted-foreground">
                <T context="silan her detail section">Revision history</T>
              </div>
              {transitionsQuery.isPending && transitionsQuery.data === null ? (
                <p className="text-xs text-muted-foreground">
                  <T context="silan her detail loading">Loading revision history…</T>
                </p>
              ) : transitionsQuery.error !== null && transitionsQuery.data === null ? (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-silan-mist px-2.75 py-2 text-xs">
                  <span className="text-muted-foreground">
                    <T context="silan her detail error">Could not load revision history.</T>
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    onClick={() => transitionsQuery.refresh()}
                  >
                    <T>Retry</T>
                  </Button>
                </div>
              ) : transitions.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T context="silan her detail empty transitions">No prior revisions recorded.</T>
                </p>
              ) : (
                <ol className="flex flex-col gap-2.5 border-s border-border ps-3">
                  {transitions.map((transition) => (
                    <li
                      key={`${transition.memoryId}:${transition.fromMemoryId ?? "origin"}:${transition.changedAt}`}
                      className="flex flex-col gap-1"
                    >
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatShortSilanMonthDay(transition.changedAt)}
                      </div>
                      <div className="text-xs leading-4.5 text-foreground/85 break-words">
                        {gt("Previously: {summary}", {
                          summary: transition.fromSummary,
                          $context: "silan her transition previous summary",
                        })}
                      </div>
                      {transition.userSaid ? (
                        <blockquote data-silan-her-quote="" className="text-xs">
                          {`“${transition.userSaid}”`}
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ) : null}

          {/* Real citations from silan_memory_access_log */}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              <T context="silan her detail section">Recent citations</T>
            </div>
            {accessLogQuery.isPending && accessLogQuery.data === null ? (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail loading">Loading citations…</T>
              </p>
            ) : accessLogQuery.error !== null && accessLogQuery.data === null ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-silan-mist px-2.75 py-2 text-xs">
                <span className="text-muted-foreground">
                  <T context="silan her detail error">Could not load citation history.</T>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => accessLogQuery.refresh()}
                >
                  <T>Retry</T>
                </Button>
              </div>
            ) : citations.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail empty citations">
                  Not referenced in any recent replies yet.
                </T>
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {citations.map((item) => {
                  const topicTitle =
                    item.conversationTitle ??
                    (item.conversationId
                      ? (conversationTitles.get(item.conversationId) ?? null)
                      : null);
                  const crossSpaceLabel = formatCrossSpaceLabel(item);
                  const label =
                    topicTitle ??
                    (item.botName
                      ? gt("Bot task · {bot}", {
                          bot: item.botName,
                          $context: "silan her citation bot label",
                        })
                      : gt("Topic", { $context: "silan her citation fallback topic" }));
                  return (
                    <div key={item.id} className="flex flex-col gap-0.5">
                      {item.conversationId ? (
                        <button
                          type="button"
                          onClick={() => onOpenTopic(item.conversationId!)}
                          className="w-fit cursor-pointer text-start text-sm font-medium text-foreground transition-colors hover:text-primary"
                        >
                          {label}
                        </button>
                      ) : (
                        <span className="text-sm font-medium text-foreground">{label}</span>
                      )}
                      <div className="flex flex-wrap items-center gap-1.25 text-xs text-muted-foreground tabular-nums">
                        <span>{formatShortSilanMonthDay(item.createdAt)}</span>
                        <span>·</span>
                        <span>{formatAccessKind(item)}</span>
                        {crossSpaceLabel ? (
                          <>
                            <span>·</span>
                            <span className="text-primary">{crossSpaceLabel}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bot read access (read-only + revoke; NO grant-to-Bot action) */}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              <T context="silan her detail section">Bot read access</T>
            </div>
            {restricted ? (
              <div className="flex flex-col gap-2.5">
                <div
                  data-silan-her-restricted-note=""
                  className="rounded-lg bg-silan-mist px-2.75 py-2.25 text-xs leading-4.5 text-muted-foreground"
                >
                  {gt(
                    "This entry is {sensitivity}. Silan does not automatically grant it to external Bots.",
                    {
                      sensitivity: sensitivityLabel,
                      $context: "silan her restricted bot access notice",
                    },
                  )}
                </div>
                {activeGrants.length > 0 ? (
                  <BotGrantsList
                    grants={activeGrants}
                    canRevoke={canRevokeGrant}
                    busy={busy}
                    resolveBotName={resolveBotName}
                    formatGrantScope={formatGrantScope}
                    onRevoke={handleRevoke}
                  />
                ) : null}
              </div>
            ) : grantsQuery.isPending && grantsQuery.data === null ? (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail loading">Loading Bot access…</T>
              </p>
            ) : grantsQuery.error !== null && grantsQuery.data === null ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-silan-mist px-2.75 py-2 text-xs">
                <span className="text-muted-foreground">
                  <T context="silan her detail error">Could not load Bot access.</T>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => grantsQuery.refresh()}
                >
                  <T>Retry</T>
                </Button>
              </div>
            ) : spaceBots.length === 0 && activeGrants.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail empty grants">
                  No external Bots have access to this memory.
                </T>
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {spaceBots.map((bot) => (
                  <div key={bot.id} className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-foreground">{bot.name}</div>
                      <div className="mt-0.5 text-xs leading-4.5 text-muted-foreground">
                        {entrySpaceTitle
                          ? gt(
                              "Auto-readable as a member of “{space}”; revokes if removed from the space",
                              {
                                space: entrySpaceTitle,
                                $context: "silan her space bot membership note",
                              },
                            )
                          : gt("Auto-readable via space membership", {
                              $context: "silan her space bot membership note",
                            })}
                      </div>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      <T context="silan her space bot access badge">Via space</T>
                    </span>
                  </div>
                ))}
                <BotGrantsList
                  grants={activeGrants}
                  canRevoke={canRevokeGrant}
                  busy={busy}
                  resolveBotName={resolveBotName}
                  formatGrantScope={formatGrantScope}
                  onRevoke={handleRevoke}
                />
              </div>
            )}
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}

function BotGrantsList({
  grants,
  canRevoke,
  busy,
  resolveBotName,
  formatGrantScope,
  onRevoke,
}: {
  readonly grants: ReadonlyArray<SilanMemoryGrantItem>;
  readonly canRevoke: boolean;
  readonly busy: boolean;
  readonly resolveBotName: (grant: SilanMemoryGrantItem) => string;
  readonly formatGrantScope: (grant: SilanMemoryGrantItem) => string;
  readonly onRevoke: (grant: SilanMemoryGrantItem) => Promise<void>;
}) {
  return (
    <>
      {grants.map((grant) => (
        <div
          key={grant.grantId as SilanMemoryGrantId}
          className="flex items-start justify-between gap-2.5"
        >
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground">{resolveBotName(grant)}</div>
            <div className="mt-0.5 text-xs leading-4.5 text-muted-foreground">
              {`${formatGrantScope(grant)} · ${grant.reason}`}
            </div>
          </div>
          {canRevoke ? (
            <Button
              type="button"
              variant="destructive-text"
              size="compact"
              disabled={busy}
              onClick={() => void onRevoke(grant)}
            >
              <T context="silan her revoke bot grant">Revoke</T>
            </Button>
          ) : null}
        </div>
      ))}
    </>
  );
}
