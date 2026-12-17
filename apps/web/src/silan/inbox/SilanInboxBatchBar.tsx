import { useGT } from "gt-react";

import { Button } from "../../components/ui/button";
import type { SilanInboxBatchGroup, SilanInboxBatchRisk } from "./silanInboxBatch.logic";
import type { SilanInboxBatchFeedback } from "./useSilanInboxBatch";

function useRiskSentence(): (risk: SilanInboxBatchRisk) => string {
  const gt = useGT();
  return (risk) => {
    switch (risk) {
      case "sandbox":
        return gt("Each runs in its own scratch folder; your files are not touched.");
      case "branch":
        return gt("Each works on a separate copy of the code; nothing merges until you accept it.");
      case "folder":
        return gt("Each edits files in the mounted folder; every change can be rolled back.");
    }
  };
}

export function SilanInboxBatchBar({
  group,
  selectedCount,
  busy,
  feedback,
  onApprove,
  onSelectAll,
  onClear,
  onUndo,
  onDismissFeedback,
}: {
  readonly group: SilanInboxBatchGroup | null;
  readonly selectedCount: number;
  readonly busy: boolean;
  readonly feedback: SilanInboxBatchFeedback | null;
  readonly onApprove: () => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onUndo: () => void;
  readonly onDismissFeedback: () => void;
}) {
  const gt = useGT();
  const riskSentence = useRiskSentence();

  if (group && selectedCount > 0) {
    const source = group.sourceName ?? "Silan";
    const summary = group.spaceTitle
      ? gt("{count} requests from {source} in {space}.", {
          count: selectedCount,
          source,
          space: group.spaceTitle,
        })
      : gt("{count} requests from {source}.", { count: selectedCount, source });
    return (
      <div
        role="region"
        aria-label={gt("Allow together")}
        data-silan-inbox-batch-bar=""
        className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-border/60 py-2.5"
      >
        <div className="min-w-0 flex-1 text-xs text-muted-foreground">
          <p className="text-foreground">{summary}</p>
          <p>{riskSentence(group.risk)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {selectedCount < group.cardKeys.length ? (
            <Button size="xs" variant="ghost" onClick={onSelectAll} disabled={busy}>
              {gt("Select all {count}", { count: group.cardKeys.length })}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={onClear} disabled={busy}>
            {gt("Clear", { $context: "silan inbox batch selection" })}
          </Button>
          <Button size="sm" onClick={onApprove} disabled={busy}>
            {gt("Allow {count} together", { count: selectedCount })}
          </Button>
        </div>
      </div>
    );
  }

  if (!feedback) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-silan-inbox-batch-feedback={feedback.tone}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1 text-foreground">{feedback.message}</span>
      {feedback.canUndo ? (
        <Button size="xs" variant="ghost" onClick={onUndo} disabled={busy}>
          {gt("Undo", { $context: "silan inbox batch" })}
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" onClick={onDismissFeedback} disabled={busy}>
        {gt("Dismiss", { $context: "silan inbox batch feedback" })}
      </Button>
    </div>
  );
}
