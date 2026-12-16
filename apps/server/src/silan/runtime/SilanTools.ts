import type {
  SilanModelToolCall,
  SilanModelToolDefinition,
  SilanRunActivity,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";

import { executeSpaceTool, spaceToolEntries, type SpaceToolActions } from "./tools/spaceTools.ts";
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

// ─── CD-08: progressive / on-demand tool mounting ────────────────────────────
// Casual turns mount a compact core set plus `discoverSilanTools`, which
// activates groups for the next round; `executeSilanTool` still accepts any
// authorized tool even when it is not mounted.

export type SilanToolGroup =
  | "spaces"
  | "memory"
  | "notes"
  | "work"
  | "workGit"
  | "bots"
  | "credentials"
  | "temporal"
  | "conversations"
  | "recall"
  | "search";

export const SILAN_TOOL_GROUPS: Record<SilanToolGroup, ReadonlyArray<string>> = {
  spaces: ["space.create", "space.updateProgress"],
  memory: ["searchMemory", "openMemory", "readMemoryEvidence", "saveMemory", "proposeWorkingRule"],
  notes: [
    "findNotes",
    "readNote",
    "createNote",
    "appendToNote",
    "replaceNoteMarkdown",
    "updateNote",
    "moveNote",
    "setNoteLifecycle",
    "updateNoteBlocks",
    "deleteNoteBlocks",
    "moveNoteBlocks",
    "insertNoteMedia",
    "createNoteDatabase",
    "upsertNoteDatabaseRows",
  ],
  work: [
    "proposeWork",
    "startWork",
    "checkWork",
    "cancelWork",
    "verifyWork",
    "readWorkFile",
    "recordJudgement",
    "delegateSubtask",
    "updatePlan",
  ],
  workGit: [
    "readWorkDiff",
    "steerWork",
    "requestWorkRework",
    "runWorkGate",
    "runWorkEval",
    "startWorkBlindReview",
    "rebaseWork",
    "proposeWorkMerge",
  ],
  bots: ["listBotTemplates", "createBotFromTemplate", "proposeBot", "appendBotSkillNote"],
  credentials: ["requestCredential", "listCredentials"],
  temporal: ["listAgenda"],
  conversations: ["findConversations", "setConversationTitle"],
  recall: ["recallToolResult", "inspectMaterial"],
  search: ["webSearch"],
};

const SILAN_TOOL_GROUP_NAMES = new Set<string>(Object.keys(SILAN_TOOL_GROUPS));

function isSilanToolGroup(value: unknown): value is SilanToolGroup {
  return typeof value === "string" && SILAN_TOOL_GROUP_NAMES.has(value);
}

// Always-mounted compact core — light read tools, bounded subtask helper, plus the discovery meta-tool.
const SILAN_CORE_TOOLS: ReadonlyArray<string> = [
  "searchMemory",
  "openMemory",
  "findNotes",
  "readNote",
  "setConversationTitle",
  "delegateSubtask",
];

export const discoverSilanToolsTool: SilanModelToolDefinition = {
  name: "discoverSilanTools",
  description:
    "Find and activate Silan tools for the next round. Categories: spaces, memory, notes, work, workGit, bots, credentials, temporal, conversations, recall, search. Returns the matched group names and tool names; activated tools become callable immediately after this call.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: 160,
        description: "A category name or a keyword describing the capability you need.",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

const toolInventory: ReadonlyArray<SilanToolInventoryEntry> = [
  ...leadingMaterialToolEntries,
  ...coreMemoryToolEntries,
  ...spaceToolEntries,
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
  [discoverSilanToolsTool.name, "readOnly"],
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
  ...SILAN_TOOL_GROUPS.spaces,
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

const TOOL_GROUP_ALIASES: Record<SilanToolGroup, ReadonlyArray<string>> = {
  spaces: ["space", "spaces", "空间", "进度", "progress"],
  memory: [
    "memory",
    "memories",
    "remember",
    "recall memory",
    "preference",
    "rule",
    "记忆",
    "记住",
    "偏好",
  ],
  notes: [
    "note",
    "notes",
    "markdown",
    "document",
    "database",
    "table",
    "笔记",
    "文档",
    "数据库",
    "表格",
    "备忘",
  ],
  work: [
    "work",
    "task",
    "job",
    "delegate",
    "subtask",
    "file",
    "files",
    "plan",
    "coding",
    "execute",
    "任务",
    "文件",
    "代码",
    "执行",
    "修复",
    "实现",
    "计划",
  ],
  workGit: [
    "git",
    "diff",
    "merge",
    "rebase",
    "review",
    "gate",
    "eval",
    "verification",
    "合并",
    "分支",
    "评审",
    "审查",
  ],
  bots: ["bot", "bots", "agent", "agents", "template", "机器人", "代理"],
  credentials: [
    "credential",
    "credentials",
    "secret",
    "token",
    "key",
    "password",
    "oauth",
    "密钥",
    "凭证",
    "令牌",
    "授权",
    "密码",
  ],
  temporal: [
    "agenda",
    "reminder",
    "reminders",
    "schedule",
    "calendar",
    "todo",
    "temporal",
    "提醒",
    "日程",
    "待办",
    "到期",
  ],
  conversations: [
    "conversation",
    "conversations",
    "title",
    "find",
    "search conversations",
    "对话",
    "会话",
    "标题",
  ],
  recall: [
    "recall",
    "material",
    "materials",
    "inspect",
    "attachment",
    "file content",
    "材料",
    "附件",
  ],
  search: ["search", "web", "internet", "news", "browse", "搜索", "上网", "新闻", "最新"],
};

const MAX_DISCOVERY_GROUPS = 4;

/**
 * Resolve a `discoverSilanTools` query into tool groups: exact or token-level
 * matches against group names, aliases, or individual tool names.
 */
export function resolveSilanToolGroups(query: string): ReadonlyArray<SilanToolGroup> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [];
  const tokens = normalized.split(/[\s,。.!！?？:：/]+/u).filter((t) => t.length >= 2);
  const groups = new Set<SilanToolGroup>();
  for (const [group, aliases] of Object.entries(TOOL_GROUP_ALIASES) as Array<
    readonly [SilanToolGroup, ReadonlyArray<string>]
  >) {
    if (
      normalized === group ||
      aliases.some(
        (alias) => normalized === alias || normalized.includes(alias) || tokens.includes(alias),
      )
    ) {
      groups.add(group);
    }
  }
  for (const [group, names] of Object.entries(SILAN_TOOL_GROUPS) as Array<
    readonly [SilanToolGroup, ReadonlyArray<string>]
  >) {
    if (
      names.some(
        (name) =>
          normalized === name.toLowerCase() ||
          tokens.includes(name.toLowerCase()) ||
          normalized.includes(name.toLowerCase()),
      )
    ) {
      groups.add(group);
    }
  }
  return [...groups].slice(0, MAX_DISCOVERY_GROUPS);
}

/** Extract the groups a `discoverSilanTools` tool result activated. */
export function parseActivatedToolGroups(resultJson: string): ReadonlyArray<SilanToolGroup> {
  try {
    const parsed = JSON.parse(resultJson) as { readonly activatedGroups?: unknown };
    return Array.isArray(parsed.activatedGroups)
      ? parsed.activatedGroups.filter(isSilanToolGroup)
      : [];
  } catch {
    return [];
  }
}

const INTENT_PATTERNS: ReadonlyArray<readonly [SilanToolGroup, RegExp]> = [
  [
    "work",
    /@\w|代码|文件|目录|仓库|分支|提交|合并|部署|编译|实现|修复|重构|任务|\bgit\b|\bdiff\b|\bbranch\b|\bcommit\b|\bmerge\b|\bdeploy\b|\bbuild\b|\bimplement\b|\brefactor\b|\brepo\b|\bfile\b|\bfolder\b|\bdelegat|\bsubtask/i,
  ],
  ["spaces", /空间|进度|\bspaces?\b|\bprogress\b/i],
  ["workGit", /\bgit\b|\bdiff\b|\brebase\b|\breview\b|\bpull request\b|\bpr\b|分支|合并|评审/i],
  ["notes", /笔记|备忘|文档|表格|数据库|\bnote\b|\bnotes\b|\bmarkdown\b|\bdatabase\b/i],
  [
    "credentials",
    /密钥|令牌|凭证|授权|登录|\btoken\b|\bcredential|\bsecret|\bapi.?key|\bpassword|\boauth|\blogin/i,
  ],
  [
    "temporal",
    /提醒|日程|待办|到期|约会|\bdeadline|\bremind|\bschedule|\bcalendar|\btodo|\bagenda/i,
  ],
  [
    "search",
    /搜索|搜一下|查一下|上网|新闻|最新|\bsearch\b|\blook up\b|\bweb\b|\bnews\b|\blatest\b/i,
  ],
  [
    "memory",
    /记住|记得|记忆|偏好|习惯|规则|风格|格式|以后|默认|一律|不要用|\bremember\b|\bmemory\b|\bpreference|\bprefer\b|\bbullets?\b|\bformat\b|\bstyle\b|\bconcise\b|\btone\b|\balways\b|\brule\b/i,
  ],
  ["bots", /机器人|\bbot\b|\bbots\b|\bagent\b/i],
];

/** Deterministic intent signals from the raw user input — zero model calls. */
export function detectSilanToolIntents(
  ...inputs: ReadonlyArray<string | undefined>
): ReadonlyArray<SilanToolGroup> {
  const groups = new Set<SilanToolGroup>();
  for (const input of inputs) {
    if (input === undefined) continue;
    for (const [group, pattern] of INTENT_PATTERNS) {
      if (pattern.test(input)) groups.add(group);
    }
  }
  return [...groups];
}

export interface SilanRoundToolSignals {
  /** Groups a `discoverSilanTools` call activated earlier this run. */
  readonly activatedGroups?: Iterable<SilanToolGroup> | undefined;
  /** Keyword intent groups detected from the turn's user input. */
  readonly intents?: Iterable<SilanToolGroup> | undefined;
  /** Escape hatch: when false, return the full capability-filtered set. */
  readonly progressiveMounting?: boolean | undefined;
  /**
   * The turn is a bare acknowledgement/greeting with no attachments, steering,
   * or continuation: skip ambient workspace auto-mounting (SILAN-007).
   */
  readonly lightweightTurn?: boolean | undefined;
}

const LIGHTWEIGHT_TURN_TOKEN =
  "(?:好的?|好吧|好嘞|好哒|行|行吧|可以|嗯+|哦+|噢|收到|明白了?|了解了?|知道了|懂了|谢谢(?:你|啦|了)?|多谢|感谢|辛苦了?|没事了?|没问题|你好|您好|嗨|哈喽|早上好|早安|午安|下午好|晚上好|晚安|再见|拜拜|ok(?:ay)?|k|got it|thanks?(?: you)?|thx|ty|cool|nice|great|sure|yes|yep|yeah|no problem|np|hi|hello|hey|good (?:morning|afternoon|evening|night)|bye)";
const LIGHTWEIGHT_TURN_PATTERN = new RegExp(
  `^${LIGHTWEIGHT_TURN_TOKEN}(?: ?${LIGHTWEIGHT_TURN_TOKEN})*$`,
  "iu",
);

/** Bare confirmation / thanks / greeting ("好的", "收到", "谢谢", "ok", "hi"). */
export function isLightweightSilanTurn(input: string): boolean {
  const normalized = input
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return (
    normalized.length > 0 && normalized.length <= 24 && LIGHTWEIGHT_TURN_PATTERN.test(normalized)
  );
}

/**
 * Progressive mounting (CD-08): intersect the capability-filtered inventory
 * (`selectSilanTools`) with the compact core plus activated/intent groups.
 */
export function selectSilanRoundTools(
  state: SilanToolVisibilityState & SilanRoundToolSignals,
): ReadonlyArray<SilanModelToolDefinition> {
  const allowed = selectSilanTools(state);
  if (state.progressiveMounting === false) return allowed;
  const allowedNames = new Set(allowed.map((tool) => tool.name));
  const mounted = new Set(SILAN_CORE_TOOLS.filter((name) => allowedNames.has(name)));
  if (isToolAllowedForActor(discoverSilanToolsTool.name, state.actorRole)) {
    mounted.add(discoverSilanToolsTool.name);
  }
  const groups = new Set<SilanToolGroup>(state.activatedGroups);
  for (const group of state.intents ?? []) groups.add(group);
  // A bare "好的"/"thanks" turn mounts only the core + discovery: ambient
  // workspace state alone must not pull every group's schema into the prompt.
  const lightweight =
    state.lightweightTurn === true &&
    groups.size === 0 &&
    !state.hasMaterials &&
    !state.hasCompactedResults;
  if (!lightweight) {
    if (state.hasWorkCapability === true && allowedNames.has("proposeWork")) {
      mounted.add("proposeWork");
    }
    // Contextual auto-activation from turn state — no extra round-trip.
    if (state.hasConversationWork || groups.has("work")) {
      groups.add("work");
      groups.add("workGit");
    }
    if (state.hasEditableNote) groups.add("notes");
    if (state.hasVisibleCredentials === true) groups.add("credentials");
    if (state.hasCompactedResults || state.hasMaterials) groups.add("recall");
    if (state.hasActiveBots === true) groups.add("bots");
    if (state.hasWebSearchCredential === true) groups.add("search");
  }
  for (const group of groups) {
    for (const name of SILAN_TOOL_GROUPS[group] ?? []) {
      if (allowedNames.has(name)) mounted.add(name);
    }
  }
  const mountedDefs = allowed.filter((tool) => mounted.has(tool.name));
  return mounted.has(discoverSilanToolsTool.name) &&
    !mountedDefs.some((tool) => tool.name === discoverSilanToolsTool.name)
    ? [discoverSilanToolsTool, ...mountedDefs]
    : mountedDefs;
}

export interface SilanToolActions
  extends
    SpaceToolActions,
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
        retryable: false,
        message: "Do not retry this call. Finish your reply using completed results.",
      },
      undefined,
      privateSave,
    );
  }
  if (call.toolName === discoverSilanToolsTool.name) {
    const query = typeof call.arguments.query === "string" ? call.arguments.query : "";
    const groups = resolveSilanToolGroups(query);
    const names = new Set(groups.flatMap((group) => SILAN_TOOL_GROUPS[group]));
    const allDefs = [...SILAN_TOOLS, appendBotSkillNoteTool, webSearchTool];
    return respond({
      matchedGroups: groups,
      activatedGroups: groups,
      tools: allDefs
        .filter((tool) => names.has(tool.name))
        .map(({ name, description }) => ({ name, description })),
      hint: "Activated tool groups are mounted for the next round; call them directly.",
    });
  }
  if (SILAN_TOOL_GROUPS.spaces.includes(call.toolName))
    return yield* executeSpaceTool(call, actions);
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
