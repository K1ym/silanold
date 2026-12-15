import { ProviderDriverKind } from "@t3tools/contracts";
import type { SilanMessageId, SilanRunId } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

export function workApprovalState(
  work: Pick<SilanWork, "status" | "delegation" | "acceptance">,
  expired: boolean,
) {
  const approval = expired ? "expired" : work.status;
  const execution = work.delegation?.status;
  const result = work.delegation?.result;
  const resultLabel = result?.status === "awaitingVerification" ? "executed" : result?.status;
  const reviewable =
    (approval === "approved" || approval === "expired") &&
    (resultLabel === "verified" || resultLabel === "verificationFailed");
  const boundaryRejectable =
    Boolean(work.acceptance?.length) &&
    (approval === "approved" || approval === "expired") &&
    resultLabel === "boundaryViolation";
  const resultChanged = result?.verification?.criteria.some(
    (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
  );
  return {
    approval,
    label:
      execution === "needsVerification"
        ? execution
        : approval === "revoked"
          ? approval
          : (resultLabel ?? (approval === "expired" ? approval : (execution ?? approval))),
    canAccept: reviewable && !resultChanged,
    canReject: reviewable || boundaryRejectable,
    running: execution === "starting" || execution === "running" || execution === "clarification",
  };
}

export type WorkAvatarState = "idle" | "work" | "wait" | "err";
export type WorkRowTone = "working" | "waiting" | "done" | "failed";

export type WorkDecisionReceipt =
  | {
      readonly kind: "silanApproved";
      readonly reason?: string;
      readonly canUndo: boolean;
      readonly alreadyDone: boolean;
    }
  | {
      readonly kind: "userApproved";
      readonly at: string;
      readonly canUndo: boolean;
    }
  | {
      readonly kind: "revoked";
    };

export type WorkSurfaceKind =
  | {
      readonly kind: "ask";
      readonly askKind: "proposal" | "review" | "boundary";
      readonly canPrimary: boolean;
      readonly canSecondary: boolean;
    }
  | {
      readonly kind: "failure";
      readonly avatar: "err";
    }
  | {
      readonly kind: "row";
      readonly tone: WorkRowTone;
      readonly avatar: WorkAvatarState;
    }
  | {
      readonly kind: "decisionOnly";
    };

export function classifySilanWork(
  work: Pick<SilanWork, "status" | "approval" | "delegation" | "acceptance">,
  expired: boolean,
): {
  readonly state: ReturnType<typeof workApprovalState>;
  readonly surface: WorkSurfaceKind;
  readonly decision: WorkDecisionReceipt | null;
} {
  const state = workApprovalState(work, expired);
  const canRevokeApproved =
    state.approval === "approved" && !state.running && work.delegation === undefined;
  const decision: WorkDecisionReceipt | null =
    state.approval === "revoked"
      ? { kind: "revoked" }
      : work.approval?.by === "silan" && work.approval.decision === "selfApproved"
        ? {
            kind: "silanApproved",
            ...(work.approval.reason === undefined ? {} : { reason: work.approval.reason }),
            canUndo: canRevokeApproved,
            alreadyDone: work.status === "completed" || work.delegation !== undefined,
          }
        : work.approval?.by === "user"
          ? {
              kind: "userApproved",
              at: work.approval.at,
              canUndo: canRevokeApproved,
            }
          : null;

  if (state.approval === "proposed") {
    return {
      state,
      surface: {
        kind: "ask",
        askKind: "proposal",
        canPrimary: true,
        canSecondary: true,
      },
      decision,
    };
  }

  if (state.label === "boundaryViolation" && state.approval !== "revoked") {
    return {
      state,
      surface: {
        kind: "ask",
        askKind: "boundary",
        canPrimary: false,
        canSecondary: state.canReject,
      },
      decision,
    };
  }

  if (state.canAccept || state.canReject) {
    return {
      state,
      surface: {
        kind: "ask",
        askKind: "review",
        canPrimary: state.canAccept,
        canSecondary: state.canReject,
      },
      decision,
    };
  }

  if (
    work.delegation !== undefined ||
    state.approval === "expired" ||
    state.approval === "completed"
  ) {
    const tone: WorkRowTone =
      state.label === "clarification"
        ? "waiting"
        : state.running
          ? "working"
          : state.label === "completed" ||
              state.label === "executed" ||
              state.label === "verified" ||
              state.label === "userAccepted"
            ? "done"
            : "failed";
    if (tone === "failed" && state.label !== "cancelled" && state.label !== "userRejected") {
      return {
        state,
        surface: { kind: "failure", avatar: "err" },
        decision,
      };
    }
    const avatar: WorkAvatarState =
      tone === "working"
        ? "work"
        : tone === "waiting"
          ? "wait"
          : tone === "failed"
            ? "err"
            : "idle";
    return {
      state,
      surface: { kind: "row", tone, avatar },
      decision,
    };
  }

  return {
    state,
    surface: { kind: "decisionOnly" },
    decision,
  };
}

export type WorkEntryGroupItem =
  | { readonly kind: "askGroup"; readonly works: ReadonlyArray<SilanWork> }
  | { readonly kind: "single"; readonly work: SilanWork };

/**
 * Coalesces pending `ask` items in a turn bucket into a single paged 492px
 * Decision Card (`1 / N`), keeping rows, failure cards, and decision receipts
 * in their natural chronological order.
 */
export function groupWorkEntryItems(
  works: ReadonlyArray<SilanWork>,
  nowMs: number = Date.now(),
): ReadonlyArray<WorkEntryGroupItem> {
  const askWorks: SilanWork[] = [];
  for (const work of works) {
    const active = work.status === "proposed" || work.status === "approved";
    const expired = active && Date.parse(work.expiresAt) <= nowMs;
    if (classifySilanWork(work, expired).surface.kind === "ask") {
      askWorks.push(work);
    }
  }
  if (askWorks.length <= 1) {
    return works.map((work) => ({ kind: "single", work }));
  }
  const askIds = new Set(askWorks.map((work) => work.id));
  const result: WorkEntryGroupItem[] = [];
  let emittedAskGroup = false;
  for (const work of works) {
    if (askIds.has(work.id)) {
      if (!emittedAskGroup) {
        result.push({ kind: "askGroup", works: askWorks });
        emittedAskGroup = true;
      }
      continue;
    }
    result.push({ kind: "single", work });
  }
  return result;
}

export function extractWorkFileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/gu, "/");
  const segments = normalized.split("/").filter((part) => part.length > 0);
  return segments.at(-1) ?? filePath;
}

