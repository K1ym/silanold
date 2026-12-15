import type { ProjectId } from "@t3tools/contracts";
import type {
  SilanBotAccessLevel,
  SilanBotGroupId,
  SilanBotId,
  SilanBotProjectRole,
  SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
} from "@t3tools/contracts/silan/credentials";
import type {
  SilanBotDecisionId,
  SilanConversation,
  SilanMemory,
  SilanPinnedNoteReference,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanSpaceStatus,
  SilanUnderstanding,
  SilanWorkObjectId,
  SilanWorkingDefault,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntryKind, SilanMemoryNoteRole } from "@t3tools/contracts/silan/memory";
import type { SilanModelMessage, SilanRunRecovery } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceMountStatus } from "@t3tools/contracts/silan/spaces";
import type { SilanMemoryTimeStatus } from "@t3tools/contracts/silan/temporal";
import type { SilanWorkId } from "@t3tools/contracts/silan/work";

import type { SilanContextTurn, SilanMaterial } from "../foundation/SilanRunStore.ts";

export const SILAN_MEMORY_L0_WORKING_RULES_LIMIT = 12;
export const SILAN_MEMORY_L0_PINNED_LIMIT = 8;
export const SILAN_MEMORY_L0_UPCOMING_LIMIT = 5;
export const SILAN_UPCOMING_GUIDANCE =
  "When the user mentions a plan whose time overlaps an item in upcoming, point out the overlap in one short sentence; otherwise don't bring these up unless asked.";
export const SILAN_CONTEXT_CREDENTIALS_LIMIT = 24;

export type MaterialMetadata = Pick<
  SilanMaterial,
  "materialId" | "name" | "revision" | "digest"
> & {
  readonly sizeBytes: number;
};

export type ConversationContext = Pick<SilanConversation, "title" | "revision"> & {
  readonly conversationId: SilanConversation["id"];
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly mountId?: SilanSpaceMountId | null | undefined;
};

export type CurrentSpaceMountContext = {
  readonly mountId: SilanSpaceMountId;
  readonly projectId: ProjectId;
  readonly label: string | null;
  readonly repoTitle: string | null;
  readonly workspaceRoot?: string | null | undefined;
  readonly repoRoot?: string | null | undefined;
  readonly currentBranch?: string | null | undefined;
  readonly defaultBranch?: string | null | undefined;
  readonly isDefault: boolean;
  readonly status: SilanSpaceMountStatus;
};

export type CurrentSpaceContext = {
  readonly spaceId: SilanSpaceId;
  readonly revision: SilanRevision;
  readonly title: string;
  readonly goal: string;
  readonly status: SilanSpaceStatus;
  readonly progressSummary: string | null;
  readonly blocker: string | null;
  readonly nextStep: string | null;
  readonly mounts: ReadonlyArray<CurrentSpaceMountContext>;
};

export type CurrentGroupMemberContext = {
  readonly botId: SilanBotId;
  readonly name: string;
  readonly role: "helper" | "reviewer";
  readonly summary: string;
};

export type CurrentGroupContext = {
  readonly groupId: SilanBotGroupId;
  readonly title: string;
  readonly goal: string | null;
  readonly lead:
    | { readonly kind: "silan" }
    | { readonly kind: "bot"; readonly botId: SilanBotId; readonly name: string };
  readonly members: ReadonlyArray<CurrentGroupMemberContext>;
};

export type SilanRecall = Pick<
  SilanUnderstanding,
  "id" | "revision" | "text" | "origin" | "scope" | "source" | "confirmed" | "matterId"
>;

export type MemoryRecall = Pick<
  SilanMemory,
  "id" | "revision" | "text" | "kind" | "origin" | "source" | "reference"
>;

export type SerializedUnderstanding = Omit<SilanRecall, "source">;
export type SerializedMemory = Omit<MemoryRecall, "source">;

export function understandingContext({
  source: _source,
  ...entry
}: SilanRecall): SerializedUnderstanding {
  return entry;
}

export function memoryContext({ source: _source, ...entry }: MemoryRecall): SerializedMemory {
  return entry;
}

