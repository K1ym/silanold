import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { MaterialAdmissionTier } from "./IsolatedHarnessHome.ts";
import type { DriverStreamEvent, DriverToolDefinition } from "./ModelTypes.ts";
import {
  makeAccountSerialLockRegistry,
  type AccountSerialLockRegistry,
} from "./ProcessTreeSupervisor.ts";
import {
  WarmSessionError,
  type DeepenHandler,
  type SessionIsolationMode,
  type WarmBackendSession,
  type WarmSessionBackend,
} from "./SessionBackends.ts";

export interface WarmPoolTurnRequest {
  readonly accountKey: string;
  readonly backendKind: string;
  readonly prompt: string;
  readonly sourceIds?: ReadonlyArray<string> | undefined;
  readonly systemPrefix?: string | undefined;
  readonly systemContext?: string | undefined;
  readonly tools?: ReadonlyArray<DriverToolDefinition> | undefined;
  readonly isolation?: SessionIsolationMode | undefined;
  readonly workspaceDir?: string | undefined;
  readonly admissionTier?: MaterialAdmissionTier | undefined;
  readonly degradeTurn?: number | undefined;
  readonly degradeLeadTurns?: number | undefined;
  readonly synthesisHandoff?: string | (() => Effect.Effect<string, WarmSessionError>) | undefined;
  readonly onDeepen?: DeepenHandler | undefined;
}

export interface WarmPoolTurnResult {
  readonly accountKey: string;
  readonly sessionId: string;
  readonly windowIndex: number;
  readonly turnNumberInWindow: number;
  readonly reusedWarmSession: boolean;
  readonly rotatedWindow: boolean;
  readonly injectedSynthesisHandoff: string | undefined;
  readonly text: string;
  readonly events: ReadonlyArray<DriverStreamEvent>;
}

export interface WarmSessionSnapshot {
  readonly accountKey: string;
  readonly sessionId: string;
  readonly backendKind: string;
  readonly windowIndex: number;
  readonly turnCount: number;
  readonly isolation: SessionIsolationMode | undefined;
  readonly touchedSources: ReadonlyArray<string>;
  readonly inFlight: number;
  readonly maxObservedConcurrency: number;
}

export interface SourceEvictionResult {
  readonly sourceId: string;
  readonly evictedAccounts: ReadonlyArray<string>;
  readonly evictedSessionIds: ReadonlyArray<string>;
}

interface ResidentEntry {
  readonly accountKey: string;
  readonly backendKind: string;
  readonly sessionId: string;
  readonly windowIndex: number;
  readonly isolation: SessionIsolationMode | undefined;
  readonly workspaceDir: string | undefined;
  readonly admissionTier: MaterialAdmissionTier | undefined;
  readonly session: WarmBackendSession;
  readonly touchedSources: Set<string>;
  turnCount: number;
  evicted: boolean;
}

interface AccountConcurrencyStats {
  inFlight: number;
  maxObserved: number;
  nextWindowIndex: number;
}

export class WarmSessionPool extends Context.Service<
  WarmSessionPool,
  {
    readonly locks: AccountSerialLockRegistry;
    readonly registerBackend: (backend: WarmSessionBackend) => Effect.Effect<void>;
    readonly executeTurn: (
      request: WarmPoolTurnRequest,
    ) => Effect.Effect<WarmPoolTurnResult, WarmSessionError>;
    readonly evictBySource: (sourceId: string) => Effect.Effect<SourceEvictionResult>;
    readonly evictAccount: (accountKey: string) => Effect.Effect<boolean>;
    readonly inspectAccount: (accountKey: string) => Effect.Effect<WarmSessionSnapshot | undefined>;
    readonly shutdown: Effect.Effect<void>;
  }
>()("@silan/drivers/WarmSessionPool") {}

export interface CreateWarmSessionPoolOptions {
  readonly backends?: ReadonlyArray<WarmSessionBackend> | undefined;
  readonly locks?: AccountSerialLockRegistry | undefined;
  readonly defaultDegradeHandler?: DeepenHandler | undefined;
}

