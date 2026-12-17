import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanMemoryId,
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemorySuppression } from "@t3tools/contracts/silan/memory";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { SilanMemoryNoteSource } from "./SilanMemoryNoteSource";
import { resolveMemoryNoteSource } from "./silanHer.logic";
import type { SilanHerLabelFormatters } from "./silanHerLabels";

export function SilanHerCandidatesSection({
  environmentId,
  waitingEntries,
  entryById,
  labels,
  canMutateMemory,
  busyKey,
  onResolveCandidate,
  onRequestMoveScope,
  onOpenNote,
}: {
  readonly environmentId: EnvironmentId;
  readonly waitingEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly entryById: ReadonlyMap<SilanMemoryId, SilanMemoryEntry>;
  readonly labels: SilanHerLabelFormatters;
  readonly canMutateMemory: boolean;
  readonly busyKey: string | null;
  readonly onResolveCandidate: (
    entry: SilanMemoryEntry,
    mode: "confirm" | "reject" | "block" | "keepExisting" | "replaceWithCandidate" | "keepBoth",
  ) => void;
  readonly onRequestMoveScope: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
}) {
  const gt = useGT();
  const { formatKindLabel, formatScopeLabel, formatRuleLabel, formatScopeReason, formatExpiry } =
    labels;
  // Expiry labels only need the time the review list opened.
  const [nowMs] = useState(() => Date.now());
  if (waitingEntries.length === 0) return null;

  return (
    <section className="mb-7">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground tabular-nums">
          <span
            aria-hidden="true"
            className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
          />
          <span>
            {gt("To review & conflicts · {count}", {
              count: waitingEntries.length,
              $context: "silan her candidates heading",
            })}
          </span>
        </h2>
      </div>
      <div className="flex flex-col gap-2.5">
        {waitingEntries.map((cand) => {
          const conflictTarget = cand.conflictWithId
            ? (entryById.get(cand.conflictWithId) ?? null)
            : null;
          const isConflict = cand.conflictWithId !== null;
          const canBlock = Boolean(cand.inferenceCategory || cand.ruleKey);
          const candSourceNote = resolveMemoryNoteSource(cand);
          const isBusy = busyKey === cand.id;
          const scopeReason = formatScopeReason(cand);
          const expiryLabel = formatExpiry(cand, nowMs);
          return (
            <div key={cand.id} data-silan-her-wait-card="">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
                  />
                  {isConflict ? (
                    <T context="silan her candidate badge">Conflict</T>
                  ) : (
                    <T context="silan her candidate badge">To review</T>
                  )}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatScopeLabel(cand)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatKindLabel(cand.kind)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatShortSilanMonthDay(cand.updatedAt)}</span>
                {expiryLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{expiryLabel}</span>
                  </>
                ) : null}
              </div>
              {scopeReason ? (
                <p data-silan-her-scope-reason="" className="text-xs text-muted-foreground">
                  {scopeReason}
                </p>
              ) : null}

              {isConflict ? (
                <div className="mt-0.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="rounded-lg bg-silan-mist px-2.75 py-2.25">
                    <div className="mb-1 text-2xs text-muted-foreground">
                      <T context="silan her conflict col">Previously remembered</T>
                    </div>
                    <div className="text-sm leading-5 text-foreground">
                      {conflictTarget?.body ??
                        gt("Existing memory", {
                          $context: "silan her conflict fallback",
                        })}
                    </div>
                  </div>
                  <div className="rounded-lg bg-silan-mist px-2.75 py-2.25">
                    <div className="mb-1 text-2xs text-muted-foreground">
                      <T context="silan her conflict col">Newly mentioned</T>
                    </div>
                    <div className="text-sm leading-5 text-foreground">{cand.body}</div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="text-sm leading-6 text-foreground">
                    {cand.kind === "workingRule" ? formatRuleLabel(cand) : cand.body}
                  </div>
                  {cand.evidenceQuote ? (
                    <blockquote data-silan-her-quote="">{`“${cand.evidenceQuote}”`}</blockquote>
                  ) : null}
                  {candSourceNote !== null ? (
                    <div className="mt-1 text-xs text-muted-foreground">
                      <SilanMemoryNoteSource
                        environmentId={environmentId}
                        sourceNote={candSourceNote}
                        onOpenNote={onOpenNote}
                      />
                    </div>
                  ) : null}
                </>
              )}

              {canMutateMemory ? (
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  {isConflict ? (
                    <>
                      <Button
                        type="button"
                        variant="default"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onResolveCandidate(cand, "replaceWithCandidate")}
                      >
                        <T context="silan her conflict action">Replace with new</T>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onResolveCandidate(cand, "keepExisting")}
                      >
                        <T context="silan her conflict action">Keep existing</T>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onResolveCandidate(cand, "keepBoth")}
                      >
                        <T context="silan her conflict action">Keep both</T>
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="default"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onResolveCandidate(cand, "confirm")}
                      >
                        <T context="silan her candidate action">Keep</T>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onResolveCandidate(cand, "reject")}
                      >
                        <T context="silan her candidate action">Dismiss</T>
                      </Button>
                      {canBlock ? (
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="compact"
                          disabled={isBusy || busyKey !== null}
                          onClick={() => onResolveCandidate(cand, "block")}
                        >
                          <T context="silan her candidate action">Stop inferring this</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="compact"
                        disabled={isBusy || busyKey !== null}
                        onClick={() => onRequestMoveScope([cand.id])}
                      >
                        <T context="silan her row action">Change scope</T>
                      </Button>
                    </>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function SilanHerSuppressionsSection({
  suppressions,
  isSearchActive,
  blockedOpen,
  spacesById,
  globalLabel,
  labels,
  canMutateMemory,
  busyKey,
  onToggleBlockedOpen,
  onUnblockSuppression,
}: {
  readonly suppressions: ReadonlyArray<SilanMemorySuppression>;
  readonly isSearchActive: boolean;
  readonly blockedOpen: boolean;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly globalLabel: string;
  readonly labels: SilanHerLabelFormatters;
  readonly canMutateMemory: boolean;
  readonly busyKey: string | null;
  readonly onToggleBlockedOpen: () => void;
  readonly onUnblockSuppression: (item: SilanMemorySuppression) => void;
}) {
  const gt = useGT();
  if (suppressions.length === 0 || isSearchActive) return null;

  return (
    <section data-silan-her-blocked="" className="mt-6.5 mb-7">
      <button
        type="button"
        aria-expanded={blockedOpen}
        onClick={onToggleBlockedOpen}
        className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-(--silan-dur-press,120ms) hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-(--silan-dur-collapse,140ms) ease-(--silan-ease-out)",
            blockedOpen && "rotate-90",
          )}
          aria-hidden="true"
        />
        <span className="tabular-nums">
          {gt("Off limits ({count})", {
            count: suppressions.length,
            $context: "silan her blocked inference categories section heading",
          })}
        </span>
      </button>
      <div className="silan-collapse-row" data-collapsed={blockedOpen ? "false" : "true"}>
        <div inert={!blockedOpen}>
          <ul className="mt-2 flex flex-col border-t border-border">
            {suppressions.map((item) => {
              const label = labels.formatSuppressionLabel(item);
              const scopeText =
                item.scopeKind === "space"
                  ? (spacesById.get(item.scopeId as SilanSpaceId)?.title ??
                    gt("Space", { $context: "silan her scope label" }))
                  : item.scopeKind === "conversation"
                    ? gt("Topic temporary", {
                        $context: "silan her scope label",
                      })
                    : globalLabel;
              return (
                <li
                  key={`${item.scopeKind}:${item.scopeId}:${item.ruleKey}`}
                  className="flex items-center justify-between gap-2.5 border-b border-border/60 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">{label}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {`${scopeText} · ${formatShortSilanMonthDay(item.updatedAt)}`}
                    </div>
                  </div>
                  {canMutateMemory ? (
                    <span className="shrink-0 text-xs">
                      <InlineButton
                        tone="default"
                        disabled={busyKey !== null}
                        onClick={() => onUnblockSuppression(item)}
                      >
                        <T context="silan her unblock category">Unblock</T>
                      </InlineButton>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
