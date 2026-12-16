import { T, useGT } from "gt-react";
import { CpuIcon, FolderIcon, MessageSquareIcon, TerminalIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SilanSpaceSeal } from "../spaces";
import type { SilanUnifiedUsageSummary } from "./silanUsage.logic";
import { formatSilanCompactTokens, formatSilanCostUsd } from "./silanUsageFormat.logic";

export type SilanUsageBreakdownTab = "actor" | "model" | "space";

export function SilanUsageBreakdownSection({
  summary,
  breakdownTab,
  onSelectTab,
  botAvatarById,
  silanModelLabel,
}: {
  readonly summary: SilanUnifiedUsageSummary;
  readonly breakdownTab: SilanUsageBreakdownTab;
  readonly onSelectTab: (tab: SilanUsageBreakdownTab) => void;
  readonly botAvatarById: ReadonlyMap<
    string,
    NonNullable<ComponentProps<typeof SilanCompanionAvatar>["avatar"]>
  >;
  readonly silanModelLabel: string;
}) {
  const gt = useGT();

  const renderRightMetrics = (row: {
    readonly costUsd: number | null;
    readonly totalTokens: number;
    readonly sharePercent: number;
  }) => (
    <>
      <div
        aria-hidden="true"
        className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
      >
        <div
          className={cn(
            "h-full rounded-full",
            row.costUsd !== null || summary.mode === "token-only"
              ? "bg-primary"
              : "bg-muted-foreground/45",
          )}
          style={{ width: `${Math.max(4, row.sharePercent)}%` }}
        />
      </div>

      <div className="w-28 shrink-0 text-right tabular-nums">
        {summary.mode === "token-only" ? (
          <>
            <div data-silan-settings-mono="" className="text-xs font-medium text-foreground">
              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
            </div>
            <div className="text-2xs text-muted-foreground">{`${row.sharePercent}%`}</div>
          </>
        ) : row.costUsd !== null ? (
          <>
            <div data-silan-settings-mono="" className="text-xs font-medium text-foreground">
              {formatSilanCostUsd(row.costUsd)}
            </div>
            <div className="text-2xs text-muted-foreground">
              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
            </div>
          </>
        ) : (
          <>
            <span className="inline-flex rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground ring-1 ring-inset ring-border">
              <T>Unpriced</T>
            </span>
            <div className="mt-0.5 text-2xs text-muted-foreground">
              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
            </div>
          </>
        )}
      </div>
    </>
  );

  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm font-medium text-foreground">
            {summary.mode === "token-only" ? <T>Where tokens went</T> : <T>Where spend went</T>}
          </h2>
          {summary.mode === "token-only" ? (
            <span className="text-xs text-muted-foreground">
              <T>Sorted by token share</T>
            </span>
          ) : null}
        </div>

        <div
          role="tablist"
          aria-label={gt("Breakdown dimension")}
          className="inline-flex items-center gap-4"
        >
          {(
            [
              ["actor", gt("By actor & source")],
              ["model", gt("By model")],
              ["space", gt("By space")],
            ] as const
          ).map(([tabKey, label]) => {
            const active = breakdownTab === tabKey;
            return (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tabKey)}
                className={cn(
                  "relative cursor-pointer px-0.5 py-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="divide-y divide-border/70 rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border">
        {breakdownTab === "actor" ? (
          summary.byActor.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              <T>No actor activity recorded in this window.</T>
            </div>
          ) : (
            summary.byActor.map((actor) => {
              const botAvatar = actor.botId ? botAvatarById.get(actor.botId) : undefined;
              const displayTitle = actor.isSilanSelf
                ? gt("Silan (chat & dispatch)")
                : actor.sourceKind === "cli"
                  ? gt("{provider} CLI", { provider: actor.actorLabel })
                  : actor.actorLabel;
              const displaySubtitle = actor.isSilanSelf
                ? gt("{model} · {runs} replies", {
                    model: actor.actorSubtitle || silanModelLabel,
                    runs: actor.runCount,
                  })
                : actor.sourceKind === "cli"
                  ? gt("{subtitle} · {runs} sessions", {
                      subtitle: actor.actorSubtitle,
                      runs: actor.runCount,
                    })
                  : gt("{subtitle} · {runs} tasks", {
                      subtitle: actor.actorSubtitle,
                      runs: actor.runCount,
                    });
              const driverKind = actor.providerKind
                ? PROVIDER_PRESENTATION[actor.providerKind]?.driverKind
                : undefined;

              return (
                <div key={actor.actorId} className="flex items-center gap-3 px-4 py-3 text-xs">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center">
                    {actor.isSilanSelf ? (
                      actor.sourceKind === "local" ? (
                        <CpuIcon
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : (
                        <MessageSquareIcon
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      )
                    ) : botAvatar ? (
                      <SilanCompanionAvatar avatar={botAvatar} state="idle" diameterPx={28} />
                    ) : driverKind ? (
                      <ProviderInstanceIcon
                        driverKind={driverKind}
                        displayName={actor.actorLabel}
                        indicatorBackground="var(--silan-paper)"
                        className="size-5"
                        iconClassName="size-4 text-muted-foreground"
                      />
                    ) : (
                      <TerminalIcon
                        className="size-4 text-muted-foreground"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {displayTitle}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{displaySubtitle}</div>
                  </div>

                  {renderRightMetrics(actor)}
                </div>
              );
            })
          )
        ) : breakdownTab === "model" ? (
          summary.byModel.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              <T>No model usage recorded in this window.</T>
            </div>
          ) : (
            summary.byModel.map((row) => (
              <div key={row.modelId} className="flex items-center gap-3 px-4 py-3 text-xs">
                <div className="min-w-0 flex-1">
                  <div
                    data-silan-settings-mono=""
                    className="truncate text-sm font-medium text-foreground"
                  >
                    {row.modelLabel}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {row.providerLabel
                      ? gt("{provider} · {runs} calls", {
                          provider: row.providerLabel,
                          runs: row.runCount,
                        })
                      : gt("{runs} calls", { runs: row.runCount })}
                  </div>
                </div>

                {renderRightMetrics(row)}
              </div>
            ))
          )
        ) : summary.bySpace.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            <T>No space activity recorded in this window.</T>
          </div>
        ) : (
          summary.bySpace.map((row) => {
            const title =
              row.kind === "local-cli"
                ? gt("Local coding CLI")
                : row.kind === "unassigned"
                  ? gt("Unassigned topics")
                  : row.title || gt("Untitled space");
            return (
              <div key={row.spaceKey} className="flex items-center gap-3 px-4 py-3 text-xs">
                <span className="inline-flex size-7 shrink-0 items-center justify-center">
                  {row.kind === "space" ? (
                    <SilanSpaceSeal space={{ id: row.spaceId, title }} size="md" />
                  ) : row.kind === "local-cli" ? (
                    <TerminalIcon
                      className="size-4 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <FolderIcon
                      className="size-4 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">{title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {gt("{runs} chats & tasks", { runs: row.runCount })}
                  </div>
                </div>

                {renderRightMetrics(row)}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
