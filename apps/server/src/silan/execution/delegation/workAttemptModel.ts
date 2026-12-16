import { MessageId, ProviderInstanceId } from "@t3tools/contracts";
import type { SilanWorkId } from "@t3tools/contracts/silan/work";
import { CommandId } from "@t3tools/contracts";
import { type SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  SilanWorkDelegation,
  SilanWorkError,
  type SilanWorkEvent,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type PublishBotEvent } from "../SilanBotService.ts";
import { type SilanOwner } from "../../foundation/SilanStore.ts";

export type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
export type Notify = (work: SilanWork, sequence: number) => Effect.Effect<void>;
export type AttemptRow = {
  readonly json: string;
  readonly claimId: string;
  readonly directory: string;
  readonly providerSequence: number;
  readonly startCommandId: CommandId | null;
  readonly stopCommandId: CommandId | null;
  readonly stopPending: number;
  readonly pendingMerge: number;
  readonly steerMessagesJson: string;
};

const delegationJson = Schema.fromJsonString(SilanWorkDelegation);
export const encode = Schema.encodeSync(delegationJson);
export const decode = Schema.decodeSync(delegationJson);
export const encodeWorkJson = Schema.encodeSync(Schema.fromJsonString(SilanWork));

export const isWorkError = Schema.is(SilanWorkError);
export const fail = (reason: SilanWorkError["reason"], detail?: string) =>
  new SilanWorkError({ reason, ...(detail === undefined ? {} : { detail }) });
export const failed = () => Effect.fail(fail("failed"));
export const active = (status: SilanWorkDelegation["status"]) =>
  status === "starting" || status === "running" || status === "clarification";

export function transition(
  delegation: SilanWorkDelegation,
  event: SilanWorkEvent,
): SilanWorkDelegation {
  const settled = !active(event.type);
  const updated = {
    ...delegation,
    status: event.type,
    ...(event.type === "running" && delegation.startedAt === undefined
      ? { startedAt: event.at }
      : {}),
    ...(settled ? { finishedAt: event.at } : {}),
    events: [...delegation.events.slice(-15), event],
  };
  if (!settled || !updated.progress?.activeActivity) return updated;
  const { activeActivity: _activity, ...progress } = updated.progress;
  return { ...updated, progress };
}

export const noopBotNotify: PublishBotEvent = () => Effect.void;

/**
 * Executor instanceId selecting the in-process Silan model runner
 * (`SilanLightWorkRunner`): Work runs through `SilanModelDriver` with scoped
 * file tools and snapshot-backed writes instead of a coding CLI thread.
 */
export const SILAN_LIGHT_WORK_INSTANCE_ID = ProviderInstanceId.make("silan-model");

export const workAttemptMessageId = (workId: SilanWorkId, attempt: number) =>
  MessageId.make(`silan-work:attempt:${workId}:${attempt}`);

const steerMessages = Schema.fromJsonString(Schema.Array(Schema.String));
export const decodeSteerMessages = Schema.decodeSync(steerMessages);
export const encodeSteerMessages = Schema.encodeSync(steerMessages);
