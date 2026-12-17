import type * as Effect from "effect/Effect";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanModelImage,
  SilanModelMessage,
  SilanModelToolDefinition,
  SilanRunRecovery,
} from "@t3tools/contracts/silan/protocol";

import {
  compileSilanContext,
  formatSilanLocalDateContext,
  type AvailableBotContext,
  type AvailableCredentialContext,
  type CurrentGroupContext,
  type CurrentSpaceContext,
  type SilanMemoryDisclosureContext,
  type SilanMemoryL0UpcomingItem,
  type SilanNowSurfaceContext,
} from "../context/SilanContext.ts";
import type { SilanWorkLedger } from "../context/SilanContextWorkLedger.ts";
import type { SilanPrompts } from "../context/SilanPrompts.ts";
import type * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanStore } from "../foundation/SilanStore.ts";
import {
  buildActorBotSystemAppendix,
  buildMentionedCliBotsAppendix,
  type PreparedSteeringItem,
  type RunActorBotProfile,
} from "./SilanForegroundContext.ts";
import {
  LIGHTWEIGHT_RECENT_TURNS_LIMIT,
  SILAN_LIGHTWEIGHT_SYSTEM_PROMPT,
} from "./SilanForegroundTurnBudget.ts";
import type { CompactedResult, RunExchange } from "./SilanStreamRound.ts";
import {
  detectSilanToolIntents,
  isLightweightSilanTurn,
  materialMetadata,
  proposeMcpWriteTool,
  selectSilanRoundTools,
  type SilanToolActorRole,
  type SilanToolGroup,
} from "./SilanTools.ts";

const FINAL_REPLY_INSTRUCTION =
  "\nThis turn reached its limit and tools are unavailable. Reply now using the available evidence. Say plainly what you could not finish.";

export function compileForegroundRoundContext<
  TSteer extends {
    readonly inputMessageId: string;
    readonly input: string;
    readonly noteReference?:
      | NonNullable<Parameters<typeof compileSilanContext>[0]["noteReference"]>
      | undefined;
    readonly materials: ReadonlyArray<Parameters<typeof materialMetadata>[0]>;
  },
