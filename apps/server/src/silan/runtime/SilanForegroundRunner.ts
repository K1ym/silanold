import type { SilanMemoryId, SilanRunId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanModelMessage,
  SilanModelToolCall,
  SilanModelToolDefinition,
  SilanRunBudget,
} from "@t3tools/contracts/silan/protocol";
import * as Clock from "effect/Clock";
import type * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  bytes,
  compileSilanContext,
  estimateSilanExchange,
  estimateSilanText,
  formatSilanLocalDateContext,
  silanExchangeBudget,
  silanOutputBudget,
} from "../context/SilanContext.ts";
import type { SilanPrompts } from "../context/SilanPrompts.ts";
import type { SilanExperiences } from "../memory/SilanExperiences.ts";
import type { RunMemoryGuard, SilanMemoryConsolidator } from "../memory/SilanMemoryConsolidator.ts";
import type * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import {
  materializeContextImages,
  type SilanAttachmentServices,
} from "../foundation/SilanAttachments.ts";
import type { SilanJob, SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import type { YieldForWork } from "../execution/SilanWorkerScheduler.ts";
import type { SilanNotes } from "../workspace/SilanNotes.ts";
import { resolveSilanModelWindow, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SILAN_FIRST_OUTPUT_TIMEOUT_MS } from "../model/OpenAIStream.ts";
import type { SilanHooks } from "./SilanHooks.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import {
  buildActorBotSystemAppendix,
  buildMemoryDisclosure,
  buildMentionedCliBotsAppendix,
  buildUpcomingContext,
  createForegroundContextLoader,
  createRoundReasoningRecorder,
  recordInjectedMemoryAccesses,
  seedCredentialContinuationExchange,
  type PreparedSteeringItem,
  type RuntimeRun,
  type RuntimeRunText,
} from "./SilanForegroundContext.ts";
import { appendSurplusCallOutcomes, createRoundToolExecutor } from "./SilanForegroundToolRunner.ts";
import { loadReentryBriefAppendix } from "./SilanReentryBrief.ts";
import {
  evaluateFinalReplyPreflight,
  SILAN_MAX_PREFLIGHT_REPAIRS,
  silanDepthNoticeAppendix,
} from "./SilanMetacogPreflight.ts";
import {
  createRoundExchange,
  materializeSteeringItems,
  recordRoundToolActivity,
} from "./tools/roundExchange.ts";
import {
  addCallUsage,
  BUDGET_REPLY,
  BUDGET_REPLY_ZH,
  buildTruncationRecoveryMessages,
  computeRoundMaxTokens,
  encodeJson,
  FINAL_REPLY_TIMEOUT,
  FINAL_REPLY_TOKENS,
  MAX_ANSWER_BYTES,
  MAX_ROUND_CALLS,
  MAX_RUN_COST_USD,
  MAX_RUN_TOKENS,
  MAX_TOOL_ROUNDS,
  MAX_TRUNCATION_RECOVERIES,
  READ_TOOL_CONCURRENCY,
  resolveFinalizingReasoningEffort,
  runStreamRound,
  selectBudgetReply,
  type CompactedResult,
  type RunUsage,
  type SavedToolResult,
  type ToolResult,
} from "./SilanStreamRound.ts";
import { createSubtaskRunner } from "./SilanSubtaskRunner.ts";
import {
  detectSilanToolIntents,
  discoverSilanToolsTool,
  isLightweightSilanTurn,
  isReadOnlySilanTool,
  materialMetadata,
  parseActivatedToolGroups,
  proposeMcpWriteTool,
  selectSilanRoundTools,
  type SilanToolGroup,
} from "./SilanTools.ts";

const FINAL_REPLY_INSTRUCTION =
  "\nThis turn reached its limit and tools are unavailable. Reply now using the available evidence. Say plainly what you could not finish.";