export interface SilanMemoryL0UpcomingItem {
  readonly id: string;
  readonly summary: string;
  readonly timeStatus: SilanMemoryTimeStatus;
  readonly overdue: boolean;
  readonly due?: string | null | undefined;
  readonly start?: string | null | undefined;
  readonly fuzzyWhen?: string | null | undefined;
  readonly nextStep?: string | null | undefined;
}

export type SerializedUpcomingItem = {
  readonly id: string;
  readonly summary: string;
  readonly due?: string;
  readonly start?: string;
  readonly fuzzyWhen?: string;
  readonly timeStatus: SilanMemoryTimeStatus;
  readonly overdue: boolean;
  readonly nextStep?: string;
};

export function serializeUpcomingItem(item: SilanMemoryL0UpcomingItem): SerializedUpcomingItem {
  return {
    id: item.id,
    summary: item.summary,
    ...(item.due ? { due: item.due } : {}),
    ...(item.start ? { start: item.start } : {}),
    ...(item.fuzzyWhen ? { fuzzyWhen: item.fuzzyWhen } : {}),
    timeStatus: item.timeStatus,
    overdue: item.overdue,
    ...(item.nextStep ? { nextStep: item.nextStep } : {}),
  };
}

export type NoteReferenceContext = SilanPinnedNoteReference & {
  readonly title?: string;
  readonly excerpt?: string;
  readonly unavailableAtRevision?: true;
};

export type ExternalMcpTool = {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly approvedArguments?: ReadonlyArray<unknown>;
};

export type ExternalMcpWriteTool = {
  readonly server: string;
  readonly tool: string;
};

export type AvailableBotContext = {
  readonly botId: SilanBotId;
  readonly name: string;
  readonly summary: string;
  readonly tenancy: SilanBotTenancy;
  readonly runner?: { readonly instanceId: string; readonly model: string } | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly spaces?: ReadonlyArray<{
    readonly spaceId: SilanSpaceId;
    readonly role: SilanBotProjectRole;
    readonly access: SilanBotAccessLevel;
  }>;
  readonly projects: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly role: SilanBotProjectRole;
    readonly access: SilanBotAccessLevel;
  }>;
};

export interface AvailableCredentialContext {
  readonly credentialId: SilanCredentialId;
  readonly name: string;
  readonly slug: SilanCredentialSlug;
  readonly serviceKind: SilanCredentialServiceKind;
  readonly envVarName: SilanCredentialEnvVarName | null;
  readonly scope: "global" | "space";
  readonly previewHint: string;
}

export type SilanNowSurfaceAttentionItem =
  | {
      readonly kind: "botProposal";
      readonly botId: SilanBotId;
      readonly name: string;
      readonly summary: string;
      readonly tenancy: "常驻" | "临时";
      readonly rationale: string;
    }
  | {
      readonly kind: "work";
      readonly workId: SilanWorkId;
      readonly conversationId: SilanConversation["id"];
      readonly title: string;
      readonly state: "待审批" | "待验收" | "待澄清" | "越界" | "刚失败";
      readonly actorName?: string;
      readonly reason?: string;
    }
  | {
      readonly kind: "botDecision";
      readonly decisionId: SilanBotDecisionId;
      readonly botId: SilanBotId;
      readonly botName?: string;
      readonly decisionKind: "命令审批" | "文件修改审批" | "需要澄清" | "越界确认" | "委派确认";
      readonly prompt: string;
      readonly reason?: string;
    };

export interface SilanNowSurfaceRecentDecision {
  readonly kind: "botProposal" | "work" | "botDecision";
  readonly outcome: "已接受" | "已拒绝" | "已批准" | "已撤销" | "已验收通过" | "已退回";
  readonly titleOrName: string;
  readonly at: string;
}

export interface SilanNowSurfaceSelfState {
  readonly localTimeOfDay?: string;
  readonly uiLocale?: string;
  readonly bots?: {
    readonly permanent: number;
    readonly temporary: number;
    readonly proposed: number;
    readonly paused: number;
  };
}

export interface SilanNowSurfaceContext {
  readonly attention?: ReadonlyArray<SilanNowSurfaceAttentionItem>;
  readonly recentUserDecisions?: ReadonlyArray<SilanNowSurfaceRecentDecision>;
  readonly selfState?: SilanNowSurfaceSelfState;
}

export interface SilanTurnClockContext {
  readonly localDate: string;
  readonly weekday: string;
  readonly timeZone: string;
}

