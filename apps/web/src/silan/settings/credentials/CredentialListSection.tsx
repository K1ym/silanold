import type {
  SilanCredentialId,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { T, useGT } from "gt-react";
import { ClockIcon, EllipsisIcon, SearchIcon } from "lucide-react";

import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Input } from "../../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { cn } from "../../../lib/utils";
import {
  credentialServiceLabel,
  formatCredentialDigest,
  type countCredentialsByScope,
  type CredentialScopeFilter,
  type CredentialSpaceOption,
  type CredentialUsageRef,
  type groupCredentialsByScope,
} from "../silanCredentials.logic";
import {
  EMPTY_USAGES,
  formatCountdownLabel,
  formatRelativeTimeLabel,
} from "./credentialFormatters";

export function CredentialListSection({
  scopeFilter,
  search,
  showRevoked,
  counts,
  spaceOptions,
  grouped,
  selectedCredentialId,
  usagesByCredentialId,
  nowMs,
  canRotate,
  canUpdateScope,
  canRevoke,
  pendingMutation,
  onScopeFilterChange,
  onSearchChange,
  onShowRevokedChange,
  onClearFilters,
  onSelectCredential,
  onRotateCredential,
  onScopeCredential,
  onRevokeCredential,
}: {
  readonly scopeFilter: CredentialScopeFilter;
  readonly search: string;
  readonly showRevoked: boolean;
  readonly counts: ReturnType<typeof countCredentialsByScope>;
  readonly spaceOptions: ReadonlyArray<CredentialSpaceOption>;
  readonly grouped: ReturnType<typeof groupCredentialsByScope>;
  readonly selectedCredentialId: SilanCredentialId | null;
  readonly usagesByCredentialId: ReadonlyMap<SilanCredentialId, ReadonlyArray<CredentialUsageRef>>;
  readonly nowMs: number;
  readonly canRotate: boolean;
  readonly canUpdateScope: boolean;
  readonly canRevoke: boolean;
  readonly pendingMutation: boolean;
  readonly onScopeFilterChange: (next: CredentialScopeFilter) => void;
  readonly onSearchChange: (next: string) => void;
  readonly onShowRevokedChange: (next: boolean) => void;
  readonly onClearFilters: () => void;
  readonly onSelectCredential: (credentialId: SilanCredentialId) => void;
  readonly onRotateCredential: (credential: SilanCredentialSummary) => void;
  readonly onScopeCredential: (credential: SilanCredentialSummary) => void;
  readonly onRevokeCredential: (
    credential: SilanCredentialSummary,
    mode: "keepAudit" | "purge",
  ) => void;
}) {
  const gt = useGT();

  const renderCredentialRow = (credential: SilanCredentialSummary) => {
    const isRevoked = credential.revokedAt !== null;
    const isSelected = selectedCredentialId === credential.id;
    const usages = usagesByCredentialId.get(credential.id) ?? EMPTY_USAGES;
    const countdownLabel = !isRevoked
      ? formatCountdownLabel(gt, credential.expiresAt, nowMs)
      : null;
    const usedSummary =
      usages.length > 0
        ? gt("Used in {names}", { names: usages.map((u) => u.name).join(", ") })
        : gt("Not bound yet");
    const lastUsedText = credential.lastUsedAt
      ? gt("Used {when}", {
          when: formatRelativeTimeLabel(gt, credential.lastUsedAt, nowMs, ""),
        })
      : gt("Never used");
    const policyText =
      credential.usagePolicy === "autoInScope" ? gt("Auto in space") : gt("Ask before use");

    return (
      <div
        key={credential.id}
        role="button"
        tabIndex={0}
        aria-selected={isSelected}
        data-credential-row={credential.id}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, [role='menuitem']")) return;
          onSelectCredential(credential.id);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectCredential(credential.id);
          }
        }}
        className={cn(
          "group relative -mx-2.5 flex cursor-pointer items-start justify-between gap-3 rounded-xl px-2.5 py-2.5 transition-colors duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring",
          isSelected &&
            "bg-silan-row-on before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary",
          isRevoked && "opacity-65",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span
              className={cn(
                "text-sm leading-5 font-medium text-foreground",
                isRevoked && "text-muted-foreground line-through",
              )}
            >
              {credential.name}
            </span>
            {credential.envVarName ? (
              <span data-silan-settings-mono="" className="text-2xs text-muted-foreground">
                {credential.envVarName}
              </span>
            ) : null}
            {isRevoked ? (
              <span className="text-2xs text-destructive-foreground">
                <T>Revoked</T>
              </span>
            ) : null}
            {countdownLabel ? (
              <span
                data-temporary-countdown=""
                className="inline-flex items-center gap-1 text-2xs text-silan-ochre-foreground tabular-nums"
              >
                <ClockIcon className="size-3 shrink-0" aria-hidden="true" />
                {countdownLabel}
              </span>
            ) : null}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center text-xs leading-4.5 text-muted-foreground">
            <span>
              {credential.serviceKind === "generic"
                ? gt("Generic key")
                : credentialServiceLabel(credential.serviceKind)}
            </span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span data-silan-settings-mono="" className="text-2xs text-foreground/80">
              {formatCredentialDigest(credential)}
            </span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>{policyText}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>{usedSummary}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span className="tabular-nums">{lastUsedText}</span>
          </div>
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center gap-1 transition-opacity duration-(--silan-dur-press,120ms)",
            "opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100",
            isSelected && "lg:opacity-100",
          )}
        >
          {!isRevoked && countdownLabel && canRevoke ? (
            <Button
              type="button"
              variant="destructive-text"
              size="xs"
              disabled={pendingMutation}
              onClick={() => onRevokeCredential(credential, "keepAudit")}
            >
              <T>Revoke early</T>
            </Button>
          ) : null}
          {!isRevoked && !countdownLabel && canRotate ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={pendingMutation}
              onClick={() => onRotateCredential(credential)}
            >
              <T context="silan credential rotate">Rotate</T>
            </Button>
          ) : null}

          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt("More actions for {name}", { name: credential.name })}
                >
                  <EllipsisIcon className="size-4" aria-hidden="true" />
                </Button>
              }
            />
            <MenuPopup align="end">
              {isRevoked ? (
                <>
                  <MenuItem onClick={() => onSelectCredential(credential.id)}>
                    <T>View audit history</T>
                  </MenuItem>
                  {canRevoke ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        variant="destructive"
                        onClick={() => onRevokeCredential(credential, "purge")}
                      >
                        <T>Delete permanently</T>
                      </MenuItem>
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  {canRotate ? (
                    <MenuItem onClick={() => onRotateCredential(credential)}>
                      <T>Rotate value</T>
                    </MenuItem>
                  ) : null}
                  {canUpdateScope ? (
                    <MenuItem onClick={() => onScopeCredential(credential)}>
                      <T>Change scope</T>
                    </MenuItem>
                  ) : null}
                  <MenuItem onClick={() => onSelectCredential(credential.id)}>
                    <T>View usage history</T>
                  </MenuItem>
                  {canRevoke ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        variant="destructive"
                        onClick={() => onRevokeCredential(credential, "keepAudit")}
                      >
                        {countdownLabel ? <T>Revoke early</T> : <T>Revoke credential</T>}
                      </MenuItem>
                    </>
                  ) : null}
                </>
              )}
            </MenuPopup>
          </Menu>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt("Filter by scope")}
        >
          <button
            type="button"
            aria-pressed={scopeFilter === "all"}
            onClick={() => onScopeFilterChange("all")}
            className={cn(
              "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              scopeFilter === "all"
                ? "bg-silan-row-on font-medium text-foreground"
                : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
            )}
          >
            <T>All</T>
            <span className="ml-1 text-2xs text-muted-foreground tabular-nums">{counts.total}</span>
          </button>

          <button
            type="button"
            aria-pressed={scopeFilter === "global"}
            onClick={() => onScopeFilterChange("global")}
            className={cn(
              "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              scopeFilter === "global"
                ? "bg-silan-row-on font-medium text-foreground"
                : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
            )}
          >
            <T>Global</T>
            <span className="ml-1 text-2xs text-muted-foreground tabular-nums">
              {counts.global}
            </span>
          </button>

          {spaceOptions.map((space) => (
            <button
              key={space.id}
              type="button"
              aria-pressed={scopeFilter === space.id}
              onClick={() => onScopeFilterChange(space.id)}
              className={cn(
                "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                scopeFilter === space.id
                  ? "bg-silan-row-on font-medium text-foreground"
                  : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
              )}
            >
              {space.title}
              <span className="ml-1 text-2xs text-muted-foreground tabular-nums">
                {counts.bySpaceId.get(space.id) ?? 0}
              </span>
            </button>
          ))}
        </div>

        <div className="flex w-full items-center gap-2.5 sm:w-auto">
          <div className="relative min-w-0 flex-1 sm:w-48 sm:flex-none">
            <SearchIcon
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="[&_input]:ps-7">
              <Input
                type="search"
                size="compact"
                value={search}
                onChange={(event) => onSearchChange(event.currentTarget.value)}
                placeholder={gt("Search name or env var")}
                aria-label={gt("Search credentials")}
              />
            </div>
          </div>

          {counts.revokedTotal > 0 ? (
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none">
              <Checkbox
                checked={showRevoked}
                onCheckedChange={(checked) => onShowRevokedChange(checked === true)}
              />
              <span className="tabular-nums">
                {gt("Revoked ({count})", { count: counts.revokedTotal })}
              </span>
            </label>
          ) : null}
        </div>
      </div>

      {grouped.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <p className="text-sm text-muted-foreground">
            <T>No credentials match the current filter.</T>
          </p>
          <Button type="button" variant="primary-text" size="xs" onClick={onClearFilters}>
            <T>Clear filters</T>
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          {grouped.map((group) => (
            <section key={group.spaceId ?? "global"} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xs font-medium text-muted-foreground">
                  {group.kind === "global"
                    ? gt("Global")
                    : gt("Space · {title}", {
                        title: group.spaceTitle ?? gt("Archived space"),
                      })}
                </h2>
                <span className="text-2xs text-muted-foreground">
                  {group.kind === "global"
                    ? gt("Available across all spaces and unscoped topics")
                    : gt("Only usable inside “{title}”", {
                        title: group.spaceTitle ?? gt("Archived space"),
                      })}
                </span>
              </div>
              <div className="space-y-0.5">{group.credentials.map(renderCredentialRow)}</div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
