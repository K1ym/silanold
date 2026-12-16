import type {
  SilanModelToolCall,
  SilanModelToolDefinition,
  SilanRunActivity,
} from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Schema from "effect/Schema";

import { bytes, estimateSilanToolResult } from "../../context/SilanContext.ts";
import type { SilanMaterial } from "../../foundation/SilanRunStore.ts";

export type SilanToolAccess = "readOnly" | "write" | "serial";
export type SilanToolInventoryEntry = SilanModelToolDefinition & {
  readonly access: SilanToolAccess;
};

export const MAX_PAGE_BYTES = 4_096;
export const RECALL_PAGE_BYTES = 512;
const MAX_RESULT_TOKENS = 24_576;
export const noteArgs = { onExcessProperty: "error" } as const;

export const idProperty = { type: "string" };
export const revisionProperty = { type: "integer", minimum: 1 };
export const blockIdsProperty = {
  type: "array",
  items: idProperty,
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
};
export const cursorProperties = {
  objectId: idProperty,
  blockIds: blockIdsProperty,
  revision: revisionProperty,
  offset: { type: "integer", minimum: 0 },
  lossOffset: { type: "integer", minimum: 0 },
  blockOffset: { type: "integer", minimum: 0 },
};

const encodeToolResult = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function materialMetadata({ materialId, name, revision, digest, text }: SilanMaterial) {
  return { materialId, name, revision, digest, sizeBytes: bytes(text) };
}

export function writeCallTarget(call: SilanModelToolCall) {
  const { toolName, arguments: args } = call;
  switch (toolName) {
    case "saveMemory":
      if (args.action === "record") {
        if (args.origin === "silanInferred" || args.origin === "thirdPartyClaim") {
          const category =
            args.origin === "thirdPartyClaim"
              ? "thirdParty"
              : (args.inferenceCategory ?? "personal");
          return [args.action, category, args.kind ?? "fact"];
        }
        return [args.action, args.kind, args.scope, args.spaceId, args.text];
      }
      return [args.action, args.memoryId ?? args.inferenceCategory];
    case "setConversationTitle":
      return [];
    case "proposeWorkingRule":
      return [args.ruleKey];
    case "space.updateProgress":
      return [];
    case "space.create":
    case "createNote":
      return [args.title];
    case "createNoteDatabase":
      return [args.title, args.inlineInObjectId];
    case "insertNoteMedia":
      return [args.objectId, args.placement];
    case "upsertNoteDatabaseRows":
      return [args.databaseObjectId];
    case "appendToNote":
    case "replaceNoteMarkdown":
    case "updateNote":
    case "moveNote":
    case "setNoteLifecycle":
    case "updateNoteBlocks":
    case "deleteNoteBlocks":
    case "moveNoteBlocks":
      return [args.objectId];
    case "proposeWork":
      return [args.matterId, args.title];
    case "proposeBot":
      return [args.name];
    case "createBotFromTemplate":
      return [args.templateId, args.name];
    case "appendBotSkillNote":
      return [args.botId, args.lesson];
    case "startWork":
      return [args.workId];
    case "cancelWork":
    case "verifyWork":
      return [args.workId, args.attempt];
    case "recordJudgement":
      return [args.workId, args.attempt, args.criterion];
    case "requestCredential":
      return [args.label, args.serviceKind];
  }
}

export function writeCallFingerprint(
  call: SilanModelToolCall,
  target: ReturnType<typeof writeCallTarget>,
) {
  if (target === undefined) return undefined;
  return stableStringify([call.toolName, call.arguments]);
}

function privateSaveMemoryCall(call: SilanModelToolCall) {
  return (
    call.toolName === "saveMemory" &&
    (call.arguments.origin === "silanInferred" ||
      call.arguments.origin === "thirdPartyClaim" ||
      call.arguments.inferenceCategory !== undefined)
  );
}

const MAX_SCHEMA_ERROR_CHARS = 512;

export function formatToolSchemaError(error: Schema.SchemaError): string {
  const normalized = error.message
    .replace(/\r?\n\s+at /gu, " at ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return "Invalid tool arguments.";
  if (normalized.length <= MAX_SCHEMA_ERROR_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SCHEMA_ERROR_CHARS - 1).trimEnd()}…`;
}

export function summarizeSilanToolTarget(value: unknown, maxChars = 120): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

export function toolResult(
  call: SilanModelToolCall,
  body: Record<string, unknown>,
  activity?: SilanRunActivity,
  redactCall = false,
  target?: string,
) {
  let error = typeof body.error === "string" ? body.error : undefined;
  let content = encodeToolResult(body);
  let resultTokens = estimateSilanToolResult(content);
  if (resultTokens > MAX_RESULT_TOKENS) {
    error = "resultTooLarge";
    content = encodeToolResult({
      error,
      message: "This tool result exceeded the size limit. Request a smaller page if available.",
    });
    resultTokens = estimateSilanToolResult(content);
  }
  return {
    redactCall,
    resultTokens,
    response: { role: "tool" as const, toolCallId: call.toolCallId, content },
    activity: error
      ? {
          kind: "tool" as const,
          tool: call.toolName,
          ...(target === undefined ? {} : { target }),
          error,
        }
      : activity,
  };
}

export function silanToolTimeout(call: SilanModelToolCall) {
  return toolResult(
    call,
    { error: "toolTimeout", message: "This tool did not finish within its time limit." },
    undefined,
    privateSaveMemoryCall(call) || call.toolName === "saveMemory",
  );
}

export function silanRecoveredTool(call: SilanModelToolCall, recovery: "committed" | "unknown") {
  return toolResult(
    call,
    {
      recovery,
      message:
        recovery === "committed"
          ? "This action committed before the interruption and was not repeated. Read the current state if you need details."
          : "This external action may have taken effect. It was not repeated. Check Work and tell the user what still needs verification.",
    },
    undefined,
    privateSaveMemoryCall(call) || call.toolName === "saveMemory",
  );
}

function resultPage(value: string, offset: number, limit: number) {
  const data = new TextEncoder().encode(value);
  if (offset > data.length || ((data[offset] ?? 0) & 0xc0) === 0x80) return undefined;
  let end = Math.min(offset + limit, data.length);
  while (((data[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data.subarray(offset, end));
  return { offset, text, nextOffset: end < data.length ? end : null, end };
}

export type SilanToolResult = ReturnType<typeof toolResult>;
export type SilanToolRespond = (
  body: Record<string, unknown>,
  activity?: SilanRunActivity,
  redactCall?: boolean,
  target?: string,
) => SilanToolResult;

export { privateSaveMemoryCall, resultPage };
