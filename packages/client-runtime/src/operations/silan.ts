import {
  CommandId,
  WS_METHODS,
  type ChatAttachment,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import {
  SilanCredentialEnvVarName,
  SilanCredentialError,
  type SilanCredentialId,
  type SilanCredentialRequestRecord,
  type SilanCredentialServiceKind,
  type SilanCredentialSlug,
  type SilanCredentialSummary,
  type SilanCredentialTarget,
  type SilanCredentialUsagePolicy,
} from "@t3tools/contracts/silan/credentials";
import {
  isWellFormedUnicode,
  SilanConversationId,
  SilanMessageContentOrEmpty,
  SilanObjectRef,
  type SilanMessageId,
  type SilanQueuedMessage,
  type SilanRevision,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import type { SilanListMemoryEntriesInput } from "@t3tools/contracts/silan/memory";
import type {
  SilanWork,
  SilanWorkId,
  SilanWorkValidationTarget,
} from "@t3tools/contracts/silan/work";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  type SilanCreateConversationResult,
  type SilanListConversationsInput,
  type SilanListMessagesInput,
  type SilanRunRequest,
} from "@t3tools/contracts/silan/protocol";
import {
  formatCredentialReference,
  substituteDetectedSecret,
  type DetectedSecretMatch,
} from "@t3tools/shared/secretDetector";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  currentSession,
  EnvironmentRpcUnavailableError,
  requestInSession,
  subscribeDynamic,
  type EnvironmentRpcInput,
  type SilanUnaryRpcTag,
} from "../rpc/client.ts";
import {
  silanModelConfigured,
  silanRunForStop,
  applySilanEvent,
  applySilanRunEvent,
  emptySilanRuns,
  mergeSilanRunsPage,
  seedSilanWorkProgress,
  applySilanMutation,
  applySilanQueueMutation,
  applySilanQueueUpdate,
  beginSilanDetail,
  emptySilanState,
  isSilanAccessDenied,
  mergeSilanAroundPage,
  mergeSilanConversationPage,
  mergeSilanCredentialRequests,
  mergeSilanDetail,
  mergeSilanMessagePage,
  resolveSilanReadiness,
  selectPendingSilanCredentialRequests,
  selectSilanCredentialRequestsForConversation,
  upsertSilanCredentialRequest,
  type SilanActiveTool,
  type SilanPendingMessage,
  type SilanState,
  workValidationKey,
} from "../state/silan.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createRuntimeCommand,
  followStreamInEnvironment,
  runInEnvironment,
  withEnvironmentRpcPermissions,
} from "../state/runtime.ts";
import { createEnvironmentSessionAtoms, sessionDeniesScope } from "../state/session.ts";
import { createSilanNotesOperations } from "./silanNotes.ts";
import { createSilanWorkOperations } from "./silanWorkOperations.ts";

const hasCapability = (config: ServerConfig) => config.silanConversations === true;

export const requestSilan = Effect.fn("SilanClient.request")(function* <T extends SilanUnaryRpcTag>(
  environmentId: EnvironmentId,
  tag: T,
  input: EnvironmentRpcInput<T>,
) {
  const session = yield* currentSession();
  const capable = yield* session.initialConfig.pipe(
    Effect.map(hasCapability),
    Effect.orElseSucceed(() => false),
  );
  if (!capable) {
    return yield* new EnvironmentRpcUnavailableError({
      environmentId,
      message: "Silan is unavailable on this connection.",
    });
  }
  return yield* requestInSession(session, tag, input);
});

const isMessageContentOrEmpty = Schema.is(SilanMessageContentOrEmpty);
const isObjectRef = Schema.is(SilanObjectRef);
const isCredentialEnvVarName = Schema.is(SilanCredentialEnvVarName);

export interface StoreDetectedSecretInput {
  readonly draft: string;
  readonly match: DetectedSecretMatch;
  readonly name?: string;
  readonly slug?: SilanCredentialSlug;
  readonly spaceId?: SilanSpaceId | null;
  readonly serviceKind?: SilanCredentialServiceKind;
  readonly envVarName?: SilanCredentialEnvVarName | null;
  readonly allowedTargets?: ReadonlyArray<SilanCredentialTarget>;
  readonly usagePolicy?: SilanCredentialUsagePolicy;
}

export interface StoreDetectedSecretResult {
  readonly credential: SilanCredentialSummary;
  readonly referenceText: string;
  readonly nextDraft: string;
}
const SILAN_CLIENT_TIME_ZONE_MAX_LENGTH = 64;
const SILAN_CLIENT_UI_LOCALE_MAX_LENGTH = 32;