export function createWarmSessionPool(
  options?: CreateWarmSessionPoolOptions,
): WarmSessionPool["Service"] {
  const locks = options?.locks ?? makeAccountSerialLockRegistry();
  const backends = new Map<string, WarmSessionBackend>();
  for (const backend of options?.backends ?? []) {
    backends.set(backend.kind, backend);
  }

  const residentByAccount = new Map<string, ResidentEntry>();
  const statsByAccount = new Map<string, AccountConcurrencyStats>();

  const statsFor = (accountKey: string): AccountConcurrencyStats => {
    let stats = statsByAccount.get(accountKey);
    if (stats === undefined) {
      stats = { inFlight: 0, maxObserved: 0, nextWindowIndex: 1 };
      statsByAccount.set(accountKey, stats);
    }
    return stats;
  };

  // Handoff resolution runs inside executeTurn's span.
  const resolveHandoff = Effect.fnUntraced(function* (
    handoff: WarmPoolTurnRequest["synthesisHandoff"],
  ) {
    if (handoff === undefined) return undefined;
    if (typeof handoff === "string") return handoff;
    return yield* handoff();
  });

  const isCompatibleEntry = (entry: ResidentEntry, request: WarmPoolTurnRequest): boolean =>
    !entry.evicted &&
    entry.backendKind === request.backendKind &&
    entry.isolation === request.isolation &&
    entry.workspaceDir === request.workspaceDir &&
    entry.admissionTier === request.admissionTier;

  const shouldRotateForDegrade = (entry: ResidentEntry, request: WarmPoolTurnRequest): boolean => {
    if (request.degradeTurn === undefined || request.degradeTurn <= 0) return false;
    const lead = Math.max(0, request.degradeLeadTurns ?? 0);
    const threshold = Math.max(1, request.degradeTurn - lead);
    return entry.turnCount + 1 >= threshold;
  };

  const registerBackend = Effect.fn("SilanDrivers.WarmSessionPool.registerBackend")(function* (
    backend: WarmSessionBackend,
  ) {
    yield* Effect.sync(() => {
      backends.set(backend.kind, backend);
    });
  });

  const executeTurn = Effect.fn("SilanDrivers.WarmSessionPool.executeTurn")(function* (
    request: WarmPoolTurnRequest,
  ) {
    const backend = backends.get(request.backendKind);
    if (backend === undefined) {
      return yield* new WarmSessionError({
        reason: "backendNotRegistered",
        accountKey: request.accountKey,
        backendKind: request.backendKind,
      });
    }

    return yield* locks.withAccountLock(
      request.accountKey,
      Effect.gen(function* () {
        const stats = statsFor(request.accountKey);
        stats.inFlight += 1;
        if (stats.inFlight > stats.maxObserved) {
          stats.maxObserved = stats.inFlight;
        }

        return yield* Effect.gen(function* () {
          let current = residentByAccount.get(request.accountKey);
          let reusedWarmSession = false;
          let rotatedWindow = false;
          let injectedSynthesisHandoff: string | undefined;

          if (current !== undefined && !isCompatibleEntry(current, request)) {
            residentByAccount.delete(request.accountKey);
            current.evicted = true;
            yield* current.session.close;
            current = undefined;
          }

          if (current !== undefined && shouldRotateForDegrade(current, request)) {
            residentByAccount.delete(request.accountKey);
            current.evicted = true;
            yield* current.session.close;
            current = undefined;
            rotatedWindow = true;
            injectedSynthesisHandoff = yield* resolveHandoff(request.synthesisHandoff);
          }

          if (current === undefined) {
            if (!rotatedWindow && request.synthesisHandoff !== undefined) {
              injectedSynthesisHandoff = yield* resolveHandoff(request.synthesisHandoff);
            }
            const windowIndex = stats.nextWindowIndex++;
            const sessionId = `${request.accountKey}#w${windowIndex}`;
            const opened = yield* backend.open({
              accountKey: request.accountKey,
              sessionId,
              windowIndex,
              systemPrefix: request.systemPrefix,
              synthesisHandoff: injectedSynthesisHandoff,
              isolation: request.isolation,
              workspaceDir: request.workspaceDir,
              admissionTier: request.admissionTier,
            });
            current = {
              accountKey: request.accountKey,
              backendKind: request.backendKind,
              sessionId,
              windowIndex,
              isolation: request.isolation,
              workspaceDir: request.workspaceDir,
              admissionTier: request.admissionTier,
              session: opened,
              touchedSources: new Set<string>(),
              turnCount: 0,
              evicted: false,
            };
            residentByAccount.set(request.accountKey, current);
          } else {
            reusedWarmSession = true;
          }

          for (const sourceId of request.sourceIds ?? []) {
            current.touchedSources.add(sourceId);
          }
          current.turnCount += 1;
          const turnNumberInWindow = current.turnCount;
          const activeEntry = current;

          const collectedEventsChunk = yield* Stream.runCollect(
            activeEntry.session.runTurn({
              prompt: request.prompt,
              systemContext: request.systemContext,
              tools: request.tools,
              onDeepen: request.onDeepen ?? options?.defaultDegradeHandler,
            }),
          ).pipe(
            Effect.tapError(() =>
              Effect.gen(function* () {
                if (residentByAccount.get(request.accountKey) === activeEntry) {
                  residentByAccount.delete(request.accountKey);
                }
                activeEntry.evicted = true;
                yield* activeEntry.session.close;
              }),
            ),
          );

          if (activeEntry.evicted) {
            if (residentByAccount.get(request.accountKey) === activeEntry) {
              residentByAccount.delete(request.accountKey);
            }
            yield* activeEntry.session.close;
          }

          const events = [...collectedEventsChunk];
          const text = events
            .filter(
              (event): event is Extract<DriverStreamEvent, { readonly type: "text-delta" }> =>
                event.type === "text-delta",
            )
            .map((event) => event.text)
            .join("");

          return {
            accountKey: request.accountKey,
            sessionId: activeEntry.sessionId,
            windowIndex: activeEntry.windowIndex,
            turnNumberInWindow,
            reusedWarmSession,
            rotatedWindow,
            injectedSynthesisHandoff,
            text,
            events,
          } satisfies WarmPoolTurnResult;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              stats.inFlight -= 1;
            }),
          ),
        );
      }),
    );
  });

  // Immediate cache removal guarantees zero post-revocation reads while closing tears down resident processes.
  const evictBySource = Effect.fn("SilanDrivers.WarmSessionPool.evictBySource")(function* (
    sourceId: string,
  ) {
    const victims: ResidentEntry[] = [];
    for (const [accountKey, entry] of residentByAccount.entries()) {
      if (entry.touchedSources.has(sourceId)) {
        entry.evicted = true;
        residentByAccount.delete(accountKey);
        victims.push(entry);
      }
    }

    yield* Effect.forEach(victims, (victim) => victim.session.close, {
      concurrency: "unbounded",
      discard: true,
    });

    return {
      sourceId,
      evictedAccounts: victims.map((victim) => victim.accountKey),
      evictedSessionIds: victims.map((victim) => victim.sessionId),
    } satisfies SourceEvictionResult;
  });

  const evictAccount = Effect.fn("SilanDrivers.WarmSessionPool.evictAccount")(function* (
    accountKey: string,
  ) {
    const entry = residentByAccount.get(accountKey);
    if (entry === undefined) return false;
    entry.evicted = true;
    residentByAccount.delete(accountKey);
    yield* locks.withAccountLock(accountKey, entry.session.close);
    return true;
  });

  const inspectAccount = Effect.fn("SilanDrivers.WarmSessionPool.inspectAccount")(function* (
    accountKey: string,
  ) {
    return yield* Effect.sync(() => {
      const entry = residentByAccount.get(accountKey);
      const stats = statsByAccount.get(accountKey);
      if (entry === undefined) return undefined;
      return {
        accountKey: entry.accountKey,
        sessionId: entry.sessionId,
        backendKind: entry.backendKind,
        windowIndex: entry.windowIndex,
        turnCount: entry.turnCount,
        isolation: entry.isolation,
        touchedSources: [...entry.touchedSources],
        inFlight: stats?.inFlight ?? 0,
        maxObservedConcurrency: stats?.maxObserved ?? 0,
      } satisfies WarmSessionSnapshot;
    });
  });

  const shutdown = Effect.gen(function* () {
    const entries = [...residentByAccount.values()];
    residentByAccount.clear();
    for (const entry of entries) {
      entry.evicted = true;
    }
    yield* Effect.forEach(
      entries,
      (entry) => locks.withAccountLock(entry.accountKey, entry.session.close),
      { concurrency: "unbounded", discard: true },
    );
  });

  return WarmSessionPool.of({
    locks,
    registerBackend,
    executeTurn,
    evictBySource,
    evictAccount,
    inspectAccount,
    shutdown,
  });
}

export const layer = (options?: CreateWarmSessionPoolOptions) =>
  Layer.effect(
    WarmSessionPool,
    Effect.acquireRelease(
      Effect.sync(() => createWarmSessionPool(options)),
      (pool) => pool.shutdown,
    ),
  );
