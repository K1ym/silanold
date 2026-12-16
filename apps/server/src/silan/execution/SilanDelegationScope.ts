import type { ProjectId } from "@t3tools/contracts";
import { type SilanDelegationSettings } from "@t3tools/contracts/settings";
import type {
  SilanCredentialBinding,
  SilanCredentialLaunchApproval,
} from "@t3tools/contracts/silan/credentials";
import type { SilanDelegationAskRule, SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import type { SilanBotId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWorkPendingReason } from "@t3tools/contracts/silan/work";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

const escapeRegExp = (value: string) => value.replace(/[.+^${}()|[\]\\]/g, "\\$&");

const normalizeSlashes = (value: string) =>
  value
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/u, "");

/**
 * Minimal glob for `askBefore` path rules (no glob dependency). `**` crosses
 * segments (zero or more), `*` stays inside one, `?` is one character. Pattern
 * and path are normalized to `/`; relative patterns anchor at any boundary.
 * Matching is case-insensitive: an approval gate may over-ask, never under-ask.
 */
export function pathGlobToRegExp(glob: string): RegExp {
  let pattern = normalizeSlashes(glob.trim());
  if (!pattern.startsWith("/") && !/^[A-Za-z]:\//u.test(pattern)) {
    pattern = "**/" + pattern;
  }
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(source + "$", "i");
}

/** The only place `askBefore` rules are evaluated. */
export function askRuleMatches(
  rule: SilanDelegationAskRule,
  work: {
    readonly actions: ReadonlyArray<SilanWorkAction>;
    readonly instanceId?: string;
    readonly directory?: string;
    /** Configured server name and original tool name of an MCP write. */
    readonly mcp?: { readonly server: string; readonly tool: string };
  },
): boolean {
  switch (rule.kind) {
    case "action":
      return work.actions.includes(rule.action);
    case "executor":
      return work.instanceId !== undefined && rule.instanceId === work.instanceId;
    case "path":
      return (
        work.directory !== undefined &&
        pathGlobToRegExp(rule.glob).test(normalizeSlashes(work.directory))
      );
    case "mcp":
      return (
        work.mcp !== undefined &&
        rule.server === work.mcp.server &&
        (rule.tool === undefined || rule.tool === work.mcp.tool)
      );
    case "unknown":
      return true;
  }
}

export interface SelfApprovalInput {
  readonly settings: SilanDelegationSettings;
  readonly askUser: boolean;
  readonly executorKind: "t3Provider" | "silanMcp";
  readonly actions: ReadonlyArray<SilanWorkAction>;
  readonly budget: number;
  readonly expiresInMinutes: number;
  /** Enabled instance ids, or `undefined` when the registry cannot list them. */
  readonly enabledExecutors: ReadonlyArray<string> | undefined;
  /** Delegations already occupying slots (this Work excluded). */
  readonly activeDelegations: number;
  /** Chosen instance at start; absent at proposal time. */
  readonly instanceId?: string;
  /** Resolved directory to test path rules against, when one exists. */
  readonly directory?: string;
  /** Configured server name and original tool name of an MCP write. */
  readonly mcp?: { readonly server: string; readonly tool: string };
  /** Bound credential references; binding any credential always requires explicit user approval. */
  readonly credentialBindings?: ReadonlyArray<SilanCredentialBinding>;
}

export interface SelfApprovalVerdict {
  readonly pendingReasons: ReadonlyArray<SilanWorkPendingReason>;
  readonly matchedAskRule: SilanDelegationAskRule | undefined;
}

/**
 * Deterministic delegation-scope evaluation. Only user-configured boundaries
 * gate self-approval; Silan's own judgment rides on `askUser`.
 */