export function formatSilanLocalDateContext(
  nowMs: number,
  timeZone: string | undefined,
): SilanTurnClockContext {
  const trimmed = timeZone?.trim();
  let resolved = "UTC";
  if (trimmed) {
    try {
      const check = new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
      if (check.resolvedOptions().timeZone.length > 0) {
        resolved = trimmed;
      }
    } catch {
      resolved = "UTC";
    }
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: resolved,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(nowMs);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "Thu";
  return {
    localDate: `${year}-${month}-${day}`,
    weekday,
    timeZone: resolved,
  };
}

export function formatSilanLocalTimeOfDay(
  nowMs: number,
  timeZone: string | undefined,
): string | undefined {
  if (!timeZone) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(nowMs);
    const hourRaw = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = parts.find((part) => part.type === "minute")?.value;
    if (!Number.isFinite(hourRaw) || minute === undefined) return undefined;
    const hour = hourRaw === 24 ? 0 : hourRaw;
    const period =
      hour < 5
        ? "凌晨"
        : hour < 8
          ? "清晨"
          : hour < 11
            ? "上午"
            : hour < 13
              ? "中午"
              : hour < 17
                ? "下午"
                : hour < 19
                  ? "傍晚"
                  : hour < 23
                    ? "晚上"
                    : "深夜";
    return `${period} ${String(hour).padStart(2, "0")}:${minute}`;
  } catch {
    return undefined;
  }
}

export interface SilanMemoryL0PinnedItem {
  readonly id: string;
  readonly scope: string;
  readonly kind: SilanMemoryEntryKind;
  readonly text: string;
}

export interface SilanMemoryL0SpaceCard {
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly goal: string;
  readonly blocker?: string | null | undefined;
  readonly nextStep?: string | null | undefined;
}

export interface SilanMemoryL1CatalogEntry {
  readonly id: string;
  readonly scope: string;
  readonly kind: SilanMemoryEntryKind;
  readonly updatedAt: string;
  readonly summary: string;
  readonly changedAt?: string | undefined;
}

export interface SilanMemoryL1NoteSection {
  readonly role: SilanMemoryNoteRole;
  readonly objectId: SilanWorkObjectId;
  readonly botId?: SilanBotId | null | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly noteRevision: number;
  readonly sectionId: string;
  readonly heading: string;
  readonly blockIds: ReadonlyArray<string>;
  readonly byteLength: number;
}

export interface SilanMemoryDisclosureContext {
  readonly pinned?: ReadonlyArray<SilanMemoryL0PinnedItem> | undefined;
  readonly spaceCard?: SilanMemoryL0SpaceCard | undefined;
  readonly catalog?: ReadonlyArray<SilanMemoryL1CatalogEntry> | undefined;
  readonly totalCatalogCount?: number | undefined;
  readonly noteSections?: ReadonlyArray<SilanMemoryL1NoteSection> | undefined;
  readonly botMemoryCounts?:
    | ReadonlyArray<{ readonly botId: SilanBotId; readonly count: number }>
    | undefined;
}

export type SerializedMemoryL0 = {
  readonly pinned?: ReadonlyArray<SilanMemoryL0PinnedItem> | undefined;
  readonly spaceCard?:
    | {
        readonly spaceId: SilanSpaceId;
        readonly title: string;
        readonly goal: string;
        readonly blocker?: string;
        readonly nextStep?: string;
      }
    | undefined;
};

export type SerializedNoteCatalogGroup = {
  readonly role: SilanMemoryNoteRole;
  readonly objectId: SilanWorkObjectId;
  readonly botId?: SilanBotId;
  readonly spaceId?: SilanSpaceId;
  readonly noteRevision: number;
  readonly sections: Array<{
    readonly sectionId: string;
    readonly heading: string;
    readonly blockIds: ReadonlyArray<string>;
    readonly bytes: number;
  }>;
};

export type SerializedMemoryL1 = {
  readonly entries?: ReadonlyArray<string> | undefined;
  readonly notesCatalog?: ReadonlyArray<SerializedNoteCatalogGroup> | undefined;
  readonly botMemoryCounts?:
    | ReadonlyArray<{ readonly botId: SilanBotId; readonly count: number }>
    | undefined;
  readonly truncatedCount?: number | undefined;
  readonly hint: string;
};

