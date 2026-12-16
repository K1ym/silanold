import { IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import {
  SilanImeTypingError,
  type SilanImeDeleteEventsInput,
  type SilanImeDeleteEventsResult,
  type SilanImeExportEventsInput,
  type SilanImeExportEventsResult,
  type SilanImeListEventsInput,
  type SilanImeListEventsResult,
  type SilanImePromoteEventToMemoryInput,
  type SilanImePromoteEventToMemoryResult,
} from "@t3tools/contracts/silan/ime";
import {
  SilanMemoryEntryError,
  type SilanListMemoryAccessLogInput,
  type SilanListMemoryAccessLogResult,
  type SilanListMemoryEntriesInput,
  type SilanListMemoryEntriesResult,
  type SilanListMemoryGrantsInput,
  type SilanListMemoryGrantsResult,
  type SilanListMemoryTransitionsInput,
  type SilanListMemoryTransitionsResult,
  type SilanMemoryRestorationRecord,
  type SilanMutateMemoryEntryInput,
  type SilanMutateMemoryEntryResult,
  type SilanRevokeMemoryGrantInput,
  type SilanRevokeMemoryGrantResult,
  type SilanSearchMemoryEntriesInput,
  type SilanSearchMemoryEntriesResult,
} from "@t3tools/contracts/silan/memory";
import type {
  SilanRememberNoteSelectionError,
  SilanRememberNoteSelectionInput,
  SilanRememberNoteSelectionResult,
} from "@t3tools/contracts/silan/notes";
import {
  SilanAccessDeniedError,
  type SilanAcknowledgeMemoryRestorationInput,
  type SilanImePromoteEventRpcError,
  type SilanImeRpcError,
  type SilanListConsolidationRunsInput,
  type SilanMemoryEntryMutationError,
  type SilanMemoryTemporalRpcError,
  type SilanRunMemoryConsolidationInput,
  type SilanRunProjection,
  type SilanUndoConsolidationBatchInput,
  type SilanWorkingRuleProposal,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanMemoryTemporalError,
  type SilanExportAgendaIcsInput,
  type SilanExportAgendaIcsResult,
  type SilanListAgendaInput,
  type SilanListAgendaResult,
  type SilanMemoryReminderPayload,
  type SilanMemoryReminderResolution,
  type SilanMutateMemoryTemporalInput,
  type SilanMutateMemoryTemporalResult,
  type SilanSetMemoryTemporalInput,
  type SilanSetMemoryTemporalResult,
} from "@t3tools/contracts/silan/temporal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type * as SilanActionGate from "../../execution/SilanActionGate.ts";
import { WORKING_RULE_JOB_PREFIX, type SilanJob } from "../../foundation/SilanOutbox.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import {
  SilanMemoryStoreError,
  type SilanProposeWorkingRuleResult,
} from "../../memory/SilanMemoryStore.ts";
import type { SilanServiceContext } from "./shared.ts";

const encodePrettyJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

