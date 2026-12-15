import { SILAN_MAX_CREDENTIAL_BINDINGS } from "@t3tools/contracts/silan/credentials";
import { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import {
  SILAN_MEMORY_GRANT_REASON_MAX_LENGTH,
  SILAN_WORK_MAX_GRANTED_MEMORIES,
} from "@t3tools/contracts/silan/memory";
import type { SilanModelToolDefinition } from "@t3tools/contracts/silan/protocol";
import {
  SILAN_WORK_FILE_PREVIEW_BYTES,
  SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
  SILAN_WORK_MAX_BUDGET,
  SILAN_WORK_MAX_CRITERIA,
  SILAN_WORK_MAX_CRITERION_LENGTH,
  SILAN_WORK_MAX_EVIDENCE_LENGTH,
  SILAN_WORK_MAX_GOAL_LENGTH,
  SILAN_WORK_MAX_INPUTS,
  SILAN_WORK_MAX_MINUTES,
  SilanWorkCategory,
} from "@t3tools/contracts/silan/work";

import { idProperty, revisionProperty, type SilanToolInventoryEntry } from "./shared.ts";

import { workGitAndValidationToolEntries } from "./workGitAndValidationToolDefs.ts";

const workOptionsProperty = {
  type: "object",
  additionalProperties: { type: ["string", "boolean"] },
  description: "Options keyed by ID from the selected executor model's optionDescriptors.",
};
const workPathProperty = { type: "string" };
const workResultProperties = {
  workId: idProperty,
  expectedRevision: revisionProperty,
  attempt: revisionProperty,
};
const workResultRequired = ["workId", "expectedRevision", "attempt"];
const workEvidenceProperty = { type: "string", maxLength: SILAN_WORK_MAX_EVIDENCE_LENGTH };

export const proposeMcpWriteTool = {
  name: "proposeMcpWrite",
  description:
    "Propose one enabled external MCP write listed under externalMcp.proposableWrites. Pass its server and tool names with exact arguments, and explain the intended effect in the goal. Pending writes surface in chat and Now (此刻). askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (an explicit current request naming the exact target/recipient and message already authorizes askUser false). Always give a one-line approvalReason and declare every matching actions label.",
  parameters: {
    type: "object",
    properties: {
      server: { type: "string" },
      tool: { type: "string" },
      arguments: { type: "object" },
      goal: { type: "string" },
      askUser: {
        type: "boolean",
        description:
          "true keeps it pending for the user; false self-approves within the configured scope.",
      },
      approvalReason: {
        type: "string",
        minLength: 1,
        maxLength: SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
        description: "One line: why you asked, or why you self-approved.",
      },
      actions: {
        type: "array",
        items: { enum: SilanWorkAction.literals },
        maxItems: SilanWorkAction.literals.length,
        uniqueItems: true,
        description: "Action labels the write performs; send or pay match user askBefore rules.",
      },
    },
    required: ["server", "tool", "arguments", "goal", "askUser", "approvalReason"],
    additionalProperties: false,
  },
} satisfies SilanModelToolDefinition;

export const workAndBotToolEntries = [
  {
    name: "proposeWork",
    access: "write",
    description:
      "Propose delegated Work. Pending Work surfaces in chat and Now (此刻); self-approved shows as Decided for you (代为决定). askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (see the Work guidance). Always give a one-line approvalReason and declare every matching actions label. Include acceptance criteria and read/write scope for file results. Use only material IDs the user attached or referenced this turn. Set includePinnedNote for their attached Notes selection.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 256 },
        goal: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_WORK_MAX_GOAL_LENGTH,
          description:
            "The executor sees only this; quote the user's exact specifications verbatim.",
        },
        askUser: {
          type: "boolean",
          description:
            "true keeps it pending for the user; false self-approves within the configured scope.",
        },
        approvalReason: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
          description: "One line: why you asked, or why you self-approved.",
        },
        actions: {
          type: "array",
          items: { enum: SilanWorkAction.literals },
          maxItems: SilanWorkAction.literals.length,
          uniqueItems: true,
          description:
            "Action labels the Work performs; send, pay or deleteOutsideWorkdir match user askBefore rules.",
        },
        categories: {
          type: "array",
          items: { enum: SilanWorkCategory.literals },
          minItems: 1,
          maxItems: SilanWorkCategory.literals.length,
          uniqueItems: true,
        },
        budget: {
          type: "integer",
          minimum: 1,
          maximum: SILAN_WORK_MAX_BUDGET,
          description: "Attempts; a self-approval narrows it to the configured cap.",
        },
        expiresInMinutes: {
          type: "integer",
          minimum: 1,
          maximum: SILAN_WORK_MAX_MINUTES,
          description: "Work lifetime; a self-approval narrows it to the configured cap.",
        },
        acceptance: {
          type: "array",
          minItems: 1,
          maxItems: SILAN_WORK_MAX_CRITERIA,
          items: {
            type: "object",
            properties: {
              description: {
                type: "string",
                minLength: 1,
                maxLength: SILAN_WORK_MAX_CRITERION_LENGTH,
              },
              check: {
                type: "object",
                properties: {
                  kind: {
                    enum: ["fileExists", "csvColumns", "csvRowCount", "textContains", "jsonParses"],
                  },
                  path: workPathProperty,
                  columns: { type: "array", items: { type: "string" } },
                  min: { type: "integer", minimum: 0 },
                  max: { type: "integer", minimum: 0 },
                  text: workEvidenceProperty,
                },
                required: ["kind", "path"],
                additionalProperties: false,
                description:
                  "Relative to the attempt workspace. Use columns, min or max, or text for the corresponding check.",
              },
            },
            required: ["description"],
            additionalProperties: false,
          },
        },
        includePinnedNote: { type: "boolean" },
        target: {
          enum: ["mountedRepo", "sandbox"],
          description:
            "mountedRepo runs in a Space mount (挂载); sandbox runs in an isolated scratch workspace.",
        },
        spaceId: { ...idProperty, description: "Target Space ID (空间)." },
        mountId: { ...idProperty, description: "Target mount ID (挂载) from currentSpace.mounts." },
        botId: {
          type: "string",
          description: "Active Bot ID from availableBots when delegating to a specific Bot.",
        },
        baseRef: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Git ref or commit to start from in the mounted repository.",
        },
        options: workOptionsProperty,
        specMaterials: {
          type: "array",
          maxItems: SILAN_WORK_MAX_INPUTS,
          description: "Read-only specification snapshots from mounts in the same Space.",
          items: {
            type: "object",
            properties: {
              mountId: idProperty,
              revision: revisionProperty,
              relativePath: { type: "string", minLength: 1, maxLength: 240 },
            },
            required: ["mountId", "revision", "relativePath"],
            additionalProperties: false,
          },
        },
        materialIds: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          maxItems: SILAN_WORK_MAX_INPUTS,
          uniqueItems: true,
        },
        grantedMemoryIds: {
          type: "array",
          items: idProperty,
          maxItems: SILAN_WORK_MAX_GRANTED_MEMORIES,
          uniqueItems: true,
          description:
            "Optional global/specific memory IDs (up to 8) to grant this Bot for this task. Space memories are already readable by Space-member Bots; sensitive and commemorative memories are blocked.",
        },
        memoryGrantReason: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_MEMORY_GRANT_REASON_MAX_LENGTH,
          description: "One-line audit reason when granting memories via grantedMemoryIds.",
        },
        credentialBindings: {
          type: "array",
          maxItems: SILAN_MAX_CREDENTIAL_BINDINGS,
          items: {
            type: "object",
            properties: {
              credentialId: idProperty,
              envVar: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" },
            },
            required: ["credentialId", "envVar"],
            additionalProperties: false,
          },
          description:
            "Saved credential references (credentialId -> envVar) to inject at launch. Always requires user approval.",
        },
      },
      required: [
        "title",
        "goal",
        "askUser",
        "approvalReason",
        "categories",
        "budget",
        "expiresInMinutes",
        "acceptance",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "listBotTemplates",
    access: "readOnly",
    description:
      "List the built-in Bot templates (id, localized name/summary, avatar preset, default role/access, category) before recruiting or creating a Bot from a template.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "createBotFromTemplate",
    access: "write",
    description:
      "Create and immediately enable a Bot from one of the built-in templates when the user explicitly asks to create a Bot from a template. If no coding provider is ready yet, returns a structured setup card instead of creating the Bot.",
    parameters: {
      type: "object",
      properties: {
        templateId: { type: "string", minLength: 1, maxLength: 64 },
        locale: { enum: ["en", "zh"] },
        name: { type: "string", minLength: 1, maxLength: 80 },
        avatarPresetId: { type: "string", minLength: 1, maxLength: 64 },
        summary: { type: "string", minLength: 1, maxLength: 240 },
        instructions: { type: "string", maxLength: 4_000 },
        tenancy: {
          enum: ["permanent", "temporary"],
          description: "permanent = 常驻 Bot; temporary = 临时协作者.",
        },
        suggestedSpaces: {
          type: "array",
          maxItems: 8,
          description: "Spaces (空间) and roles to join immediately.",
          items: {
            type: "object",
            properties: {
              spaceId: { type: "string" },
              role: {
                enum: ["lead", "member", "reviewer"],
                description: "lead = 主责; member = 成员; reviewer = 审查.",
              },
            },
            required: ["spaceId", "role"],
            additionalProperties: false,
          },
        },
      },
      required: ["templateId"],
      additionalProperties: false,
    },
  },
  {
    name: "proposeBot",
    access: "write",
    description:
      "Propose recruiting a new Bot collaborator; renders an inline editable draft card in chat and in Now (此刻) waiting for the user to adjust and enable it. If no coding provider is ready, returns a setup card instead. Never claim the Bot is active until enabled.",
    parameters: {
      type: "object",
      properties: {
        templateId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description: "Optional built-in template id from listBotTemplates.",
        },
        avatarPresetId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description:
            "Optional avatar preset id (for example eng, qa, des, res, doc, tr, sec, ops).",
        },
        name: { type: "string", minLength: 1, maxLength: 80 },
        summary: { type: "string", minLength: 1, maxLength: 240 },
        instructions: { type: "string", maxLength: 4_000 },
        rationale: { type: "string", minLength: 1, maxLength: 400 },
        tenancy: {
          enum: ["permanent", "temporary"],
          description: "permanent = 常驻 Bot; temporary = 临时协作者.",
        },
        suggestedSpaces: {
          type: "array",
          maxItems: 8,
          description: "Suggested Spaces (空间) and roles.",
          items: {
            type: "object",
            properties: {
              spaceId: { type: "string" },
              role: {
                enum: ["lead", "member", "reviewer"],
                description: "lead = 主责; member = 成员; reviewer = 审查.",
              },
            },
            required: ["spaceId", "role"],
            additionalProperties: false,
          },
        },
      },
      required: ["name", "summary", "rationale", "tenancy"],
      additionalProperties: false,
    },
  },
  {
    name: "startWork",
    access: "write",
    description:
      "Start approved Work with the selected provider instance and model; prefer Codex when enabled. Uses the approved base ref and specification snapshots. Repair verificationFailed or boundaryViolation results within the remaining budget; you may add a short repairNote saying what the next attempt must fix. A repairNote cannot change the directory, executor, budget or approved scope. Correcting how the goal restated the user's words is a repair; when what the user wants changes, propose new Work.",
    parameters: {
      type: "object",
      properties: {
        workId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        instanceId: { type: "string" },
        model: { type: "string", minLength: 1, maxLength: 256 },
        options: workOptionsProperty,
        repairNote: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description:
            "Repair only: a short clarification appended to the original goal for this attempt. Name the part of the goal it corrects, and quote the user's exact words for any specification.",
        },
      },
      required: ["workId", "expectedRevision", "instanceId", "model"],
      additionalProperties: false,
    },
  },
  {
    name: "checkWork",
    access: "readOnly",
    description:
      "Read recent Work, or pass workId for a detailed status including active activity, Git handoff, target drift and the latest validation and merge receipts.",
    parameters: {
      type: "object",
      properties: { workId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "cancelWork",
    access: "write",
    description: "Cancel an active attempt when the user asks.",
    parameters: {
      type: "object",
      properties: {
        workId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        attempt: { type: "integer", minimum: 1 },
      },
      required: ["workId", "expectedRevision", "attempt"],
      additionalProperties: false,
    },
  },
  {
    name: "verifyWork",
    access: "write",
    description:
      "Run approved machine checks on the executed attempt. Results surface in chat and Now (此刻) for user acceptance. Report failed checks with evidence.",
    parameters: {
      type: "object",
      properties: workResultProperties,
      required: workResultRequired,
      additionalProperties: false,
    },
  },
  {
    name: "readWorkFile",
    access: "readOnly",
    description: `Read up to ${SILAN_WORK_FILE_PREVIEW_BYTES} UTF-8 bytes from a recorded result file.`,
    parameters: {
      type: "object",
      properties: { ...workResultProperties, path: workPathProperty },
      required: [...workResultRequired, "path"],
      additionalProperties: false,
    },
  },
  {
    name: "recordJudgement",
    access: "write",
    description:
      "Judge a needsJudgement criterion by zero-based index using an exact quote, path and hash from readWorkFile.",
    parameters: {
      type: "object",
      properties: {
        ...workResultProperties,
        path: workPathProperty,
        criterion: { type: "integer", minimum: 0, maximum: SILAN_WORK_MAX_CRITERIA - 1 },
        outcome: { enum: ["pass", "fail"] },
        sha256: idProperty,
        quote: workEvidenceProperty,
      },
      required: [...workResultRequired, "path", "criterion", "outcome", "sha256", "quote"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

export const appendBotSkillNoteToolEntry = {
  name: "appendBotSkillNote",
  access: "write",
  description:
    "Append one concise, durable lesson or working preference (single line, up to 200 chars) to a Bot's specialty skill note (专长与笔记) when the user explicitly teaches, corrects, or asks a Bot to remember a working habit. Automatically deduplicates repeated lessons and stamps Bot attribution. Omit botId when replying directly as the active partner; pass botId from availableBots when coordinating as Silan.",
  parameters: {
    type: "object",
    properties: {
      botId: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description:
          "Target Bot ID from availableBots. Omit when replying directly as the active partner.",
      },
      lesson: {
        type: "string",
        minLength: 1,
        maxLength: 400,
        description: "Concise single-line lesson or rule to remember in the Bot's skill note.",
      },
    },
    required: ["lesson"],
    additionalProperties: false,
  },
} as const satisfies SilanToolInventoryEntry;

export const appendBotSkillNoteTool: SilanModelToolDefinition = {
  name: appendBotSkillNoteToolEntry.name,
  description: appendBotSkillNoteToolEntry.description,
  parameters: appendBotSkillNoteToolEntry.parameters,
};

export const workFollowUpTools = new Set<string>([
  ...workGitAndValidationToolEntries.map(({ name }) => name),
  "startWork",
  "checkWork",
  "cancelWork",
  "verifyWork",
  "readWorkFile",
  "recordJudgement",
]);