export interface ForegroundRunnerDeps {
  readonly sql: SqlClient.SqlClient;
  readonly outbox: SilanOutbox["Service"];
  readonly prompts: SilanPrompts["Service"];
  readonly experiences: SilanExperiences["Service"];
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"];
  readonly memoryTemporal: SilanMemoryTemporal["Service"];
  readonly consolidator: SilanMemoryConsolidator["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly digest: Digest.Digest["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly notes: SilanNotes["Service"];
  readonly hooks: SilanHooks["Service"];
  readonly attachmentServices: SilanAttachmentServices;
  readonly usageByRun: Map<SilanRunId, RunUsage>;
  readonly memoryAccessesByRun: Map<SilanRunId, UnifiedMemoryStore.SilanMemoryAccessLogInput[]>;
  readonly memoryGuardByRun: Map<
    SilanRunId,
    {
      readonly guard: RunMemoryGuard;
      readonly authorizedRetractIds: Set<SilanMemoryId>;
    }
  >;
  readonly fenceRunning: (
    job: SilanJob,
    run: RuntimeRun,
  ) => Effect.Effect<SilanOwner, "accessChanged" | SqlError.SqlError>;
}

export function createForegroundRunner(deps: ForegroundRunnerDeps) {
  const {
    sql,
    outbox,
    prompts,
    experiences,
    unifiedMemory,
    memoryTemporal,
    consolidator,
    runs,
    store,
    control,
    digest,
    service,
    notes,
    hooks,
    attachmentServices,
    usageByRun,
    memoryAccessesByRun,
    memoryGuardByRun,
    fenceRunning,
  } = deps;

  const { loadBasis, pendingSteering, consumeSteering, loadRoundSnapshot, loadRoundSurfaces } =
    createForegroundContextLoader({
      sql,
      outbox,
      unifiedMemory,
      memoryTemporal,
      runs,
      store,
      control,
      service,
      notes,
      fenceRunning,
    });

  const foreground = Effect.fn("SilanRuntime.foreground")(function* (
    job: SilanJob,
    initial: RuntimeRun,
    text: RuntimeRunText,
    binding: SilanModelBinding,
    yieldForWork: YieldForWork,
    resumeForeground: Effect.Effect<void>,
    toolDeadline: number,
  ) {
    let epoch = initial.epoch;
    const signal = yield* control.signal(initial.id);
    const usage: RunUsage = {
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      sawCached: false,
      sawReasoning: false,
      sawCost: false,
      startedAt: yield* Clock.currentTimeMillis,
    };
    usageByRun.set(initial.id, usage);
    const runMemoryAccesses: UnifiedMemoryStore.SilanMemoryAccessLogInput[] = [];
    memoryAccessesByRun.set(initial.id, runMemoryAccesses);
    const runGuard = yield* consolidator.beginRunMemoryGuard(initial, initial.id);
    const authorizedRetractIds = new Set<SilanMemoryId>();
    const authorizeRetraction = (memoryId: SilanMemoryId) => {
      authorizedRetractIds.add(memoryId);
      runGuard.authorizeRetraction(memoryId);
    };
    memoryGuardByRun.set(initial.id, { guard: runGuard, authorizedRetractIds });
    const trackMemoryAccess = (entry: UnifiedMemoryStore.SilanMemoryAccessLogInput) => {
      runMemoryAccesses.push(entry);
    };
    let basis: Effect.Success<ReturnType<typeof loadBasis>> | undefined;
    let materializedBasis: Effect.Success<ReturnType<typeof materializeContextImages>> | undefined;
    let exchangeEpoch: number | undefined;
    let visibleText = initial.text;
    let partialReply = visibleText;
    let outputBytes = bytes(initial.text);
    let totalReasoningBytes = 0;
    let budgetLimit: SilanRunBudget | undefined;
    let usedTokens = 0;
    let usedCostUsd = 0;
    let truncationRecoveries = 0,
      preflightRepairs = 0;
    let acknowledgedHandoff = false;
    const effectiveSelection = {
      ...binding.selection,
      model: initial.requestedModel ?? binding.selection.model,
    };
    // Reserve one full request for the tools-disabled reply, even on very large models.
    const resolvedWindow =
      binding.resolveContextWindow?.(effectiveSelection.model) ??
      resolveSilanModelWindow(effectiveSelection.model, {
        defaultModel: binding.selection.model,
        contextWindowTokens: binding.contextWindowTokens,
        maxOutputTokens: binding.maxOutputTokens,
        modelContextWindows: binding.modelContextWindows,
      });
    const configuredMaxOutput = resolvedWindow.maxOutputTokens ?? binding.maxOutputTokens;
    const window = Math.min(resolvedWindow.contextWindowTokens, MAX_RUN_TOKENS / 2);
    const firstOutputMs = binding.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS;
    const workTokenBudget = MAX_RUN_TOKENS - window;
    const callCounts = new Map<string, number>();
    const turnCallCounts = new Map<string, number>();
    let memoryCalls = 0;
    let stopTools = false;
    const identicalCallCounts = new Map<string, number>();
    const namedNotes = new Set<SilanWorkObjectId>();
    const workFileReads = new Set<string>();
    const crossSpaceApprovedIds = new Set<SilanMemoryId>();
    let hasFoundMaterials = false;
    let hasRunProposedWork = false;
    let hasCreatedNote = false;
    let hasUsedWebSearch = false;
    const seeded = seedCredentialContinuationExchange(initial, partialReply, visibleText);
    let exchange = seeded.exchange;
    const hasSeededCredentialContinuation = seeded.hasSeededCredentialContinuation;
    let needsContinuationSeparator = seeded.needsContinuationSeparator;
    const compacted: CompactedResult[] = [];
    const recalledResults = new Map<string, string>();
    // The material the run is paging through right now; its saved pages stay
    // protected until the model moves on to a different tool.
    let activeMaterial: string | undefined;
    // Compacted ids whose recall finished while the recalled pages are still in
    // context; a second recall gets a short status instead of a duplicate.
    const recallFinished = new Set<string>();
    // Each foreground worker can hand off only one permit at a time.
    const workPermit = yield* Semaphore.make(1);

    const delegateSubtask = createSubtaskRunner({
      binding,
      effectiveSelection,
      requestedReasoningEffort: initial.requestedReasoningEffort,
      signal,
      usage,
      window,
      workTokenBudget,
      getUsedTokens: () => usedTokens,
      addUsedTokens: (delta) => {
        usedTokens += delta;
      },
      getUsedCostUsd: () => usedCostUsd,
      addUsedCostUsd: (delta) => {
        usedCostUsd += delta;
      },
    });

    const activatedToolGroups = new Set<SilanToolGroup>();
    const { resetToolContext, ledger, compactOldest } = createRoundExchange({
      getExchange: () => exchange,
      setExchange: (next) => {
        exchange = next;
      },
      compacted,
      recalledResults,
      identicalCallCounts,
      recallFinished,
      getActiveMaterial: () => activeMaterial,
      clearActiveMaterial: () => {
        activeMaterial = undefined;
      },
      appendPartialReply: (text) => {
        partialReply += text;
      },
    });
    const steered: Effect.Success<ReturnType<typeof pendingSteering>> = [];
    const pushText = Effect.fnUntraced(function* (delta: string, maxBytes: number) {
      const byteLength = bytes(delta);
      if (outputBytes + byteLength > maxBytes) return yield* Effect.fail("budgetExceeded" as const);
      yield* control.pushText(text, delta, byteLength);
      outputBytes += byteLength;
      visibleText += delta;
    });

    for (let iteration = 0; ; iteration += 1) {
      if (!budgetLimit) {
        if ((yield* Clock.currentTimeMillis) >= toolDeadline) budgetLimit = "wallClock";
        else if (iteration >= MAX_TOOL_ROUNDS) budgetLimit = "toolRounds";
      }
      const finalizing = stopTools || budgetLimit !== undefined;
      const {
        contextBasis,
        conversation,
        actorBotProfile,
        actorSkillNoteSections,
        botMemoryActor,
        disclosure,
        upcomingItems,
        workingDefaults,
        hasConversationWork,
        workLedger,
        hasConversationNote,
        hasPersistedFoundMaterials,
      } = yield* loadRoundSnapshot(job, initial, epoch, basis, hasFoundMaterials);
      const actorRole = actorBotProfile
        ? {
            kind: "bot" as const,
            canWriteNotes: actorBotProfile.canWriteNotes,
            canProposeSelfWork: actorBotProfile.bot.defaultRunner.kind === "codingCli",
          }
        : undefined;
      if (hasPersistedFoundMaterials) hasFoundMaterials = true;
      const rebuilt = basis !== contextBasis;
      if (rebuilt && basis) {
        partialReply = visibleText;
        if (exchangeEpoch !== contextBasis.epoch) {
          resetToolContext();
        }
      }
      basis = contextBasis;
      if (rebuilt || !materializedBasis) {
        materializedBasis = yield* materializeContextImages(attachmentServices, {
          currentText: contextBasis.input,
          currentAttachments: contextBasis.attachments,
          currentMaterialNames: new Set(contextBasis.materials.map(({ name }) => name)),
          recent: contextBasis.recent,
        });
      }
      const resolvedBasis = materializedBasis;
      epoch = basis.epoch;
      const run = { ...initial, epoch };
      exchangeEpoch = basis.epoch;
      if (iteration === 0 && initial.origin === "user" && !initial.recovered) {
        const spoken = yield* service
          .resolveRunSpokenControl(job, run, { text: contextBasis.input })
          .pipe(
            Effect.catchTags({
              SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
            }),
          );
        if (spoken !== undefined) {
          yield* pushText(spoken.receipt, MAX_ANSWER_BYTES);
          return {};
        }
      }
      const {
        nowMs,
        externalTools,
        proposableWrites,
        canProposeWrite,
        availableBots,
        currentGroup,
        nowSurface,
        currentSpace,
        availableCredentials,
        hasAvailableExecutors,
        webSearchCredential,
      } = yield* loadRoundSurfaces(job, run, conversation, contextBasis, finalizing);
      const externalByName = new Map(externalTools.map((tool) => [tool.name, tool]));
      const externalToolDefs = externalTools.map(
        ({ name, parameters, category, description, label }) => ({
          name,
          parameters,
          ...(category === "write"
            ? { description: `${label} (requires user approval). ${description}` }
            : {}),
        }),
      );
      const systemAppendix =
        (iteration === 0
          ? yield* loadReentryBriefAppendix(sql, run, contextBasis.previousUserMessageAt, nowMs)
          : "") + silanDepthNoticeAppendix(conversation.messageCount);
      const contextStartedAt = yield* Clock.currentTimeMillis;
      const effectiveOutputCap = finalizing
        ? Math.min(FINAL_REPLY_TOKENS, configuredMaxOutput ?? FINAL_REPLY_TOKENS)
        : silanOutputBudget(window, configuredMaxOutput);
      const contextMaxOutput = finalizing ? effectiveOutputCap : configuredMaxOutput;
      type PreparedSteering = PreparedSteeringItem<
        Effect.Success<ReturnType<typeof pendingSteering>>[number]
      >;
      const memoryDisclosure = buildMemoryDisclosure(disclosure, currentSpace);
      const upcoming = buildUpcomingContext(upcomingItems);
      const compile = (pending: ReadonlyArray<PreparedSteering>) => {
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
                hasWebSearchCredential: webSearchCredential !== undefined,
                hasActiveBots: availableBots.length > 0 || actorBotProfile?.bot.skillNoteId != null,
                intents: detectSilanToolIntents(
                  contextBasis.input,
                  ...steered.map((item) => item.input),
                ),
                activatedGroups: activatedToolGroups,
                lightweightTurn:
                  steer.length === 0 &&
                  (contextBasis.attachments?.length ?? 0) === 0 &&
                  !hasSeededCredentialContinuation &&
                  isLightweightSilanTurn(contextBasis.input),
                ...(actorRole ? { actorRole } : {}),
              }),
              ...(canProposeWrite ? [proposeMcpWriteTool] : []),
              ...externalToolDefs,
            ];
        const compiled = compileSilanContext({
          ...contextBasis,
          ...(workLedger === undefined ? {} : { workLedger }),
          input: resolvedBasis.input,
          ...(resolvedBasis.inputImages.length > 0
            ? { inputImages: resolvedBasis.inputImages }
            : {}),
          recent: resolvedBasis.recent,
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
          ...(currentSpace ? { currentSpace } : {}),
          ...(currentGroup ? { currentGroup } : {}),
          system: {
            ...prompts.system,
            content:
              prompts.system.content +
              (actorBotProfile
                ? buildActorBotSystemAppendix(actorBotProfile, actorSkillNoteSections)
                : buildMentionedCliBotsAppendix(contextBasis.botMentions, availableBots)) +
              (finalizing ? FINAL_REPLY_INSTRUCTION : "") +
              systemAppendix,
          },
          memoryDisclosure,
          ...(upcoming.length > 0 ? { upcoming } : {}),
          workingDefaults,
          ...(initial.recovered ? { recovered: initial.recovered } : {}),
          tools: roundTools,
          availableBots,
          ...(availableCredentials.length > 0 ? { availableCredentials } : {}),
          clock: formatSilanLocalDateContext(nowMs, contextBasis.timeZone),
          ...(nowSurface === undefined ? {} : { nowSurface }),
          externalMcpTools: externalTools.map(
            ({ name, label, description, approvedArguments }) => ({
              name,
              label,
              description,
              ...(approvedArguments === undefined ? {} : { approvedArguments }),
            }),
          ),
          proposableMcpWrites: proposableWrites,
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
      };
      const { context, roundTools, selected, timeRemaining } = yield* control.synchronizeText(
        outbox.transaction(
          Effect.gen(function* () {
            yield* fenceRunning(job, run);
            const selected: PreparedSteering[] = yield* materializeSteeringItems(
              attachmentServices,
              yield* pendingSteering(run),
              resolvedBasis,
            );
            const exchangeSize = () =>
              exchange.reduce(
                (size, group) => size + ("estimatedSize" in group ? group.estimatedSize : 0),
                estimateSilanExchange(ledger()),
              );
            let context;
            let roundTools: ReadonlyArray<SilanModelToolDefinition> = [];
            while (true) {
              const fits = exchangeSize() <= silanExchangeBudget(window);
              if (!fits && compactOldest(iteration)) continue;
              if (!fits && !finalizing) break;
              const built = compile(selected);
              if (built) {
                context = built.context;
                roundTools = built.tools;
                break;
              }
              if (compactOldest(iteration)) continue;
              if (!selected.length) break;
              selected.pop();
            }
            const timeRemaining = toolDeadline - (yield* Clock.currentTimeMillis);
            text.sequence = yield* runs.position(run);
            if (rebuilt && context?.compact) {
              yield* outbox.enqueue("summary", run.conversationId, run.id);
            }
            return { context, roundTools, selected, timeRemaining };
          }),
        ),
      );
      const contextAssembledAt = yield* Clock.currentTimeMillis;
      if (context) {
        recordInjectedMemoryAccesses(
          context,
          disclosure,
          run,
          conversation.spaceId ?? null,
          trackMemoryAccess,
        );
      }
      if (rebuilt && context?.compact) yield* outbox.wake("summary");
      const answerStart = visibleText.length;
      const maxTokens = computeRoundMaxTokens({
        finalizing,
        effectiveOutputCap,
        window,
        estimatedInput: context?.estimatedInput,
        workTokenBudget,
        usedTokens,
      });
      const tokenBudgetCapped = !finalizing && workTokenBudget - usedTokens < effectiveOutputCap;
      const roundEffort = finalizing
        ? resolveFinalizingReasoningEffort(
            effectiveSelection.model,
            initial.requestedReasoningEffort ?? binding.reasoningEffort,
          )
        : initial.requestedReasoningEffort;
      const roundEffortProp = roundEffort === undefined ? {} : { reasoningEffort: roundEffort };
      const roundStartedAt = yield* Clock.currentTimeMillis;
      const { pushReasoning, flushRoundReasoning } = createRoundReasoningRecorder({
        control,
        outbox,
        runs,
        job,
        run,
        text,
        round: iteration + 1,
        roundStartedAt,
        getVisibleTextLength: () => visibleText.length,
        getTotalReasoningBytes: () => totalReasoningBytes,
        addTotalReasoningBytes: (delta) => {
          totalReasoningBytes += delta;
        },
      });
      const budgetReplyReserve = Math.max(bytes(BUDGET_REPLY), bytes(BUDGET_REPLY_ZH)) + 2;
      const answer = yield* Effect.gen(function* () {
        if (!finalizing && timeRemaining <= 0) return yield* Effect.fail("wallClock" as const);
        if (!context) return yield* Effect.fail("context" as const);
        if (maxTokens <= 0) return yield* Effect.fail("tokens" as const);
        return yield* control.untilStopped(resumeForeground, signal).pipe(
          Effect.andThen(
            runStreamRound(
              {
                selection: effectiveSelection,
                messages: context.messages,
                ...(finalizing ? {} : { tools: roundTools }),
                maxTokens,
                ...roundEffortProp,
                // The call's first-output cap never outlives the run budget: the
                // outer timeout still resolves the tighter bound as wallClock.
                firstOutputTimeoutMs: Math.min(
                  firstOutputMs,
                  Math.max(1, finalizing ? Duration.toMillis(FINAL_REPLY_TIMEOUT) : timeRemaining),
                ),
              },
              binding,
              signal,
              (delta) =>
                Effect.gen(function* () {
                  yield* flushRoundReasoning();
                  if (usage.firstTextAt === undefined) {
                    usage.firstTextAt = yield* Clock.currentTimeMillis;
                  }
                  if (needsContinuationSeparator) {
                    needsContinuationSeparator = false;
                    const sep = visibleText.endsWith("\n") ? "\n" : "\n\n";
                    yield* pushText(sep, MAX_ANSWER_BYTES - budgetReplyReserve);
                  }
                  yield* pushText(delta, MAX_ANSWER_BYTES - budgetReplyReserve);
                }),
              flushRoundReasoning().pipe(Effect.andThen(control.flushText(text))),
              selected.length === 0
                ? Effect.void
                : consumeSteering(job, run, text, selected).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        identicalCallCounts.clear();
                        steered.push(...selected);
                        exchange.push({
                          messages: selected.map(({ renderedInput, images }): SilanModelMessage =>
                            images.length > 0
                              ? { role: "user", content: renderedInput, images }
                              : { role: "user", content: renderedInput },
                          ),
                        });
                      }),
                    ),
                  ),
              pushReasoning,
            ),
          ),
          Effect.timeoutOrElse({
            duration: finalizing ? FINAL_REPLY_TIMEOUT : Duration.millis(timeRemaining),
            orElse: () => Effect.fail("wallClock" as const),
          }),
          Effect.withSpan("SilanRuntime.generate", {
            attributes: {
              "silan.input_tokens_estimate": context.estimatedInput,
              "silan.context_ms": contextAssembledAt - contextStartedAt,
              "silan.round": iteration + 1,
            },
          }),
        );
      }).pipe(Effect.result);
      yield* flushRoundReasoning();
      if (
        initial.origin === "coordinator_continuation" &&
        !acknowledgedHandoff &&
        Result.isSuccess(answer) &&
        (answer.success.calls.length > 0 || visibleText.slice(answerStart).trim())
      ) {
        yield* outbox.transaction(
          Effect.gen(function* () {
            yield* fenceRunning(job, run);
            yield* runs.consumeCoordinatorEvents(run, run.id);
          }),
        );
        acknowledgedHandoff = true;
      }
      const finishTurn = hooks.emit({ phase: "turnEnd", runId: initial.id, turn: iteration + 1 });
      if (finalizing || Result.isFailure(answer) || !answer.success.calls.length) yield* finishTurn;
      if (finalizing) {
        if (Result.isSuccess(answer)) addCallUsage(usage, answer.success.usage);
        if (Result.isFailure(answer) && answer.failure === "accessChanged")
          return yield* Effect.fail(answer.failure);
        if (Result.isFailure(answer) || !visibleText.slice(answerStart).trim()) {
          const budgetReply = selectBudgetReply(contextBasis.input);
          const fallback = visibleText ? "\n\n" + budgetReply : budgetReply;
          if (outputBytes + bytes(fallback) <= MAX_ANSWER_BYTES)
            yield* pushText(fallback, MAX_ANSWER_BYTES);
        }
        return {
          ...(budgetLimit ? { budgetLimit } : {}),
          truncated: Result.isSuccess(answer) && answer.success.truncated,
        };
      }
      if (Result.isFailure(answer)) {
        switch (answer.failure) {
          case "wallClock":
          case "context":
          case "tokens":
          case "modelEvents":
            budgetLimit = answer.failure;
            break;
          case "budgetExceeded":
            budgetLimit = "output";
            break;
          default:
            return yield* Effect.fail(answer.failure);
        }
        yield* control.flushText(text);
        partialReply += visibleText.slice(answerStart);
        continue;
      }
      const result = answer.success;
      addCallUsage(usage, result.usage);
      usedTokens +=
        result.usage?.totalTokens ??
        Math.ceil((context?.estimatedInput ?? 0) + estimateSilanText(encodeJson(result)));
      usedCostUsd += result.usage?.costUsd ?? 0;
      if (usedCostUsd >= MAX_RUN_COST_USD) budgetLimit = "cost";
      else if (usedTokens >= workTokenBudget || (result.truncated && tokenBudgetCapped)) {
        budgetLimit = "tokens";
      }
      if (budgetLimit) {
        if (result.calls.length) yield* finishTurn;
        yield* control.flushText(text);
        partialReply += visibleText.slice(answerStart);
        continue;
      }
      if (result.truncated) {
        if (truncationRecoveries < MAX_TRUNCATION_RECOVERIES) {
          truncationRecoveries += 1;
          yield* control.flushText(text);
          const roundVisibleText = visibleText.slice(answerStart);
          exchange.push({ messages: buildTruncationRecoveryMessages(roundVisibleText) });
          if (roundVisibleText.trim()) needsContinuationSeparator = false;
          continue;
        }
        if (visibleText.trim()) return { truncated: true };
        yield* control.flushText(text);
        budgetLimit = "output";
        continue;
      }
      truncationRecoveries = 0;
      if (result.calls.length === 0) {
        if (visibleText === initial.text) return yield* Effect.fail("invalidResponse" as const);
        const verdict = evaluateFinalReplyPreflight({
          draft: visibleText.slice(answerStart),
          userInput: contextBasis.input,
          exchange,
          disclosure,
          activeMessageCount: conversation.messageCount,
          priorAssistantStance: contextBasis.recent.find((turn) => turn.text)?.text ?? undefined,
          repairsRemaining: SILAN_MAX_PREFLIGHT_REPAIRS - preflightRepairs,
        });
        if (verdict.kind === "repair") {
          // The draft already streamed and stays visible: the verdict replays it
          // once in the exchange (not again via partialReply) and the repair
          // round appends a correction as a new paragraph, never a second reply.
          preflightRepairs += 1;
          needsContinuationSeparator = true;
          exchange.push({ messages: [...verdict.messages] });
          continue;
        }
        return {};
      }
      yield* control.flushText(text);
      let assistantContent = result.text || null;
      let replayToolMetadata = true;
      const echoedCalls: SilanModelToolCall[] = [];
      const responses: ToolResult[] = [];
      const saved: SavedToolResult[] = [];
      const execute = createRoundToolExecutor({
        sql,
        outbox,
        experiences,
        unifiedMemory,
        memoryTemporal,
        runs,
        store,
        control,
        digest,
        service,
        hooks,
        fenceRunning,
        job,
        initial,
        run,
        text,
        iteration,
        conversation,
        ...(actorRole ? { actorRole } : {}),
        ...(actorBotProfile ? { actorBotProfile } : {}),
        ...(botMemoryActor ? { botMemoryActor } : {}),
        currentSpace,
        webSearchCredential,
        hasUsedWebSearch,
        markHasUsedWebSearch: () => {
          hasUsedWebSearch = true;
        },
        getVisibleTextLength: () => visibleText.length,
        disclosure,
        contextBasisInput: contextBasis.input,
        contextBasisTimeZone: contextBasis.timeZone,
        contextMaterials: contextBasis.materials,
        steered,
        externalByName,
        canProposeWrite,
        callCounts,
        identicalCallCounts,
        checkTurnLimit: (call, key, repeatedWrite, consecutiveReads) => {
          const count = turnCallCounts.get(key) ?? 0;
          if (call.toolName === "saveMemory" && ++memoryCalls > 3) {
            stopTools = true;
            return "memoryWriteLimit";
          }
          if (repeatedWrite || consecutiveReads > 3 || count >= 3) stopTools = true;
          if (count >= 3) return "repeatedIdenticalCall";
          // A third identical read may already have been refused by the consecutive-read guard.
          if (consecutiveReads < 3) turnCallCounts.set(key, count + 1);
          return undefined;
        },
        exchange,
        recallFinished,
        recalledResults,
        namedNotes,
        workFileReads,
        crossSpaceApprovedIds,
        workPermit,
        yieldForWork,
        delegateSubtask,
        trackMemoryAccess,
        authorizeRetraction,
        markHasRunProposedWork: () => {
          hasRunProposedWork = true;
        },
        markHasCreatedNote: () => {
          hasCreatedNote = true;
        },
        markHasFoundMaterials: () => {
          hasFoundMaterials = true;
        },
      });
      const executableCalls = result.calls.slice(0, MAX_ROUND_CALLS);
      const surplusCalls = result.calls.slice(MAX_ROUND_CALLS);
      for (let offset = 0; offset < executableCalls.length;) {
        const first = executableCalls[offset]!;
        let end = offset + 1;
        const isRead = (call: SilanModelToolCall) =>
          isReadOnlySilanTool(call) || externalByName.get(call.toolName)?.category === "read";
        if (isRead(first)) {
          while (end < executableCalls.length && isRead(executableCalls[end]!)) end += 1;
        }
        const remaining = toolDeadline - (yield* Clock.currentTimeMillis);
        if (remaining <= 0) {
          budgetLimit = "wallClock";
          break;
        }
        const batch = yield* control.untilStopped(
          resumeForeground.pipe(
            Effect.andThen(
              Effect.forEach(executableCalls.slice(offset, end), execute, {
                concurrency: READ_TOOL_CONCURRENCY,
              }),
            ),
            Effect.timeoutOption(remaining),
          ),
          signal,
        );
        if (batch._tag === "None") {
          budgetLimit = "wallClock";
          break;
        }
        for (const {
          echoedCall,
          reference,
          nextEpoch,
          preserveExchange,
          response,
          activity,
          redactCall,
        } of batch.value) {
          const materialId =
            echoedCall.toolName === "inspectMaterial" &&
            typeof echoedCall.arguments.materialId === "string"
              ? echoedCall.arguments.materialId
              : undefined;
          const recalled =
            echoedCall.toolName === "recallToolResult" &&
            typeof echoedCall.arguments.id === "string"
              ? echoedCall.arguments.id
              : undefined;
          const openedMemoryRound =
            echoedCall.toolName === "openMemory" || echoedCall.toolName === "readMemoryEvidence"
              ? iteration
              : undefined;
          // Results are applied in call order, so the last paged material wins.
          if (materialId !== undefined) activeMaterial = materialId;
          else if (echoedCall.toolName !== "recallToolResult") activeMaterial = undefined;
          if (recalled !== undefined && response.content.includes('"nextOffset":null')) {
            recallFinished.add(recalled);
          }
          if (redactCall) {
            assistantContent = null;
            replayToolMetadata = false;
          }
          if (activity) {
            yield* recordRoundToolActivity({ control, outbox, runs, job, run, text }, activity);
          }
          // Advance this batch's baseline only for our own committed save. A skipped
          // epoch means another writer also changed the context since the snapshot.
          if (preserveExchange && nextEpoch === run.epoch + 1) {
            run.epoch = nextEpoch;
            epoch = nextEpoch;
            exchangeEpoch = nextEpoch;
          } else if (nextEpoch !== run.epoch) {
            epoch = nextEpoch;
            partialReply = visibleText;
            exchangeEpoch = nextEpoch;
            resetToolContext();
            echoedCalls.length = 0;
            responses.length = 0;
            saved.length = 0;
            assistantContent = null;
          }
          if (echoedCall.toolName === discoverSilanToolsTool.name) {
            for (const group of parseActivatedToolGroups(response.content)) {
              activatedToolGroups.add(group);
            }
          }
          echoedCalls.push(echoedCall);
          responses.push(response);
          saved.push({
            reference,
            content: response.content,
            materialId,
            recalled,
            openedMemoryRound,
          });
        }
        if (epoch !== run.epoch) break;
        offset = end;
      }
      if (!budgetLimit && epoch === run.epoch && surplusCalls.length > 0) {
        const { redactedAny } = yield* appendSurplusCallOutcomes({
          digest,
          iteration,
          surplusCalls,
          echoedCalls,
          responses,
          saved,
        });
        if (redactedAny) {
          assistantContent = null;
          replayToolMetadata = false;
        }
      }
      yield* finishTurn;
      if (!budgetLimit && usedCostUsd >= MAX_RUN_COST_USD) budgetLimit = "cost";
      if (!budgetLimit && usedTokens >= workTokenBudget) budgetLimit = "tokens";
      if (echoedCalls.length > 0) {
        const messages: SilanModelMessage[] = [
          {
            role: "assistant",
            content: assistantContent,
            toolCalls:
              replayToolMetadata && epoch === run.epoch
                ? echoedCalls
                : echoedCalls.map(({ extraContent: _extraContent, ...call }) => call),
            ...(epoch !== run.epoch ||
            echoedCalls.length !== result.calls.length ||
            result.reasoning === undefined
              ? {}
              : { reasoning: result.reasoning }),
          },
          ...responses,
        ];
        exchange.push({ messages, results: saved, estimatedSize: estimateSilanExchange(messages) });
      } else if (budgetLimit) {
        partialReply += visibleText.slice(answerStart);
      }
    }
  });

  return { foreground };
}