export function splitWorkStepCommand(text: string): {
  readonly label: string;
  readonly command?: string;
} {
  const backtickMatch = /^(.*?)\s*`([^`]+)`\s*$/u.exec(text.trim());
  if (backtickMatch && backtickMatch[1] && backtickMatch[2]) {
    return {
      label: backtickMatch[1].replace(/[·:—–-]\s*$/u, "").trim(),
      command: backtickMatch[2].trim(),
    };
  }
  return { label: text };
}

export function resolveWorkProviderDriverKind(instanceId: string): ProviderDriverKind | null {
  const trimmed = instanceId.trim();
  const normalized =
    trimmed.startsWith("acpRegistry_") || trimmed === "acpRegistry"
      ? "acpRegistry"
      : (trimmed.split(/[-:]/u, 1)[0] ?? trimmed);
  switch (normalized) {
    case "codex":
      return ProviderDriverKind.make("codex");
    case "claude":
    case "claudeAgent":
      return ProviderDriverKind.make("claudeAgent");
    case "cursor":
      return ProviderDriverKind.make("cursor");
    case "opencode":
      return ProviderDriverKind.make("opencode");
    case "antigravity":
      return ProviderDriverKind.make("antigravity");
    case "grok":
      return ProviderDriverKind.make("grok");
    case "kiro":
      return ProviderDriverKind.make("kiro");
    case "pi":
      return ProviderDriverKind.make("pi");
    case "muse":
      return ProviderDriverKind.make("muse");
    case "fx":
      return ProviderDriverKind.make("fx");
    case "acpRegistry":
      return ProviderDriverKind.make("acpRegistry");
    default:
      return null;
  }
}

/** When several tasks are running at once, only the newest one starts expanded. */
export function selectDefaultExpandedWorkId(
  works: ReadonlyArray<Pick<SilanWork, "id" | "status" | "approval" | "delegation" | "acceptance">>,
  expiredIds: ReadonlySet<string> = new Set(),
): SilanWorkId | null {
  let chosen: { readonly id: SilanWorkId; readonly startedMs: number } | null = null;
  for (const work of works) {
    if (!workApprovalState(work, expiredIds.has(work.id)).running) continue;
    const rawTime =
      work.delegation?.startedAt ?? work.delegation?.requestedAt ?? work.approval?.at ?? "";
    const parsed = Date.parse(rawTime);
    const startedMs = Number.isFinite(parsed) ? parsed : -Infinity;
    // `listWork` returns newest rows first, so strictly-greater keeps the first tie.
    if (chosen === null || startedMs > chosen.startedMs) {
      chosen = { id: work.id, startedMs };
    }
  }
  return chosen?.id ?? null;
}

/**
 * Anchors delegated tasks at the turn that started them and keeps unanchored
 * proposals or receipts in chronological reading order at the end.
 */
export function partitionConversationWorks(
  works: ReadonlyArray<SilanWork>,
  runIdByMessageId: ReadonlyMap<SilanMessageId, SilanRunId>,
): {
  readonly byMessageId: ReadonlyMap<SilanMessageId, ReadonlyArray<SilanWork>>;
  readonly trailing: ReadonlyArray<SilanWork>;
} {
  const messageIdByRunId = new Map<SilanRunId, SilanMessageId>();
  for (const [messageId, runId] of runIdByMessageId) {
    messageIdByRunId.set(runId, messageId);
  }
  const byMessageId = new Map<SilanMessageId, SilanWork[]>();
  const trailingProposals: SilanWork[] = [];
  const trailingOther: SilanWork[] = [];
  // `listWork` sorts newest first; reversing restores top-to-bottom timeline order.
  for (let index = works.length - 1; index >= 0; index -= 1) {
    const work = works[index]!;
    const sourceRunId = work.delegation?.sourceRunId;
    const anchorMessageId = sourceRunId ? messageIdByRunId.get(sourceRunId) : undefined;
    if (anchorMessageId !== undefined) {
      let bucket = byMessageId.get(anchorMessageId);
      if (!bucket) {
        bucket = [];
        byMessageId.set(anchorMessageId, bucket);
      }
      bucket.push(work);
    } else if (work.status === "proposed") {
      trailingProposals.push(work);
    } else {
      trailingOther.push(work);
    }
  }
  return {
    byMessageId,
    trailing: [...trailingOther, ...trailingProposals],
  };
}

export function formatWorkRunnerName(instanceId: string): string {
  const trimmed = instanceId.trim();
  const normalized = trimmed.startsWith("acpRegistry_")
    ? trimmed.slice("acpRegistry_".length)
    : (trimmed.split(/[-:]/u, 1)[0] ?? trimmed);
  switch (normalized) {
    case "codex":
      return "Codex";
    case "claude":
    case "claudeAgent":
      return "Claude";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "antigravity":
      return "Antigravity";
    case "grok":
      return "Grok";
    case "kiro":
      return "Kiro";
    case "pi":
      return "Pi";
    case "muse":
      return "Muse Code";
    case "fx":
      return "fx";
    case "devReplay":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- dev runner proper noun
      return "Replay";
    default:
      return normalized.length > 0
        ? normalized[0]!.toUpperCase() + normalized.slice(1)
        : instanceId;
  }
}

export function workAskKeyboardAction(input: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly onInteractiveChild: boolean;
  readonly canPrimary: boolean;
  readonly canSecondary: boolean;
}): "primary" | "secondary" | null {
  if (input.isComposing || input.metaKey || input.ctrlKey || input.altKey || input.shiftKey) {
    return null;
  }
  if (input.key === "Enter") {
    return !input.onInteractiveChild && input.canPrimary ? "primary" : null;
  }
  if (input.key === "Escape") {
    return null;
  }
  return null;
}
