import { SilanReasoningEffort } from "@t3tools/contracts/settings";
import { SILAN_WORK_MAX_REPAIR_NOTE_LENGTH } from "@t3tools/contracts/silan/work";

import { idProperty, revisionProperty, type SilanToolInventoryEntry } from "./shared.ts";

const workId = idProperty;
const sha = { type: "string", pattern: "^[a-f0-9]{40}$" };
const profile = { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$" };
const relativePath = { type: "string", minLength: 1, maxLength: 240 };

export const workGitAndValidationToolEntries = [
  {
    name: "readWorkDiff",
    access: "readOnly",
    description:
      "Read the recorded candidate patch with unified diff line ranges and changed files. Continue with nextCursor and the same filters. Pass attempt to pin the read to the current attempt.",
    parameters: {
      type: "object",
      properties: {
        workId,
        attempt: revisionProperty,
        pathPrefix: relativePath,
        cursor: { type: "string", pattern: "^(?:[a-f0-9]{32}:)?[0-9]{1,16}$", maxLength: 49 },
        maxBytes: { type: "integer", minimum: 1, maximum: 32_768 },
      },
      required: ["workId"],
      additionalProperties: false,
    },
  },
  {
    name: "steerWork",
    access: "write",
    description: "Send an immediate correction to the currently running Work attempt.",
    parameters: {
      type: "object",
      properties: { workId, text: { type: "string", minLength: 1, maxLength: 8_000 } },
      required: ["workId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "requestWorkRework",
    access: "write",
    description:
      "Continue a finished Work in its existing branch and, when available, its existing execution thread. Give concrete correction instructions within the approved scope. Use the head SHA you reviewed to guard against changes.",
    parameters: {
      type: "object",
      properties: {
        workId,
        instructions: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_WORK_MAX_REPAIR_NOTE_LENGTH,
        },
        expectedHeadCommit: sha,
      },
      required: ["workId", "instructions"],
      additionalProperties: false,
    },
  },
  {
    name: "runWorkGate",
    access: "write",
    description:
      "Start the configured gate for the current candidate. Omit profileId to use the repository's default profile. Use repository-relative targetPaths and checkWork for the receipt.",
    parameters: {
      type: "object",
      properties: {
        workId,
        profileId: { ...profile, maxLength: 64 },
        targetPaths: { type: "array", items: relativePath, maxItems: 64 },
      },
      required: ["workId"],
      additionalProperties: false,
    },
  },
  {
    name: "runWorkEval",
    access: "write",
    description:
      "Start a configured Eval for the current candidate using permitted case IDs and its authorized credential ID. Read the result with checkWork.",
    parameters: {
      type: "object",
      properties: {
        workId,
        profileId: profile,
        caseIds: { type: "array", items: profile, minItems: 1, maxItems: 100, uniqueItems: true },
        credentialId: idProperty,
      },
      required: ["workId", "profileId", "caseIds", "credentialId"],
      additionalProperties: false,
    },
  },
  {
    name: "startWorkBlindReview",
    access: "write",
    description:
      "Start two rounds of read-only blind review on the current candidate with two to four distinct model selections. Read the verdict and findings with checkWork.",
    parameters: {
      type: "object",
      properties: {
        workId,
        seats: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              seatId: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" },
              instanceId: idProperty,
              model: { type: "string", minLength: 1, maxLength: 256 },
              reasoningEffort: { enum: [...SilanReasoningEffort.literals, null] },
            },
            required: ["seatId", "instanceId", "model"],
            additionalProperties: false,
          },
        },
      },
      required: ["workId", "seats"],
      additionalProperties: false,
    },
  },
  {
    name: "rebaseWork",
    access: "write",
    description:
      "Rebase the managed candidate onto the current target branch. If conflicts occur, the service aborts and reports the files. Re-run validation against the rebased head.",
    parameters: {
      type: "object",
      properties: { workId },
      required: ["workId"],
      additionalProperties: false,
    },
  },
  {
    name: "proposeWorkMerge",
    access: "write",
    description:
      "Prepare a local fast-forward merge for user confirmation. The candidate must be clean, up to date and have a passing gate receipt for expectedHeadCommit. The user confirms in the client.",
    parameters: {
      type: "object",
      properties: {
        workId,
        expectedHeadCommit: sha,
        summary: { type: "string", minLength: 1, maxLength: 1_000 },
      },
      required: ["workId", "expectedHeadCommit"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;
