import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { T } from "gt-react";
import { useState } from "react";

import { InlineButton } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  canOfferWorktreeCleanup,
  describeWorktreeCleanupResult,
  type SilanWorktreeCleanupOutcome,
} from "./silanWorkCleanup.logic";

const cleanupWorktreeCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-cleanup-worktree",
  tag: WS_METHODS.silanCleanupWorktree,
});

/** Optional secondary action on a merged row: remove the leftover work branch and folder. */
export function SilanWorkCleanupAction({
  environmentId,
  work,
  onCleaned,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly onCleaned: () => void;
}) {
  const canCleanup = useAtomValue(cleanupWorktreeCommand.permissionAtom(environmentId));
  const cleanup = useAtomCommand(cleanupWorktreeCommand, { reportFailure: false });
  const [state, setState] = useState<"idle" | "busy" | "failed" | SilanWorktreeCleanupOutcome>(
    "idle",
  );

  if (!canCleanup || !canOfferWorktreeCleanup(work)) return null;

  if (state === "cleaned" || state === "alreadyClean") {
    return (
      <span role="status" className="shrink-0 text-xs text-muted-foreground">
        {state === "cleaned" ? (
          <T context="silan work cleanup receipt">Branch cleaned up</T>
        ) : (
          <T context="silan work cleanup receipt">Already clean</T>
        )}
      </span>
    );
  }

  return (
    <InlineButton
      tone="muted"
      disabled={state === "busy"}
      onClick={async () => {
        setState("busy");
        const result = await cleanup({ environmentId, input: { workId: work.id } });
        if (!AsyncResult.isSuccess(result)) {
          setState("failed");
          return;
        }
        setState(describeWorktreeCleanupResult(result.value));
        onCleaned();
      }}
    >
      {state === "failed" ? (
        <T context="silan work cleanup action">Could not clean up. Try again</T>
      ) : (
        <T context="silan work cleanup action">Clean up branch</T>
      )}
    </InlineButton>
  );
}
