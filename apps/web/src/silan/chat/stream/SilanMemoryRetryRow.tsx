import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import { useGT } from "gt-react";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { InlineButton } from "../../../components/ui/button";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { planSilanMemorySaveRetry } from "./memorySaveRetry.logic";

/** Inline recovery for a turn whose memory save failed: one click instead of re-typing the fact. */
export function SilanMemoryRetryRow({
  environmentId,
  userText,
  spaceId,
  memories,
}: {
  readonly environmentId: EnvironmentId;
  readonly userText: string;
  readonly spaceId: SilanSpaceId | null;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
}) {
  const gt = useGT();
  const mutate = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const plan = planSilanMemorySaveRetry({ userText, spaceId, memories });
  if (plan.kind === "unavailable") return null;
  const saved = state === "saved" || plan.kind === "alreadySaved";

  const handleRetry = async () => {
    if (plan.kind !== "record" || state === "saving") return;
    setState("saving");
    const result = await mutate({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), change: plan.change },
    });
    setState(result._tag === "Success" ? "saved" : "failed");
  };

  return (
    <div
      data-silan-memory-retry=""
      role="status"
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground"
    >
      <span>
        {saved
          ? gt("What you said is now saved to memory.", { $context: "silan memory retry" })
          : gt("Part of what you said wasn't saved to memory.", { $context: "silan memory retry" })}
      </span>
      {saved ? (
        <span className="inline-flex items-center gap-1 text-foreground">
          <CheckIcon aria-hidden="true" className="size-3" />
          {gt("Saved", { $context: "silan memory retry receipt" })}
        </span>
      ) : (
        <InlineButton
          tone="default"
          data-testid="silan-memory-retry-save"
          disabled={state === "saving"}
          onClick={() => void handleRetry()}
        >
          <RotateCcwIcon aria-hidden="true" className="size-3" />
          <span>{gt("Retry save", { $context: "silan memory retry" })}</span>
        </InlineButton>
      )}
      {state === "failed" ? (
        <span role="alert" className="text-destructive-foreground">
          {gt("Couldn't save yet. Try again in a moment.", { $context: "silan memory retry" })}
        </span>
      ) : null}
    </div>
  );
}