export function makeMemoryAndConsolidationMethods(ctx: SilanServiceContext) {
  const {
    store,
    noteRewrite,
    runs,
    outbox,
    actions,
    control,
    experiences,
    consolidator,
    unifiedMemory,
    memoryTemporal,
    imeTyping,
    gate,
    publishLiveEvent,
  } = ctx;

  const listMemoryEntries = Effect.fn("SilanService.listMemoryEntries")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryEntriesInput,
  ): Effect.fn.Return<SilanListMemoryEntriesResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) {
      return {
        entries: [],
        nextCursor: null,
        ...(input.includeSuppressed ? { suppressions: [] } : {}),
        stats: { activeCount: 0, pinnedCount: 0, waitingCount: 0 },
      };
    }
    const page = yield* unifiedMemory.list(owner, input);
    const stats = yield* unifiedMemory.getStats(owner);
    const suppressions = input.includeSuppressed
      ? yield* unifiedMemory.listSuppressions(owner, { mode: "block" })
      : undefined;
    return {
      entries: page.entries,
      nextCursor: page.nextCursor,
      ...(suppressions !== undefined ? { suppressions } : {}),
      stats,
    };
  });

  const searchMemoryEntries = Effect.fn("SilanService.searchMemoryEntries")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSearchMemoryEntriesInput,
  ): Effect.fn.Return<SilanSearchMemoryEntriesResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { entries: [] };
    const entries = yield* unifiedMemory.searchConsole(owner, input);
    return { entries };
  });

  const listMemoryAccessLog = Effect.fn("SilanService.listMemoryAccessLog")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryAccessLogInput,
  ): Effect.fn.Return<SilanListMemoryAccessLogResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { entries: [], nextCursor: null };
    return yield* unifiedMemory.listAccessLogDetailed(owner, input);
  });

  const listMemoryTransitions = Effect.fn("SilanService.listMemoryTransitions")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryTransitionsInput,
  ): Effect.fn.Return<SilanListMemoryTransitionsResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { transitions: [] };
    const transitions = yield* unifiedMemory.listTransitions(owner, input);
    return { transitions };
  });

  const listMemoryGrants = Effect.fn("SilanService.listMemoryGrants")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryGrantsInput,
  ): Effect.fn.Return<SilanListMemoryGrantsResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { grants: [] };
    const grants = yield* unifiedMemory.listMemoryGrantsDetailed(owner, input);
    return { grants };
  });

  const publishUnifiedMemoryChange = Effect.fn("SilanService.publishUnifiedMemoryChange")(
    function* (owner: SilanStore.SilanOwner, advanceContextEpoch: boolean) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const epoch = advanceContextEpoch ? yield* store.advanceEpoch(owner, now) : undefined;
      const sequence = yield* store.nextScopeEventSequence(owner, now);
      if (sequence > 0) {
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return { epoch, sequence, now };
    },
    Effect.orDie,
  );

  const revokeMemoryGrant = Effect.fn("SilanService.revokeMemoryGrant")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeMemoryGrantInput,
    ): Effect.fn.Return<SilanRevokeMemoryGrantResult, SilanAccessDeniedError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!unifiedMemory) return { revoked: false };
      const revoked = yield* unifiedMemory.revokeMemoryGrant(owner, {
        grantId: input.grantId,
        revokedBy: "user",
      });
      if (revoked) {
        yield* publishUnifiedMemoryChange(owner, false);
      }
      return { revoked };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mapMemoryStoreError = (err: { readonly reason: SilanMemoryEntryError["reason"] }) =>
    new SilanMemoryEntryError({ reason: err.reason });

  const mutateMemoryEntry = Effect.fn("SilanService.mutateMemoryEntry")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryEntryInput,
    ): Effect.fn.Return<SilanMutateMemoryEntryResult, SilanMemoryEntryMutationError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!unifiedMemory) {
        return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
      }
      const { change } = input;
      const existingBefore =
        "memoryId" in change ? yield* unifiedMemory.get(owner, change.memoryId) : null;
      const forgottenReminderLineage =
        change.action === "forget" && existingBefore !== null && memoryTemporal !== undefined
          ? yield* memoryTemporal
              .getByLineage(owner, existingBefore.lineageId)
              .pipe(
                Effect.map((facet) =>
                  facet !== null &&
                  (facet.reminderState === "fired" ||
                    facet.reminderState === "snoozed" ||
                    facet.reminderState === "armed")
                    ? existingBefore.lineageId
                    : null,
                ),
              )
          : null;
      if (
        change.action === "forget" ||
        change.action === "retract" ||
        change.action === "block" ||
        (change.action === "resolveConflict" && change.resolution === "keepExisting")
      ) {
        consolidator.recordClientIntentionalRemoval(owner, change.memoryId);
        if (existingBefore) {
          consolidator.recordClientIntentionalRemoval(owner, existingBefore.lineageId);
        }
      }
      let invalidatePolicyScopeId: string | undefined;
      const resolvePolicyScopeId = (entry: NonNullable<typeof existingBefore>) =>
        entry.scope.kind === "conversation" ? entry.scope.conversationId : "";
      const resolveSuppressionTarget = (entry: NonNullable<typeof existingBefore>) => {
        const ruleKey =
          entry.ruleKey ??
          (entry.inferenceCategory
            ? `inference:${entry.inferenceCategory}`
            : entry.origin === "userStated"
              ? null
              : "inference:personal");
        if (ruleKey === null) return null;
        const scopeKind =
          entry.scope.kind === "conversation"
            ? ("conversation" as const)
            : entry.scope.kind === "space"
              ? ("space" as const)
              : ("global" as const);
        const scopeId =
          entry.scope.kind === "conversation"
            ? entry.scope.conversationId
            : entry.scope.kind === "space"
              ? entry.scope.spaceId
              : "";
        return { ruleKey, scopeKind, scopeId };
      };
      const nextCutoffSequence = () =>
        DateTime.now.pipe(
          Effect.flatMap((now) => store.nextScopeEventSequence(owner, DateTime.formatIso(now))),
          Effect.orDie,
        );
      const runMutation = Effect.gen(function* () {
        switch (change.action) {
          case "record": {
            // The console can record before any conversation has created the owner's scope row.
            yield* store.ensureScopeState(owner, DateTime.formatIso(yield* DateTime.now));
            const entry = yield* unifiedMemory.record(owner, {
              scope: change.scope,
              kind: change.kind,
              body: change.body,
              ...(change.sensitivity !== undefined ? { sensitivity: change.sensitivity } : {}),
              ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
              ...(change.replacesMemoryId !== undefined
                ? { replacesMemoryId: change.replacesMemoryId }
                : {}),
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              status: "active",
              confirmed: true,
            });
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "revise": {
            const entry = yield* unifiedMemory.revise(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              body: change.body,
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              confirmed: true,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "confirm": {
            const entry = yield* unifiedMemory.confirm(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "pause": {
            const entry = yield* unifiedMemory.pause(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "resume": {
            const entry = yield* unifiedMemory.resume(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "retract": {
            const entry = yield* unifiedMemory.retract(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore) {
              const target = resolveSuppressionTarget(existingBefore);
              if (target) {
                yield* unifiedMemory.upsertSuppression(owner, {
                  ...target,
                  mode: "ignoreEarlier",
                  evidenceCutoffSequence: yield* nextCutoffSequence(),
                });
                invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
              }
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "setPinned": {
            const entry = yield* unifiedMemory.setPinned(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              pinned: change.pinned,
            });
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "setScope": {
            const entry = yield* unifiedMemory.setScope(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              scope: change.scope,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "forget": {
            yield* unifiedMemory.forget(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { deleted: true } satisfies SilanMutateMemoryEntryResult;
          }
          case "block": {
            if (!existingBefore) {
              return yield* new SilanMemoryEntryError({ reason: "notFound" });
            }
            const entry = yield* unifiedMemory.retract(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            const target = resolveSuppressionTarget(existingBefore);
            if (target !== null) {
              yield* unifiedMemory.upsertSuppression(owner, {
                ...target,
                mode: "block",
                evidenceCutoffSequence: yield* nextCutoffSequence(),
              });
              const retractedSiblings = yield* unifiedMemory.retractByRuleKey(owner, {
                scopeKind: target.scopeKind,
                scopeId: target.scopeId,
                ruleKey: target.ruleKey,
                excludeMemoryId: change.memoryId,
              });
              for (const sibling of retractedSiblings) {
                consolidator.recordClientIntentionalRemoval(owner, sibling.id);
                consolidator.recordClientIntentionalRemoval(owner, sibling.lineageId);
              }
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "unblock": {
            yield* unifiedMemory.unblockSuppression(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
              evidenceCutoffSequence: yield* nextCutoffSequence(),
            });
            invalidatePolicyScopeId = change.scopeKind === "conversation" ? change.scopeId : "";
            return { deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "blockSuppression": {
            yield* unifiedMemory.upsertSuppression(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
              mode: "block",
              evidenceCutoffSequence: yield* nextCutoffSequence(),
            });
            const retractedEntries = yield* unifiedMemory.retractByRuleKey(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
            });
            for (const entry of retractedEntries) {
              consolidator.recordClientIntentionalRemoval(owner, entry.id);
              consolidator.recordClientIntentionalRemoval(owner, entry.lineageId);
            }
            invalidatePolicyScopeId = change.scopeKind === "conversation" ? change.scopeId : "";
            return { deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "resolveConflict": {
            if (change.resolution === "keepExisting") {
              const entry = yield* unifiedMemory.retract(owner, {
                memoryId: change.memoryId,
                expectedRevision: change.expectedRevision,
              });
              return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
            }
            const candidate = yield* unifiedMemory.get(owner, change.memoryId);
            const entry = yield* unifiedMemory.confirm(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (change.resolution === "replaceWithCandidate" && candidate?.conflictWithId) {
              const conflicting = yield* unifiedMemory.get(owner, candidate.conflictWithId);
              if (conflicting && conflicting.status === "active") {
                yield* unifiedMemory
                  .pause(owner, {
                    memoryId: conflicting.id,
                    expectedRevision: conflicting.revision,
                  })
                  .pipe(Effect.ignore);
              }
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
        }
      }).pipe(
        Effect.catchTags({
          SilanMemoryStoreError: (err) => Effect.fail(mapMemoryStoreError(err)),
        }),
      );

      const result = yield* runMutation;
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (forgottenReminderLineage !== null) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: forgottenReminderLineage,
          ...(existingBefore !== null ? { memoryId: existingBefore.id } : {}),
          resolution: "forgotten",
        });
      }
      if (invalidatePolicyScopeId !== undefined && published.epoch !== undefined) {
        yield* unifiedMemory.invalidateInference(owner, invalidatePolicyScopeId, published.epoch);
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const rememberNoteSelection = Effect.fn("SilanService.rememberNoteSelection")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRememberNoteSelectionInput,
  ): Effect.fn.Return<SilanRememberNoteSelectionResult, SilanRememberNoteSelectionError> {
    if (!noteRewrite) {
      return yield* Effect.die(new Error("SilanNoteRewrite is unavailable"));
    }
    const result = yield* noteRewrite.rememberSelection(caller, input);
    const owner = yield* actions.authorizeClient(caller);
    yield* publishUnifiedMemoryChange(owner, false);
    return result;
  });

  const listConsolidationRuns = Effect.fn("SilanService.listConsolidationRuns")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListConsolidationRunsInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    return yield* consolidator.listConsolidationRuns(owner, input);
  });

  const publishMemoryChanged = Effect.fn("SilanService.publishMemoryChanged")(
    function* (owner: SilanStore.SilanOwner) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryRestorations = Effect.fn("SilanService.publishMemoryRestorations")(
    function* (
      owner: SilanStore.SilanOwner,
      restorations: ReadonlyArray<SilanMemoryRestorationRecord>,
    ) {
      if (restorations.length === 0) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const restoration of restorations) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryRestored",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          restoration,
        });
      }
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryRemindersFired = Effect.fn("SilanService.publishMemoryRemindersFired")(
    function* (owner: SilanStore.SilanOwner, reminders: ReadonlyArray<SilanMemoryReminderPayload>) {
      if (reminders.length === 0) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryReminderFired",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        reminders: [...reminders],
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryReminderResolved = Effect.fn("SilanService.publishMemoryReminderResolved")(
    function* (
      owner: SilanStore.SilanOwner,
      lineageId: SilanMemoryId,
      resolution: SilanMemoryReminderResolution,
      memoryId?: SilanMemoryId,
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryReminderResolved",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        lineageId,
        ...(memoryId !== undefined ? { memoryId } : {}),
        resolution,
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listAgenda = Effect.fn("SilanService.listAgenda")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListAgendaInput,
  ): Effect.fn.Return<SilanListAgendaResult, SilanMemoryTemporalRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!memoryTemporal) return { items: [], firedRemindersCount: 0, overdueCount: 0 };
    return yield* memoryTemporal.listAgenda(owner, {
      ...input,
      actor: { kind: "user" },
      includeInactiveForUser: false,
    });
  });

  const setMemoryTemporal = Effect.fn("SilanService.setMemoryTemporal")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanSetMemoryTemporalInput,
    ): Effect.fn.Return<SilanSetMemoryTemporalResult, SilanMemoryTemporalRpcError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!memoryTemporal) {
        return yield* new SilanMemoryTemporalError({ reason: "temporalNotFound" });
      }
      const result = yield* memoryTemporal.setTemporal(owner, {
        memoryId: input.memoryId,
        temporal: input.temporal,
      });
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (result.resolvedReminder !== undefined) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: result.lineageId,
          memoryId: input.memoryId,
          resolution: result.resolvedReminder,
        });
      }
      return { item: result.item, cleared: result.cleared };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateMemoryTemporal = Effect.fn("SilanService.mutateMemoryTemporal")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryTemporalInput,
    ): Effect.fn.Return<SilanMutateMemoryTemporalResult, SilanMemoryTemporalRpcError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!memoryTemporal) {
        return yield* new SilanMemoryTemporalError({ reason: "temporalNotFound" });
      }
      const result = yield* memoryTemporal.mutateTemporal(owner, {
        memoryId: input.memoryId,
        change: input.change,
      });
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (result.resolvedReminder !== undefined) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: result.item.temporal.lineageId,
          memoryId: result.item.entry.id,
          resolution: result.resolvedReminder,
        });
      }
      return {
        item: result.item,
        ...(result.undo !== undefined ? { undo: result.undo } : {}),
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const exportAgendaIcs = Effect.fn("SilanService.exportAgendaIcs")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanExportAgendaIcsInput,
  ): Effect.fn.Return<SilanExportAgendaIcsResult, SilanMemoryTemporalRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!memoryTemporal) {
      return {
        ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Silan//Time-Aware Memory//EN\r\nEND:VCALENDAR\r\n",
        eventCount: 0,
        excludedSensitiveCount: 0,
      };
    }
    return yield* memoryTemporal.exportIcs(owner, input);
  });

  const runMemoryConsolidation = Effect.fn("SilanService.runMemoryConsolidation")(
    function* (caller: SilanStore.SilanCaller, input: SilanRunMemoryConsolidationInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.runManualConsolidation(owner, {
        scope: input.scope,
        mode: input.mode,
      });
      if (result.batch.status === "applied" || result.deterministicBatch?.status === "applied") {
        const now = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const undoConsolidationBatch = Effect.fn("SilanService.undoConsolidationBatch")(
    function* (caller: SilanStore.SilanCaller, input: SilanUndoConsolidationBatchInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.undoConsolidationBatch(owner, {
        batchId: input.batchId,
      });
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      });
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const acknowledgeMemoryRestoration = Effect.fn("SilanService.acknowledgeMemoryRestoration")(
    function* (caller: SilanStore.SilanCaller, input: SilanAcknowledgeMemoryRestorationInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.acknowledgeRestoration(owner, {
        restorationId: input.restorationId,
      });
      if (result.newlyAcknowledged) {
        const now = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return {
        acknowledged: result.acknowledged,
        restoration: result.restoration,
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const proposeRunWorkingRule = Effect.fn("SilanService.proposeRunWorkingRule")(
    function* (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id" | "inputMessageId">,
      input: { readonly proposal: SilanWorkingRuleProposal },
    ): Effect.fn.Return<SilanProposeWorkingRuleResult, SilanMemoryEntryMutationError> {
      if (!unifiedMemory) {
        return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
      }
      const { result, owner, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const conversation = yield* store.readConversation(owner, run.conversationId);
            if (conversation.lifecycle !== "active") {
              return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
            }
            const proposed = yield* unifiedMemory
              .proposeWorkingRule(owner, {
                conversationId: run.conversationId,
                runInputId: run.inputMessageId,
                ruleKey: input.proposal.ruleKey,
                ruleValue: input.proposal.ruleValue,
                origin: input.proposal.origin,
                sourceMessageId: input.proposal.sourceMessageId,
                quote: input.proposal.quote,
                captureMessage: (scope, messageId, now) =>
                  experiences
                    .captureMessage(scope, messageId, now)
                    .pipe(Effect.mapError(() => new SilanMemoryStoreError({ reason: "notFound" }))),
              })
              .pipe(
                Effect.catchTags({
                  SilanMemoryStoreError: (err) => Effect.fail(mapMemoryStoreError(err)),
                }),
              );
            let sequence = 0;
            if (!proposed.reused) {
              if (
                proposed.scopeContextEpoch !== run.epoch &&
                !(yield* runs.advanceContextEpoch(run, job.lease, proposed.scopeContextEpoch))
              ) {
                return yield* new SilanAccessDeniedError({});
              }
              if (
                !(yield* runs.recordActivity(run.id, job.lease, {
                  kind: "understanding",
                  action: "proposeRule",
                }))
              ) {
                return yield* new SilanAccessDeniedError({});
              }
              if (input.proposal.origin === "silanInferred") {
                yield* outbox.enqueue(
                  "summary",
                  WORKING_RULE_JOB_PREFIX + proposed.entry.id,
                  run.id,
                );
              }
              sequence = yield* store.nextScopeEventSequence(owner, proposed.entry.updatedAt);
            }
            return { result: proposed, owner, sequence };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: Effect.die,
            SilanConversationNotFoundError: () =>
              Effect.fail(new SilanMemoryEntryError({ reason: "notFound" })),
          }),
        );
      if (sequence > 0) {
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
        yield* runs.publish(run.conversationId);
        if (input.proposal.origin === "silanInferred") {
          yield* outbox.wake("summary");
        }
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mergeRunWorkingRule = Effect.fn("SilanService.mergeRunWorkingRule")(
    function* (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id">,
    ) {
      if (!unifiedMemory) {
        yield* outbox.transaction(outbox.finish(job)).pipe(Effect.orDie);
        return;
      }
      const event = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const authorized = yield* Effect.result(control.fence(job, run));
            if (Result.isFailure(authorized)) {
              if (authorized.failure._tag === "SqlError") return yield* authorized.failure;
              yield* outbox.finish(job);
              return;
            }
            const owner = authorized.success;
            const now = DateTime.formatIso(yield* DateTime.now);
            const changed = yield* unifiedMemory.mergeWorkingRule(
              owner,
              run,
              job.key.slice(WORKING_RULE_JOB_PREFIX.length),
            );
            yield* outbox.finish(job);
            if (!changed) return;
            return {
              type: "memoryChanged" as const,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              sequence: yield* store.nextScopeEventSequence(owner, now),
            };
          }),
        )
        .pipe(Effect.orDie);
      if (event) yield* publishLiveEvent(event);
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const imeListEvents = Effect.fn("SilanService.imeListEvents")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanImeListEventsInput,
  ): Effect.fn.Return<SilanImeListEventsResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!imeTyping) {
      return { events: [], nextCursor: null, totalCount: 0, devices: [] };
    }
    return yield* imeTyping.list(owner, input);
  });

  const imeExportEvents = Effect.fn("SilanService.imeExportEvents")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanImeExportEventsInput,
  ): Effect.fn.Return<SilanImeExportEventsResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!imeTyping) {
      const exportedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const dateSlug = exportedAt.slice(0, 10);
      return input.format === "json"
        ? {
            format: "json",
            filename: `silan-ime-typing-${dateSlug}.json`,
            mimeType: "application/json; charset=utf-8",
            content: encodePrettyJson({ version: 1, exportedAt, eventCount: 0, events: [] }),
            eventCount: 0,
            exportedAt,
          }
        : {
            format: "markdown",
            filename: `silan-ime-typing-${dateSlug}.md`,
            mimeType: "text/markdown; charset=utf-8",
            content: `# Silan IME Typing Data Export\n\n- Exported at: ${exportedAt}\n- Total events: 0\n\n_No typing events matched the export filter._\n`,
            eventCount: 0,
            exportedAt,
          };
    }
    return yield* imeTyping.exportEvents(owner, input);
  });

  const imeDeleteEvents = Effect.fn("SilanService.imeDeleteEvents")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanImeDeleteEventsInput,
  ): Effect.fn.Return<SilanImeDeleteEventsResult, SilanImeRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!imeTyping) {
      return { deletedCount: 0, deletedCandidateMemoryCount: 0 };
    }
    const result = yield* imeTyping.deleteEvents(owner, input);
    if (result.deletedCandidateMemoryCount > 0) {
      yield* publishMemoryChanged(owner);
    }
    return result;
  });

  const imePromoteEventToMemory = Effect.fn("SilanService.imePromoteEventToMemory")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanImePromoteEventToMemoryInput,
  ): Effect.fn.Return<SilanImePromoteEventToMemoryResult, SilanImePromoteEventRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!imeTyping) {
      return yield* new SilanImeTypingError({ reason: "memoryUnavailable" });
    }
    const result = yield* imeTyping.promoteToMemory(owner, input).pipe(
      Effect.catchTags({
        SilanMemoryStoreError: (error) =>
          Effect.fail(new SilanMemoryEntryError({ reason: error.reason })),
      }),
    );
    if (!result.alreadyPromoted) {
      yield* publishMemoryChanged(owner);
    }
    return result;
  });

  return {
    listMemoryEntries,
    searchMemoryEntries,
    listMemoryAccessLog,
    listMemoryTransitions,
    listMemoryGrants,
    revokeMemoryGrant,
    mutateMemoryEntry,
    rememberNoteSelection,
    listConsolidationRuns,
    publishMemoryChanged,
    publishMemoryRestorations,
    publishMemoryRemindersFired,
    publishMemoryReminderResolved,
    listAgenda,
    setMemoryTemporal,
    mutateMemoryTemporal,
    exportAgendaIcs,
    runMemoryConsolidation,
    undoConsolidationBatch,
    acknowledgeMemoryRestoration,
    proposeRunWorkingRule,
    mergeRunWorkingRule,
    imeListEvents,
    imeExportEvents,
    imeDeleteEvents,
    imePromoteEventToMemory,
  };
}
