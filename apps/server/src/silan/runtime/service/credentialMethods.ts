import { CommandId, type AuthSessionId, type IsoDateTime } from "@t3tools/contracts";
import type { SilanSecretRequestAnswerInput } from "@t3tools/contracts/silan/execution";
import {
  SilanCredentialError,
  SilanCredentialRequestId,
  type SilanAbsorbAndScrubMessageInput,
  type SilanAnswerCredentialRequestInput,
  type SilanAnswerCredentialRequestOutcome,
  type SilanCreateCredentialInput,
  type SilanCredentialEnvVarName,
  type SilanCredentialId,
  type SilanCredentialRequestRecord,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialServiceKind,
  type SilanCredentialSummary,
  type SilanListCredentialAuditInput,
  type SilanListCredentialRequestsInput,
  type SilanListCredentialsInput,
  type SilanRevokeCredentialInput,
  type SilanRotateCredentialInput,
  type SilanUpdateCredentialScopeInput,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanPrincipalId,
  type SilanConversationId,
  type SilanRunId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type {
  SilanCredentialContinuationItem,
  SilanRunScope,
} from "../../foundation/SilanRunStore.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { NoteRun, SilanServiceContext } from "./shared.ts";

const encodeCredentialEventKey = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Tuple([Schema.Literal("credential"), Schema.String, Schema.String, Schema.String]),
  ),
);

