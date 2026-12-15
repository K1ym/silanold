import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import { ArrowUpRightIcon, ClockIcon, EllipsisIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { Button } from "../../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { cn } from "../../../lib/utils";
import {
  describeRelativeTime,
  describeTemporaryCredentialCountdown,
  formatCredentialDigest,
} from "../../settings/silanCredentials.logic";
import {
  resolveCredentialActorDisplay,
  type SpaceCredentialActorLookup,
  type SpaceCredentialItem,
} from "./silanSpaceCredentials.logic";

function formatRelativeTime(
  gt: ReturnType<typeof useGT>,
  iso: string | null | undefined,
  nowMs: number,
): string | null {
  const rel = describeRelativeTime(iso, nowMs);
  if (!rel) return null;
  switch (rel.kind) {
    case "justNow":
      return gt("Just now");
    case "minutes":
      return gt("{count}m ago", { count: rel.count });
    case "hours":
      return gt("{count}h ago", { count: rel.count });
    case "days":
      return gt("{count}d ago", { count: rel.count });
    case "date": {
      const parsed = new Date(rel.iso);
      return Number.isNaN(parsed.getTime())
        ? rel.iso
        : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
  }
}

function formatTempCountdown(
  gt: ReturnType<typeof useGT>,
  expiresAt: string | null | undefined,
  expiringSoon: boolean,
  nowMs: number,
): string | null {
  const countdown = describeTemporaryCredentialCountdown(expiresAt, nowMs);
  if (!countdown) return null;
  if (countdown.status === "expiring") {
    return gt("Temporary · expiring soon");
  }
  const timePart = countdown.underOneMinute
    ? gt("<1m left")
    : countdown.hours > 0 && countdown.minutes > 0
      ? gt("{hours}h {minutes}m left", { hours: countdown.hours, minutes: countdown.minutes })
      : countdown.hours > 0
        ? gt("{hours}h left", { hours: countdown.hours })
        : gt("{minutes}m left", { minutes: countdown.minutes });
  if (expiringSoon) {
    return gt("Temporary · expiring soon · {remaining}", { remaining: timePart });
  }
  return gt("Temporary · {remaining}", { remaining: timePart });
}

function formatActorLabel(
  gt: ReturnType<typeof useGT>,
  credential: SilanCredentialSummary,
  actorLookup: SpaceCredentialActorLookup,
): string | null {
  const resolved = resolveCredentialActorDisplay(credential.lastUsedBy, actorLookup);
  if (!resolved) return null;
  if (resolved.kind === "named") return resolved.name;
  if (resolved.kind === "mcp") {
    return gt("MCP · {name}", { name: resolved.name });
  }
  switch (resolved.actorKind) {
    case "bot":
      return gt("Bot");
    case "silanMcp":
      return gt("MCP server");
    case "work":
      return gt("Delegated task");
    case "user":
      return gt("You");
  }
}

function formatUsageLine(
  gt: ReturnType<typeof useGT>,
  item: SpaceCredentialItem,
  actorLookup: SpaceCredentialActorLookup,
  nowMs: number,
): string {
  const { credential, lifecycle } = item;
  const actor = formatActorLabel(gt, credential, actorLookup);

  if (lifecycle === "expired") {
    const when = formatRelativeTime(gt, credential.expiresAt, nowMs);
    if (when && actor) {
      return gt("Expired {when} · Last used by {actor}", { when, actor });
    }
    if (when) {
      return gt("Expired {when}", { when });
    }
    return actor ? gt("Expired · Last used by {actor}", { actor }) : gt("Expired");
  }

  if (lifecycle === "revoked") {
    const when = formatRelativeTime(gt, credential.revokedAt, nowMs);
    if (when && actor) {
      return gt("Revoked {when} · Last used by {actor}", { when, actor });
    }
    if (when) {
      return gt("Revoked {when}", { when });
    }
    return actor ? gt("Revoked · Last used by {actor}", { actor }) : gt("Revoked");
  }

  const lastUsedWhen = formatRelativeTime(gt, credential.lastUsedAt, nowMs);
  if (actor && lastUsedWhen) {
    return gt("Last used: {actor} · {when}", { actor, when: lastUsedWhen });
  }
  if (lastUsedWhen) {
    return gt("Last used: {when}", { when: lastUsedWhen });
  }
  return gt("Never used");
}

export function SilanSpaceCredentialRow({
  item,
  actorLookup,
  nowMs,
  pending,
  canCreate,
  canRotate,
  canRevoke,
  onRotate,
  onRevoke,
  onReadd,
  onOpenVault,
}: {
  readonly item: SpaceCredentialItem;
  readonly actorLookup: SpaceCredentialActorLookup;
  readonly nowMs: number;
  readonly pending: boolean;
  readonly canCreate: boolean;
  readonly canRotate: boolean;
  readonly canRevoke: boolean;
  readonly onRotate: (credential: SilanCredentialSummary) => void;
  readonly onRevoke: (credential: SilanCredentialSummary, mode: "keepAudit" | "purge") => void;
  readonly onReadd: (credential: SilanCredentialSummary) => void;
  readonly onOpenVault: () => void;
}) {
  const gt = useGT();
  const { credential, lifecycle, expiringSoon, readOnly } = item;
  const isRevoked = lifecycle === "revoked";
  const isExpired = lifecycle === "expired";
  const isInactive = isRevoked || isExpired;

  const countdownLabel = !isInactive
    ? formatTempCountdown(gt, credential.expiresAt, expiringSoon, nowMs)
    : null;
  const policyLabel =
    credential.usagePolicy === "autoInScope" ? gt("Auto in space") : gt("Ask before use");
  const digest = formatCredentialDigest(credential);
  const usageLine = formatUsageLine(gt, item, actorLookup, nowMs);

  const summaryParts: Array<{ readonly key: string; readonly text: string }> = [
    ...(!isInactive ? [{ key: "policy", text: policyLabel }] : []),
    ...(credential.storageKind === "external_ref"
      ? [{ key: "storage", text: gt("External vault") }]
      : []),
    { key: "usage", text: usageLine },
  ];

  return (
    <div
      data-silan-space-credential-row={credential.id}
      data-scope={item.scope}
      data-lifecycle={lifecycle}
      className={cn(
        "group/cred flex items-start justify-between gap-2.5 py-2.5 transition-colors duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) motion-reduce:transition-none",
        isInactive && "opacity-75 hover:opacity-95",
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span
            className={cn(
              "text-sm leading-5 font-medium text-foreground",
              isRevoked && "text-muted-foreground line-through",
            )}
          >
            {credential.name}
          </span>
          <span
            data-silan-mono=""
            className="text-xs leading-4.5 font-normal text-muted-foreground tabular-nums"
          >
            {digest}
          </span>
          {isRevoked ? (
            <span className="text-2xs font-normal text-destructive-foreground">
              <T>Revoked</T>
            </span>
          ) : isExpired ? (
            <span className="text-2xs font-normal text-silan-ochre-foreground">
              <T>Expired</T>
            </span>
          ) : countdownLabel ? (
            <span
              data-temporary-countdown=""
              className="inline-flex items-center gap-1 text-2xs font-normal text-silan-ochre-foreground tabular-nums"
            >
              <ClockIcon className="size-3 shrink-0" strokeWidth={1.6} aria-hidden="true" />
              {countdownLabel}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs leading-4.5 font-normal text-muted-foreground tabular-nums">
          <span>
            {summaryParts.map((part, index) => (
              <span key={part.key}>
                {index > 0 ? (
                  <span className="mx-1.5 opacity-60" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span>{part.text}</span>
              </span>
            ))}
          </span>
          {credential.envVarName ? (
            <span
              data-silan-mono=""
              data-silan-credential-env=""
              className="text-2xs leading-4 font-normal text-muted-foreground/70"
            >
              {credential.envVarName}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity duration-(--silan-dur-press,120ms) sm:opacity-0 sm:group-hover/cred:opacity-100 sm:group-focus-within/cred:opacity-100 motion-reduce:transition-none">
        {readOnly ? (
          <Button type="button" variant="ghost-muted" size="xs" onClick={onOpenVault}>
            <T>Manage in vault</T>
            <ArrowUpRightIcon className="size-3" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        ) : (
          <>
            {isInactive ? (
              canCreate ? (
                <span className="hidden sm:inline-flex">
                  <Button
                    type="button"
                    variant="primary-text"
                    size="xs"
                    disabled={pending}
                    onClick={() => onReadd(credential)}
                  >
                    <T>Re-add</T>
                  </Button>
                </span>
              ) : null
            ) : canRotate ? (
              <span className="hidden sm:inline-flex">
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="xs"
                  disabled={pending}
                  onClick={() => onRotate(credential)}
                >
                  <T context="silan credential rotate">Rotate</T>
                </Button>
              </span>
            ) : null}

            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt("More actions for {name}", { name: credential.name })}
                  >
                    <EllipsisIcon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                  </Button>
                }
              />
              <MenuPopup align="end">
                {isInactive ? (
                  <>
                    {canCreate ? (
                      <MenuItem onClick={() => onReadd(credential)}>
                        <T>Re-add credential</T>
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={onOpenVault}>
                      <span>
                        <T>View audit in vault</T>
                      </span>
                      <ArrowUpRightIcon
                        className="ms-auto size-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </MenuItem>
                    {canRevoke ? (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          variant="destructive"
                          onClick={() => onRevoke(credential, "purge")}
                        >
                          <T>Delete permanently</T>
                        </MenuItem>
                      </>
                    ) : null}
                  </>
                ) : (
                  <>
                    {canRotate ? (
                      <MenuItem onClick={() => onRotate(credential)}>
                        <T>Rotate value</T>
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={onOpenVault}>
                      <span>
                        <T>View in vault</T>
                      </span>
                      <ArrowUpRightIcon
                        className="ms-auto size-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </MenuItem>
                    {canRevoke ? (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          variant="destructive"
                          onClick={() => onRevoke(credential, "keepAudit")}
                        >
                          {countdownLabel ? <T>Revoke early</T> : <T>Revoke credential</T>}
                        </MenuItem>
                      </>
                    ) : null}
                  </>
                )}
              </MenuPopup>
            </Menu>
          </>
        )}
      </div>
    </div>
  );
}
