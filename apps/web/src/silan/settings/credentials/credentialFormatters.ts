import type {
  SilanCredentialAuditEntry,
  SilanCredentialTarget,
} from "@t3tools/contracts/silan/credentials";
import type { useGT } from "gt-react";

import {
  describeRelativeTime,
  describeTemporaryCredentialCountdown,
  type CredentialUsageRef,
} from "../silanCredentials.logic";

export const GLOBAL_SCOPE_VALUE = "__global__";
export const EMPTY_USAGES: ReadonlyArray<CredentialUsageRef> = [];

export function formatRelativeTimeLabel(
  gt: ReturnType<typeof useGT>,
  iso: string | null | undefined,
  nowMs: number,
  emptyLabel: string,
): string {
  const rel = describeRelativeTime(iso, nowMs);
  if (!rel) return emptyLabel;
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

export function formatCountdownLabel(
  gt: ReturnType<typeof useGT>,
  expiresAt: string | null | undefined,
  nowMs: number,
): string | null {
  const countdown = describeTemporaryCredentialCountdown(expiresAt, nowMs);
  if (!countdown) return null;
  if (countdown.status === "expiring") {
    return gt("Temporary · expiring soon");
  }
  if (countdown.underOneMinute) {
    return gt("Temporary · <1m left");
  }
  if (countdown.hours > 0 && countdown.minutes > 0) {
    return gt("Temporary · {hours}h {minutes}m left", {
      hours: countdown.hours,
      minutes: countdown.minutes,
    });
  }
  if (countdown.hours > 0) {
    return gt("Temporary · {hours}h left", { hours: countdown.hours });
  }
  return gt("Temporary · {minutes}m left", { minutes: countdown.minutes });
}

export function formatTargetLabel(
  gt: ReturnType<typeof useGT>,
  target: SilanCredentialTarget,
): string {
  switch (target) {
    case "silanMcp":
      return gt("Silan MCP");
    case "work":
      return gt("Delegated work");
    case "bot":
      return gt("Bot");
  }
}

export function formatAuditEntryText(
  gt: ReturnType<typeof useGT>,
  entry: SilanCredentialAuditEntry,
): string {
  switch (entry.action) {
    case "created":
      return gt("Created credential");
    case "rotated":
      return gt("Rotated credential value");
    case "scope_changed":
      return gt("Updated scope or usage settings");
    case "revoked":
      return gt("Revoked credential and cleared stored secret");
    case "used": {
      const actor = entry.actorRef?.trim();
      switch (entry.actorKind) {
        case "silanMcp":
          return actor ? gt("Used by MCP ({actor})", { actor }) : gt("Used by an MCP server");
        case "bot":
          return actor ? gt("Injected into Bot ({actor})", { actor }) : gt("Injected into a Bot");
        case "work":
          return actor
            ? gt("Used in delegated work ({actor})", { actor })
            : gt("Used in delegated work");
        case "user":
          return gt("Accessed by owner");
      }
    }
  }
}