export function formatMemoryCatalogLine(entry: SilanMemoryL1CatalogEntry): string {
  const match = /^\d{4}-(\d{2}-\d{2})/u.exec(entry.updatedAt);
  const date = match?.[1] ?? "--";
  const changed = entry.changedAt !== undefined ? " | changed" : "";
  return `[${entry.id} | ${entry.scope} | ${entry.kind} | ${date}${changed}] ${entry.summary}`;
}

export function formatL1Hint(truncatedCount: number): string {
  return truncatedCount > 0
    ? `${truncatedCount} more memories omitted. Use openMemory(ids) for full details or searchMemory(query) for more (pass crossSpace: true with reason for other spaces).`
    : "Use openMemory(ids) for full details, readMemoryEvidence(id) for exact quotes, or searchMemory(query) to search (pass crossSpace: true with reason for other spaces).";
}

export function jsonSystemMessage(payload: Record<string, unknown>): SilanModelMessage | undefined {
  for (const value of Object.values(payload)) {
    if (value !== undefined) {
      return { role: "system", content: JSON.stringify(payload) };
    }
  }
  return undefined;
}

// Keep owner-stable and conversation-stable fields before history so provider
// prefix caches stay intact across turns.
export function stableContextMessage(context: {
  readonly workingDefaults?: ReadonlyArray<SilanWorkingDefault> | undefined;
  readonly memoryL0?: SerializedMemoryL0 | undefined;
  readonly availableBots?: ReadonlyArray<AvailableBotContext> | undefined;
  readonly availableCredentials?: ReadonlyArray<AvailableCredentialContext> | undefined;
  readonly externalMcp?:
    | {
        readonly guidance: string;
        readonly tools?: ReadonlyArray<ExternalMcpTool>;
        readonly proposableWrites?: ReadonlyArray<ExternalMcpWriteTool>;
      }
    | undefined;
  readonly currentSpace?: CurrentSpaceContext | undefined;
  readonly currentGroup?: CurrentGroupContext | undefined;
}) {
  return jsonSystemMessage(context);
}

// Turn-volatile fields sit after history, immediately before the current turn,
// so per-turn and per-minute changes never invalidate cached history.
export function turnContextMessage(context: {
  readonly conversation: ConversationContext | undefined;
  readonly clock?: SilanTurnClockContext | undefined;
  readonly upcoming?: ReadonlyArray<SerializedUpcomingItem> | undefined;
  readonly upcomingGuidance?: string | undefined;
  readonly vagueIntentGuidance?: string | undefined;
  readonly memoryL1?: SerializedMemoryL1 | undefined;
  readonly recalledUnderstanding?: ReadonlyArray<SerializedUnderstanding> | undefined;
  readonly recalledMemories?: ReadonlyArray<SerializedMemory> | undefined;
  readonly ownerContextTruncated?: true | undefined;
  readonly attachedTextSnapshots?: ReadonlyArray<MaterialMetadata> | undefined;
  readonly noteReference?: NoteReferenceContext | undefined;
  readonly steeringNotes?:
    | ReadonlyArray<NoteReferenceContext & { readonly inputMessageId: string }>
    | undefined;
  readonly nowSurface?: SilanNowSurfaceContext | undefined;
  readonly userEvidence?:
    | { readonly current: string; readonly recent: ReadonlyArray<string> }
    | undefined;
  readonly continuingPartialReply?: true | undefined;
  readonly recoveredActions?: (SilanRunRecovery & { readonly guidance: string }) | undefined;
}) {
  return jsonSystemMessage(context);
}

export function contextReply({ text, interrupted, truncated, actionSummary }: SilanContextTurn) {
  if (text === null) return null;
  const body = interrupted
    ? `[Interrupted response]\n${text}`
    : truncated
      ? `${text}\n[Response truncated at the output limit]`
      : text;
  return actionSummary ? `${body}\n（本轮动作：${actionSummary}）` : body;
}

export function turnMessages(turn: SilanContextTurn): ReadonlyArray<SilanModelMessage> {
  const user: SilanModelMessage = turn.images?.length
    ? { role: "user", content: turn.input, images: turn.images }
    : { role: "user", content: turn.input };
  const content = contextReply(turn);
  return content === null ? [user] : [user, { role: "assistant", content }];
}
