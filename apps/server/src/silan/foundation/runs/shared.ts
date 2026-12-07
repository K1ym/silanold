import {
  type AuthSessionId,
  type ChatAttachment,
  type EnvironmentId,
  SilanReasoningEffort,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialRequestId,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotId,
  SilanConversationId,
  SilanRunId,
  SilanMessageId,
  SilanSpaceId,
  type SilanActorBot,
  type SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanRunMemoryUse } from "@t3tools/contracts/silan/memory";
import {
  SilanRunActivity,
  SilanRunEvent,
  SilanMaterialInput,
  SilanRunProjection,
  SilanRunUsage,
  type SilanModelImage,
  type SilanRunBudget,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const eventJson = Schema.fromJsonString(SilanRunEvent);
export const decodeEvent = Schema.decodeUnknownSync(eventJson);
export const encodeEvent = Schema.encodeSync(eventJson);
const offsetsJson = Schema.fromJsonString(Schema.Array(Schema.Int));
export const encodeOffsets = Schema.encodeSync(offsetsJson);
export const decodeOffsets = Schema.decodeSync(offsetsJson);
const Material = Schema.Struct({
  ...SilanMaterialInput.fields,
  materialId: Schema.String,
  digest: Schema.String,
  revision: Schema.Literal(1),
});
const materialsJson = Schema.fromJsonString(Schema.Array(Material));
export const encodeMaterials = Schema.encodeSync(materialsJson);
export const decodeMaterials = Schema.decodeEffect(materialsJson);
export const decodeMaterialReferences = Schema.decodeOption(
  Schema.fromJsonString(SilanRunProjection.fields.materials.schema),
);
const activityJson = Schema.fromJsonString(SilanRunProjection.fields.activity.schema);
export const encodeActivity = Schema.encodeSync(activityJson);
// Persisted activity_json may carry one internal `usage` entry that never reaches clients:
// it is folded into `SilanRunSummary.usage` when a run is read back.
export const UsageActivity = Schema.Struct({
  kind: Schema.Literal("usage"),
  ...SilanRunUsage.fields,
});
export type UsageActivity = typeof UsageActivity.Type;
// Internal `found` entries record which material ids a run's findConversations call
// returned; like `usage` they never reach clients.
const FoundActivity = Schema.Struct({
  kind: Schema.Literal("found"),
  materialIds: Schema.Array(Schema.String),
});
// Internal `model` entry stores per-turn overrides (persisted while queued and
// across retries) and the resolved model/effort folded onto `SilanRunSummary`.
const ModelActivity = Schema.Struct({
  kind: Schema.Literal("model"),
  requestedModel: Schema.optionalKey(TrimmedNonEmptyString),
  requestedReasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
});
export type ModelActivity = typeof ModelActivity.Type;
// Internal `credentialContinuation` entry carries the typed metadata-only result of
// resolved credential request(s) so a resumed run feeds it back to the model without
// storing any plaintext or fake user messages.
export const SilanCredentialContinuationItem = Schema.Struct({
  requestId: SilanCredentialRequestId,
  label: Schema.String,
  status: Schema.Literals(["answered", "declined", "expired"]),
  credential: Schema.optionalKey(
    Schema.Struct({
      credentialId: SilanCredentialId,
      name: Schema.String,
      slug: SilanCredentialSlug,
      serviceKind: SilanCredentialServiceKind,
      envVarName: Schema.NullOr(SilanCredentialEnvVarName),
      scope: SilanCredentialRequestScope,
      spaceId: Schema.NullOr(SilanSpaceId),
      previewHint: Schema.String,
      saveMode: SilanCredentialRequestSaveMode,
    }),
  ),
});
export type SilanCredentialContinuationItem = typeof SilanCredentialContinuationItem.Type;
const CredentialContinuationActivity = Schema.Struct({
  kind: Schema.Literal("credentialContinuation"),
  items: Schema.Array(SilanCredentialContinuationItem),
});
type CredentialContinuationActivity = typeof CredentialContinuationActivity.Type;
export const storedActivityJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      ...SilanRunActivity.members,
      UsageActivity,
      FoundActivity,
      ModelActivity,
      CredentialContinuationActivity,
    ]),
  ),
);
export const decodeStoredActivity = Schema.decodeSync(storedActivityJson);
export const encodeStoredActivity = Schema.encodeSync(storedActivityJson);
export const isInternalStoredActivity = (
  entry: (typeof storedActivityJson.Type)[number],
): entry is
  | UsageActivity
  | typeof FoundActivity.Type
  | ModelActivity
  | CredentialContinuationActivity =>
  entry.kind === "usage" ||
  entry.kind === "found" ||
  entry.kind === "model" ||
  entry.kind === "credentialContinuation";
