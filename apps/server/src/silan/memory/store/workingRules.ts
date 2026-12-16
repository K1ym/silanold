import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanScopeContextEpoch,
  isWorkingRuleValue,
  silanWorkingRuleKeys,
  type SilanExperienceRef,
  type SilanMessageId,
  type SilanWorkingRuleKey,
  type SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/domain";
import {
  deriveSilanMemorySensitivity,
  deriveSilanMemoryTier,
  summarizeSilanMemoryBody,
  type SilanMemoryEntry,
  type SilanMemoryScope,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanRunScope } from "../../foundation/SilanRunStore.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { checkAutomaticRecording } from "./recordingPolicy.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  SilanMemoryStoreError,
  decodeEntry,
  entryFromRow,
  normalizeEvidenceQuote,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
} from "./types.ts";

const oneTimeChoice =
  /\b(?:only this time|just this once|for this (?:one|draft) only|one[- ]time exception|solo esta vez|juste cette fois|nur dieses mal|só desta vez|только в этот раз)\b|这次例外|這次例外|仅这次|僅這次|이번만|今回だけ/i;

const normalizeEvidence = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const workingRuleKeySet = new Set<string>(silanWorkingRuleKeys);
const isWorkingRuleKey = (key: string): key is SilanWorkingRuleKey => workingRuleKeySet.has(key);

const expiryFrom = (occurredAt: string) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(occurredAt), { days: 30 }));

export interface SilanProposeWorkingRuleInput {
  readonly conversationId: SilanConversationId;
  readonly runInputId: SilanMessageId;
  readonly ruleKey: SilanWorkingRuleKey;
  readonly ruleValue: SilanWorkingRuleValue;
  readonly origin: "userStated" | "silanInferred";
  readonly sourceMessageId: SilanMessageId;
  readonly quote: string;
  readonly captureMessage: (
    scope: SilanRunScope,
    messageId: SilanMessageId,
    now: string,
  ) => Effect.Effect<SilanExperienceRef, SilanMemoryStoreError>;
  readonly now?: string | undefined;
}

export interface SilanProposeWorkingRuleResult {
  readonly entry: SilanMemoryEntry;
  readonly scopeContextEpoch: SilanScopeContextEpoch;
  readonly reused: boolean;
}

interface MessageEvidenceRow {
  readonly authorPrincipalId: string;
  readonly createdAt: string;
  readonly revision: number;
  readonly content: string;
  readonly sequence: number;
  readonly ordinal: number;
}

