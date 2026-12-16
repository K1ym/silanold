import type {
  SilanCredentialId,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanWorkGitChangedEntry } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileCode2Icon,
  PlayIcon,
  ShieldAlertIcon,
} from "lucide-react";
import type { FormEvent } from "react";

import { cn } from "../../lib/utils";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import {
  classifyUnifiedDiffLine,
  shortGitSha,
  type WorkGateStatus,
} from "./SilanWorkGitHandoffPanel.logic";

export interface DiffPreviewState {
  readonly pathPrefix: string | null;
  readonly diffText: string;
  readonly loadedBytes: number;
  readonly totalBytes: number;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly behindTarget?: boolean | undefined;
  readonly targetHeadCommit?: string | undefined;
}

const ENTRY_STATUS_LABEL: Readonly<Record<SilanWorkGitChangedEntry["status"], string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

export function SilanWorkGitDiffPreviewSection({
  changedEntries,
  highRiskSet,
  compact,
  canReadDiff,
  diffOpen,
  diffState,
  onToggleDiff,
  onLoadDiffPage,
}: {
  readonly changedEntries: ReadonlyArray<SilanWorkGitChangedEntry>;
  readonly highRiskSet: ReadonlySet<string>;
  readonly compact: boolean;
  readonly canReadDiff: boolean;
  readonly diffOpen: boolean;
  readonly diffState: DiffPreviewState | null;
  readonly onToggleDiff: () => void;
  readonly onLoadDiffPage: (options: {
    readonly pathPrefix: string | null;
    readonly cursor?: string | null;
    readonly append?: boolean;
  }) => void;
}) {
  const gt = useGT();
  if (changedEntries.length === 0) return null;
  const maxShown = compact ? 8 : 24;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {changedEntries.slice(0, maxShown).map((entry) => {
            const isHighRisk = highRiskSet.has(entry.path);
            const isSelected = diffOpen && diffState?.pathPrefix === entry.path;
            return (
              <button
                key={`${entry.status}:${entry.path}`}
                type="button"
                disabled={!canReadDiff}
                onClick={() => onLoadDiffPage({ pathPrefix: entry.path })}
                className={cn(
                  "inline-flex max-w-64 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default",
                  isSelected
                    ? "bg-background font-medium text-foreground"
                    : "bg-background/80 text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  data-silan-mono=""
                  className={cn(
                    "shrink-0 font-medium",
                    entry.status === "added"
                      ? "text-silan-ok-foreground"
                      : entry.status === "deleted"
                        ? "text-destructive-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {ENTRY_STATUS_LABEL[entry.status]}
                </span>
                <span data-silan-mono="" className="truncate">
                  {entry.path}
                </span>
                {isHighRisk ? (
                  <ShieldAlertIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-silan-ochre-foreground"
                  />
                ) : null}
              </button>
            );
          })}
          {changedEntries.length > maxShown ? (
            <span className="text-2xs text-muted-foreground tabular-nums">
              +{changedEntries.length - maxShown}
            </span>
          ) : null}
        </div>
        {canReadDiff ? (
          <InlineButton tone="muted" onClick={onToggleDiff}>
            <FileCode2Icon aria-hidden="true" className="size-3" />
            <span>{diffOpen ? gt("Hide patch") : gt("Preview patch")}</span>
          </InlineButton>
        ) : null}
      </div>

      {diffOpen && diffState ? (
        <div data-silan-git-diff-preview="" className="overflow-hidden rounded-lg bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
            <div className="flex min-w-0 items-center gap-2">
              <span data-silan-mono="" className="truncate text-foreground">
                {diffState.pathPrefix ?? gt("All changed files")}
              </span>
              {diffState.pathPrefix ? (
                <InlineButton tone="muted" onClick={() => onLoadDiffPage({ pathPrefix: null })}>
                  <T>All files</T>
                </InlineButton>
              ) : null}
            </div>
            {diffState.totalBytes > 0 ? (
              <span data-silan-mono="" className="shrink-0 tabular-nums">
                {diffState.loadedBytes} / {diffState.totalBytes} B
              </span>
            ) : null}
          </div>

          {diffState.error ? (
            <p role="alert" className="px-3 py-2 text-xs text-destructive-foreground">
              {diffState.error}
            </p>
          ) : diffState.loading && diffState.diffText.length === 0 ? (
            <p className="px-3 py-2.5 text-xs text-muted-foreground">
              <T>Loading patch…</T>
            </p>
          ) : diffState.diffText.length === 0 ? (
            <p className="px-3 py-2.5 text-xs text-muted-foreground">
              <T>No patch content for this selection.</T>
            </p>
          ) : (
            <pre
              data-silan-mono=""
              className="max-h-72 overflow-auto px-2.5 py-2 text-2xs leading-4.5"
            >
              {(() => {
                let lineNumber = 0;
                return diffState.diffText.split("\n").map((line) => {
                  lineNumber += 1;
                  const kind = classifyUnifiedDiffLine(line);
                  return (
                    <div
                      key={`${lineNumber}:${line.length}:${line.slice(0, 12)}`}
                      className={cn(
                        "px-1 whitespace-pre-wrap wrap-anywhere",
                        kind === "add" && "bg-silan-ok/10 text-silan-ok-foreground",
                        kind === "del" && "bg-destructive/10 text-destructive-foreground",
                        kind === "hunk" && "text-muted-foreground",
                        kind === "header" && "font-medium text-foreground",
                        kind === "context" && "text-muted-foreground",
                      )}
                    >
                      {line || " "}
                    </div>
                  );
                });
              })()}
            </pre>
          )}

          {diffState.nextCursor !== null ? (
            <div className="flex items-center justify-end border-t border-border/60 px-2.5 py-1.5">
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={diffState.loading}
                onClick={() =>
                  onLoadDiffPage({
                    pathPrefix: diffState.pathPrefix,
                    cursor: diffState.nextCursor,
                    append: true,
                  })
                }
              >
                {diffState.loading ? <T>Loading…</T> : <T>Load more patch</T>}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SilanWorkGitGateSection({
  gateStatus,
  lastGateDurationMs,
  isMerged,
  canRunGate,
  busy,
  runningGate,
  gateLogExpanded,
  onToggleGateLog,
  onRunDefault,
  gateFormOpen,
  onToggleGateForm,
  gateScriptPath,
  onChangeGateScriptPath,
  gateKind,
  onChangeGateKind,
  gateTargetsRaw,
  onChangeGateTargetsRaw,
  eligibleCredentials,
  selectedCredentialIds,
  onToggleCredential,
  onSubmitGate,
}: {
  readonly gateStatus: WorkGateStatus;
  readonly lastGateDurationMs: number | null;
  readonly isMerged: boolean;
  readonly canRunGate: boolean;
  readonly busy: boolean;
  readonly runningGate: boolean;
  readonly gateLogExpanded: boolean;
  readonly onToggleGateLog: () => void;
  readonly onRunDefault: () => void;
  readonly gateFormOpen: boolean;
  readonly onToggleGateForm: () => void;
  readonly gateScriptPath: string;
  readonly onChangeGateScriptPath: (value: string) => void;
  readonly gateKind: string;
  readonly onChangeGateKind: (value: string) => void;
  readonly gateTargetsRaw: string;
  readonly onChangeGateTargetsRaw: (value: string) => void;
  readonly eligibleCredentials: ReadonlyArray<SilanCredentialSummary>;
  readonly selectedCredentialIds: ReadonlyArray<SilanCredentialId>;
  readonly onToggleCredential: (credentialId: SilanCredentialId) => void;
  readonly onSubmitGate: (event: FormEvent) => void;
}) {
  const gt = useGT();
  const activeReceipt =
    gateStatus.kind === "passed" || gateStatus.kind === "failed"
      ? gateStatus.receipt
      : gateStatus.kind === "stale"
        ? gateStatus.latestReceipt
        : null;

  return (
    <div data-silan-git-gate-box="" className="space-y-2 border-t border-border/60 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          {gateStatus.kind === "passed" ? (
            <span
              data-silan-gate-status="passed"
              className="inline-flex items-center gap-1.5 font-medium text-foreground"
            >
              <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ok" />
              <span>
                {gateStatus.receipt.kind === "git-cleanliness"
                  ? gt("Git checks passed · No tests ran")
                  : gt("Gate passed")}
              </span>
            </span>
          ) : gateStatus.kind === "failed" ? (
            <span
              data-silan-gate-status="failed"
              className="inline-flex items-center gap-1.5 font-medium text-destructive-foreground"
            >
              <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-danger" />
              <span>{gt("Gate failed (exit {code})", { code: gateStatus.receipt.exitCode })}</span>
            </span>
          ) : gateStatus.kind === "stale" ? (
            <span
              data-silan-gate-status="stale"
              className="inline-flex items-center gap-1.5 font-medium text-silan-ochre-foreground"
            >
              <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre" />
              <span>
                {gt("Gate receipt stale ({sha})", {
                  sha: shortGitSha(gateStatus.latestReceipt.headCommit),
                })}
              </span>
            </span>
          ) : (
            <span
              data-silan-gate-status="missing"
              className="inline-flex items-center gap-1.5 text-muted-foreground"
            >
              <i className="inline-block size-1.5 shrink-0 rounded-full bg-muted-foreground/45" />
              <span>
                {gt("Run the configured gate or use built-in Git checks if none is configured.")}
              </span>
            </span>
          )}

          {activeReceipt ? (
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              · {activeReceipt.kind} · {shortGitSha(activeReceipt.headCommit)}
              {lastGateDurationMs !== null ? ` · ${formatDuration(lastGateDurationMs)}` : ""}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {activeReceipt && activeReceipt.summary.trim().length > 0 ? (
            <InlineButton tone="muted" onClick={onToggleGateLog}>
              {gateLogExpanded ? (
                <ChevronDownIcon aria-hidden="true" className="size-3" />
              ) : (
                <ChevronRightIcon aria-hidden="true" className="size-3" />
              )}
              <span>{gateLogExpanded ? gt("Hide log") : gt("Gate log")}</span>
            </InlineButton>
          ) : null}
          {!isMerged && canRunGate ? (
            <>
              <InlineButton tone="muted" onClick={onToggleGateForm}>
                {gt("Custom script")}
              </InlineButton>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={onRunDefault}
              >
                <PlayIcon className="size-3" aria-hidden="true" />
                <span>{runningGate ? gt("Running gate…") : gt("Run gate")}</span>
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {gateLogExpanded && activeReceipt ? (
        <pre
          data-silan-mono=""
          className="max-h-44 overflow-auto rounded-md bg-background px-2.5 py-2 text-2xs leading-4.5 text-muted-foreground whitespace-pre-wrap wrap-anywhere"
        >
          {activeReceipt.summary}
        </pre>
      ) : null}

      {gateFormOpen && !isMerged ? (
        <form
          data-silan-git-gate-form=""
          onSubmit={onSubmitGate}
          className="space-y-2.5 border-t border-border/60 pt-2.5"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-2xs text-muted-foreground">
                <T>Gate script path (inside mounted repository)</T>
              </label>
              <Input
                size="sm"
                value={gateScriptPath}
                onChange={(event) => onChangeGateScriptPath(event.target.value)}
                placeholder="scripts/gate.sh"
                disabled={busy}
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-2xs text-muted-foreground">
                <T>Gate profile</T>
              </label>
              <Input
                size="sm"
                value={gateKind}
                onChange={(event) => onChangeGateKind(event.target.value)}
                placeholder="hostGate"
                disabled={busy}
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-2xs text-muted-foreground">
              <T>Optional target test paths</T>
            </label>
            <Input
              size="sm"
              value={gateTargetsRaw}
              onChange={(event) => onChangeGateTargetsRaw(event.target.value)}
              placeholder="apps/server/src/example.test.ts"
              disabled={busy}
            />
          </div>

          {eligibleCredentials.length > 0 ? (
            <div className="space-y-1">
              <span className="block text-2xs text-muted-foreground">
                <T>Optional credentials to bind for this gate run</T>
              </span>
              <div className="flex flex-wrap gap-1.5">
                {eligibleCredentials.map((cred) => {
                  const checked = selectedCredentialIds.includes(cred.id);
                  return (
                    <label
                      key={cred.id}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-background px-2 py-1 text-2xs text-foreground"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() => onToggleCredential(cred.id)}
                      />
                      <span>{cred.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={onToggleGateForm}
            >
              <T>Cancel</T>
            </Button>
            <button
              type="submit"
              data-silan-ink-btn="sm"
              disabled={busy || gateScriptPath.trim().length === 0}
            >
              {runningGate ? <T>Running gate…</T> : <T>Execute gate</T>}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
