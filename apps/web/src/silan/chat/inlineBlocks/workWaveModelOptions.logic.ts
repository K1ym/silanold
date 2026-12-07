import {
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  isBotExecutionProviderReady,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type SelectProviderOptionDescriptor,
  type ServerProvider,
  type SilanDelegationSettings,
} from "@t3tools/contracts";
import type {
  SilanDecideWorkInput,
  SilanWork,
  SilanWorkExecutorModelOption,
  SilanWorkExecutorOption,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";

import { formatWorkRunnerName } from "../thinking/WorkApproval.logic";

export interface WorkExecutorCatalogEntry extends SilanWorkExecutorOption {
  readonly displayName: string;
}

export interface WorkDraftModelSelection {
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly model?: string | undefined;
  readonly effortId?: string | undefined;
}

export interface ResolvedWorkModelSelection {
  readonly instanceId: ProviderInstanceId | undefined;
  readonly executorLabel: string | null;
  readonly driver: string | null;
  readonly model: string | undefined;
  readonly modelLabel: string | null;
  readonly models: ReadonlyArray<SilanWorkExecutorModelOption>;
  readonly reasoningDescriptor: SelectProviderOptionDescriptor | null;
  readonly reasoningChoices: ReadonlyArray<ProviderOptionChoice>;
  readonly selectedEffortId: string | null;
  readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
}

export type WorkPostApprovalState =
  | { readonly kind: "queued_to_start" }
  | { readonly kind: "blocked"; readonly reason: string | null }
  | null;

const KNOWN_REASONING_DESCRIPTOR_IDS: ReadonlySet<string> = new Set([
  "reasoningEffort",
  "reasoning_effort",
  "thought_level",
  "effort",
  "thinking",
]);

export function isWorkReasoningDescriptor(
  descriptor: ProviderOptionDescriptor,
): descriptor is SelectProviderOptionDescriptor {
  if (descriptor.type !== "select") return false;
  if (KNOWN_REASONING_DESCRIPTOR_IDS.has(descriptor.id)) return true;
  return isReasoningSelect(descriptor);
}

function resolveDefaultProviderModel(provider: ServerProvider): string | undefined {
  const slug =
    provider.models.find((entry) => entry.isDefault && !entry.isCustom)?.slug ??
    provider.models.find((entry) => entry.isDefault)?.slug ??
    provider.models.find((entry) => !entry.isCustom)?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  const trimmed = slug?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function isExecutorAllowedBySettings(
  settings: Pick<SilanDelegationSettings, "executors"> | undefined,
  instanceId: string,
  allReadyIds: ReadonlyArray<string>,
): boolean {
  const allowList =
    settings?.executors !== undefined && settings.executors.length > 0
      ? settings.executors
      : allReadyIds;
  return allowList.includes(instanceId);
}

export function listWorkModels(
  providers: ReadonlyArray<ServerProvider>,
  delegationSettings?: Pick<SilanDelegationSettings, "executors"> | undefined,
): ReadonlyArray<WorkExecutorCatalogEntry> {
  const allIds = providers.map((provider) => provider.instanceId);
  const ready = providers.filter(
    (provider) =>
      isBotExecutionProviderReady(provider) &&
      isExecutorAllowedBySettings(delegationSettings, provider.instanceId, allIds),
  );
  const rankDriver = (driver: ProviderDriverKind) => (driver === "codex" ? 0 : 1);
  const ordered =
    delegationSettings?.executors && delegationSettings.executors.length > 0
      ? delegationSettings.executors.flatMap((id) =>
          ready.filter((provider) => provider.instanceId === id),
        )
      : ready.toSorted((a, b) => rankDriver(a.driver) - rankDriver(b.driver));

  return ordered.flatMap((provider): ReadonlyArray<WorkExecutorCatalogEntry> => {
    const model = resolveDefaultProviderModel(provider);
    if (!model) return [];
    const defaultEntry = provider.models.find((entry) => entry.slug === model);
    const optionDescriptors = defaultEntry?.capabilities?.optionDescriptors;
    const models: ReadonlyArray<SilanWorkExecutorModelOption> = provider.models.map((entry) => {
      const descriptors = entry.capabilities?.optionDescriptors;
      return {
        slug: entry.slug,
        name: entry.name,
        ...(entry.isDefault ? { isDefault: true } : {}),
        ...(descriptors && descriptors.length > 0 ? { optionDescriptors: descriptors } : {}),
      };
    });
    return [
      {
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName ?? formatWorkRunnerName(provider.instanceId),
        model,
        ...(optionDescriptors && optionDescriptors.length > 0 ? { optionDescriptors } : {}),
        ...(models.length > 0 ? { models } : {}),
      },
    ];
  });
}

export function normalizeWorkExecutorCatalog(
  executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>,
): ReadonlyArray<WorkExecutorCatalogEntry> {
  return executors.map((entry) => ({
    ...entry,
    displayName:
      "displayName" in entry && typeof entry.displayName === "string" && entry.displayName.trim()
        ? entry.displayName
        : formatWorkRunnerName(entry.instanceId),
  }));
}

function findMatchingOptionString(
  selections: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptorId: string,
  allowedIds: ReadonlySet<string>,
): string | null {
  if (!selections || selections.length === 0) return null;
  const exact = selections.find((entry) => entry.id === descriptorId);
  if (exact && typeof exact.value === "string" && allowedIds.has(exact.value)) {
    return exact.value;
  }
  for (const entry of selections) {
    if (
      KNOWN_REASONING_DESCRIPTOR_IDS.has(entry.id) &&
      typeof entry.value === "string" &&
      allowedIds.has(entry.value)
    ) {
      return entry.value;
    }
  }
  return null;
}

function buildValidatedModelOptions(input: {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly baseOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  readonly reasoningDescriptor: SelectProviderOptionDescriptor | null;
  readonly selectedEffortId: string | null;
}): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (input.descriptors.length === 0) return undefined;
  const out: Array<ProviderOptionSelection> = [];
  const seen = new Set<string>();

  if (input.reasoningDescriptor && input.selectedEffortId !== null) {
    seen.add(input.reasoningDescriptor.id);
    out.push({ id: input.reasoningDescriptor.id, value: input.selectedEffortId });
  }

  for (const entry of input.baseOptions ?? []) {
    if (seen.has(entry.id)) continue;
    const descriptor = input.descriptors.find((candidate) => candidate.id === entry.id);
    if (!descriptor) continue;
    if (descriptor.type === "boolean") {
      if (typeof entry.value === "boolean") {
        seen.add(entry.id);
        out.push({ id: entry.id, value: entry.value });
      }
      continue;
    }
    if (KNOWN_REASONING_DESCRIPTOR_IDS.has(descriptor.id) || descriptor.role === "reasoning") {
      continue;
    }
    if (
      typeof entry.value === "string" &&
      descriptor.options.some((choice) => choice.id === entry.value)
    ) {
      seen.add(entry.id);
      out.push({ id: entry.id, value: entry.value });
    }
  }

  return out.length > 0 ? out : undefined;
}

export function resolveWorkModelSelection(input: {
  readonly work: Pick<SilanWork, "options" | "approval" | "delegation">;
  readonly executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>;
  readonly draft?: WorkDraftModelSelection | undefined;
  readonly defaultBotRunner?:
    | {
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
      }
    | undefined;
}): ResolvedWorkModelSelection {
  const catalog = normalizeWorkExecutorCatalog(input.executors);
  const baseOptions =
    input.work.approval?.selectedOptions ??
    input.work.delegation?.options ??
    input.work.options ??
    undefined;

  if (catalog.length === 0) {
    const fallbackInstanceId =
      input.draft?.instanceId ??
      input.work.approval?.selectedInstanceId ??
      input.work.delegation?.instanceId ??
      input.defaultBotRunner?.instanceId;
    const fallbackModel =
      input.draft?.model ??
      input.work.approval?.selectedModel ??
      input.work.delegation?.model ??
      input.defaultBotRunner?.model;
    const fallbackOptions =
      input.draft?.effortId && baseOptions?.length
        ? baseOptions.map((opt) =>
            KNOWN_REASONING_DESCRIPTOR_IDS.has(opt.id)
              ? { id: opt.id, value: input.draft!.effortId! }
              : opt,
          )
        : baseOptions;
    return {
      instanceId: fallbackInstanceId,
      executorLabel: fallbackInstanceId ? formatWorkRunnerName(fallbackInstanceId) : null,
      driver: fallbackInstanceId ?? null,
      model: fallbackModel,
      modelLabel: fallbackModel ?? null,
      models: [],
      reasoningDescriptor: null,
      reasoningChoices: [],
      selectedEffortId: input.draft?.effortId ?? null,
      options: fallbackOptions && fallbackOptions.length > 0 ? fallbackOptions : undefined,
    };
  }

  const findExecutor = (id: ProviderInstanceId | undefined) =>
    id ? catalog.find((entry) => entry.instanceId === id) : undefined;
  const executor =
    findExecutor(input.draft?.instanceId) ??
    findExecutor(input.work.approval?.selectedInstanceId) ??
    findExecutor(input.work.delegation?.instanceId) ??
    findExecutor(input.defaultBotRunner?.instanceId) ??
    catalog[0]!;

  const models: ReadonlyArray<SilanWorkExecutorModelOption> =
    executor.models && executor.models.length > 0
      ? executor.models
      : [
          {
            slug: executor.model,
            name: executor.model,
            isDefault: true,
            ...(executor.optionDescriptors
              ? { optionDescriptors: executor.optionDescriptors }
              : {}),
          },
        ];

  const findModel = (slug: string | undefined) =>
    slug ? models.find((entry) => entry.slug === slug) : undefined;
  const botModelForExecutor =
    input.defaultBotRunner?.instanceId === executor.instanceId
      ? input.defaultBotRunner.model
      : undefined;
  const modelEntry =
    findModel(input.draft?.model) ??
    findModel(input.work.approval?.selectedModel) ??
    findModel(
      input.work.delegation?.instanceId === executor.instanceId
        ? input.work.delegation.model
        : undefined,
    ) ??
    findModel(botModelForExecutor) ??
    findModel(executor.model) ??
    models.find((entry) => entry.isDefault) ??
    models[0]!;

  const descriptors =
    modelEntry.optionDescriptors ??
    (modelEntry.slug === executor.model ? executor.optionDescriptors : undefined) ??
    [];
  const reasoningDescriptor = descriptors.find(isWorkReasoningDescriptor) ?? null;
  const reasoningChoices = reasoningDescriptor
    ? selectableProviderOptionChoices(reasoningDescriptor)
    : [];
  const allowedChoiceIds = new Set<string>(reasoningChoices.map((choice) => choice.id));

  let selectedEffortId: string | null = null;
  if (reasoningDescriptor && reasoningChoices.length > 0) {
    if (input.draft?.effortId && allowedChoiceIds.has(input.draft.effortId)) {
      selectedEffortId = input.draft.effortId;
    } else {
      const inherited = findMatchingOptionString(
        baseOptions,
        reasoningDescriptor.id,
        allowedChoiceIds,
      );
      if (inherited !== null) {
        selectedEffortId = inherited;
      } else if (allowedChoiceIds.has("high")) {
        selectedEffortId = "high";
      } else if (
        reasoningDescriptor.currentValue &&
        allowedChoiceIds.has(reasoningDescriptor.currentValue)
      ) {
        selectedEffortId = reasoningDescriptor.currentValue;
      } else {
        selectedEffortId =
          reasoningChoices.find((choice) => choice.isDefault)?.id ?? reasoningChoices[0]!.id;
      }
    }
  }

  const validatedOptions = buildValidatedModelOptions({
    descriptors,
    baseOptions,
    reasoningDescriptor,
    selectedEffortId,
  });

  return {
    instanceId: executor.instanceId,
    executorLabel: executor.displayName,
    driver: executor.driver,
    model: modelEntry.slug,
    modelLabel: modelEntry.name ?? modelEntry.slug,
    models,
    reasoningDescriptor,
    reasoningChoices,
    selectedEffortId,
    options: validatedOptions,
  };
}

export function buildApproveWorkDecisionInput(input: {
  readonly work: Pick<SilanWork, "id" | "conversationId" | "revision" | "executor">;
  readonly commandId: SilanDecideWorkInput["commandId"];
  readonly selection?: ResolvedWorkModelSelection | undefined;
}): SilanDecideWorkInput {
  const base: SilanDecideWorkInput = {
    conversationId: input.work.conversationId,
    workId: input.work.id,
    expectedRevision: input.work.revision,
    commandId: input.commandId,
  };
  if (input.work.executor.kind !== "t3Provider") {
    return base;
  }
  const selection = input.selection;
  return {
    ...base,
    startImmediately: true,
    ...(selection?.instanceId ? { instanceId: selection.instanceId } : {}),
    ...(selection?.model ? { model: selection.model } : {}),
    ...(selection?.options && selection.options.length > 0 ? { options: selection.options } : {}),
  };
}

export function resolveWorkPostApprovalState(
  work: Pick<SilanWork, "status" | "approval" | "delegation">,
  expired: boolean,
): WorkPostApprovalState {
  if (expired || work.status !== "approved") return null;
  if (work.delegation?.runId !== undefined) return null;
  const autoStart = work.approval?.autoStart;
  if (autoStart?.status === "blocked") {
    return { kind: "blocked", reason: autoStart.reason ?? null };
  }
  if (autoStart?.status === "queued_to_start" && work.delegation === undefined) {
    return { kind: "queued_to_start" };
  }
  if (
    autoStart?.status === "queued_to_start" &&
    work.delegation?.status !== "running" &&
    work.delegation?.status !== "executed" &&
    work.delegation?.status !== "failed" &&
    work.delegation?.status !== "cancelled"
  ) {
    return { kind: "queued_to_start" };
  }
  return null;
}

export function mergeLiveWorkProgress(
  delegationProgress: SilanWorkProgress | undefined,
  streamedEntry:
    | {
        readonly attempt: number;
        readonly progress: SilanWorkProgress;
      }
    | undefined,
  currentAttempt: number | undefined,
): SilanWorkProgress | undefined {
  const live =
    currentAttempt !== undefined && streamedEntry?.attempt === currentAttempt
      ? streamedEntry.progress
      : undefined;
  if (!delegationProgress) return live;
  if (!live) return delegationProgress;
  if (live.revision < delegationProgress.revision) return delegationProgress;
  return {
    ...delegationProgress,
    ...live,
    ...((live.setupStatus ?? delegationProgress.setupStatus)
      ? { setupStatus: (live.setupStatus ?? delegationProgress.setupStatus)! }
      : {}),
    ...((live.activeActivity ?? delegationProgress.activeActivity)
      ? { activeActivity: (live.activeActivity ?? delegationProgress.activeActivity)! }
      : {}),
    ...((live.recentActivities ?? delegationProgress.recentActivities)
      ? { recentActivities: (live.recentActivities ?? delegationProgress.recentActivities)! }
      : {}),
    ...((live.latestThoughtSummary ?? delegationProgress.latestThoughtSummary)
      ? {
          latestThoughtSummary: (live.latestThoughtSummary ??
            delegationProgress.latestThoughtSummary)!,
        }
      : {}),
    ...((live.liveUsage ?? delegationProgress.liveUsage)
      ? { liveUsage: (live.liveUsage ?? delegationProgress.liveUsage)! }
      : {}),
  };
}
