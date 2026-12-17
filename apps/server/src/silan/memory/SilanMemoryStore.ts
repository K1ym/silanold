import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { Scheduler, ServerSettings } from "../ports/HostPort.ts";
import { canAccessMemory } from "./store/access.ts";
import {
  MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER,
  MEMORY_ACCESS_LOG_PRUNE_INTERVAL_MS,
  MEMORY_ACCESS_LOG_RETENTION_DAYS,
  makeMemoryStoreAudit,
} from "./store/audit.ts";
import { makeMemoryStoreArchiveEvacuation } from "./store/archiveEvacuation.ts";
import { makeMemoryStoreBotPropose } from "./store/botPropose.ts";
import { makeMemoryStoreBotRead } from "./store/botMemoryRead.ts";
import { makeMemoryStoreDisclosure } from "./store/disclosure.ts";
import { makeMemoryStoreGrants } from "./store/grants.ts";
import { makeMemoryStoreMutations } from "./store/mutations.ts";
import { makeMemoryStoreQueries } from "./store/queries.ts";
import { makeMemoryStoreRemovals } from "./store/removals.ts";
import { makeMemoryStoreShared } from "./store/shared.ts";
import { makeMemoryStoreWorkingRules } from "./store/workingRules.ts";
import {
  SilanMemoryStoreError,
  entrySpaceId,
  formatMemoryScopeLabel,
  type SilanMemoryPreRemovalListener,
  type SilanMemoryStoreDeps,
} from "./store/types.ts";

export {
  MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER,
  MEMORY_ACCESS_LOG_RETENTION_DAYS,
  SilanMemoryStoreError,
  canAccessMemory,
  entrySpaceId,
  formatMemoryScopeLabel,
};

export type {
  SilanMemoryAccessActor,
  SilanMemoryAccessDecision,
  SilanMemoryAccessOptions,
} from "./store/access.ts";
export type { SilanListMemoryAccessLogInput, SilanMemoryAccessLogInput } from "./store/audit.ts";
export type {
  SilanEvacuateConversationMemoriesInput,
  SilanEvacuateConversationMemoriesResult,
} from "./store/archiveEvacuation.ts";
export type {
  SilanBotDisclosureBundle,
  SilanBotMemoryOpenResult,
  SilanBotMemorySearchResult,
} from "./store/botMemoryRead.ts";
export type {
  SilanMemoryProposeBotInput,
  SilanProposeBotMemoryInput,
  SilanProposeBotMemoryResult,
} from "./store/botPropose.ts";
export { SILAN_BOT_MEMORY_PROPOSALS_PER_THREAD_LIMIT } from "./store/botPropose.ts";
export type {
  SilanBotMemoryAccess,
  SilanGrantMemoriesToBotInput,
  SilanGrantMemoriesToBotResult,
  SilanResolveBotMemoryAccessInput,
} from "./store/grants.ts";
export type { SilanNoteSectionDetail } from "./store/noteSections.ts";
export type {
  SilanMemoryDisclosureQueryInput,
  SilanOpenMemoriesInput,
  SilanOpenMemoriesResult,
  SilanOpenedMemoryItem,
  SilanReadMemoryEvidenceInput,
  SilanReadMemoryEvidenceOutcome,
} from "./store/disclosure.ts";
export type {
  MemoryRankingContext,
  MemoryRankingInput,
  MemoryRetrieverChannelHit,
  SilanMemoryRetrieverChannel,
} from "./store/scoring.ts";
export type {
  SilanProposeWorkingRuleInput,
  SilanProposeWorkingRuleResult,
} from "./store/workingRules.ts";
export type {
  SilanListMemoryEntriesInput,
  SilanMemoryDisclosureNoteSection,
  SilanMemoryDisclosureSnapshot,
  SilanMemoryEvidenceRecord,
  SilanMemoryEvidenceResult,
  SilanMemoryOwner,
  SilanMemorySearchHit,
  SilanMemorySearchScopeFilter,
  SilanRecordMemoryEntryInput,
  SilanReviseMemoryEntryInput,
  SilanSearchMemoryEntriesInput,
  SilanUpsertSuppressionInput,
} from "./store/types.ts";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const deps: SilanMemoryStoreDeps = {
    sql,
    random,
    ...(settings
      ? {
          readOffLimitsCategories: () =>
            settings.getSettings.pipe(
              Effect.map((current) => current.silanMemoryOffLimitsCategories),
              Effect.orElseSucceed(() => []),
            ),
        }
      : {}),
  };

  const preRemovalListeners = new Set<SilanMemoryPreRemovalListener>();
  const shared = makeMemoryStoreShared(deps);
  const queries = makeMemoryStoreQueries(deps, shared);
  const disclosure = makeMemoryStoreDisclosure(deps, shared, {
    searchDetailed: queries.searchDetailed,
    touchUsed: queries.touchUsed,
  });
  const mutations = makeMemoryStoreMutations(deps, shared, {
    onPreRemoval: (event) => {
      for (const listener of preRemovalListeners) {
        listener(event);
      }
    },
  });
  const removals = makeMemoryStoreRemovals(deps, shared, {
    onPreRemoval: (event) => {
      for (const listener of preRemovalListeners) {
        listener(event);
      }
    },
  });
  const observePreRemovals = (listener: SilanMemoryPreRemovalListener) => {
    preRemovalListeners.add(listener);
    return () => {
      preRemovalListeners.delete(listener);
    };
  };
  const audit = makeMemoryStoreAudit(deps, shared);
  const grants = makeMemoryStoreGrants(deps, shared);
  const botRead = makeMemoryStoreBotRead(deps, shared, {
    resolveBotMemoryAccess: grants.resolveBotMemoryAccess,
    searchDetailed: queries.searchDetailed,
    touchUsed: queries.touchUsed,
    recordAccesses: audit.recordAccesses,
  });
  const workingRules = makeMemoryStoreWorkingRules(deps, shared);
  const archiveEvacuation = makeMemoryStoreArchiveEvacuation(deps, shared);
  const botPropose = makeMemoryStoreBotPropose(deps, shared, {
    resolveBotMemoryAccess: grants.resolveBotMemoryAccess,
    record: mutations.record,
    recordAccesses: audit.recordAccesses,
  });

  const scheduler = Option.getOrUndefined(yield* Effect.serviceOption(Scheduler.Scheduler));
  if (scheduler !== undefined) {
    const lastPrunedAtMs = yield* Ref.make<number | null>(null);
    const runDailyAccessLogRetention = Effect.fn("SilanMemoryStore.runDailyAccessLogRetention")(
      function* () {
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const previousMs = yield* Ref.get(lastPrunedAtMs);
        if (
          previousMs !== null &&
          nowMs >= previousMs &&
          nowMs - previousMs < MEMORY_ACCESS_LOG_PRUNE_INTERVAL_MS
        ) {
          return;
        }
        yield* audit.pruneAccessLog({ now });
        yield* Ref.set(lastPrunedAtMs, nowMs);
      },
    );
    yield* scheduler.register("silan-memory-access-log-retention", runDailyAccessLogRetention());
  }

  return {
    ...queries,
    ...disclosure,
    ...mutations,
    ...removals,
    ...audit,
    ...grants,
    ...botRead,
    ...workingRules,
    ...archiveEvacuation,
    ...botPropose,
    observePreRemovals,
  };
});

export class SilanMemoryStore extends Context.Service<
  SilanMemoryStore,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryStore") {}

export const layer = Layer.effect(SilanMemoryStore, make);
