import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanWork,
  SilanWorkExecutorOption,
  SilanWorkId,
} from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { InlineButton } from "../../ui/button";
import { cn, randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  hasWorkCredentialBindings,
  SilanWorkCredentialBindings,
} from "../../../silan/chat/credentials/SilanWorkCredentialBindings";
import { formatPendingReasons, WorkCriteria } from "../../../silan/chat/thinking/WorkAskBlock";
import { WorkInlineModelSelector } from "../../../silan/chat/inlineBlocks/WorkInlineModelSelector";
import {
  buildApproveWorkDecisionInput,
  type ResolvedWorkModelSelection,
  type WorkDraftModelSelection,
  type WorkExecutorCatalogEntry,
} from "../../../silan/chat/inlineBlocks/workWaveModelOptions.logic";

export function SilanWorkBatchApprovalWave({
  environmentId,
  works,
  executors,
  selectedWorkId,
  resolveSelection,
  onChangeSelection,
  onSelectWork,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly works: ReadonlyArray<SilanWork>;
  readonly executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>;
  readonly selectedWorkId: SilanWorkId | null;
  readonly resolveSelection: (work: SilanWork) => ResolvedWorkModelSelection;
  readonly onChangeSelection: (workId: SilanWorkId, patch: WorkDraftModelSelection) => void;
  readonly onSelectWork: (work: SilanWork) => void;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const canApprove = useAtomValue(silan.approveWork.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeWork.permissionAtom(environmentId));
  const approve = useAtomCommand(silan.approveWork, {
    label: "silan-approve-work",
    reportFailure: false,
  });
  const revoke = useAtomCommand(silan.revokeWork, {
    label: "silan-revoke-work",
    reportFailure: false,
  });

  const [expandedScopes, setExpandedScopes] = useState<ReadonlySet<SilanWorkId>>(() => new Set());
  const [batchPending, setBatchPending] = useState(false);
  const [activeWorkId, setActiveWorkId] = useState<SilanWorkId | null>(null);
  const [failedWorkIds, setFailedWorkIds] = useState<ReadonlySet<SilanWorkId>>(() => new Set());

  const toggleScope = (workId: SilanWorkId) => {
    setExpandedScopes((prev) => {
      const next = new Set(prev);
      if (next.has(workId)) next.delete(workId);
      else next.add(workId);
      return next;
    });
  };

  const approveSingle = async (work: SilanWork) => {
    if (batchPending || activeWorkId !== null || !canApprove) return;
    setActiveWorkId(work.id);
    setFailedWorkIds((prev) => {
      const next = new Set(prev);
      next.delete(work.id);
      return next;
    });
    const selection = resolveSelection(work);
    const input = buildApproveWorkDecisionInput({
      work,
      commandId: CommandId.make(randomUUID()),
      selection,
    });
    const result = await approve({ environmentId, input });
    if (result._tag === "Failure") {
      setFailedWorkIds((prev) => new Set(prev).add(work.id));
    }
    refresh();
    setActiveWorkId(null);
  };

  const revokeSingle = async (work: SilanWork) => {
    if (batchPending || activeWorkId !== null || !canRevoke) return;
    setActiveWorkId(work.id);
    const result = await revoke({
      environmentId,
      input: {
        conversationId: work.conversationId,
        workId: work.id,
        expectedRevision: work.revision,
        commandId: CommandId.make(randomUUID()),
      },
    });
    if (result._tag === "Failure") {
      setFailedWorkIds((prev) => new Set(prev).add(work.id));
    }
    refresh();
    setActiveWorkId(null);
  };

  const approveAll = async () => {
    if (batchPending || activeWorkId !== null || !canApprove) return;
    setBatchPending(true);
    setFailedWorkIds(new Set());
    const failures = new Set<SilanWorkId>();
    for (const work of works) {
      const selection = resolveSelection(work);
      const input = buildApproveWorkDecisionInput({
        work,
        commandId: CommandId.make(randomUUID()),
        selection,
      });
      const result = await approve({ environmentId, input });
      if (result._tag === "Failure") {
        failures.add(work.id);
      }
    }
    if (failures.size > 0) {
      setFailedWorkIds(failures);
    }
    refresh();
    setBatchPending(false);
  };

  return (
    <section
      data-silan-batch-approval=""
      aria-label={gt("Pending wave approval", { $context: "silan batch approval aria" })}
      className="flex flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 pb-2.5">
        <span className="inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap text-foreground tabular-nums">
          <i
            aria-hidden="true"
            className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
          />
          <span>
            {gt("Needs approval · {count} tasks", {
              count: works.length,
              $context: "silan batch approval header",
            })}
          </span>
        </span>
        <div className="inline-flex items-center gap-2">
          <button
            type="button"
            data-silan-ink-btn="sm"
            disabled={batchPending || activeWorkId !== null || !canApprove}
            onClick={() => void approveAll()}
          >
            {batchPending
              ? gt("Starting ({count})…", {
                  count: works.length,
                  $context: "silan batch approval cta",
                })
              : gt("Approve all and start in parallel ({count})", {
                  count: works.length,
                  $context: "silan batch approval cta",
                })}
          </button>
        </div>
      </div>

      <div
        data-silan-batch-rail=""
        className="relative flex flex-col gap-1 ps-5 before:absolute before:inset-y-3 before:start-1 before:w-px before:bg-border/90"
      >
        {works.map((work) => {
          const expanded = expandedScopes.has(work.id);
          const selection = resolveSelection(work);
          const busy = batchPending || activeWorkId === work.id;
          const failed = failedWorkIds.has(work.id);
          const highlighted = selectedWorkId === work.id;
          const hasCreds = hasWorkCredentialBindings(work);
          const reasonLine = formatPendingReasons(work, gt);

          return (
            <div
              key={work.id}
              data-silan-batch-proposal-item={work.id}
              data-highlighted={highlighted ? "true" : undefined}
              className={cn(
                "relative rounded-lg px-2.5 py-2 transition-colors hover:bg-silan-row/75",
                highlighted && "bg-silan-row",
              )}
            >
              <span
                aria-hidden="true"
                className="absolute -start-4.5 top-3.75 size-1.5 rounded-full bg-silan-ochre ring-2 ring-background"
              />
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggleScope(work.id)}
                  className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start text-sm font-medium text-foreground outline-none focus-visible:underline"
                >
                  <span className="truncate">{work.title}</span>
                  <span aria-hidden="true" className="shrink-0 font-normal text-muted-foreground">
                    {expanded ? "▾" : "›"}
                  </span>
                </button>
                <div className="inline-flex shrink-0 items-center gap-2">
                  {work.executor.kind === "t3Provider" ? (
                    <WorkInlineModelSelector
                      executors={executors}
                      selection={selection}
                      disabled={busy}
                      onChange={(patch) => onChangeSelection(work.id, patch)}
                    />
                  ) : null}
                </div>
              </div>

              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                <span className="min-w-0 truncate">
                  {work.baseRef ? (
                    <>
                      <span>{gt("Base", { $context: "silan batch proposal base ref" })} </span>
                      <code
                        data-silan-mono=""
                        className="rounded bg-silan-mist px-1 py-0.5 text-2xs"
                      >
                        {work.baseRef}
                      </code>
                      <span> · </span>
                    </>
                  ) : null}
                  <span>{reasonLine}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-3 whitespace-nowrap">
                  <InlineButton
                    tone="muted"
                    aria-expanded={expanded}
                    onClick={() => toggleScope(work.id)}
                  >
                    {expanded ? <T>Hide details</T> : <T>Inspect</T>}
                  </InlineButton>
                  <InlineButton tone="muted" onClick={() => onSelectWork(work)}>
                    <T>Open in panel</T>
                  </InlineButton>
                  {canRevoke ? (
                    <InlineButton
                      tone="muted"
                      disabled={busy}
                      onClick={() => void revokeSingle(work)}
                    >
                      <T>No</T>
                    </InlineButton>
                  ) : null}
                  {canApprove ? (
                    <InlineButton
                      tone="default"
                      disabled={busy}
                      onClick={() => void approveSingle(work)}
                    >
                      <T>Allow</T>
                    </InlineButton>
                  ) : null}
                </span>
              </div>

              {hasCreds ? (
                <div className="mt-2">
                  <SilanWorkCredentialBindings environmentId={environmentId} work={work} />
                </div>
              ) : null}

              <div
                className="silan-collapse-row"
                data-collapsed={expanded ? undefined : "true"}
                aria-hidden={!expanded}
                inert={!expanded}
              >
                <div>
                  <div className="mt-2 grid grid-cols-1 gap-2 border-t border-border/50 pt-2 text-xs text-muted-foreground sm:grid-cols-2">
                    <div className="min-w-0 sm:col-span-2">
                      <p className="leading-5 text-foreground whitespace-pre-wrap wrap-anywhere">
                        {work.goal}
                      </p>
                    </div>
                    {work.inputs.length > 0 ? (
                      <div className="wrap-anywhere">
                        <span className="text-muted-foreground">
                          <T>Read-only inputs</T>
                          {" · "}
                        </span>
                        <span className="text-foreground">
                          {work.inputs.map((inp) => inp.name).join(", ")}
                        </span>
                      </div>
                    ) : null}
                    <div className="tabular-nums">
                      <span>
                        {gt("Attempt limit · {budget}", {
                          budget: work.budget,
                          $context: "silan batch proposal budget",
                        })}
                      </span>
                    </div>
                    {work.acceptance?.length ? (
                      <div className="sm:col-span-2">
                        <WorkCriteria work={work} />
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              {failed ? (
                <p role="alert" className="mt-1.5 text-xs text-destructive-foreground">
                  <T>Could not update this task. Try again.</T>
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
