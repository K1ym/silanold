import { useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { Button, InlineButton } from "../../ui/button";
import type { WorkMergeHeadline as WorkMergeHeadlineModel } from "./workMergeHeadline.logic";

/** The merge panel's lead: one plain conclusion plus the single next action. */
export function WorkMergeHeadline({
  headline,
  busy,
  merging,
  onMerge,
  onRefresh,
  onSyncMain,
}: {
  readonly headline: WorkMergeHeadlineModel;
  readonly busy: boolean;
  readonly merging: boolean;
  readonly onMerge: () => void;
  readonly onRefresh: () => void;
  /** Offered when the main branch moved ahead and this branch can be synced in place. */
  readonly onSyncMain?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const title = (() => {
    switch (headline.kind) {
      case "merged":
        return headline.shortSha
          ? gt("Merged into {branch} @ {sha}", {
              branch: headline.targetBranch,
              sha: headline.shortSha,
            })
          : gt("Merged into {branch}", { branch: headline.targetBranch });
      case "pendingMerge":
        return headline.accepted
          ? gt("Accepted · Waiting to merge into main", { $context: "silan merge headline" })
          : gt("Ready to merge into main", { $context: "silan merge headline" });
      case "prerequisites":
        return gt("Waiting on earlier steps", { $context: "silan merge headline" });
    }
  })();

  const detail = (() => {
    switch (headline.kind) {
      case "merged":
        return headline.detectedFromGit
          ? gt("The main branch already contains this branch's commits.")
          : null;
      case "pendingMerge":
        return headline.canMergeInApp
          ? gt("Checks passed. Merge now, or run the command yourself.")
          : gt(
              "Silan can't merge this one on its own. Run the command below in the project folder, then re-read the status.",
            );
      case "prerequisites":
        switch (headline.reason) {
          case "running":
            return gt("The task is still running. Merging opens up once it commits to its branch.");
          case "noCommit":
            return gt(
              "This task hasn't made a commit on its branch yet, so there is nothing to merge.",
            );
          case "awaitingAcceptance":
            return gt("Review the result and accept it first.");
          case "behindTarget":
            return gt("The main branch moved ahead. Sync it into this branch first.");
          case "checks":
            return gt("Checks haven't passed on the latest commit yet.");
        }
    }
  })();

  const manualCommand = headline.kind === "pendingMerge" ? headline.manualCommand : null;

  return (
    <section
      data-silan-merge-headline={headline.kind}
      aria-label={gt("Merge status")}
      className="mt-3 border-t border-border/60 pt-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-sm leading-5.5 font-medium text-foreground">{title}</p>
          {detail ? <p className="m-0 mt-0.5 text-xs text-muted-foreground">{detail}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {headline.kind !== "merged" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              data-silan-merge-refresh=""
              disabled={busy}
              onClick={onRefresh}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              <span>{gt("Re-read status")}</span>
            </Button>
          ) : null}
          {headline.kind === "prerequisites" && headline.reason === "behindTarget" && onSyncMain ? (
            <button type="button" data-silan-ink-btn="sm" disabled={busy} onClick={onSyncMain}>
              {gt("Sync main into branch")}
            </button>
          ) : null}
          {headline.kind === "pendingMerge" && headline.canMergeInApp ? (
            <button
              type="button"
              data-silan-ink-btn="sm"
              data-silan-merge-headline-btn=""
              disabled={busy}
              onClick={onMerge}
            >
              {merging ? gt("Merging…") : gt("Merge into main")}
            </button>
          ) : null}
        </div>
      </div>
      {manualCommand ? (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-silan-mist px-2.5 py-1.5 text-xs">
          <code data-silan-mono="" className="min-w-0 flex-1 truncate text-foreground">
            {manualCommand}
          </code>
          <InlineButton tone="muted" onClick={() => copyToClipboard(manualCommand, undefined)}>
            {isCopied
              ? gt("Copied", { $context: "silan message copy confirmation" })
              : gt("Copy command")}
          </InlineButton>
        </div>
      ) : null}
    </section>
  );
}
