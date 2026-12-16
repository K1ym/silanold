import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useGT } from "gt-react";
import { useDeadlinePassed } from "../../../hooks/useDeadline";
import { silan } from "../../../state/silan";
import { zeroProgressDeadline } from "../../spaces/silanSpaceLiveWorks.logic";
import { mergeLiveWorkProgress } from "../inlineBlocks/workWaveModelOptions.logic";

export function WorkProgressNotice({
  work,
  environmentId,
  showModel = true,
}: {
  readonly work: SilanWork;
  readonly environmentId: EnvironmentId;
  readonly showModel?: boolean;
}) {
  const gt = useGT();
  const live = useAtomValue(silan.workProgress(environmentId)(work.conversationId)(work.id));
  const run = work.delegation;
  const progress = mergeLiveWorkProgress(run?.progress, live, run?.attempt);
  const quiet = useDeadlinePassed(zeroProgressDeadline(work, progress));
  if (!run || (!showModel && !quiet)) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {showModel ? gt("Running with {model}", { model: run.actualModel ?? run.model }) : null}
      {showModel && quiet ? " · " : null}
      {quiet ? gt("No progress reported for 60 seconds. You can wait or stop this task.") : null}
    </span>
  );
}

export function SilanWorkNotices({
  work,
  environmentId,
}: {
  readonly work: SilanWork;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  if (work.status === "proposed" && work.mcpOperation)
    return (
      <div className="space-y-1 text-xs">
        <p>
          {gt(
            "Review {operation} before allowing it. This write may change external data or send messages.",
            { operation: work.mcpOperation.label },
          )}
        </p>
        <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all">
          {JSON.stringify(work.mcpOperation.arguments, null, 2)}
        </pre>
      </div>
    );
  if (work.delegation?.status === "running" || work.delegation?.status === "starting")
    return <WorkProgressNotice work={work} environmentId={environmentId} />;
  if (work.delegation?.result?.gitHandoff && work.delegation.result.status === "userAccepted")
    return (
      <span className="text-xs text-muted-foreground">
        {work.delegation.result.mergeReceipt ? gt("Merged") : gt("Accepted · Pending merge")}
      </span>
    );
  return null;
}