>(input: {
  readonly contextBasis: Omit<
    Parameters<typeof compileSilanContext>[0],
    | "tools"
    | "exchange"
    | "window"
    | "conversation"
    | "system"
    | "workingDefaults"
    | "recent"
    | "input"
    | "inputImages"
  > & {
    readonly input: string;
    readonly attachments?: ReadonlyArray<unknown> | undefined;
    readonly botMentions?: ReadonlyArray<string> | undefined;
    readonly timeZone?: string | undefined;
    readonly uiLocale?: string | undefined;
  };
  readonly resolvedBasis: {
    readonly input: string;
    readonly inputImages: ReadonlyArray<SilanModelImage>;
    readonly recent: Parameters<typeof compileSilanContext>[0]["recent"];
  };
  readonly conversation: Effect.Success<ReturnType<SilanStore["Service"]["readConversation"]>>;
  readonly prompts: SilanPrompts["Service"];
  readonly actorRole?: SilanToolActorRole | undefined;
  readonly actorBotProfile?: RunActorBotProfile | undefined;
  readonly actorSkillNoteSections?:
    | ReadonlyArray<Pick<UnifiedMemoryStore.SilanNoteSectionDetail, "markdown">>
    | undefined;
  readonly systemAppendix: string;
  readonly finalizing: boolean;
  readonly iteration: number;
  readonly workLedger?: SilanWorkLedger | undefined;
  readonly hasConversationWork: boolean;
  readonly hasRunProposedWork: boolean;
  readonly hasAvailableExecutors: boolean;
  readonly hasFoundMaterials: boolean;
  readonly hasConversationNote: boolean;
  readonly hasCreatedNote: boolean;
  readonly namedNotes: ReadonlySet<SilanWorkObjectId>;
  readonly compacted: ReadonlyArray<CompactedResult>;
  readonly availableCredentials: ReadonlyArray<AvailableCredentialContext>;
  readonly hasWebSearchCredential: boolean;
  readonly availableBots: ReadonlyArray<AvailableBotContext>;
  readonly currentSpace?: CurrentSpaceContext | undefined;
  readonly currentGroup?: CurrentGroupContext | undefined;
  readonly nowSurface?: SilanNowSurfaceContext | undefined;
  readonly nowMs: number;
  readonly externalTools: ReadonlyArray<{
    readonly name: string;
    readonly label: string;
    readonly description: string;
    readonly parameters: SilanModelToolDefinition["parameters"];
    readonly category: "read" | "write";
    readonly approvedArguments?: ReadonlyArray<unknown>;
  }>;
  readonly proposableWrites: ReadonlyArray<{ readonly server: string; readonly tool: string }>;
  readonly canProposeWrite: boolean;
  readonly memoryDisclosure: SilanMemoryDisclosureContext;
  readonly upcoming: ReadonlyArray<SilanMemoryL0UpcomingItem>;
  readonly workingDefaults: NonNullable<
    Parameters<typeof compileSilanContext>[0]["workingDefaults"]
  >;
  readonly recovered?: SilanRunRecovery | undefined;
  readonly hasSeededCredentialContinuation: boolean;
  readonly partialReply: string;
  readonly activatedToolGroups: ReadonlySet<SilanToolGroup>;
  readonly steered: ReadonlyArray<TSteer>;
  readonly pending: ReadonlyArray<PreparedSteeringItem<TSteer>>;
  readonly ledger: () => ReadonlyArray<SilanModelMessage>;
  readonly exchange: ReadonlyArray<RunExchange>;
  readonly window: number;
  readonly contextMaxOutput?: number | undefined;
}) {
  const {
    contextBasis,
    resolvedBasis,
    conversation,
    prompts,
    actorRole,
    actorBotProfile,
    actorSkillNoteSections,
    systemAppendix,
    finalizing,
    iteration,
    workLedger,
    hasConversationWork,
    hasRunProposedWork,
    hasAvailableExecutors,
    hasFoundMaterials,
    hasConversationNote,
    hasCreatedNote,
    namedNotes,
    compacted,
    availableCredentials,
    hasWebSearchCredential,
    availableBots,
    currentSpace,
    currentGroup,
    nowSurface,
    nowMs,
    externalTools,
    proposableWrites,
    canProposeWrite,
    memoryDisclosure,
    upcoming,
    workingDefaults,
    recovered,
    hasSeededCredentialContinuation,
    partialReply,
    activatedToolGroups,
    steered,
    pending,
    ledger,
    exchange,
    window,
    contextMaxOutput,
  } = input;

  const externalToolDefs: ReadonlyArray<SilanModelToolDefinition> = externalTools.map(
    ({ name, parameters, category, description, label }) => ({
      name,
      parameters,
      ...(category === "write"
        ? { description: `${label} (requires user approval). ${description}` }
        : {}),
    }),
  );

  const steer = [...steered, ...pending];
  const steeringNotes = steer.flatMap(({ inputMessageId, noteReference }) =>
    noteReference ? [{ inputMessageId, ...noteReference }] : [],
  );
  const steeringMaterials = steer.flatMap(({ materials }) => materials.map(materialMetadata));
  const hasRoundMaterials =
    contextBasis.materials.length > 0 || steeringMaterials.length > 0 || hasFoundMaterials;
  const hasWorkCapability =
    hasConversationWork ||
    hasRunProposedWork ||
    hasAvailableExecutors ||
    hasRoundMaterials ||
    currentSpace !== undefined;
  const detectedIntents = detectSilanToolIntents(
    contextBasis.input,
    ...steered.map((item) => item.input),
  );
  const lightweightTurn =
    !actorBotProfile &&
    contextBasis.coordinatorEvents === undefined &&
    steer.length === 0 &&
    (contextBasis.attachments?.length ?? 0) === 0 &&
    !hasSeededCredentialContinuation &&
    !hasRoundMaterials &&
    compacted.length === 0 &&
    activatedToolGroups.size === 0 &&
    detectedIntents.length === 0 &&
    iteration === 0 &&
    isLightweightSilanTurn(contextBasis.input);

  const roundTools: ReadonlyArray<SilanModelToolDefinition> = finalizing
    ? []
    : [
        ...selectSilanRoundTools({
          hasMaterials: hasRoundMaterials,
          hasCompactedResults: compacted.length > 0,
          hasConversationWork: hasConversationWork || hasRunProposedWork,
          hasEditableNote:
            hasConversationNote ||
            hasCreatedNote ||
            namedNotes.size > 0 ||
            contextBasis.noteReference !== undefined ||
            steeringNotes.length > 0,
          hasVisibleCredentials: availableCredentials.length > 0,
          hasWorkCapability,
          hasWebSearchCredential,
          hasActiveBots: availableBots.length > 0 || actorBotProfile?.bot.skillNoteId != null,
          intents: detectedIntents,
          activatedGroups: activatedToolGroups,
          lightweightTurn,
          ...(actorRole ? { actorRole } : {}),
        }),
        ...(!lightweightTurn && canProposeWrite ? [proposeMcpWriteTool] : []),
        ...(lightweightTurn ? [] : externalToolDefs),
      ];

  const compiled = compileSilanContext({
    ...contextBasis,
    ...(lightweightTurn || workLedger === undefined ? {} : { workLedger }),
    input: resolvedBasis.input,
    ...(resolvedBasis.inputImages.length > 0 ? { inputImages: resolvedBasis.inputImages } : {}),
    recent: lightweightTurn
      ? resolvedBasis.recent.slice(0, LIGHTWEIGHT_RECENT_TURNS_LIMIT)
      : resolvedBasis.recent,
    materials: [...contextBasis.materials, ...steeringMaterials],
    ...(steeringNotes.length ? { steeringNotes } : {}),
    ...(steer.length
      ? { steeringMessageIds: steer.map(({ inputMessageId }) => inputMessageId) }
      : {}),
    partialReply: hasSeededCredentialContinuation ? "" : partialReply,
    conversation: {
      conversationId: conversation.id,
      title: conversation.title,
      revision: conversation.revision,
      ...(conversation.spaceId ? { spaceId: conversation.spaceId } : {}),
      ...(conversation.mountId ? { mountId: conversation.mountId } : {}),
    },
    ...(!lightweightTurn && currentSpace ? { currentSpace } : {}),
    ...(!lightweightTurn && currentGroup ? { currentGroup } : {}),
    system: lightweightTurn
      ? {
          role: "system" as const,
          content: SILAN_LIGHTWEIGHT_SYSTEM_PROMPT + (finalizing ? FINAL_REPLY_INSTRUCTION : ""),
        }
      : {
          ...prompts.system,
          content:
            prompts.system.content +
            (actorBotProfile
              ? buildActorBotSystemAppendix(actorBotProfile, actorSkillNoteSections)
              : buildMentionedCliBotsAppendix(contextBasis.botMentions, availableBots)) +
            (finalizing ? FINAL_REPLY_INSTRUCTION : "") +
            systemAppendix,
        },
    ...(lightweightTurn ? {} : { memoryDisclosure }),
    ...(!lightweightTurn && upcoming.length > 0 ? { upcoming } : {}),
    workingDefaults: lightweightTurn ? [] : workingDefaults,
    ...(recovered ? { recovered } : {}),
    tools: roundTools,
    availableBots: lightweightTurn ? [] : availableBots,
    ...(!lightweightTurn && availableCredentials.length > 0 ? { availableCredentials } : {}),
    clock: formatSilanLocalDateContext(nowMs, contextBasis.timeZone),
    ...(lightweightTurn
      ? nowSurface?.selfState?.uiLocale
        ? { nowSurface: { selfState: { uiLocale: nowSurface.selfState.uiLocale } } }
        : {}
      : nowSurface === undefined
        ? {}
        : { nowSurface }),
    externalMcpTools: lightweightTurn
      ? []
      : externalTools.map(({ name, label, description, approvedArguments }) => ({
          name,
          label,
          description,
          ...(approvedArguments === undefined ? {} : { approvedArguments }),
        })),
    proposableMcpWrites: lightweightTurn ? [] : proposableWrites,
    exchange: [
      ...ledger(),
      ...exchange.flatMap(({ messages }) => messages),
      ...pending.map(({ renderedInput, images }): SilanModelMessage =>
        images.length > 0
          ? { role: "user", content: renderedInput, images }
          : { role: "user", content: renderedInput },
      ),
    ],
    window,
    ...(contextMaxOutput === undefined ? {} : { maxOutputTokens: contextMaxOutput }),
  });

  return compiled ? { context: compiled, tools: roundTools } : undefined;
}
