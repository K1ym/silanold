import { SilanConversationTitle } from "@t3tools/contracts/silan/domain";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import {
  SilanSpaceGoal,
  SilanSpaceProgressText,
  SilanSpaceDetailText,
  type SilanSpaceChange,
  type SilanSpaceMutationError,
  type SilanMutateSpaceResult,
} from "@t3tools/contracts/silan/spaces";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { WorkAndBotToolActions } from "./workAndBotTools.ts";
import { noteArgs, toolResult, type SilanToolInventoryEntry } from "./shared.ts";

const create = Schema.decodeUnknownOption(
  Schema.Struct({ title: SilanConversationTitle, goal: SilanSpaceGoal }),
  noteArgs,
);
const progress = Schema.decodeUnknownOption(
  Schema.Struct({
    progressSummary: SilanSpaceProgressText,
    blocker: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
    nextStep: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
  }),
  noteArgs,
);

export const spaceToolEntries = [
  {
    name: "space.create",
    access: "write",
    description:
      "Propose a new space when requested. The user must confirm it before activation. No folders are mounted.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 256 },
        goal: { type: "string", maxLength: 400 },
      },
      required: ["title", "goal"],
      additionalProperties: false,
    },
  },
  {
    name: "space.updateProgress",
    access: "write",
    description:
      "Update progress in the current adopted space only. Use explicit user updates or verified outcomes. Omit unchanged fields and use null to clear a blocker or next step.",
    parameters: {
      type: "object",
      properties: {
        progressSummary: { type: "string", maxLength: 1000 },
        blocker: { type: ["string", "null"], maxLength: 400 },
        nextStep: { type: ["string", "null"], maxLength: 400 },
      },
      required: ["progressSummary"],
      additionalProperties: false,
    },
  },
] satisfies ReadonlyArray<SilanToolInventoryEntry>;

export interface SpaceToolActions {
  readonly currentSpace?: WorkAndBotToolActions["currentSpace"];
  readonly mutateRunSpace?: (
    change: SilanSpaceChange,
  ) => Effect.Effect<SilanMutateSpaceResult, SilanSpaceMutationError>;
}

export const executeSpaceTool = Effect.fn("SilanTools.executeSpace")(function* (
  call: SilanModelToolCall,
  actions: SpaceToolActions,
) {
  const current = actions.currentSpace;
  if (!actions.mutateRunSpace) return toolResult(call, { error: "toolUnavailable" });
  let change: SilanSpaceChange;
  if (call.toolName === "space.create") {
    const args = create(call.arguments);
    if (args._tag === "None") return toolResult(call, { error: "invalidArguments" });
    change = {
      action: "create",
      ...args.value,
      origin: "silanInferred",
      bindOriginConversation: false,
    };
  } else {
    if (!current) return toolResult(call, { error: "currentSpaceRequired" });
    const args = progress(call.arguments);
    if (args._tag === "None") return toolResult(call, { error: "invalidArguments" });
    change = {
      action: "revise",
      spaceId: current.spaceId,
      expectedRevision: current.revision,
      ...args.value,
    };
  }
  const outcome = yield* Effect.result(actions.mutateRunSpace(change));
  if (outcome._tag === "Failure")
    return toolResult(call, {
      error: outcome.failure._tag === "SilanSpaceError" ? outcome.failure.reason : "accessChanged",
    });
  const { space } = outcome.success;
  return toolResult(
    call,
    {
      title: space.title,
      status: space.status,
      revision: space.revision,
      progressSummary: space.progressSummary,
    },
    {
      kind: "tool",
      tool: call.toolName,
      target: space.title,
      mutating: true,
    },
  );
});