export function makeCredentialMethods(
  ctx: SilanServiceContext,
  publishWorkChange: (work: SilanWork, sequence: number) => Effect.Effect<void>,
) {
  const {
    store,
    bots,
    delegation,
    runs,
    outbox,
    actions,
    credentials,
    execution,
    digest,
    encoder,
    gate,
    publishLiveEvent,
    authorizeNoteRun,
  } = ctx;

  const publishCredentialRequestUpdated = Effect.fn("SilanService.publishCredentialRequestUpdated")(
    function* (owner: SilanStore.SilanOwner, request: SilanCredentialRequestRecord) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "credentialRequestUpdated",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        request,
      });
    },
  );

  const publishCredentialsChanged = Effect.fn("SilanService.publishCredentialsChanged")(function* (
    owner: SilanStore.SilanOwner,
    change?: {
      readonly credentialId?: SilanCredentialId | undefined;
      readonly action?: "created" | "updated" | "rotated" | "revoked" | "purged" | undefined;
    },
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const sequence = yield* store
      .nextScopeEventSequence(owner, now)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    yield* publishLiveEvent({
      type: "credentialsChanged",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      ...(change?.credentialId === undefined ? {} : { credentialId: change.credentialId }),
      ...(change?.action === undefined ? {} : { action: change.action }),
    });
  });

  const buildContinuationItem = (
    request: SilanCredentialRequestRecord,
    outcome: SilanAnswerCredentialRequestOutcome,
    credential?: SilanCredentialSummary,
  ): SilanCredentialContinuationItem => ({
    requestId: request.id,
    label: request.label,
    status: outcome,
    ...(outcome === "answered" && credential !== undefined
      ? {
          credential: {
            credentialId: credential.id,
            name: credential.name,
            slug: credential.slug,
            serviceKind: credential.serviceKind,
            envVarName: credential.envVarName,
            scope: credential.spaceId === null ? "global" : "space",
            spaceId: credential.spaceId,
            previewHint: credential.previewHint,
            saveMode: request.saveMode,
          },
        }
      : {}),
  });

  const scheduleCredentialContinuation = Effect.fn("SilanService.scheduleCredentialContinuation")(
    function* (
      owner: SilanStore.SilanOwner,
      conversationId: SilanConversationId,
      sessionId?: AuthSessionId,
    ) {
      const scope = {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        conversationId,
      };
      const result = yield* outbox
        .transaction(
          Effect.gen(function* () {
            if ((yield* runs.active(scope)) || (yield* runs.hasQueuedUserInput(scope)))
              return undefined;
            const pending = yield* credentials
              .listPendingContinuations(owner, { conversationId })
              .pipe(Effect.orDie);
            if (pending.length === 0) return undefined;
            const items = pending.map(({ request, outcome, credential }) =>
              buildContinuationItem(request, outcome, credential),
            );
            const source = pending[0]?.request.runId;
            let runId: SilanRunId | undefined;
            // Preserve the in-place reply when the request still belongs to the latest user turn.
            if (
              source &&
              pending.every(({ request }) => request.runId === source) &&
              !(yield* runs.hasUnclaimedCoordinatorEvents(scope))
            ) {
              const epoch = yield* store.readEpoch(owner);
              const resumed = yield* runs.requeueForCredentialResult(
                scope,
                source,
                sessionId,
                epoch,
                items,
              );
              if (resumed) {
                yield* outbox.retireRun(source);
                yield* outbox.enqueue("foreground", resumed.runId, resumed.runId);
                runId = resumed.runId;
              }
            }
            if (!runId) {
              for (const item of items) {
                const safeItem = {
                  requestId: item.requestId,
                  status: item.status,
                  label: "Credential request",
                  ...(item.credential === undefined
                    ? {}
                    : {
                        credential: {
                          ...item.credential,
                          name: item.credential.slug,
                          previewHint: "",
                        },
                      }),
                };
                yield* runs.recordCoordinatorEvent({
                  ...scope,
                  eventKey: encodeCredentialEventKey([
                    "credential",
                    scope.environmentId,
                    scope.ownerScope,
                    item.requestId,
                  ]),
                  kind: "credential_resolved",
                  credential: safeItem,
                });
              }
            }
            yield* credentials
              .markContinuationsDispatched(
                owner,
                items.map(({ requestId }) => requestId),
              )
              .pipe(Effect.orDie);
            return { runId };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (result?.runId !== undefined) yield* runs.publish(conversationId);
      if (result !== undefined) yield* outbox.wake("foreground");
      return result?.runId;
    },
  );

  const expirePendingCredentialRequestsUnlocked = Effect.fn(
    "SilanService.expirePendingCredentialRequestsUnlocked",
  )(function* (owner: SilanStore.SilanOwner, cutoff?: IsoDateTime) {
    const expired = yield* credentials.expirePendingRequests(owner, cutoff);
    const conversations = new Set<SilanConversationId>();
    for (const request of expired) {
      yield* publishCredentialRequestUpdated(owner, request);
      if (request.autoContinue && request.conversationId !== null)
        conversations.add(request.conversationId);
    }
    const resumedRunIds: SilanRunId[] = [];
    for (const conversationId of conversations) {
      const resumed = yield* scheduleCredentialContinuation(owner, conversationId);
      if (resumed !== undefined) resumedRunIds.push(resumed);
    }
    if (conversations.size) yield* outbox.wake("foreground");
    return { expired, resumedRunIds };
  });

  const recoverWork = Effect.gen(function* () {
    yield* (
      delegation?.recover(publishWorkChange, publishLiveEvent, publishLiveEvent) ?? Effect.void
    );
    yield* bots.recover(publishLiveEvent);
    const expired = yield* credentials.expireAllPendingRequests().pipe(Effect.orDie);
    const orphaned = yield* credentials.reconcilePendingRequestsOnStartup().pipe(Effect.orDie);
    for (const request of [...expired, ...orphaned]) {
      yield* publishCredentialRequestUpdated(
        {
          environmentId: request.environmentId,
          ownerScope: request.ownerScope,
          principalId: SilanPrincipalId.make(request.ownerScope),
        },
        request,
      );
    }
  });

  const listCredentials = Effect.fn("SilanService.listCredentials")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListCredentialsInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    return yield* credentials.list(owner, input);
  });
  const listCredentialAudit = Effect.fn("SilanService.listCredentialAudit")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListCredentialAuditInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const entries = yield* credentials.listAudit(owner, input);
    return { entries };
  });
  const createCredential = Effect.fn("SilanService.createCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanCreateCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.create(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "created",
    });
    return result;
  });
  const rotateCredential = Effect.fn("SilanService.rotateCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRotateCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.rotate(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "rotated",
    });
    return result;
  });
  const updateCredentialScope = Effect.fn("SilanService.updateCredentialScope")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanUpdateCredentialScopeInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.updateScope(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "updated",
    });
    return result;
  });
  const revokeCredential = Effect.fn("SilanService.revokeCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRevokeCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.revoke(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credentialId,
      action: result.purged ? "purged" : "revoked",
    });
    return result;
  });
  const listCredentialRequests = Effect.fn("SilanService.listCredentialRequests")(
    function* (caller: SilanStore.SilanCaller, input: SilanListCredentialRequestsInput) {
      const owner = yield* actions.authorizeClient(caller);
      yield* expirePendingCredentialRequestsUnlocked(owner);
      const requests = yield* credentials.listCredentialRequests(owner, input);
      return { requests };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const answerCredentialRequest = Effect.fn("SilanService.answerCredentialRequest")(
    function* (caller: SilanStore.SilanCaller, input: SilanAnswerCredentialRequestInput) {
      const owner = yield* actions.authorizeClient(caller);
      const answerBotSecret = (answerInput: SilanSecretRequestAnswerInput) => {
        if (!execution?.answerSecretRequest) {
          return Effect.fail(new SilanCredentialError({ reason: "secretUnavailable" }));
        }
        return execution
          .answerSecretRequest(answerInput)
          .pipe(Effect.mapError(() => new SilanCredentialError({ reason: "secretUnavailable" })));
      };
      const resolved = yield* credentials.resolveCredentialRequest(owner, input, {
        answerBotSecret,
      });
      if (resolved.transitioned) {
        yield* publishCredentialRequestUpdated(owner, resolved.request);
        if (
          resolved.credential !== undefined &&
          (input.reply.action === "saveNew" || input.reply.action === "externalRef")
        ) {
          yield* publishCredentialsChanged(owner, {
            credentialId: resolved.credential.id,
            action: "created",
          });
        }
      }
      let resumedRunId: SilanRunId | undefined;
      if (resolved.request.conversationId !== null) {
        resumedRunId = yield* scheduleCredentialContinuation(
          owner,
          resolved.request.conversationId,
          caller?.sessionId,
        );
        yield* outbox.wake("foreground");
      }
      return {
        request: resolved.request,
        outcome: resolved.outcome,
        ...(resolved.credential === undefined ? {} : { credential: resolved.credential }),
        ...(resumedRunId === undefined ? {} : { resumedRunId }),
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const reissueCredentialRequest = Effect.fn("SilanService.reissueCredentialRequest")(
    function* (caller: SilanStore.SilanCaller, requestId: SilanCredentialRequestId) {
      const owner = yield* actions.authorizeClient(caller);
      const created = yield* credentials.reissueDeclinedRequest(owner, requestId);
      if (!created.deduplicated) {
        yield* publishCredentialRequestUpdated(owner, created.request);
      }
      return created;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const expirePendingCredentialRequests = Effect.fn("SilanService.expirePendingCredentialRequests")(
    function* (caller: SilanStore.SilanCaller, cutoff?: IsoDateTime) {
      const owner = yield* actions.authorizeClient(caller);
      return yield* expirePendingCredentialRequestsUnlocked(owner, cutoff);
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  // Raw secret values stay inside SilanCredentials; only counts and the saved summary return here.
  const absorbAndScrubMessage = Effect.fn("SilanService.absorbAndScrubMessage")(
    function* (caller: SilanStore.SilanCaller, input: SilanAbsorbAndScrubMessageInput) {
      const owner = yield* actions.authorizeClient(caller);
      const result = yield* credentials.absorbAndScrubMessage(owner, input);
      if (result.credential !== undefined) {
        yield* publishCredentialsChanged(owner, {
          credentialId: result.credential.id,
          action: "created",
        });
      }
      if (result.scrubbedRowCount === 0) return result;
      const page = yield* store
        .getConversation(caller, {
          conversationId: input.conversationId,
          aroundMessageId: input.messageId,
          limit: 1,
        })
        .pipe(Effect.option);
      const message =
        page._tag === "Some"
          ? page.value.messages.find((entry) => entry.id === input.messageId)
          : undefined;
      const now = DateTime.formatIso(yield* DateTime.now);
      if (page._tag === "Some" && message !== undefined) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "messageReplaced",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          conversation: page.value.conversation,
          replacedMessageId: message.id,
          message,
        });
      }
      const memorySequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence: memorySequence,
      });
      yield* runs.publish(input.conversationId);
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const listRunCredentials = Effect.fn("SilanService.listRunCredentials")(function* (
    job: SilanJob,
    run: NoteRun,
    spaceId: SilanSpaceId | null,
    filter?: {
      readonly serviceKind?: SilanCredentialServiceKind | undefined;
      readonly scope?: "eligible" | "space" | "global" | undefined;
    },
  ) {
    const owner = yield* authorizeNoteRun(job, run);
    const scopeMode = filter?.scope ?? (spaceId === null ? "global" : "eligible");
    const listed = yield* credentials.list(owner, {
      spaceId,
      scopeMode,
      ...(filter?.serviceKind === undefined ? {} : { serviceKind: filter.serviceKind }),
      includeRevoked: false,
    });
    return listed.credentials;
  });
  const requestRunCredential = Effect.fn("SilanService.requestRunCredential")(
    function* (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly label: string;
        readonly reason: string;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
        readonly suggestedName?: string | undefined;
        readonly suggestedEnvVar?: SilanCredentialEnvVarName | undefined;
        readonly scope: SilanCredentialRequestScope;
        readonly saveMode?: SilanCredentialRequestSaveMode | undefined;
        readonly url?: string | undefined;
      },
    ) {
      const owner = yield* authorizeNoteRun(job, run);
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const hashHex = yield* digest.digestHex(
        Digest.sha256,
        encoder.encode(`silan-cred-req:${commandId}`),
      );
      const requestId = SilanCredentialRequestId.make(`req_${hashHex.slice(0, 20)}`);
      const created = yield* credentials.createCredentialRequest(owner, {
        requestId,
        conversationId: run.conversationId,
        runId: run.id,
        spaceId: conversation.spaceId ?? null,
        label: input.label,
        reason: input.reason,
        ...(input.serviceKind === undefined ? {} : { serviceKind: input.serviceKind }),
        ...(input.suggestedName === undefined ? {} : { suggestedName: input.suggestedName }),
        ...(input.suggestedEnvVar === undefined ? {} : { suggestedEnvVar: input.suggestedEnvVar }),
        suggestedScope: input.scope,
        ...(input.saveMode === undefined ? {} : { saveMode: input.saveMode }),
        ...(input.url === undefined ? {} : { url: input.url }),
        autoContinue: true,
      });
      if (!created.deduplicated) {
        yield* publishCredentialRequestUpdated(owner, created.request);
      }
      return created;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const dispatchPendingCredentialContinuation = Effect.fn(
    "SilanService.dispatchPendingCredentialContinuation",
  )(
    function* (run: SilanRunScope & { readonly sessionId: AuthSessionId }) {
      const owner = yield* store
        .resolveRunOwner(run.sessionId)
        .pipe(Effect.catchTags({ SilanAccessDeniedError: () => Effect.undefined }));
      if (
        !owner ||
        owner.environmentId !== run.environmentId ||
        owner.ownerScope !== run.ownerScope
      )
        return false;
      const resumed = yield* scheduleCredentialContinuation(
        owner,
        run.conversationId,
        run.sessionId,
      );
      return resumed !== undefined;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  return {
    recoverWork,
    listCredentials,
    listCredentialAudit,
    createCredential,
    rotateCredential,
    updateCredentialScope,
    revokeCredential,
    listCredentialRequests,
    answerCredentialRequest,
    reissueCredentialRequest,
    absorbAndScrubMessage,
    expirePendingCredentialRequests,
    listRunCredentials,
    requestRunCredential,
    dispatchPendingCredentialContinuation,
  };
}
