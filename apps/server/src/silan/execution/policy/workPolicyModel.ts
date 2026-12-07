import {
  SilanRevision,
  type SilanConversationId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_BYTES,
  type SilanAccessDeniedError,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  SilanWorkError,
  SilanWorkGrant,
  SilanWorkId,
  SilanWorkParameters,
  SilanWorkProposal,
  type SilanWorkApproval,
  type SilanWorkCategory,
} from "@t3tools/contracts/silan/work";
import { type SilanDelegationSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type SilanMaterial } from "../../foundation/SilanRunStore.ts";
import { type SilanOwner } from "../../foundation/SilanStore.ts";

const workJson = Schema.fromJsonString(SilanWork);
export const encodeWork = Schema.encodeSync(workJson);
export const decodeWork = Schema.decodeSync(workJson);
export const decodeProposal = Schema.decodeUnknownEffect(SilanWorkProposal, {
  onExcessProperty: "error",
});
export const decodeGrant = Schema.decodeUnknownEffect(SilanWorkGrant, {
  onExcessProperty: "error",
});
export const encodeParameters = Schema.encodeUnknownEffect(
  Schema.fromJsonString(SilanWorkParameters),
  {
    onExcessProperty: "error",
  },
);
export const encoder = new TextEncoder();
export const listLimit = 32;
export const sandboxLocation = "silan/work";

export type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
export type ConversationWorkScope = { readonly conversationId: SilanConversationId };
export type WorkRow = {
  readonly json: string;
  readonly sourceRunId: SilanRunId;
  readonly approvedHash: string | null;
  readonly sandboxIdentity: string | null;
  readonly budgetUsed: number;
};

export type WorkAction = {
  readonly workId: SilanWorkId;
  readonly category: SilanWorkCategory;
  readonly directory: string;
  readonly parameters: SilanWorkParameters;
  readonly budget: number;
};

export const scopeSnapshot = (settings: SilanDelegationSettings): SilanWorkApproval["scope"] => ({
  approval: settings.approval,
  ...(settings.executors !== undefined && settings.executors.length > 0
    ? { executors: settings.executors }
    : {}),
  askBefore: settings.askBefore,
  maxAttempts: settings.maxAttempts,
  maxMinutes: settings.maxMinutes,
  maxConcurrent: settings.maxConcurrent,
});

export const fail = (reason: SilanWorkError["reason"]) => new SilanWorkError({ reason });
export const sandboxError = () => fail("sandboxUnavailable");
export const scopeError = () => fail("invalidScope");
export const sqlError = () => Effect.fail(fail("failed"));
export const nextRevision = (work: SilanWork) => SilanRevision.make(work.revision + 1);

export function workParameters({
  title,
  goal,
  inputs,
  correlationId,
  baseRef,
  options,
  botId,
  spaceId,
  mountId,
  projectId,
  acceptance,
  mcpOperation,
  credentialBindings,
}: SilanWork): SilanWorkParameters {
  return {
    title,
    goal,
    inputs,
    ...(correlationId === undefined ? {} : { correlationId }),
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(options === undefined || options.length === 0 ? {} : { options }),
    ...(botId === undefined ? {} : { botId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(mountId === undefined ? {} : { mountId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(mcpOperation === undefined ? {} : { mcpOperation }),
    ...(credentialBindings === undefined || credentialBindings.length === 0
      ? {}
      : { credentialBindings }),
  };
}

export function visibleWork(work: SilanWork, now: number): SilanWork {
  return (work.status === "proposed" || work.status === "approved") &&
    Date.parse(work.expiresAt) <= now
    ? { ...work, status: "expired" }
    : work;
}

export function lookupInput(materials: ReadonlyArray<SilanMaterial>, id: string) {
  return materials.find(
    (material) =>
      material.materialId === id &&
      encoder.encode(material.text).length <= SILAN_MATERIAL_MAX_BYTES,
  );
}