export function makeMemoryStoreWorkingRules(
  { sql, random }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
) {
  const { columns, scoped, insertEntryRow, insertEdgeRow, cascadeInvalidateDownstream } = shared;

  const readEpoch = Effect.fnUntraced(function* (owner: SilanMemoryOwner) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT scope_context_epoch AS epoch
      FROM silan_scope_states
      WHERE ${scoped(owner)}
    `.pipe(Effect.orDie);
    return SilanScopeContextEpoch.make(row?.epoch ?? 0);
  });

  const advanceEpoch = Effect.fnUntraced(function* (owner: SilanOwner, now: string) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET scope_context_epoch = scope_context_epoch + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING scope_context_epoch AS epoch
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die(new Error("Silan scope epoch update returned no row."));
    return SilanScopeContextEpoch.make(row.epoch);
  });

  const readMessageEvidence = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<MessageEvidenceRow>`
      SELECT author_principal_id AS authorPrincipalId, created_at AS createdAt,
        revision, content, sequence, ordinal
      FROM silan_conversation_messages
      WHERE ${scoped(owner)}
        AND conversation_id = ${conversationId}
        AND message_id = ${messageId}
        AND lifecycle = 'active'
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const readSuppressionPolicy = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
    ruleKey: string,
    globalOnly = false,
  ) {
    const rows = yield* sql<{ readonly mode: string; readonly cutoff: number }>`
      SELECT mode, evidence_cutoff_sequence AS cutoff
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)} AND rule_key = ${ruleKey}
        AND (
          (scope_kind = 'global' AND scope_id = '')
          ${globalOnly ? sql`` : sql`OR (scope_kind = 'conversation' AND scope_id = ${conversationId})`}
        )
    `.pipe(Effect.orDie);
    return {
      blocked: rows.some((row) => row.mode === "block"),
      cutoff: rows.reduce((max, row) => Math.max(max, row.cutoff), 0),
    };
  });

  const readRowMessageEvidence = Effect.fnUntraced(function* (
    owner: SilanOwner,
    row: EntryRow,
  ): Effect.fn.Return<MessageEvidenceRow | undefined> {
    if (row.sourceKind !== "userMessage" || row.sourceId === null || row.sourceRevision === null) {
      return undefined;
    }
    const [exp] = yield* sql<{
      readonly conversationId: SilanConversationId;
      readonly messageId: SilanMessageId;
      readonly messageRevision: number;
    }>`
      SELECT conversation_id AS conversationId, message_id AS messageId, message_revision AS messageRevision
      FROM silan_experiences
      WHERE ${scoped(owner)}
        AND experience_id = ${row.sourceId}
        AND revision = ${row.sourceRevision}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!exp) return undefined;
    const message = yield* readMessageEvidence(owner, exp.conversationId, exp.messageId);
    if (
      !message ||
      message.revision !== exp.messageRevision ||
      message.authorPrincipalId !== owner.principalId
    ) {
      return undefined;
    }
    return message;
  });

  const inferenceEpoch = Effect.fn("SilanMemoryStore.inferenceEpoch")(function* (
    scope: SilanRunScope,
  ) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT coalesce(max(epoch), 0) AS epoch
      FROM silan_inference_context_epochs
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND scope_id IN ('', ${scope.conversationId})
    `.pipe(Effect.orDie);
    return row?.epoch ?? 0;
  });

  const invalidateInference = Effect.fn("SilanMemoryStore.invalidateInference")(function* (
    owner: SilanMemoryOwner,
    scopeId: string,
    epoch: number,
  ) {
    yield* sql`
      INSERT INTO silan_inference_context_epochs (environment_id, owner_scope, scope_id, epoch)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${scopeId}, ${epoch})
      ON CONFLICT DO UPDATE SET epoch = excluded.epoch
    `.pipe(Effect.orDie);
  });

  const policyEvidenceMessages = Effect.fn("SilanMemoryStore.policyEvidenceMessages")(function* (
    scope: SilanRunScope,
    ids: readonly SilanMessageId[],
  ) {
    if (ids.length === 0) return new Set<SilanMessageId>();
    const rows = yield* sql<{ readonly messageId: SilanMessageId }>`
      SELECT DISTINCT exp.message_id AS messageId
      FROM silan_experiences exp
      JOIN silan_memory_entries e
        ON e.environment_id = exp.environment_id
       AND e.owner_scope = exp.owner_scope
       AND e.source_kind = 'userMessage'
       AND e.source_id = exp.experience_id
       AND e.source_revision = exp.revision
      WHERE exp.environment_id = ${scope.environmentId}
        AND exp.owner_scope = ${scope.ownerScope}
        AND exp.conversation_id = ${scope.conversationId}
        AND exp.message_id IN ${sql.in(ids)}
        AND (e.rule_key IS NOT NULL OR e.inference_category IS NOT NULL)
    `.pipe(Effect.orDie);
    return new Set(rows.map(({ messageId }) => messageId));
  });

  const expireRules = Effect.fn("SilanMemoryStore.expireRules")(function* (owner: SilanOwner) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql<{
      readonly position: number;
      readonly conversationId: string | null;
      readonly scopeKind: string;
    }>`
      UPDATE silan_memory_entries
      SET status = 'paused', revision = revision + 1, updated_at = ${now}
      WHERE ${scoped(owner)}
        AND status = 'active'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING position, conversation_id AS conversationId, scope_kind AS scopeKind
    `.pipe(Effect.orDie);
    if (changed.length === 0) return yield* readEpoch(owner);
    const positions = changed.map((row) => row.position);
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid IN ${sql.in(positions)}`.pipe(
      Effect.orDie,
    );
    const epoch = yield* advanceEpoch(owner, now);
    const scopeIds = new Set(
      changed.map((row) =>
        row.scopeKind === "conversation" && row.conversationId !== null ? row.conversationId : "",
      ),
    );
    for (const scopeId of scopeIds) {
      yield* invalidateInference(owner, scopeId, epoch);
    }
    return epoch;
  });

  const latestWorkingRule = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
    ruleKey: SilanWorkingRuleKey,
    scopeKind: "global" | "conversation",
  ) {
    const [row] = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.kind = 'workingRule'
        AND e.rule_key = ${ruleKey}
        AND e.scope_kind = ${scopeKind}
        ${scopeKind === "conversation" ? sql`AND e.conversation_id = ${conversationId}` : sql``}
        AND e.status IN ('active', 'paused')
      ORDER BY e.position DESC
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const proposeWorkingRule = Effect.fn("SilanMemoryStore.proposeWorkingRule")(function* (
    owner: SilanOwner,
    input: SilanProposeWorkingRuleInput,
  ): Effect.fn.Return<SilanProposeWorkingRuleResult, SilanMemoryStoreError> {
    if (!isWorkingRuleValue(input.ruleKey, input.ruleValue)) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const scope: SilanRunScope = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId: input.conversationId,
    };
    const requestedMessage = yield* readMessageEvidence(
      owner,
      input.conversationId,
      input.sourceMessageId,
    );
    const runInput =
      input.sourceMessageId === input.runInputId
        ? requestedMessage
        : yield* readMessageEvidence(owner, input.conversationId, input.runInputId);
    // Models occasionally invent a sourceMessageId UUID while quoting the current turn verbatim;
    // fall back to runInputId only when the supplied id does not exist in this conversation.
    const effectiveSourceMessageId =
      requestedMessage === undefined ? input.runInputId : input.sourceMessageId;
    const message = requestedMessage ?? runInput;
    if (input.origin === "userStated" && effectiveSourceMessageId !== input.runInputId) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    if (
      !message ||
      message.authorPrincipalId !== owner.principalId ||
      !message.content.includes(input.quote)
    ) {
      return yield* new SilanMemoryStoreError({ reason: "notFound" });
    }
    if (oneTimeChoice.test(message.content)) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    if (!runInput || message.ordinal > runInput.ordinal) {
      return yield* new SilanMemoryStoreError({ reason: "notFound" });
    }
    if (yield* checkAutomaticRecording(sql, owner, input.conversationId, message.content)) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    const source = yield* input.captureMessage(scope, effectiveSourceMessageId, now);
    const scopeKind: "global" | "conversation" =
      input.origin === "userStated" ? "global" : "conversation";
    const policy = yield* readSuppressionPolicy(owner, input.conversationId, input.ruleKey);
    if (policy.blocked || message.sequence <= policy.cutoff) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    const previous = yield* latestWorkingRule(
      owner,
      input.conversationId,
      input.ruleKey,
      scopeKind,
    );
    if (previous?.confirmed === 1 && input.origin === "silanInferred") {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }
    if (previous) {
      const priorMessage = yield* readRowMessageEvidence(owner, previous);
      if (priorMessage && priorMessage.sequence > message.sequence) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
    }
    if (previous?.sourceKind === "userMessage" && previous.sourceId === source.experienceId) {
      if (previous.ruleValue !== input.ruleValue || previous.origin !== input.origin) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      return {
        entry: entryFromRow(previous),
        scopeContextEpoch: yield* readEpoch(owner),
        reused: true,
      };
    }

    const id = SilanMemoryId.make(yield* random.uuidV4());
    const lineageId = previous ? SilanMemoryId.make(previous.lineageId) : id;
    const revision = SilanRevision.make((previous?.revision ?? 0) + 1);
    const body = `${input.ruleKey} = ${input.ruleValue}`;
    const entryScope: SilanMemoryScope =
      scopeKind === "global"
        ? { kind: "global" }
        : { kind: "conversation", conversationId: input.conversationId };

    const entry = decodeEntry({
      id,
      lineageId,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      revision,
      scope: entryScope,
      conversationId: input.conversationId,
      kind: "workingRule",
      origin: input.origin,
      author: { kind: "silan" },
      status: "active",
      tier: "inferred",
      sensitivity: deriveSilanMemorySensitivity({ kind: "workingRule", origin: input.origin }),
      confirmed: false,
      pinned: false,
      summary: summarizeSilanMemoryBody(body),
      body,
      ruleKey: input.ruleKey,
      ruleValue: input.ruleValue,
      contextUse: scopeKind === "global" ? "privateDefault" : "onRequest",
      source: {
        kind: "userMessage",
        id: source.experienceId,
        revision: source.experienceRevision,
      },
      evidenceQuote: normalizeEvidenceQuote(input.quote),
      reference: null,
      validFrom: now,
      validUntil: null,
      expiresAt: null,
      supersededBy: null,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    yield* insertEntryRow(entry);
    if (previous) {
      yield* insertEdgeRow(owner, {
        childId: id,
        parentId: SilanMemoryId.make(previous.id),
        relation: "derivedFrom",
        createdAt: now,
      });
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'superseded', superseded_by = ${id}, valid_until = ${now}, updated_at = ${now}, pinned = 0
        WHERE position = ${previous.position}
      `.pipe(Effect.orDie);
    }
    const scopeContextEpoch = yield* advanceEpoch(owner, now);
    if (previous) {
      yield* cascadeInvalidateDownstream(owner, [previous.id], {
        now,
        causeMemoryId: SilanMemoryId.make(previous.id),
        excludeIds: [id],
      });
      yield* invalidateInference(
        owner,
        scopeKind === "global" ? "" : input.conversationId,
        scopeContextEpoch,
      );
    }
    return { entry, scopeContextEpoch, reused: false };
  });

  const mergeWorkingRule = Effect.fn("SilanMemoryStore.mergeWorkingRule")(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    memoryId: string,
  ): Effect.fn.Return<boolean> {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [local] = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.conversation_id = ${scope.conversationId}
        AND e.memory_id = ${memoryId}
        AND e.kind = 'workingRule'
        AND e.scope_kind = 'conversation'
        AND e.status = 'active'
        AND e.origin = 'silanInferred'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (
      !local?.ruleKey ||
      !isWorkingRuleKey(local.ruleKey) ||
      !local.ruleValue ||
      !local.evidenceQuote ||
      local.confirmed === 1 ||
      local.conversationId === null
    ) {
      return false;
    }
    const ruleKey = local.ruleKey;

    const readVerifiedEvidence = Effect.fnUntraced(function* (row: EntryRow) {
      if (!row.evidenceQuote) return undefined;
      const message = yield* readRowMessageEvidence(owner, row);
      if (!message || !message.content.includes(row.evidenceQuote)) return undefined;
      return message;
    });

    const localConversationId = SilanConversationId.make(local.conversationId);
    const evidence = yield* readVerifiedEvidence(local);
    const policy = yield* readSuppressionPolicy(owner, localConversationId, local.ruleKey);
    if (
      !evidence ||
      policy.blocked ||
      evidence.sequence <= policy.cutoff ||
      expiryFrom(evidence.createdAt) <= now
    ) {
      return false;
    }

    const [other] = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      JOIN silan_experiences exp
        ON exp.environment_id = e.environment_id
       AND exp.owner_scope = e.owner_scope
       AND exp.experience_id = e.source_id
       AND exp.revision = e.source_revision
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.kind = 'workingRule'
        AND e.rule_key = ${local.ruleKey}
        AND e.rule_value IS NOT NULL
        AND e.conversation_id <> ${local.conversationId}
        AND e.scope_kind = 'conversation'
        AND e.status = 'active'
        AND e.origin = 'silanInferred'
        AND e.source_kind = 'userMessage'
        AND e.evidence_quote IS NOT NULL
      ORDER BY exp.occurred_at DESC, e.position DESC
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!other || other.ruleValue !== local.ruleValue || other.conversationId === null) {
      return false;
    }

    const supportingEvidence = yield* readVerifiedEvidence(other);
    const supportingPolicy = yield* readSuppressionPolicy(
      owner,
      SilanConversationId.make(other.conversationId),
      local.ruleKey,
    );
    if (
      !supportingEvidence ||
      supportingPolicy.blocked ||
      supportingEvidence.sequence <= supportingPolicy.cutoff ||
      normalizeEvidence(evidence.content) === normalizeEvidence(supportingEvidence.content)
    ) {
      return false;
    }

    const [latest, earlier] =
      evidence.sequence > supportingEvidence.sequence ? [local, other] : [other, local];
    const expiresAt = expiryFrom(
      evidence.sequence > supportingEvidence.sequence
        ? evidence.createdAt
        : supportingEvidence.createdAt,
    );
    const previous = yield* latestWorkingRule(owner, localConversationId, ruleKey, "global");
    if (previous) {
      if (previous.confirmed === 1 || previous.origin === "userStated") return false;
      const priorEvidence = yield* readVerifiedEvidence(previous);
      if (
        priorEvidence &&
        priorEvidence.sequence >= Math.max(evidence.sequence, supportingEvidence.sequence)
      ) {
        return false;
      }
    }

    const latestEntry = entryFromRow(latest);
    const earlierEntry = entryFromRow(earlier);
    const id = SilanMemoryId.make(yield* random.uuidV4());
    const lineageId = previous ? SilanMemoryId.make(previous.lineageId) : id;
    const revision = SilanRevision.make((previous?.revision ?? 0) + 1);

    const merged = decodeEntry({
      ...latestEntry,
      id,
      lineageId,
      revision,
      tier: deriveSilanMemoryTier({
        origin: latestEntry.origin,
        authorKind: latestEntry.author.kind,
        confirmed: latestEntry.confirmed,
      }),
      scope: { kind: "global" },
      contextUse: "privateDefault",
      expiresAt,
      ...(earlierEntry.source ? { supportingSources: [earlierEntry.source] } : {}),
      supersededBy: null,
      validFrom: now,
      validUntil: null,
      createdAt: now,
      updatedAt: now,
    });
    yield* insertEntryRow(merged);
    if (previous) {
      yield* insertEdgeRow(owner, {
        childId: id,
        parentId: SilanMemoryId.make(previous.id),
        relation: "derivedFrom",
        createdAt: now,
      });
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'superseded', superseded_by = ${id}, valid_until = ${now}, updated_at = ${now}, pinned = 0
        WHERE position = ${previous.position}
      `.pipe(Effect.orDie);
    }
    const epoch = yield* advanceEpoch(owner, now);
    if (previous) {
      yield* cascadeInvalidateDownstream(owner, [previous.id], {
        now,
        causeMemoryId: SilanMemoryId.make(previous.id),
        excludeIds: [id],
      });
      yield* invalidateInference(owner, "", epoch);
    }
    return true;
  });

  return {
    inferenceEpoch,
    invalidateInference,
    policyEvidenceMessages,
    expireRules,
    proposeWorkingRule,
    mergeWorkingRule,
  };
}
