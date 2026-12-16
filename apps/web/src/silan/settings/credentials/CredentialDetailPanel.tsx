import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialSummary,
  SilanCredentialUsagePolicy,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { Button } from "../../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { cn } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import {
  credentialServiceLabel,
  formatCredentialDigest,
  type CredentialSpaceOption,
  type CredentialUsageRef,
} from "../silanCredentials.logic";
import {
  formatAuditEntryText,
  formatCountdownLabel,
  formatRelativeTimeLabel,
  formatTargetLabel,
  GLOBAL_SCOPE_VALUE,
} from "./credentialFormatters";

export function CredentialDetailPanel({
  environmentId,
  credential,
  spaces,
  usages,
  nowMs,
  canRotate,
  canUpdateScope,
  canRevoke,
  pending,
  onClose,
  onRotate,
  onRevoke,
  onChangeScope,
  onChangePolicy,
}: {
  readonly environmentId: EnvironmentId;
  readonly credential: SilanCredentialSummary;
  readonly spaces: ReadonlyArray<CredentialSpaceOption>;
  readonly usages: ReadonlyArray<CredentialUsageRef>;
  readonly nowMs: number;
  readonly canRotate: boolean;
  readonly canUpdateScope: boolean;
  readonly canRevoke: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onRotate: () => void;
  readonly onRevoke: (mode: "keepAudit" | "purge") => void;
  readonly onChangeScope: (nextSpaceId: SilanSpaceId | null) => void;
  readonly onChangePolicy: (nextPolicy: SilanCredentialUsagePolicy) => void;
}) {
  const gt = useGT();
  const auditResult = useAtomValue(silan.credentialAuditAtom(environmentId, credential.id));
  const isRevoked = credential.revokedAt !== null;
  const countdownLabel = !isRevoked ? formatCountdownLabel(gt, credential.expiresAt, nowMs) : null;

  const scopeValue = credential.spaceId ?? GLOBAL_SCOPE_VALUE;
  const scopeLabels: Record<string, string> = {
    [GLOBAL_SCOPE_VALUE]: gt("Global (all spaces)"),
    ...Object.fromEntries(
      spaces.map((space) => [space.id, gt("Space · {title}", { title: space.title })]),
    ),
    ...(credential.spaceId && !spaces.some((s) => s.id === credential.spaceId)
      ? { [credential.spaceId]: gt("Archived space") }
      : {}),
  };

  const policyLabels: Record<SilanCredentialUsagePolicy, string> = {
    askBeforeUse: gt("Ask before use"),
    autoInScope: gt("Auto-use within space"),
  };

  const auditEntries = AsyncResult.isSuccess(auditResult) ? auditResult.value.entries : [];

  return (
    <aside
      aria-label={gt("Credential details")}
      data-credential-detail=""
      className={cn(
        "flex shrink-0 flex-col overflow-hidden bg-(--silan-paper)",
        "absolute inset-0 z-20 lg:static lg:z-auto lg:w-[372px] lg:border-l lg:border-(--silan-paper-border)",
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-4">
        <span className="text-xs text-muted-foreground">
          <T>Details & usage history</T>
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt("Close details")}
          onClick={onClose}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pt-2 pb-8">
        <div>
          <h2 className="text-lg leading-6 font-medium tracking-tight text-foreground">
            {credential.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center text-xs text-muted-foreground">
            <span data-silan-settings-mono="">{credential.envVarName || credential.slug}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>
              {credential.serviceKind === "generic"
                ? gt("Generic key")
                : credentialServiceLabel(credential.serviceKind)}
            </span>
            {isRevoked ? (
              <>
                <span className="mx-1.5 opacity-65" aria-hidden="true">
                  ·
                </span>
                <span className="text-destructive-foreground">
                  {gt("Revoked {when}", {
                    when: formatRelativeTimeLabel(gt, credential.revokedAt, nowMs, ""),
                  })}
                </span>
              </>
            ) : null}
          </div>

          {countdownLabel ? (
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-silan-mist px-3 py-2 text-xs text-foreground tabular-nums">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
              <span>{countdownLabel}</span>
            </div>
          ) : null}

          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {!isRevoked ? (
              <>
                {canRotate ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={pending}
                    onClick={onRotate}
                  >
                    <T>Rotate value</T>
                  </Button>
                ) : null}
                {canRevoke ? (
                  <Button
                    type="button"
                    variant="destructive-text"
                    size="sm"
                    disabled={pending}
                    onClick={() => onRevoke("keepAudit")}
                  >
                    {countdownLabel ? <T>Revoke early</T> : <T>Revoke</T>}
                  </Button>
                ) : null}
              </>
            ) : canRevoke ? (
              <Button
                type="button"
                variant="destructive-text"
                size="sm"
                disabled={pending}
                onClick={() => onRevoke("purge")}
              >
                <T>Delete permanently</T>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="space-y-1 rounded-xl bg-silan-mist px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span data-silan-settings-mono="" className="truncate text-xs text-foreground">
              {formatCredentialDigest(credential)}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground">
              {credential.storageKind === "external_ref" ? (
                <T>External ref</T>
              ) : (
                <T>Masked digest</T>
              )}
            </span>
          </div>
          <p className="text-2xs leading-4 text-muted-foreground">
            {credential.storageKind === "external_ref" ? (
              <T>Resolved on demand from an external vault without writing plaintext to disk.</T>
            ) : (
              <T>
                Raw values are never shown after saving. To replace or verify a suspected leak, use
                Rotate value.
              </T>
            )}
          </p>
        </div>

        <section className="space-y-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Scope & policy</T>
          </h3>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Scope</T>
              </span>
              <div className="min-w-0">
                <Select
                  items={scopeLabels}
                  value={scopeValue}
                  disabled={isRevoked || !canUpdateScope || pending}
                  onValueChange={(next) => {
                    if (typeof next !== "string") return;
                    onChangeScope(next === GLOBAL_SCOPE_VALUE ? null : (next as SilanSpaceId));
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Credential scope")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={GLOBAL_SCOPE_VALUE}>
                      {scopeLabels[GLOBAL_SCOPE_VALUE]}
                    </SelectItem>
                    {spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        {scopeLabels[space.id]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Usage confirmation</T>
              </span>
              <div className="min-w-0">
                <Select
                  items={policyLabels}
                  value={credential.usagePolicy}
                  disabled={isRevoked || !canUpdateScope || pending}
                  onValueChange={(next) => {
                    if (next === "askBeforeUse" || next === "autoInScope") {
                      onChangePolicy(next);
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Usage confirmation")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="askBeforeUse">{policyLabels.askBeforeUse}</SelectItem>
                    <SelectItem value="autoInScope">{policyLabels.autoInScope}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Allowed targets</T>
              </span>
              <span className="text-right text-foreground">
                {credential.allowedTargets
                  .map((target) => formatTargetLabel(gt, target))
                  .join(" · ")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Storage</T>
              </span>
              <span className="text-right text-foreground">
                {credential.storageKind === "external_ref" ? (
                  <T>External vault reference</T>
                ) : (
                  <T>Restricted local folder (not synced)</T>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Last rotated</T>
              </span>
              <span className="text-right text-foreground tabular-nums">
                {formatRelativeTimeLabel(gt, credential.rotatedAt, nowMs, gt("Never rotated"))}
              </span>
            </div>
          </div>
        </section>

        <section className="space-y-2.5">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Where it is used</T>
          </h3>
          {usages.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No MCP servers or active Bots are bound to this credential.</T>
            </p>
          ) : (
            <div className="space-y-2.5">
              {usages.map((usage) => (
                <div
                  key={`${usage.kind}:${usage.id}`}
                  className="flex items-start justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{usage.name}</div>
                    <div className="mt-0.5 text-muted-foreground">
                      {usage.kind === "mcp"
                        ? gt("Persistent binding ({target}) · updates on rotation", {
                            target: usage.bindingLabel,
                          })
                        : usage.headline
                          ? gt("Per-run injection ({envVar}) · {headline}", {
                              envVar: usage.envVar,
                              headline: usage.headline,
                            })
                          : gt("Per-run injection ({envVar})", { envVar: usage.envVar })}
                    </div>
                  </div>
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {usage.kind === "mcp" ? gt("MCP") : gt("Bot")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Usage & change history</T>
          </h3>
          {AsyncResult.isInitial(auditResult) ? (
            <div className="space-y-2">
              <div className="h-3 w-3/4 rounded-md bg-silan-mist" />
              <div className="h-3 w-1/2 rounded-md bg-silan-mist" />
            </div>
          ) : AsyncResult.isFailure(auditResult) ? (
            <p className="text-xs text-muted-foreground">
              <T>Could not load audit history for this credential.</T>
            </p>
          ) : auditEntries.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No usage or change entries recorded yet.</T>
            </p>
          ) : (
            <div className="space-y-2.5">
              {auditEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="relative border-l border-border pl-3 text-xs leading-4.5"
                >
                  <div className="text-foreground">{formatAuditEntryText(gt, entry)}</div>
                  <div className="mt-0.5 text-2xs text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(gt, entry.at, nowMs, entry.at)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
