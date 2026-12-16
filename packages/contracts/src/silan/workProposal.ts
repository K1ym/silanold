import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderOptionSelections } from "../model.ts";
import { SilanCredentialBindings } from "./credentialSchemas.ts";
import { SILAN_WORK_MAX_BUDGET, SILAN_WORK_MAX_MINUTES, SilanWorkActions } from "./delegation.ts";
import {
  SilanBotId,
  SilanConversationTitle,
  SilanMatterId,
  SilanMemoryId,
  SilanPinnedNoteReference,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  isWellFormedUnicode,
} from "./domain.ts";
import { SilanMcpOperation } from "./mcp.ts";
import { SILAN_WORK_MAX_GRANTED_MEMORIES, SilanMemoryGrantReason } from "./memory.ts";

export const SILAN_WORK_MAX_INPUTS = 4;
export const SILAN_WORK_MAX_GOAL_LENGTH = 2_000;
export const SILAN_WORK_MAX_APPROVAL_REASON_LENGTH = 240;

export const SilanWorkCategory = Schema.Literals(["read", "write"]);
export type SilanWorkCategory = typeof SilanWorkCategory.Type;
const categories = Schema.Array(SilanWorkCategory).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SilanWorkCategory.literals.length),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);
const budget = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SILAN_WORK_MAX_BUDGET }));
const goal = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SILAN_WORK_MAX_GOAL_LENGTH),
  Schema.makeFilter(isWellFormedUnicode),
);
const materialId = Schema.NonEmptyString.check(Schema.isMaxLength(128));
export const SILAN_WORK_MAX_CRITERIA = 6;
export const SILAN_WORK_MAX_EVIDENCE_LENGTH = 256;
export const SILAN_WORK_MAX_PATH_LENGTH = 240;
export const SILAN_WORK_MAX_CRITERION_LENGTH = 240;
export const SILAN_WORK_MAX_COLUMNS = 16;
export const SILAN_WORK_MAX_COLUMN_LENGTH = 80;

export const boundedText = (max: number) =>
  Schema.NonEmptyString.check(Schema.isMaxLength(max), Schema.makeFilter(isWellFormedUnicode));