export function resolveSilanClientTimeZone(override?: string | null): string | undefined {
  let raw: string | undefined;
  if (override !== undefined) {
    raw = override ?? undefined;
  } else {
    try {
      raw = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      raw = undefined;
    }
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > SILAN_CLIENT_TIME_ZONE_MAX_LENGTH ||
    !isWellFormedUnicode(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

export function resolveSilanClientUiLocale(override?: string | null): string | undefined {
  let raw: string | undefined;
  if (override !== undefined) {
    raw = override ?? undefined;
  } else {
    try {
      raw =
        (typeof document !== "undefined" ? document.documentElement?.lang : undefined) ||
        (typeof navigator !== "undefined" ? navigator.language : undefined) ||
        Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      raw = undefined;
    }
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > SILAN_CLIENT_UI_LOCALE_MAX_LENGTH ||
    !isWellFormedUnicode(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

export function makeSilanPendingMessage(input: {
  readonly conversation: {
    readonly id: SilanConversationId;
    readonly revision: SilanRevision;
  } | null;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly surface: "web" | "desktop" | "mobile";
  readonly commandId: string;
  readonly timeZone?: string | null;
  readonly uiLocale?: string | null;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly mountId?: SilanSpaceMountId | null | undefined;
  readonly runRequest?: SilanRunRequest;
  readonly noteReference?: SilanObjectRef;
}): SilanPendingMessage | null {
  if (!isMessageContentOrEmpty(input.text)) return null;
  const hasAttachments = input.attachments !== undefined && input.attachments.length > 0;
  if (!/\S/u.test(input.text) && !hasAttachments) return null;
  const commandId = CommandId.make(input.commandId);
  const timeZone = resolveSilanClientTimeZone(input.timeZone);
  const uiLocale = resolveSilanClientUiLocale(input.uiLocale);
  const message = {
    content: input.text,
    ...(hasAttachments ? { attachments: input.attachments } : {}),
    clientMetadata: {
      surface: input.surface,
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(uiLocale === undefined ? {} : { uiLocale }),
    },
    ...(input.runRequest ? { runRequest: input.runRequest } : {}),
    ...(isObjectRef(input.noteReference) ? { noteReference: input.noteReference } : {}),
  };
  return input.conversation === null
    ? {
        _tag: "Create",
        input: {
          commandId,
          conversationId: SilanConversationId.make(input.commandId),
          ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
          ...(input.mountId !== undefined ? { mountId: input.mountId } : {}),
          initialMessage: message,
        },
      }
    : {
        _tag: "Append",
        input: {
          commandId,
          conversationId: input.conversation.id,
          expectedRevision: input.conversation.revision,
          ...message,
        },
      };
}

export function createSilanOperations<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    readonly configAtom: (id: EnvironmentId) => Atom.Atom<ServerConfig | null>;
    readonly phaseAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  },
) {
  const notes = createSilanNotesOperations(runtime);
  const workOperations = createSilanWorkOperations(runtime, requestSilan);
  const stateAtom = Atom.family((_: EnvironmentId) =>
    Atom.make(emptySilanState).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const workValidationProgressFamily = Atom.family((key: string) => {
    const [id, validationKey] = JSON.parse(key) as [EnvironmentId, string];
    return Atom.map(stateAtom(id), (state) => state.workValidation.get(validationKey));
  });
  const workValidationProgress = (id: EnvironmentId, { workId, kind }: SilanWorkValidationTarget) =>
    workValidationProgressFamily(JSON.stringify([id, workValidationKey(workId, kind)]));
  const generationAtom = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.generation),
  );
  const credentialSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.credentialSequence),
  );
  // Keep every multi-argument lookup on a flat string-keyed Atom.family so V8 GC
  // cannot collect intermediate WeakRef closures while leaf atoms stay mounted.
  const conversationKey = (id: EnvironmentId, conversationId: SilanConversationId) =>
    JSON.stringify([id, conversationId]);
  const scopedItemKey = (id: EnvironmentId, conversationId: SilanConversationId, itemId: string) =>
    JSON.stringify([id, conversationId, itemId]);

  const conversationTitleFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return Atom.map(
      stateAtom(id),
      (state) =>
        state.details.get(conversationId)?.conversation?.title ??
        state.conversations.find((conversation) => conversation.id === conversationId)?.title ??
        null,
    );
  });
  const conversationTitle = (id: EnvironmentId, conversationId: SilanConversationId) =>
    conversationTitleFamily(conversationKey(id, conversationId));

  const runsForFamily = Atom.family((_key: string) =>
    Atom.make(emptySilanRuns).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const runsFor = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    runsForFamily(conversationKey(id, conversationId));

  const runGenerationFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.generation),
  );
  const runGeneration = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    runGenerationFamily(conversationKey(id, conversationId));

  const runBaselineFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.afterSequence !== undefined),
  );
  const runBaseline = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    runBaselineFamily(conversationKey(id, conversationId));

  const runStructureFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.runs),
  );

  const runSummaryFamily = Atom.family((key: string) => {
    const [id, conversationId, messageId] = JSON.parse(key) as [
      EnvironmentId,
      SilanConversationId,
      SilanMessageId,
    ];
    return Atom.map(runStructureFamily(conversationKey(id, conversationId)), (runs) =>
      runs.get(messageId),
    );
  });
  const runSummary =
    (id: EnvironmentId) => (conversationId: SilanConversationId) => (messageId: SilanMessageId) =>
      runSummaryFamily(scopedItemKey(id, conversationId, messageId));

  const runTextFamily = Atom.family((key: string) => {
    const [id, conversationId, runId] = JSON.parse(key) as [
      EnvironmentId,
      SilanConversationId,
      SilanRunId,
    ];
    return Atom.map(
      runsForFamily(conversationKey(id, conversationId)),
      (state) => state.text.get(runId)?.text ?? "",
    );
  });
  const runText =
    (id: EnvironmentId) => (conversationId: SilanConversationId) => (runId: SilanRunId) =>
      runTextFamily(scopedItemKey(id, conversationId, runId));

  const emptyActiveTools: ReadonlyArray<SilanActiveTool> = [];
  const runLiveReasoningFamily = Atom.family((key: string) => {
    const [id, conversationId, runId] = JSON.parse(key) as [
      EnvironmentId,
      SilanConversationId,
      SilanRunId,
    ];
    return Atom.map(runsForFamily(conversationKey(id, conversationId)), (state) =>
      state.liveReasoning.get(runId),
    );
  });
  const runLiveReasoning =
    (id: EnvironmentId) => (conversationId: SilanConversationId) => (runId: SilanRunId) =>
      runLiveReasoningFamily(scopedItemKey(id, conversationId, runId));

  const runActiveToolsFamily = Atom.family((key: string) => {
    const [id, conversationId, runId] = JSON.parse(key) as [
      EnvironmentId,
      SilanConversationId,
      SilanRunId,
    ];
    return Atom.map(
      runsForFamily(conversationKey(id, conversationId)),
      (state) => state.activeTools.get(runId) ?? emptyActiveTools,
    );
  });
  const runActiveTools =
    (id: EnvironmentId) => (conversationId: SilanConversationId) => (runId: SilanRunId) =>
      runActiveToolsFamily(scopedItemKey(id, conversationId, runId));

  const activeRunFamily = Atom.family((key: string) =>
    Atom.map(runStructureFamily(key), silanRunForStop),
  );
  const activeRun = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    activeRunFamily(conversationKey(id, conversationId));
  const runBusyFamily = Atom.family((key: string) =>
    Atom.map(runStructureFamily(key), (runs) =>
      [...runs.values()].some(({ status }) => status === "queued" || status === "running"),
    ),
  );
  const runBusy = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    runBusyFamily(conversationKey(id, conversationId));
  const latestRunFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return Atom.make((get) => {
      const runs = get(runStructureFamily(key));
      const messages = get(stateAtom(id)).details.get(conversationId)?.messages;
      const latestInput = messages?.at(-1);
      return latestInput && runs.get(latestInput.id);
    });
  });
  const latestRun = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    latestRunFamily(conversationKey(id, conversationId));
  const runCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.silanRuns !== undefined),
  );
  const understandingCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.silanUnderstanding === true),
  );
  const workCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.silanWork === true),
  );
  const spacesCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const config = get(options.configAtom(id));
      return config?.silanSpaces === true || config?.silanMatters === true;
    }),
  );
  const memoryCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.silanMemory === true),
  );
  const queueCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.silanQueue === true),
  );
  const emptyQueuedMessages: ReadonlyArray<SilanQueuedMessage> = [];
  const queuedMessagesFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return Atom.map(
      stateAtom(id),
      (state) => state.details.get(conversationId)?.queuedMessages ?? emptyQueuedMessages,
    );
  });
  const queuedMessages = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    queuedMessagesFamily(conversationKey(id, conversationId));
  const sessions = createEnvironmentSessionAtoms(runtime);
  function update(
    registry: AtomRegistry.AtomRegistry,
    id: EnvironmentId,
    change: (state: SilanState) => SilanState,
  ) {
    const atom = stateAtom(id);
    const state = registry.get(atom);
    const next = change(state);
    if (next !== state) registry.set(atom, next);
  }

  const onMutation = (
    target: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    result: SilanCreateConversationResult,
  ) =>
    Effect.sync(() =>
      update(registry, target.environmentId, (state) => applySilanMutation(state, result)),
    );

  const createConversation = createEnvironmentRpcCommand(runtime, {
    label: "silan-create-conversation",
    tag: WS_METHODS.silanCreateConversation,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanCreateConversation, input),
    onSuccess: onMutation,
  });

  const mcpSettingsAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      if (
        get(options.configAtom(id))?.silanMcpSettings !== true ||
        !get(configureMcp.permissionAtom(id))
      )
        return Effect.never;
      get(sessions.sessionStateValueAtom(id));
      return runPanelQuery(get.registry, id, WS_METHODS.silanConfigureMcp, { action: "list" });
    }),
  );

  const configureMcp = createEnvironmentRpcCommand(runtime, {
    label: "silan-configure-mcp",
    tag: WS_METHODS.silanConfigureMcp,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanConfigureMcp, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        if (target.input.action !== "list") registry.refresh(mcpSettingsAtom(target.environmentId));
      }),
  });

  const listCredentials = createEnvironmentRpcCommand(runtime, {
    label: "silan-list-credentials",
    tag: WS_METHODS.silanListCredentials,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanListCredentials, input),
  });

  const listCredentialAudit = createEnvironmentRpcCommand(runtime, {
    label: "silan-list-credential-audit",
    tag: WS_METHODS.silanListCredentialAudit,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanListCredentialAudit, input),
  });

  const credentialsAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      if (
        get(options.configAtom(id))?.silanConversations !== true ||
        !get(listCredentials.permissionAtom(id))
      ) {
        return Effect.never;
      }
      get(sessions.sessionStateValueAtom(id));
      get(credentialsStreamSyncAtom(id));
      get(credentialSequence(id));
      return runPanelQuery(get.registry, id, WS_METHODS.silanListCredentials, {
        scopeMode: "all",
        includeRevoked: true,
      });
    }),
  );

  const credentialAuditFamily = Atom.family((key: string) => {
    const [id, credentialId] = JSON.parse(key) as [EnvironmentId, SilanCredentialId];
    return runtime.atom((get) => {
      if (
        get(options.configAtom(id))?.silanConversations !== true ||
        !get(listCredentialAudit.permissionAtom(id))
      ) {
        return Effect.never;
      }
      get(sessions.sessionStateValueAtom(id));
      get(credentialsStreamSyncAtom(id));
      get(credentialSequence(id));
      return runPanelQuery(get.registry, id, WS_METHODS.silanListCredentialAudit, {
        credentialId,
        limit: 50,
      });
    });
  });

  const credentialAuditAtom = (id: EnvironmentId, credentialId: SilanCredentialId) =>
    credentialAuditFamily(JSON.stringify([id, credentialId]));

  const createCredential = createEnvironmentRpcCommand(runtime, {
    label: "silan-create-credential",
    tag: WS_METHODS.silanCreateCredential,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanCreateCredential, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        registry.refresh(credentialsAtom(target.environmentId));
      }),
  });

  const rotateCredential = createEnvironmentRpcCommand(runtime, {
    label: "silan-rotate-credential",
    tag: WS_METHODS.silanRotateCredential,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRotateCredential, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        registry.refresh(credentialsAtom(target.environmentId));
        registry.refresh(credentialAuditAtom(target.environmentId, target.input.credentialId));
      }),
  });

  const updateCredentialScope = createEnvironmentRpcCommand(runtime, {
    label: "silan-update-credential-scope",
    tag: WS_METHODS.silanUpdateCredentialScope,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanUpdateCredentialScope, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        registry.refresh(credentialsAtom(target.environmentId));
        registry.refresh(credentialAuditAtom(target.environmentId, target.input.credentialId));
      }),
  });

  const revokeCredential = createEnvironmentRpcCommand(runtime, {
    label: "silan-revoke-credential",
    tag: WS_METHODS.silanRevokeCredential,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRevokeCredential, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        registry.refresh(credentialsAtom(target.environmentId));
        registry.refresh(credentialAuditAtom(target.environmentId, target.input.credentialId));
      }),
  });

  const forkConversation = createEnvironmentRpcCommand(runtime, {
    label: "silan-fork-conversation",
    tag: WS_METHODS.silanForkConversation,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanForkConversation, input),
    onSuccess: onMutation,
  });

  const canFork = Atom.family((id: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(options.configAtom(id))?.silanConversationFork === true &&
        get(forkConversation.permissionAtom(id)),
    ),
  );

  const appendUserMessage = createEnvironmentRpcCommand(runtime, {
    label: "silan-append-user-message",
    tag: WS_METHODS.silanAppendUserMessage,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanAppendUserMessage, input),
    onSuccess: onMutation,
  });

  const editAndResendLastMessage = createEnvironmentRpcCommand(runtime, {
    label: "silan-edit-and-resend-last-message",
    tag: WS_METHODS.silanEditAndResendLastMessage,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanEditAndResendLastMessage, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) => {
          const detail = state.details.get(result.conversation.id);
          const prunedState =
            detail === undefined
              ? state
              : {
                  ...state,
                  details: new Map(state.details).set(result.conversation.id, {
                    ...detail,
                    messages: detail.messages.filter(
                      (entry) => entry.id !== result.replacedMessageId,
                    ),
                  }),
                };
          return applySilanMutation(prunedState, {
            conversation: result.conversation,
            message: result.message,
          });
        });
      }),
  });

  const listQueue = createEnvironmentRpcCommand(runtime, {
    label: "silan-list-queue",
    tag: WS_METHODS.silanListQueue,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanListQueue, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) =>
          applySilanQueueUpdate(state, target.input.conversationId, result.queuedMessages),
        );
      }),
  });

  const mutateQueue = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-queue",
    tag: WS_METHODS.silanMutateQueue,
    onStart: ({ environmentId, input }, registry) =>
      registry.get(runsFor(environmentId)(input.conversationId)).generation,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateQueue, input),
    onSuccess: (target, registry, result, generation) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) =>
          applySilanQueueMutation(state, target.input.conversationId, result),
        );
        if (result.interruptedRun === undefined || generation === undefined) return;
        const atom = runsFor(target.environmentId)(target.input.conversationId);
        registry.update(atom, (state) =>
          mergeSilanRunsPage(
            state,
            { runs: [result.interruptedRun!], runSequence: result.interruptedRun!.sequence },
            generation,
            false,
          ),
        );
      }),
  });

  const setConversationTitle = createEnvironmentRpcCommand(runtime, {
    label: "silan-set-conversation-title",
    tag: WS_METHODS.silanSetConversationTitle,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanSetConversationTitle, input),
    onSuccess: onMutation,
  });

  const refreshWorkScope = (
    environmentId: EnvironmentId,
    conversationId: SilanConversationId,
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      registry.refresh(workFamily(conversationKey(environmentId, conversationId)));
      registry.refresh(environmentWorksQueryAtom(environmentId));
    });

  const refreshWorkConversation = (
    target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly conversationId: SilanConversationId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) => refreshWorkScope(target.environmentId, target.input.conversationId, registry);

  const approveWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-approve-work",
    tag: WS_METHODS.silanApproveWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanApproveWork, input),
    onSuccess: refreshWorkConversation,
  });

  const revokeWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-revoke-work",
    tag: WS_METHODS.silanRevokeWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRevokeWork, input),
    onSuccess: refreshWorkConversation,
  });

  const startWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-start-work",
    tag: WS_METHODS.silanStartWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanStartWork, input),
    onSuccess: refreshWorkConversation,
  });

  const cancelWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-cancel-work",
    tag: WS_METHODS.silanCancelWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanCancelWork, input),
    onSuccess: refreshWorkConversation,
  });

  const acceptWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-accept-work",
    tag: WS_METHODS.silanAcceptWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanAcceptWork, input),
    onSuccess: refreshWorkConversation,
  });

  const rejectWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-reject-work",
    tag: WS_METHODS.silanRejectWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRejectWork, input),
    onSuccess: refreshWorkConversation,
  });

  const listWorkFileSnapshots = createEnvironmentRpcCommand(runtime, {
    label: "silan-list-work-file-snapshots",
    tag: WS_METHODS.silanListWorkFileSnapshots,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanListWorkFileSnapshots, input),
  });

  const restoreWorkFiles = createEnvironmentRpcCommand(runtime, {
    label: "silan-restore-work-files",
    tag: WS_METHODS.silanRestoreWorkFiles,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRestoreWorkFiles, input),
    onSuccess: (target, registry, result) =>
      refreshWorkScope(target.environmentId, result.work.conversationId, registry),
  });

  const readWorkDiff = createEnvironmentRpcCommand(runtime, {
    label: "silan-read-work-diff",
    tag: WS_METHODS.silanReadWorkDiff,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanReadWorkDiff, input),
  });

  const rebaseWork = createEnvironmentRpcCommand(runtime, {
    label: "silan-rebase-work",
    tag: WS_METHODS.silanRebaseWork,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanRebaseWork, input),
    onSuccess: (target, registry, result) =>
      refreshWorkScope(target.environmentId, result.work.conversationId, registry),
  });

  const mergeWorkFastForward = createEnvironmentRpcCommand(runtime, {
    label: "silan-merge-work-fast-forward",
    tag: WS_METHODS.silanMergeWorkFastForward,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanMergeWorkFastForward, input),
    onSuccess: (target, registry, result) =>
      refreshWorkScope(target.environmentId, result.work.conversationId, registry),
  });

  const runWorkGateRpc = createEnvironmentRpcCommand(runtime, {
    label: "silan-run-work-gate",
    tag: WS_METHODS.silanRunWorkGate,
    execute: (
      input: import("@t3tools/contracts/silan/work").SilanRunWorkGateInput,
      _registry,
      id,
    ) => requestSilan(id, WS_METHODS.silanRunWorkGate, input),
    onSuccess: (target, registry, result) =>
      refreshWorkScope(target.environmentId, result.work.conversationId, registry),
  });

  const runWorkGate = {
    ...runWorkGateRpc,
    run: (registry: AtomRegistry.AtomRegistry, target: Parameters<typeof runWorkGateRpc.run>[1]) =>
      Effect.filterOrFail(
        runWorkGateRpc.run(registry, target),
        (result): result is import("@t3tools/contracts/silan/work").SilanRunWorkGateResult =>
          "receipt" in result,
        () =>
          new EnvironmentRpcUnavailableError({
            environmentId: target.environmentId,
            message: "The environment did not return a gate receipt.",
          }),
      ),
  };

  const listMemoryTransitions = createEnvironmentRpcCommand(runtime, {
    label: "silan-list-memory-transitions",
    tag: WS_METHODS.silanListMemoryTransitions,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanListMemoryTransitions, input),
  });

  const refreshBotRoster = (
    target: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      registry.refresh(botRosterAtom(target.environmentId));
    });

  const mutateBot = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-bot",
    tag: WS_METHODS.silanMutateBot,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateBot, input),
    onSuccess: refreshBotRoster,
  });

  const mutateBotCategory = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-bot-category",
    tag: WS_METHODS.silanMutateBotCategory,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateBotCategory, input),
    onSuccess: refreshBotRoster,
  });

  const mutateBotGroup = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-bot-group",
    tag: WS_METHODS.silanMutateBotGroup,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateBotGroup, input),
    onSuccess: refreshBotRoster,
  });

  const setProjectGovernance = createEnvironmentRpcCommand(runtime, {
    label: "silan-set-project-governance",
    tag: WS_METHODS.silanSetProjectGovernance,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanSetProjectGovernance, input),
    onSuccess: refreshBotRoster,
  });

  const stopBot = createEnvironmentRpcCommand(runtime, {
    label: "silan-stop-bot",
    tag: WS_METHODS.silanStopBot,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanStopBot, input),
    onSuccess: refreshBotRoster,
  });

  const decideBotRequest = createEnvironmentRpcCommand(runtime, {
    label: "silan-decide-bot-request",
    tag: WS_METHODS.silanDecideBotRequest,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanDecideBotRequest, input),
    onSuccess: refreshBotRoster,
  });

  const setConversationSpace = createEnvironmentRpcCommand(runtime, {
    label: "silan-set-conversation-space",
    tag: WS_METHODS.silanSetConversationSpace,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanSetConversationSpace, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) =>
          applySilanMutation(state, { conversation: result.conversation }),
        );
      }),
  });

  const refreshSpaceQueries = (
    environmentId: EnvironmentId,
    registry: AtomRegistry.AtomRegistry,
    spaceId: SilanSpaceId,
  ) => {
    registry.refresh(spacesFamily(JSON.stringify([environmentId, null])));
    registry.refresh(mountableProjectsFamily(JSON.stringify([environmentId, null])));
    registry.refresh(spaceFamily(JSON.stringify([environmentId, spaceId])));
  };

  const mutateSpace = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-space",
    tag: WS_METHODS.silanMutateSpace,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateSpace, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        if (result.boundConversation) {
          const bound = result.boundConversation;
          update(registry, target.environmentId, (state) =>
            applySilanMutation(state, { conversation: bound }),
          );
        }
        refreshSpaceQueries(target.environmentId, registry, result.space.id);
      }),
  });

  const mutateSpaceMount = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-space-mount",
    tag: WS_METHODS.silanMutateSpaceMount,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateSpaceMount, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        refreshSpaceQueries(target.environmentId, registry, result.spaceId);
      }),
  });

  const mutateMemoryEntry = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-memory-entry",
    tag: WS_METHODS.silanMutateMemoryEntry,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanMutateMemoryEntry, input),
  });

  const answerCredentialRequest = createEnvironmentRpcCommand(runtime, {
    label: "silan-answer-credential-request",
    tag: WS_METHODS.silanAnswerCredentialRequest,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanAnswerCredentialRequest, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) =>
          upsertSilanCredentialRequest(state, result.request),
        );
        if (result.credential !== undefined) {
          registry.refresh(credentialsAtom(target.environmentId));
        }
      }),
  });

  const reissueCredentialRequest = createEnvironmentRpcCommand(runtime, {
    label: "silan-reissue-credential-request",
    tag: WS_METHODS.silanReissueCredentialRequest,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanReissueCredentialRequest, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) =>
          upsertSilanCredentialRequest(state, result.request),
        );
      }),
  });

  // Callers pass `reportFailure: false`: the input never holds a secret, but failures stay local.
  const absorbAndScrubMessage = createEnvironmentRpcCommand(runtime, {
    label: "silan-absorb-and-scrub-message",
    tag: WS_METHODS.silanAbsorbAndScrubMessage,
    execute: (input, _registry, id) =>
      requestSilan(id, WS_METHODS.silanAbsorbAndScrubMessage, input),
    onSuccess: (target, registry, result) =>
      Effect.sync(() => {
        if (result.credential !== undefined) {
          registry.refresh(credentialsAtom(target.environmentId));
        }
      }),
  });

  const storeDetectedSecretCommand = createRuntimeCommand(runtime, {
    label: "silan-store-detected-secret",
    execute: Effect.fn("SilanClient.storeDetectedSecret")(function* (
      target: {
        readonly environmentId: EnvironmentId;
        readonly input: StoreDetectedSecretInput;
      },
      registry,
    ) {
      const { draft, match } = target.input;
      if (match.start < 0 || match.end <= match.start || match.end > draft.length) {
        return yield* new SilanCredentialError({ reason: "invalidInput" });
      }
      const rawValue = draft.slice(match.start, match.end);
      if (rawValue.length === 0) {
        return yield* new SilanCredentialError({ reason: "invalidInput" });
      }
      const name = (target.input.name ?? match.label).trim() || match.label;
      const envVarName =
        target.input.envVarName !== undefined
          ? target.input.envVarName
          : match.suggestedEnvVar !== null && isCredentialEnvVarName(match.suggestedEnvVar)
            ? match.suggestedEnvVar
            : null;
      const created = yield* createCredential.run(registry, {
        environmentId: target.environmentId,
        input: {
          name,
          ...(target.input.slug === undefined ? {} : { slug: target.input.slug }),
          spaceId: target.input.spaceId ?? null,
          serviceKind: target.input.serviceKind ?? match.serviceKind,
          envVarName,
          source: { kind: "local" as const, value: rawValue },
          ...(target.input.allowedTargets === undefined
            ? {}
            : { allowedTargets: target.input.allowedTargets }),
          ...(target.input.usagePolicy === undefined
            ? {}
            : { usagePolicy: target.input.usagePolicy }),
        },
      });
      const referenceText = formatCredentialReference(created.credential);
      return {
        credential: created.credential,
        referenceText,
        nextDraft: substituteDetectedSecret(draft, match, referenceText),
      } satisfies StoreDetectedSecretResult;
    }),
  });
  const storeDetectedSecret = {
    ...storeDetectedSecretCommand,
    requiredScopes: createCredential.requiredScopes,
    permissionAtom: createCredential.permissionAtom,
  };

  const stopRun = createEnvironmentRpcCommand(runtime, {
    label: "silan-stop-run",
    tag: WS_METHODS.silanStopRun,
    onStart: ({ environmentId, input }, registry) =>
      registry.get(runsFor(environmentId)(input.conversationId)).generation,
    execute: (input, _registry, id) => requestSilan(id, WS_METHODS.silanStopRun, input),
    onSuccess: (target, registry, result, generation) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) => applySilanMutation(state, result));
        if (generation === undefined) return;
        const atom = runsFor(target.environmentId)(result.conversation.id);
        registry.update(atom, (state) =>
          mergeSilanRunsPage(
            state,
            { runs: [result.run], runSequence: result.run.sequence },
            generation,
            false,
          ),
        );
      }),
  });

  const accessAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const status = resolveSilanReadiness(
        get(options.phaseAtom(id)),
        get(options.configAtom(id)),
        "allowed",
      );
      if (status !== "ready") return status;
      const session = get(sessions.sessionStateAtom(id));
      if (session._tag === "Failure") {
        return sessionDeniesScope(session, SILAN_OWNER_CLIENT_SCOPES[0])
          ? "access-denied"
          : "offline";
      }
      if (session._tag === "Initial" || session.waiting) return "loading";
      return get(createConversation.permissionAtom(id)) && get(appendUserMessage.permissionAtom(id))
        ? "ready"
        : "access-denied";
    }),
  );

  const modelConfigured = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const config = get(options.configAtom(id));
      return config !== null && silanModelConfigured(config);
    }),
  );
  const readinessAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const status = get(accessAtom(id));
      return status === "ready"
        ? ({ status, modelConfigured: get(modelConfigured(id)) } as const)
        : { status };
    }),
  );

  const streamAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom<unknown, never>((get) => {
      if (get(accessAtom(id)) !== "ready") return Stream.empty;
      const report = (cause: Cause.Cause<unknown>) =>
        Effect.sync(() => get.setSelf(AsyncResult.success(Cause.squash(cause))));
      return followStreamInEnvironment(
        id,
        subscribeDynamic(
          WS_METHODS.silanSubscribe,
          () =>
            Effect.sync(() => {
              const afterSequence = get.registry.get(stateAtom(id)).afterSequence;
              return {
                ...(get.registry.get(understandingCapability(id))
                  ? { includeUnderstanding: true }
                  : {}),
                ...(get.registry.get(memoryCapability(id)) ? { includeMemory: true } : {}),
                ...(get.registry.get(workCapability(id))
                  ? { includeWork: true, includeBots: true }
                  : {}),
                ...(get.registry.get(spacesCapability(id)) ? { includeSpaces: true } : {}),
                ...(get.registry.get(options.configAtom(id))?.silanNotes === true
                  ? { includeNotes: true }
                  : {}),
                ...(get.registry.get(queueCapability(id)) ? { includeQueue: true } : {}),
                ...(afterSequence === undefined ? {} : { afterSequence }),
              };
            }),
          {
            whenSession: (session) =>
              session.initialConfig.pipe(
                Effect.map(hasCapability),
                Effect.orElseSucceed(() => false),
              ),
            onExpectedFailure: report,
            onDefect: report,
          },
        ).pipe(
          Stream.map((event) => {
            const after = get.registry.get(stateAtom(id)).afterSequence;
            if (
              event.type === "notesChanged" &&
              event.environmentId === id &&
              (after === undefined || event.sequence > after)
            ) {
              notes.observeChanges(get.registry, id, event.changes);
            }
            update(get.registry, id, (state) => applySilanEvent(state, event, id));
            return null;
          }),
          Stream.catchCause((cause) => Stream.succeed(Cause.squash(cause))),
        ),
      );
    }),
  );

  // Separate from `stateAtom` readers so `credentialsChanged` updates cannot unmount `streamAtom`.
  const credentialsStreamSyncAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): boolean => {
      if (get(accessAtom(id)) !== "ready") return false;
      get.mount(streamAtom(id));
      return true;
    }),
  );

  const runUpdatesFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return runtime.atom<unknown, never>((get) => {
      const generation = get(runGeneration(id)(conversationId));
      if (
        !get(runCapability(id)) ||
        get(accessAtom(id)) !== "ready" ||
        !get(runBaseline(id)(conversationId))
      )
        return Stream.empty;
      const atom = runsFor(id)(conversationId);
      const report = (cause: Cause.Cause<unknown>) =>
        Effect.sync(() => get.setSelf(AsyncResult.success(Cause.squash(cause))));
      return followStreamInEnvironment(
        id,
        subscribeDynamic(
          WS_METHODS.silanSubscribeRuns,
          () =>
            Effect.sync(() => {
              const { afterSequence } = get.registry.get(atom);
              return {
                conversationId,
                ...(afterSequence === undefined ? {} : { afterSequence }),
              };
            }),
          {
            whenSession: (session) =>
              session.initialConfig.pipe(
                Effect.map((config) => config.silanRuns !== undefined),
                Effect.orElseSucceed(() => false),
              ),
            onExpectedFailure: report,
            onDefect: report,
          },
        ).pipe(
          Stream.map((event) => {
            const state = get.registry.get(atom);
            if (state.generation === generation) {
              const next = applySilanRunEvent(state, event, id, conversationId);
              if (next !== state) get.registry.set(atom, next);
            }
            return null;
          }),
          Stream.catchCause((cause) => Stream.succeed(Cause.squash(cause))),
        ),
      );
    });
  });

  const runStreamErrorFamily = Atom.family((key: string) =>
    Atom.readable(
      (get) => {
        const error = AsyncResult.getOrElse(get(runUpdatesFamily(key)), () => null);
        return isSilanAccessDenied(error) ? "access-denied" : error === null ? null : "failed";
      },
      (refresh) => refresh(runUpdatesFamily(key)),
    ),
  );
  const runStreamError = (id: EnvironmentId) => (conversationId: SilanConversationId) =>
    runStreamErrorFamily(conversationKey(id, conversationId));

  const list = Effect.fn("SilanClient.listConversations")(function* (
    id: EnvironmentId,
    generation: number,
    cursor?: SilanListConversationsInput["cursor"],
  ) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const page = yield* requestSilan(
      id,
      WS_METHODS.silanListConversations,
      cursor ? { cursor } : {},
    );
    update(registry, id, (state) =>
      state.generation === generation && (!cursor || state.conversationCursor === cursor)
        ? mergeSilanConversationPage(state, page, cursor === undefined)
        : state,
    );
  });

  const listAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      const generation = get(generationAtom(id));
      return generation === 0 || get(accessAtom(id)) !== "ready"
        ? Effect.never
        : runInEnvironment(id, list(id, generation));
    }),
  );

  // Separate from `detailsFamily` so generation resets do not unmount and remount `runUpdatesFamily`.
  const runUpdatesSyncFamily = Atom.family((key: string) => {
    const [id] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return Atom.make((get): boolean => {
      if (!get(runCapability(id))) return false;
      get.mount(runUpdatesFamily(key));
      return true;
    });
  });

  const detailsFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return runtime.atom((get) => {
      const generation = get(generationAtom(id));
      const includeRuns = get(runUpdatesSyncFamily(key));
      const includeQueue = get(queueCapability(id));
      const runAtom = runsFor(id)(conversationId);
      const runGen = get(runGeneration(id)(conversationId));
      if (generation === 0 || get(accessAtom(id)) !== "ready") return Effect.never;
      return runInEnvironment(
        id,
        Effect.gen(function* () {
          update(get.registry, id, (state) => beginSilanDetail(state, conversationId));
          const result = yield* requestSilan(id, WS_METHODS.silanGetConversation, {
            conversationId,
            ...(includeRuns ? { includeRuns: true } : {}),
            ...(includeQueue ? { includeQueue: true } : {}),
          });
          const current = get.registry.get(runAtom);
          if (get.registry.get(stateAtom(id)).generation !== generation) return;
          const resetMode = current.generation === runGen ? current.needsPageReset : undefined;
          const next = mergeSilanRunsPage(current, result, runGen, true);
          if (next !== current) get.registry.set(runAtom, next);
          update(get.registry, id, (state) =>
            state.generation === generation ? mergeSilanDetail(state, result, resetMode) : state,
          );
        }),
      );
    });
  });

  const runPanelQuery = <T extends SilanUnaryRpcTag>(
    registry: AtomRegistry.AtomRegistry,
    id: EnvironmentId,
    tag: T,
    input: EnvironmentRpcInput<T>,
  ) =>
    runInEnvironment(
      id,
      requestSilan(id, tag, input).pipe(withEnvironmentRpcPermissions(runtime, registry)),
    );

  const workSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.workSequence),
  );
  const workProgressRefetchFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.workProgressRefetch),
  );
  const workProgressMapFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.workProgress),
  );
  const workProgressItemFamily = Atom.family((key: string) => {
    const [id, conversationId, workId] = JSON.parse(key) as [
      EnvironmentId,
      SilanConversationId,
      SilanWorkId,
    ];
    return Atom.map(workProgressMapFamily(conversationKey(id, conversationId)), (progress) =>
      progress.get(workId),
    );
  });
  const workProgress =
    (id: EnvironmentId) => (conversationId: SilanConversationId) => (workId: SilanWorkId) =>
      workProgressItemFamily(scopedItemKey(id, conversationId, workId));
  const workFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(workSequence(id));
      get(workProgressRefetchFamily(key));
      if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      const runAtom = runsFor(id)(conversationId);
      const runGen = get.registry.get(runAtom).generation;
      return runPanelQuery(get.registry, id, WS_METHODS.silanListWork, { conversationId }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            const current = get.registry.get(runAtom);
            if (current.generation !== runGen) return;
            const next = seedSilanWorkProgress(current, result.works);
            if (next !== current) get.registry.set(runAtom, next);
          }),
        ),
      );
    });
  });

  const botSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.botSequence),
  );
  const botRosterAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      get(generationAtom(id));
      get(botSequence(id));
      if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.silanGetBotRoster, {});
    }),
  );

  const environmentWorksQueryAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      const generation = get(generationAtom(id));
      get(workSequence(id));
      if (generation === 0 || !get(workCapability(id)) || get(accessAtom(id)) !== "ready") {
        return Effect.never;
      }
      return runPanelQuery(get.registry, id, WS_METHODS.silanListWork, {}).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            const byConversation = new Map<SilanConversationId, SilanWork[]>();
            for (const work of result.works) {
              const bucket = byConversation.get(work.conversationId);
              if (bucket) bucket.push(work);
              else byConversation.set(work.conversationId, [work]);
            }
            for (const [conversationId, works] of byConversation) {
              const runAtom = runsFor(id)(conversationId);
              const current = get.registry.get(runAtom);
              const next = seedSilanWorkProgress(current, works);
              if (next !== current) get.registry.set(runAtom, next);
            }
          }),
        ),
      );
    }),
  );

  // Separate from `stateAtom` readers so state updates cannot unmount `streamAtom`
  // or re-enter `listAtom` while its build settles synchronously.
  const environmentWorksSyncAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): boolean => {
      if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return false;
      get.mount(streamAtom(id));
      get.mount(listAtom(id));
      get.mount(environmentWorksQueryAtom(id));
      return true;
    }),
  );

  const emptyEnvironmentWorks: ReadonlyArray<SilanWork> = [];
  const environmentWorksAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<SilanWork> => {
      if (!get(environmentWorksSyncAtom(id))) return emptyEnvironmentWorks;
      const result = get(environmentWorksQueryAtom(id));
      return AsyncResult.isSuccess(result) ? result.value.works : emptyEnvironmentWorks;
    }),
  );

  const spaceSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.spaceSequence),
  );
  const spacesFamily = Atom.family((key: string) => {
    const [id, before] = JSON.parse(key) as [EnvironmentId, number | null];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(spaceSequence(id));
      if (!get(spacesCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.silanListSpaces, {
        includeMounts: true,
        ...(before === null ? {} : { before }),
      });
    });
  });
  const spaceFamily = Atom.family((key: string) => {
    const [id, spaceId] = JSON.parse(key) as [EnvironmentId, SilanSpaceId];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(spaceSequence(id));
      if (!get(spacesCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.silanGetSpace, { spaceId });
    });
  });
  const mountableProjectsFamily = Atom.family((key: string) => {
    const [id, spaceId] = JSON.parse(key) as [EnvironmentId, SilanSpaceId | null];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(spaceSequence(id));
      if (!get(spacesCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(
        get.registry,
        id,
        WS_METHODS.silanListMountableProjects,
        spaceId === null ? {} : { spaceId },
      );
    });
  });

  const memorySequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.memorySequence),
  );
  // Separate from `stateAtom` readers so stream events do not unmount `streamAtom`.
  const memoryReminderSyncAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): boolean => {
      if (!get(memoryCapability(id)) || get(accessAtom(id)) !== "ready") return false;
      get.mount(streamAtom(id));
      return true;
    }),
  );
  const memoryEntriesFamily = Atom.family((key: string) => {
    const [id, params] = JSON.parse(key) as [EnvironmentId, SilanListMemoryEntriesInput];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(memorySequence(id));
      if (!get(memoryCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.silanListMemoryEntries, params);
    });
  });

  const credentialRequestsAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      const generation = get(generationAtom(id));
      if (generation === 0 || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.silanListCredentialRequests, {}).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            update(get.registry, id, (state) =>
              state.generation === generation
                ? mergeSilanCredentialRequests(state, result.requests)
                : state,
            );
          }),
        ),
      );
    }),
  );

  // Separate from `stateAtom` readers so state updates cannot unmount `streamAtom`
  // or re-enter `credentialRequestsAtom` while its build settles synchronously.
  const credentialRequestsSyncAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): boolean => {
      if (get(accessAtom(id)) !== "ready") return false;
      get.mount(streamAtom(id));
      get.mount(credentialRequestsAtom(id));
      return true;
    }),
  );

  const pendingCredentialRequestsAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<SilanCredentialRequestRecord> => {
      if (!get(credentialRequestsSyncAtom(id))) return [];
      return selectPendingSilanCredentialRequests(get(stateAtom(id)));
    }),
  );

  const conversationCredentialRequestsFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
    return Atom.make((get): ReadonlyArray<SilanCredentialRequestRecord> => {
      if (!get(credentialRequestsSyncAtom(id))) return [];
      return selectSilanCredentialRequestsForConversation(get(stateAtom(id)), conversationId);
    });
  });

  const loadMoreConversations = createEnvironmentCommand(runtime, {
    label: "silan-load-more-conversations",
    execute: (_input: undefined, registry, id) =>
      Effect.suspend(() => {
        const { generation, conversationCursor } = registry.get(stateAtom(id));
        return conversationCursor ? list(id, generation, conversationCursor) : Effect.void;
      }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)),
  });

  const loadMoreMessages = createEnvironmentCommand(runtime, {
    label: "silan-load-more-messages",
    execute: Effect.fn("SilanClient.listMessages")(function* (
      conversationId: SilanListMessagesInput["conversationId"],
      registry,
      id,
    ) {
      const state = registry.get(stateAtom(id));
      const cursor = state.details.get(conversationId)?.cursor;
      if (!cursor) return;
      const includeRuns = registry.get(runCapability(id));
      const runAtom = runsFor(id)(conversationId);
      const runGen = registry.get(runAtom).generation;
      const page = yield* requestSilan(id, WS_METHODS.silanListMessages, {
        conversationId,
        cursor,
        ...(includeRuns ? { includeRuns: true } : {}),
      });
      const currentState = registry.get(stateAtom(id));
      const currentRuns = registry.get(runAtom);
      if (
        currentState.generation !== state.generation ||
        currentState.details.get(conversationId)?.cursor !== cursor ||
        (includeRuns && currentRuns.generation !== runGen)
      ) {
        return;
      }
      const next = mergeSilanRunsPage(currentRuns, page, runGen, false);
      if (next !== currentRuns) registry.set(runAtom, next);
      update(registry, id, (latest) => mergeSilanMessagePage(latest, conversationId, page));
    }),
  });

  const loadAroundMessage = createEnvironmentCommand(runtime, {
    label: "silan-load-around-message",
    execute: Effect.fn("SilanClient.getConversationAroundMessage")(function* (
      input: {
        readonly conversationId: SilanConversationId;
        readonly aroundMessageId: SilanMessageId;
      },
      registry,
      id,
    ) {
      const state = registry.get(stateAtom(id));
      const includeRuns = registry.get(runCapability(id));
      const includeQueue = registry.get(queueCapability(id));
      const runAtom = runsFor(id)(input.conversationId);
      const runGen = registry.get(runAtom).generation;
      const result = yield* requestSilan(id, WS_METHODS.silanGetConversation, {
        conversationId: input.conversationId,
        aroundMessageId: input.aroundMessageId,
        ...(includeRuns ? { includeRuns: true } : {}),
        ...(includeQueue ? { includeQueue: true } : {}),
      });
      const currentState = registry.get(stateAtom(id));
      const currentRuns = registry.get(runAtom);
      if (
        currentState.generation !== state.generation ||
        (includeRuns && currentRuns.generation !== runGen)
      ) {
        return;
      }
      const next = mergeSilanRunsPage(currentRuns, result, runGen, false);
      if (next !== currentRuns) registry.set(runAtom, next);
      update(registry, id, (latest) => mergeSilanAroundPage(latest, result));
    }),
  });

  const streamErrorAtom = Atom.family((id: EnvironmentId) =>
    Atom.readable(
      (get) => {
        const error = AsyncResult.getOrElse(get(streamAtom(id)), () => null);
        return isSilanAccessDenied(error) ? "access-denied" : error === null ? null : "failed";
      },
      (refresh) => refresh(streamAtom(id)),
    ),
  );

  return {
    notes,
    notesCapability: Atom.family((id: EnvironmentId) =>
      Atom.make((get) => get(options.configAtom(id))?.silanNotes === true),
    ),
    stateAtom,
    readinessAtom,
    activeRun,
    runBusy,
    latestRun,
    runs: (id: EnvironmentId) => (conversationId: SilanConversationId) =>
      runStructureFamily(conversationKey(id, conversationId)),
    runSummary,
    runText,
    runLiveReasoning,
    runActiveTools,
    conversationTitle,
    runStreamError,
    sessionAtom: sessions.sessionStateValueAtom,
    streamErrorAtom,
    listAtom,
    detailAtom: (id: EnvironmentId, conversationId: SilanConversationId) =>
      detailsFamily(conversationKey(id, conversationId)),
    understandingCapability,
    workCapability,
    workAtom: (id: EnvironmentId, conversationId: SilanConversationId) =>
      workFamily(conversationKey(id, conversationId)),
    environmentWorksAtom,
    workProgress,
    approveWork,
    revokeWork,
    startWork,
    cancelWork,
    acceptWork,
    rejectWork,
    listWorkFileSnapshots,
    restoreWorkFiles,
    readWorkDiff,
    rebaseWork,
    mergeWorkFastForward,
    runWorkGate,
    ...workOperations,
    workValidationProgress,
    botsCapability: workCapability,
    botRosterAtom,
    mutateBot,
    mutateBotCategory,
    mutateBotGroup,
    setProjectGovernance,
    stopBot,
    decideBotRequest,
    spacesCapability,
    spacesAtom: (id: EnvironmentId, before: number | null = null) =>
      spacesFamily(JSON.stringify([id, before])),
    spaceAtom: (id: EnvironmentId, spaceId: SilanSpaceId) =>
      spaceFamily(JSON.stringify([id, spaceId])),
    mountableProjectsAtom: (id: EnvironmentId, spaceId: SilanSpaceId | null = null) =>
      mountableProjectsFamily(JSON.stringify([id, spaceId])),
    setConversationSpace,
    mutateSpace,
    mutateSpaceMount,
    memoryCapability,
    memoryReminderSyncAtom,
    memoryEntriesAtom: (id: EnvironmentId, params: SilanListMemoryEntriesInput = {}) =>
      memoryEntriesFamily(JSON.stringify([id, params])),
    listMemoryTransitions,
    mutateMemoryEntry,
    credentialRequestsAtom,
    pendingCredentialRequestsAtom,
    conversationCredentialRequestsAtom: (id: EnvironmentId, conversationId: SilanConversationId) =>
      conversationCredentialRequestsFamily(conversationKey(id, conversationId)),
    answerCredentialRequest,
    reissueCredentialRequest,
    absorbAndScrubMessage,
    storeDetectedSecret,
    createConversation,
    forkConversation,
    configureMcp,
    mcpSettingsAtom,
    credentialsAtom,
    credentialAuditAtom,
    listCredentials,
    listCredentialAudit,
    createCredential,
    rotateCredential,
    updateCredentialScope,
    revokeCredential,
    canFork,
    queueCapability,
    queuedMessages,
    listQueue,
    mutateQueue,
    appendUserMessage,
    editAndResendLastMessage,
    setConversationTitle,
    stopRun,
    loadMoreConversations,
    loadMoreMessages,
    loadAroundMessage,
  };
}
