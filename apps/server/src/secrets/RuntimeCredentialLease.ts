import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as PortScanner from "../preview/PortScanner.ts";
import type { RedactableSecret } from "./credentialRedaction.ts";

export {
  materializeTempFileLease,
  TempFileLeaseError,
  type TempFileLease,
  type TempFileLeaseEntry,
} from "./tempFileCredentialLease.ts";

const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

const RESERVED_RUNTIME_ENV_VARS = new Set([
  PortScanner.AGENT_THREAD_ENV,
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "BASH_ENV",
  "ENV",
  "IFS",
]);

export interface RuntimeCredentialLeaseEntry {
  readonly credentialId: string;
  readonly credentialName: string;
  readonly envVar: string;
  readonly value: string;
}

export class RuntimeCredentialLeaseInvalidEnvVarError extends Schema.TaggedError<RuntimeCredentialLeaseInvalidEnvVarError>()(
  "RuntimeCredentialLeaseInvalidEnvVarError",
  {
    envVar: Schema.String,
  },
) {
  override get message(): string {
    return `Environment variable "${this.envVar}" is not permitted for runtime credential injection.`;
  }
}

export function isAllowedRuntimeCredentialEnvVar(envVar: string): boolean {
  return ENV_VAR_NAME_PATTERN.test(envVar) && !RESERVED_RUNTIME_ENV_VARS.has(envVar);
}

interface StoredLease {
  readonly leaseId: string;
  readonly threadId: ThreadId;
  runId: RunId | undefined;
  entries: ReadonlyArray<RuntimeCredentialLeaseEntry>;
}

const make = Effect.sync(() => {
  const byThread = new Map<ThreadId, StoredLease>();
  let nextLeaseCounter = 0;

  const acquire = (input: {
    readonly threadId: ThreadId;
    readonly runId?: RunId;
    readonly entries: ReadonlyArray<RuntimeCredentialLeaseEntry>;
  }): Effect.Effect<string, RuntimeCredentialLeaseInvalidEnvVarError> =>
    Effect.suspend(() => {
      const seen = new Set<string>();
      for (const entry of input.entries) {
        if (
          !isAllowedRuntimeCredentialEnvVar(entry.envVar) ||
          seen.has(entry.envVar) ||
          entry.value.length === 0 ||
          entry.value.includes("\0")
        ) {
          return Effect.fail(
            new RuntimeCredentialLeaseInvalidEnvVarError({ envVar: entry.envVar }),
          );
        }
        seen.add(entry.envVar);
      }
      nextLeaseCounter += 1;
      const leaseId = `rcl_${nextLeaseCounter}`;
      byThread.set(input.threadId, {
        leaseId,
        threadId: input.threadId,
        runId: input.runId,
        entries: input.entries.map((entry) => ({ ...entry })),
      });
      return Effect.succeed(leaseId);
    });

  const bindRun = (threadId: ThreadId, runId: RunId): Effect.Effect<void> =>
    Effect.sync(() => {
      const lease = byThread.get(threadId);
      if (lease !== undefined) {
        lease.runId = runId;
      }
    });

  const getEnvForThread = (
    threadId: ThreadId,
  ): Effect.Effect<Readonly<Record<string, string>> | undefined> =>
    Effect.sync(() => {
      const lease = byThread.get(threadId);
      if (lease === undefined || lease.entries.length === 0) return undefined;
      const env: Record<string, string> = {};
      for (const entry of lease.entries) {
        env[entry.envVar] = entry.value;
      }
      return env;
    });

  const getSecretsForThreadSync = (threadId: ThreadId): ReadonlyArray<RedactableSecret> => {
    const lease = byThread.get(threadId);
    if (lease === undefined || lease.entries.length === 0) return [];
    return lease.entries.map((entry) => ({
      name: entry.credentialName,
      value: entry.value,
    }));
  };

  const getAllActiveSecretsSync = (): ReadonlyArray<RedactableSecret> => {
    if (byThread.size === 0) return [];
    const out: Array<RedactableSecret> = [];
    for (const lease of byThread.values()) {
      for (const entry of lease.entries) {
        out.push({ name: entry.credentialName, value: entry.value });
      }
    }
    return out;
  };

  const getSecretsForThread = (
    threadId: ThreadId,
  ): Effect.Effect<ReadonlyArray<RedactableSecret>> =>
    Effect.sync(() => getSecretsForThreadSync(threadId));

  const getAllActiveSecrets = (): Effect.Effect<ReadonlyArray<RedactableSecret>> =>
    Effect.sync(() => getAllActiveSecretsSync());

  const hasLease = (threadId: ThreadId): Effect.Effect<boolean> =>
    Effect.sync(() => {
      const lease = byThread.get(threadId);
      return lease !== undefined && lease.entries.length > 0;
    });

  const releaseThread = (threadId: ThreadId): Effect.Effect<boolean> =>
    Effect.sync(() => byThread.delete(threadId));

  const releaseRun = (threadId: ThreadId, runId: RunId): Effect.Effect<boolean> =>
    Effect.sync(() => {
      const lease = byThread.get(threadId);
      if (lease === undefined) return false;
      if (lease.runId !== undefined && lease.runId !== runId) return false;
      return byThread.delete(threadId);
    });

  const releaseLease = (leaseId: string): Effect.Effect<boolean> =>
    Effect.sync(() => {
      for (const [threadId, lease] of byThread.entries()) {
        if (lease.leaseId === leaseId) {
          return byThread.delete(threadId);
        }
      }
      return false;
    });

  const revokeCredential = (credentialId: string): Effect.Effect<number> =>
    Effect.sync(() => {
      let removed = 0;
      for (const [threadId, lease] of byThread.entries()) {
        const remaining = lease.entries.filter((entry) => entry.credentialId !== credentialId);
        if (remaining.length !== lease.entries.length) {
          removed += lease.entries.length - remaining.length;
          if (remaining.length === 0) {
            byThread.delete(threadId);
          } else {
            lease.entries = remaining;
          }
        }
      }
      return removed;
    });

  return {
    acquire,
    bindRun,
    getEnvForThread,
    getSecretsForThread,
    getSecretsForThreadSync,
    getAllActiveSecrets,
    getAllActiveSecretsSync,
    hasLease,
    releaseThread,
    releaseRun,
    releaseLease,
    revokeCredential,
  };
});

export class RuntimeCredentialLease extends Context.Service<
  RuntimeCredentialLease,
  Effect.Success<typeof make>
>()("t3/secrets/RuntimeCredentialLease") {}

export const layer = Layer.effect(RuntimeCredentialLease, make);