export const SilanWorkRelativePath = boundedText(SILAN_WORK_MAX_PATH_LENGTH);
const correlationId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.makeFilter(isWellFormedUnicode),
);
export const baseRef = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.makeFilter(isWellFormedUnicode),
);
export const rowCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const columns = Schema.Array(boundedText(SILAN_WORK_MAX_COLUMN_LENGTH)).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SILAN_WORK_MAX_COLUMNS),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);
const path = SilanWorkRelativePath;
const machineCheck = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("fileExists"), path }),
  Schema.Struct({ kind: Schema.Literal("csvColumns"), path, columns }),
  Schema.Struct({
    kind: Schema.Literal("csvRowCount"),
    path,
    min: Schema.optionalKey(rowCount),
    max: Schema.optionalKey(rowCount),
  }).check(
    Schema.makeFilter(
      ({ min, max }) =>
        (min !== undefined || max !== undefined) && (max === undefined || (min ?? 0) <= max),
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("textContains"),
    path,
    text: boundedText(SILAN_WORK_MAX_EVIDENCE_LENGTH),
  }),
  Schema.Struct({ kind: Schema.Literal("jsonParses"), path }),
]);
const acceptance = Schema.Array(
  Schema.Struct({
    description: TrimmedNonEmptyString.check(
      Schema.isMaxLength(SILAN_WORK_MAX_CRITERION_LENGTH),
      Schema.makeFilter(isWellFormedUnicode),
    ),
    check: Schema.optionalKey(machineCheck),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(SILAN_WORK_MAX_CRITERIA));
export type SilanWorkAcceptance = typeof acceptance.Type;

const SilanWorkTarget = Schema.Literals(["mountedRepo", "sandbox"]);

const grantedMemoryIds = Schema.Array(SilanMemoryId).check(
  Schema.isMaxLength(SILAN_WORK_MAX_GRANTED_MEMORIES),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length),
);

export const proposalFields = {
  title: SilanConversationTitle,
  goal,
  categories,
  budget,
  correlationId: Schema.optionalKey(correlationId),
  baseRef: Schema.optionalKey(baseRef),
  options: Schema.optionalKey(ProviderOptionSelections),
  botId: Schema.optionalKey(SilanBotId),
  spaceId: Schema.optionalKey(SilanSpaceId),
  mountId: Schema.optionalKey(SilanSpaceMountId),
  projectId: Schema.optionalKey(ProjectId),
  actions: Schema.optionalKey(SilanWorkActions),
  acceptance: Schema.optionalKey(acceptance),
  mcpOperation: Schema.optionalKey(SilanMcpOperation),
  grantedMemoryIds: Schema.optionalKey(grantedMemoryIds),
  memoryGrantReason: Schema.optionalKey(SilanMemoryGrantReason),
  credentialBindings: Schema.optionalKey(SilanCredentialBindings),
};

export const SilanWorkMountSpec = Schema.Struct({
  mountId: SilanSpaceMountId,
  revision: SilanRevision,
  relativePath: SilanWorkRelativePath,
});

export const SilanWorkProposal = Schema.Struct({
  specMaterials: Schema.optionalKey(
    Schema.Array(SilanWorkMountSpec).check(Schema.isMaxLength(SILAN_WORK_MAX_INPUTS)),
  ),
  ...proposalFields,
  target: Schema.optionalKey(SilanWorkTarget),
  /**
   * Silan's verdict on whether the user must approve this Work. `true` keeps the
   * proposal pending for the user; `false` proceeds through the configured
   * delegation scope for self-approval.
   */
  askUser: Schema.Boolean.pipe(
    // Absent asks: the safe default keeps the proposal waiting for the user.
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /** Recorded on the approval record either way: why Silan asked, or why she approved. */
  approvalReason: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(SILAN_WORK_MAX_APPROVAL_REASON_LENGTH),
      Schema.makeFilter(isWellFormedUnicode),
    ),
  ),
  expiresInMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: SILAN_WORK_MAX_MINUTES }),
  ),
  matterId: Schema.optionalKey(SilanMatterId),
  includePinnedNote: Schema.optionalKey(Schema.Boolean),
  materialIds: Schema.optionalKey(
    Schema.Array(materialId).check(
      Schema.isMaxLength(SILAN_WORK_MAX_INPUTS),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
}).check(
  Schema.makeFilter(
    ({ materialIds, includePinnedNote, specMaterials }) =>
      (materialIds?.length ?? 0) + (includePinnedNote ? 1 : 0) + (specMaterials?.length ?? 0) <=
      SILAN_WORK_MAX_INPUTS,
  ),
);
export type SilanWorkProposal = typeof SilanWorkProposal.Type;

const input = Schema.Struct({
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("material"), materialId, revision: SilanRevision }),
    SilanPinnedNoteReference,
  ]),
  name: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
});
export const SilanWorkParameters = Schema.Struct({
  title: SilanConversationTitle,
  goal,
  inputs: Schema.Array(input).check(Schema.isMaxLength(SILAN_WORK_MAX_INPUTS)),
  correlationId: proposalFields.correlationId,
  baseRef: proposalFields.baseRef,
  options: proposalFields.options,
  botId: proposalFields.botId,
  spaceId: proposalFields.spaceId,
  mountId: proposalFields.mountId,
  projectId: proposalFields.projectId,
  acceptance: proposalFields.acceptance,
  mcpOperation: proposalFields.mcpOperation,
  credentialBindings: proposalFields.credentialBindings,
});
export type SilanWorkParameters = typeof SilanWorkParameters.Type;

export const SilanWorkResource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sandboxDirectory"),
    directory: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("projectWorktree"),
    projectId: ProjectId,
    spaceId: Schema.optionalKey(SilanSpaceId),
    mountId: Schema.optionalKey(SilanSpaceMountId),
    directory: Schema.NonEmptyString,
    branch: Schema.NullOr(TrimmedNonEmptyString),
    baseCommit: TrimmedNonEmptyString,
  }),
  // A mounted local folder that is not a Git repository: Work runs in place
  // and reversibility comes from `silan_file_snapshots`, never a worktree.
  Schema.Struct({
    kind: Schema.Literal("mountedFolder"),
    projectId: ProjectId,
    spaceId: Schema.optionalKey(SilanSpaceId),
    mountId: Schema.optionalKey(SilanSpaceMountId),
    directory: Schema.NonEmptyString,
  }),
]);
export type SilanWorkResource = typeof SilanWorkResource.Type;