export function evaluateSelfApproval(input: SelfApprovalInput): SelfApprovalVerdict {
  const { settings } = input;
  const pendingReasons: SilanWorkPendingReason[] = [];
  if (settings.approval === "user") pendingReasons.push("approvalMode");
  if (input.askUser || input.executorKind === "silanMcp") pendingReasons.push("userRequested");
  if ((input.credentialBindings?.length ?? 0) > 0) pendingReasons.push("credentialUse");
  const matchedAskRule = settings.askBefore.find((rule) =>
    askRuleMatches(rule, {
      actions: input.actions,
      ...(input.instanceId === undefined ? {} : { instanceId: input.instanceId }),
      ...(input.directory === undefined ? {} : { directory: input.directory }),
      ...(input.mcp === undefined ? {} : { mcp: input.mcp }),
    }),
  );
  if (matchedAskRule !== undefined) pendingReasons.push("askBefore");
  if (input.budget > settings.maxAttempts) pendingReasons.push("attemptsExceeded");
  if (input.expiresInMinutes > settings.maxMinutes) pendingReasons.push("minutesExceeded");
  // An MCP write runs inside the grant it carries; it needs no executor and
  // occupies no delegation slot, so executor and concurrency bounds apply only
  // to provider Work.
  if (input.executorKind === "t3Provider") {
    const allowedExecutors =
      settings.executors !== undefined && settings.executors.length > 0
        ? settings.executors
        : input.enabledExecutors;
    if (allowedExecutors !== undefined && allowedExecutors.length === 0) {
      pendingReasons.push("noEnabledExecutors");
    }
    if (input.activeDelegations >= settings.maxConcurrent) {
      pendingReasons.push("concurrencyLimit");
    }
  }
  return { pendingReasons, matchedAskRule };
}

/** `executors` unset or empty means every enabled instance may run Work. */
export function executorAllowed(
  settings: SilanDelegationSettings,
  instanceId: string,
  enabledExecutors: ReadonlyArray<string>,
): boolean {
  return (
    settings.executors !== undefined && settings.executors.length > 0
      ? settings.executors
      : enabledExecutors
  ).includes(instanceId);
}

const credentialHashEncoder = new TextEncoder();

export interface BotCredentialApprovalScope {
  readonly botId: SilanBotId;
  readonly spaceId: SilanSpaceId | null;
  readonly projectId: ProjectId | null;
  readonly credentialBindings: ReadonlyArray<SilanCredentialBinding>;
}

/** Deterministic SHA-256 hash over a Bot launch's credential bindings and target identity. */
export function computeBotLaunchCredentialApprovalHash(
  digest: Digest.Digest["Service"],
  scope: BotCredentialApprovalScope,
): Effect.Effect<string> {
  return digest.digestHex(
    Digest.sha256,
    credentialHashEncoder.encode(
      stableStringify({
        botId: scope.botId,
        spaceId: scope.spaceId,
        projectId: scope.projectId,
        credentialBindings: scope.credentialBindings.map(({ credentialId, envVar }) => ({
          credentialId,
          envVar,
        })),
      }),
    ),
  );
}

export type BotCredentialApprovalVerdict =
  | { readonly ok: true; readonly approvedHash?: string }
  | { readonly ok: false; readonly reason: "credentialNotApproved" };

/**
 * Binding a credential to a Bot launch always requires explicit user approval
 * whose hash matches the exact bindings and target Bot/scope. No silent auto-approve.
 */
export function evaluateBotCredentialApproval(
  digest: Digest.Digest["Service"],
  input: BotCredentialApprovalScope & {
    readonly callerKind: "owner" | "parentBot";
    readonly approval?: SilanCredentialLaunchApproval;
  },
): Effect.Effect<BotCredentialApprovalVerdict> {
  if (input.credentialBindings.length === 0) {
    return Effect.succeed({ ok: true });
  }
  if (input.callerKind !== "owner" || input.approval?.approvedBy !== "user") {
    return Effect.succeed({ ok: false, reason: "credentialNotApproved" });
  }
  const approvedHash = input.approval.approvedHash;
  return computeBotLaunchCredentialApprovalHash(digest, input).pipe(
    Effect.map((expectedHash) =>
      approvedHash === expectedHash
        ? ({ ok: true, approvedHash: expectedHash } as const)
        : ({ ok: false, reason: "credentialNotApproved" } as const),
    ),
  );
}