export const usageFromEntry = ({ kind: _kind, ...usage }: UsageActivity): SilanRunUsage => usage;
const namesJson = Schema.fromJsonString(Schema.Array(Schema.String));
export const encodeNames = Schema.encodeSync(namesJson);
const decodeNames = Schema.decodeSync(namesJson);
const Anchor = Schema.Struct({
  kind: Schema.Literals(["decision", "correction", "openQuestion"]),
  text: Schema.String,
  sources: Schema.Array(Schema.Struct({ messageId: SilanMessageId, revision: Schema.Number })),
});

const anchorsJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(2),
    anchors: Schema.Array(Anchor),
  }),
);
export const encodeAnchors = Schema.encodeSync(anchorsJson);
export const decodeAnchors = Schema.decodeEffect(anchorsJson);

export interface SilanRunScope {
  readonly environmentId: EnvironmentId;
  readonly ownerScope: SilanScopeId;
  readonly conversationId: SilanConversationId;
}

export type SilanMaterial = typeof Material.Type;
export type SilanAnchor = typeof Anchor.Type;

export interface SilanRunOutcome {
  readonly truncated?: boolean;
  readonly budgetLimit?: SilanRunBudget;
  readonly memoryUses?: ReadonlyArray<SilanRunMemoryUse>;
}

export interface RunRow
  extends
    SilanRunScope,
    Omit<SilanRunProjection, "materialNames" | "truncated" | "budgetLimited" | "actorBot"> {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
  readonly materialNamesJson: string;
  readonly activityJson: string;
  readonly lease: string | null;
  readonly truncated: number;
  readonly budgetLimited: number;
  readonly steeringRunId: SilanRunId | null;
  readonly actorBotId?: string | null;
  readonly actorBotName?: string | null;
}

export interface SilanContextTurn {
  readonly messageId: SilanMessageId;
  readonly revision: number;
  readonly ordinal: number;
  readonly input: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly images?: ReadonlyArray<SilanModelImage>;
  readonly text: string | null;
  readonly interrupted?: boolean;
  readonly truncated?: boolean;
  readonly actionSummary?: string;
}

export interface SilanCheckpoint {
  readonly through: number;
  readonly anchors: ReadonlyArray<SilanAnchor>;
}

export const actorBotFromRow = (
  row: Pick<RunRow, "actorBotId" | "actorBotName">,
): SilanActorBot | undefined =>
  row.actorBotId && row.actorBotName
    ? { botId: SilanBotId.make(row.actorBotId), name: row.actorBotName }
    : undefined;

export const summaryFromRow = (row: RunRow): SilanRunSummary => {
  const entries = decodeStoredActivity(row.activityJson);
  const usage = entries.find((entry) => entry.kind === "usage");
  const modelEntry = entries.find((entry) => entry.kind === "model");
  const activity = entries.flatMap((entry) => (isInternalStoredActivity(entry) ? [] : [entry]));
  const recovery = activity.find((entry) => entry.kind === "recovery");
  const effectiveModel = modelEntry?.model ?? modelEntry?.requestedModel;
  const effectiveReasoningEffort =
    modelEntry?.reasoningEffort !== undefined
      ? modelEntry.reasoningEffort
      : modelEntry?.requestedReasoningEffort;
  const actorBot = actorBotFromRow(row);
  return {
    id: row.id,
    inputMessageId: row.inputMessageId,
    ...(row.origin === "coordinator_continuation" ? { origin: row.origin } : {}),
    status: row.status,
    failure: row.failure,
    materialNames: decodeNames(row.materialNamesJson),
    ...(row.truncated === 1 ? { truncated: true } : {}),
    ...(row.budgetLimited === 1 ? { budgetLimited: true } : {}),
    ...(row.steeringRunId && row.status === "queued" ? { steering: "pending" } : {}),
    ...(row.steeringRunId && row.status === "completed" ? { steering: "consumed" } : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(usage === undefined ? {} : { usage: usageFromEntry(usage) }),
    ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
    ...(effectiveReasoningEffort === undefined
      ? {}
      : { reasoningEffort: effectiveReasoningEffort }),
    ...(actorBot === undefined ? {} : { actorBot }),
    ...(recovery ? { recovered: recovery.recovered } : {}),
  };
};

export function runQueries(sql: SqlClient.SqlClient) {
  const columns = sql`
    r.run_id AS id, r.environment_id AS environmentId, r.owner_scope AS ownerScope,
    r.conversation_id AS conversationId, r.input_message_id AS inputMessageId,
    r.session_id AS sessionId, r.scope_context_epoch AS epoch,
    r.material_names_json AS materialNamesJson, r.activity_json AS activityJson, r.origin,
    r.status, r.text, r.failure, r.sequence, r.lease, r.truncated, r.budget_limited AS budgetLimited,
    r.steering_run_id AS steeringRunId,
    r.actor_bot_id AS actorBotId, r.actor_bot_name AS actorBotName
  `;
  const scoped = (scope: SilanRunScope) => sql`
    environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
    AND conversation_id = ${scope.conversationId}
  `;

  return { columns, scoped };
}
