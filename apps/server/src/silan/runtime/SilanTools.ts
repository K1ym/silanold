import type {
  SilanModelToolCall,
  SilanModelToolDefinition,
  SilanRunActivity,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";

import {
  executeMaterialAndCredentialTool,
  findConversationsToolEntry,
  leadingMaterialToolEntries,
  snapshotWorkspaceFile,
  trailingMaterialAndCredentialToolEntries,
  type MaterialAndCredentialToolActions,
} from "./tools/materialAndCredentialTools.ts";
import {
  coreMemoryToolEntries,
  executeMemoryTool,
  proposeWorkingRuleToolEntry,
  type MemoryToolActions,
  type SilanSaveMemoryActionInput,
  type SilanSaveMemoryActionResult,
} from "./tools/memoryTools.ts";
import {
  executeNoteTool,
  noteToolEntries,
  noteWriteTools,
  type NoteActions,
} from "./tools/noteTools.ts";
import {
  materialMetadata,
  privateSaveMemoryCall,
  silanRecoveredTool,
  silanToolTimeout,
  summarizeSilanToolTarget,
  toolResult,
  writeCallFingerprint,
  writeCallTarget,
  type SilanToolAccess,
  type SilanToolInventoryEntry,
} from "./tools/shared.ts";
import {
  appendBotSkillNoteTool,
  appendBotSkillNoteToolEntry,
  proposeMcpWriteTool,
  workAndBotToolEntries,
  workFollowUpTools,
} from "./tools/workAndBotToolDefs.ts";
import { executeWorkAndBotTool, type WorkAndBotToolActions } from "./tools/workAndBotTools.ts";
import { workGitAndValidationToolEntries } from "./tools/workGitAndValidationToolDefs.ts";
import {
  executeWorkGitAndValidationTool,
  type WorkGitAndValidationToolActions,
} from "./tools/workGitAndValidationTools.ts";
import {
  executeWebSearchTool,
  webSearchTool,
  webSearchToolEntry,
  type WebSearchToolActions,
} from "./tools/webSearchTool.ts";

export {
  materialMetadata,
  proposeMcpWriteTool,
  silanRecoveredTool,
  silanToolTimeout,
  snapshotWorkspaceFile,
  summarizeSilanToolTarget,
  toolResult,
  writeCallFingerprint,
  writeCallTarget,
  type SilanSaveMemoryActionInput,
  type SilanSaveMemoryActionResult,
};

const toolInventory: ReadonlyArray<SilanToolInventoryEntry> = [
  ...leadingMaterialToolEntries,
  ...coreMemoryToolEntries,
  ...workAndBotToolEntries,
  ...workGitAndValidationToolEntries,
  proposeWorkingRuleToolEntry,
  findConversationsToolEntry,
  ...noteToolEntries,
  ...trailingMaterialAndCredentialToolEntries,
];

export const SILAN_TOOLS: ReadonlyArray<SilanModelToolDefinition> = toolInventory.map(
  ({ access: _access, ...definition }) => definition,
);

const toolAccess = new Map<string, SilanToolAccess>([
  ...toolInventory.map(({ name, access }): readonly [string, SilanToolAccess] => [name, access]),
  [appendBotSkillNoteToolEntry.name, appendBotSkillNoteToolEntry.access],
  [webSearchToolEntry.name, webSearchToolEntry.access],
]);

export interface SilanToolActorRole {
  readonly kind: "bot";
  readonly canWriteNotes: boolean;
  readonly canProposeSelfWork?: boolean | undefined;
}

const BOT_FORBIDDEN_TOOLS = new Set<string>([
  "proposeBot",
  "createBotFromTemplate",
  "listBotTemplates",
  "requestCredential",
  "listCredentials",
  "proposeWorkingRule",
  "proposeMcpWrite",
  "proposeWork",
  ...workFollowUpTools,
  "listAvailableExecutors",
  "listMountableProjects",
  "setConversationTitle",
  "findConversations",
]);

export function isToolAllowedForActor(toolName: string, actorRole?: SilanToolActorRole): boolean {
  if (!actorRole) return true;
  if (toolName === "proposeWork" && actorRole.canProposeSelfWork === true) return true;
  if (BOT_FORBIDDEN_TOOLS.has(toolName)) return false;
  if (
    !actorRole.canWriteNotes &&
    (toolName === "createNote" || toolName === "createNoteDatabase" || noteWriteTools.has(toolName))
  ) {
    return false;
  }
  return true;
}

export interface SilanToolVisibilityState {
  readonly hasMaterials: boolean;
  readonly hasCompactedResults: boolean;
  readonly hasConversationWork: boolean;
  readonly hasEditableNote: boolean;
  readonly hasVisibleCredentials?: boolean | undefined;
  readonly hasWorkCapability?: boolean | undefined;
  readonly hasWebSearchCredential?: boolean | undefined;
  readonly hasActiveBots?: boolean | undefined;
  readonly actorRole?: SilanToolActorRole | undefined;
}

export function selectSilanTools(
  state: SilanToolVisibilityState,
): ReadonlyArray<SilanModelToolDefinition> {
  const baseTools = SILAN_TOOLS.filter((tool) => {
    if (!isToolAllowedForActor(tool.name, state.actorRole)) return false;
    if (tool.name === "recallToolResult" && !state.hasCompactedResults) return false;
    if (tool.name === "inspectMaterial" && !state.hasMaterials) return false;
    if (tool.name === "listCredentials" && state.hasVisibleCredentials !== true) return false;
    if (!state.hasConversationWork && workFollowUpTools.has(tool.name)) return false;
    if (
      state.hasWorkCapability === false &&
      !state.hasConversationWork &&
      tool.name === "proposeWork"
    ) {
      return false;
    }
    if (!state.hasEditableNote && noteWriteTools.has(tool.name)) return false;
    return true;
  });
  const extraTools: SilanModelToolDefinition[] = [];
  if (
    state.hasActiveBots === true &&
    isToolAllowedForActor(appendBotSkillNoteTool.name, state.actorRole)
  ) {
    extraTools.push(appendBotSkillNoteTool);
  }
  if (
    state.hasWebSearchCredential === true &&
    isToolAllowedForActor(webSearchTool.name, state.actorRole)
  ) {
    extraTools.push(webSearchTool);
  }
  return extraTools.length > 0 ? [...baseTools, ...extraTools] : baseTools;
}

export function isReadOnlySilanTool(call: SilanModelToolCall) {
  return toolAccess.get(call.toolName) === "readOnly";
}

export function isWriteSilanTool(call: SilanModelToolCall) {
  return toolAccess.get(call.toolName) === "write";
}

export interface SilanToolActions
  extends
    MaterialAndCredentialToolActions,
    WorkAndBotToolActions,
    MemoryToolActions,
    WebSearchToolActions {
  readonly workGitAndValidation: WorkGitAndValidationToolActions;
  readonly repeated: boolean;
  readonly notes: NoteActions;
}

export const executeSilanTool = Effect.fn("SilanTools.execute")(function* (
  call: SilanModelToolCall,
  actions: SilanToolActions,
) {
  const respond = (
    body: Record<string, unknown>,
    activity?: SilanRunActivity,
    redactCall = false,
    target?: string,
  ) => toolResult(call, body, activity, redactCall, target);
  const privateSave = privateSaveMemoryCall(call);
  if (actions.repeated) {
    return respond(
      {
        error: "repeatedToolCall",
        message: "Stop repeating this call and answer or try something different.",
      },
      undefined,
      privateSave,
    );
  }
  const fromMaterialOrCred = yield* executeMaterialAndCredentialTool(call, actions, respond);
  if (fromMaterialOrCred !== undefined) return fromMaterialOrCred;
  const fromWorkOrBot = yield* executeWorkAndBotTool(call, actions, respond);
  if (fromWorkOrBot !== undefined) return fromWorkOrBot;
  const fromWorkGit = yield* executeWorkGitAndValidationTool(
    call,
    actions.workGitAndValidation,
    respond,
  );
  if (fromWorkGit !== undefined) return fromWorkGit;
  const fromNote = yield* executeNoteTool(call, actions.notes, respond);
  if (fromNote !== undefined) return fromNote;
  const fromMemory = yield* executeMemoryTool(call, actions, respond, privateSave);
  if (fromMemory !== undefined) return fromMemory;
  const fromWebSearch = yield* executeWebSearchTool(call, actions, respond);
  if (fromWebSearch !== undefined) return fromWebSearch;
  return respond({ error: "unknownTool" });
});
