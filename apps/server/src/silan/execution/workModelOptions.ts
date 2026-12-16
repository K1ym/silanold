import {
  DEFAULT_MODEL_BY_PROVIDER,
  isBotExecutionProviderReady,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import type { SilanDelegationSettings } from "@t3tools/contracts/settings";
import {
  SilanWorkError,
  type SilanWorkConfirmedSelection,
  type SilanWorkExecutorModelOption,
  type SilanWorkExecutorOption,
} from "@t3tools/contracts/silan/work";
import { resolveSelectableModel } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { executorAllowed } from "./SilanDelegationScope.ts";

const invalidOptions = (detail: string) =>
  new SilanWorkError({ reason: "invalidModelOptions", detail });

const resolveDefaultModel = (provider: ServerProvider): string | undefined => {
  const configured = DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  const regular = provider.models.filter(
    ({ slug, name }) => !/(?:^|[\s:_/-])(?:free|preview)(?:$|[\s:_/-])/iu.test(`${slug} ${name}`),
  );
  const model =
    regular.find((candidate) => candidate.isDefault)?.slug ??
    regular.find((candidate) => candidate.slug === configured)?.slug ??
    regular.find((candidate) => !candidate.isCustom)?.slug ??
    provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom)?.slug ??
    provider.models.find((candidate) => candidate.isDefault)?.slug ??
    provider.models.find((candidate) => !candidate.isCustom)?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  const trimmed = model?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

const toExecutorModels = (
  provider: ServerProvider,
  selected: string,
): ReadonlyArray<SilanWorkExecutorModelOption> =>
  provider.models.map((entry) => {
    const descriptors = entry.capabilities?.optionDescriptors;
    return {
      slug: entry.slug,
      name: entry.name,
      ...(entry.slug === selected ? { isDefault: true } : {}),
      ...(descriptors && descriptors.length > 0 ? { optionDescriptors: descriptors } : {}),
    };
  });

export const listAvailableWorkExecutors = Effect.fn("SilanWorkModelOptions.listAvailableExecutors")(
  function* (
    execution: SilanExecutionPort.SilanExecutionPort["Service"] | undefined,
    settings: SilanDelegationSettings,
  ): Effect.fn.Return<ReadonlyArray<SilanWorkExecutorOption>> {
    if (!execution) return [];
    const registeredIds = (yield* execution.listProviderAdapterIds()) as
      | ReadonlyArray<ProviderInstanceId>
      | undefined;
    const registeredSet = registeredIds ? new Set<string>(registeredIds) : undefined;
    const rankDriver = (driver: string) => (driver === "codex" ? 0 : 1);

    if (execution.available.providerRegistry) {
      const providers = (yield* execution.listProviders()) ?? [];
      const allIds = registeredIds ?? providers.map((provider) => provider.instanceId);
      const ready = providers.filter(
        (provider) =>
          isBotExecutionProviderReady(provider) &&
          (!registeredSet || registeredSet.has(provider.instanceId)) &&
          executorAllowed(settings, provider.instanceId, allIds),
      );
      const ordered =
        settings.executors && settings.executors.length > 0
          ? settings.executors.flatMap((id) =>
              ready.filter((provider) => provider.instanceId === id),
            )
          : ready.toSorted((a, b) => rankDriver(a.driver) - rankDriver(b.driver));
      return ordered.flatMap((provider): ReadonlyArray<SilanWorkExecutorOption> => {
        const model = resolveDefaultModel(provider);
        if (model === undefined) return [];
        const defaultEntry = provider.models.find((entry) => entry.slug === model);
        const optionDescriptors = defaultEntry?.capabilities?.optionDescriptors;
        const models = toExecutorModels(provider, model);
        return [
          {
            instanceId: provider.instanceId,
            driver: provider.driver,
            model,
            ...(optionDescriptors && optionDescriptors.length > 0 ? { optionDescriptors } : {}),
            ...(models.length > 0 ? { models } : {}),
          },
        ];
      });
    }

    if (execution.available.providerAdapters && registeredIds) {
      const candidateIds =
        settings.executors && settings.executors.length > 0
          ? settings.executors.filter((id) => registeredSet?.has(id))
          : registeredIds;
      const items: Array<SilanWorkExecutorOption> = [];
      for (const instanceId of candidateIds) {
        if (!executorAllowed(settings, instanceId, registeredIds)) continue;
        const driver = yield* execution.getProviderDriver(instanceId).pipe(Effect.option);
        if (Option.isNone(driver)) continue;
        const model = DEFAULT_MODEL_BY_PROVIDER[driver.value]?.trim();
        if (model) items.push({ instanceId, driver: driver.value, model });
      }
      return settings.executors && settings.executors.length > 0
        ? items
        : items.toSorted((a, b) => rankDriver(a.driver) - rankDriver(b.driver));
    }

    return [];
  },
);

export function hasDuplicateWorkModelOptions(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): boolean {
  if (!options || options.length <= 1) return false;
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.id)) return true;
    seen.add(option.id);
  }
  return false;
}

export function workModelOptionsEqual(
  left: ReadonlyArray<ProviderOptionSelection> | undefined,
  right: ReadonlyArray<ProviderOptionSelection> | undefined,
): boolean {
  const a = [...(left ?? [])].toSorted((x, y) => x.id.localeCompare(y.id));
  const b = [...(right ?? [])].toSorted((x, y) => x.id.localeCompare(y.id));
  if (a.length !== b.length) return false;
  return a.every((entry, idx) => entry.id === b[idx]?.id && entry.value === b[idx]?.value);
}

function validateAgainstDescriptors(
  instanceId: ProviderInstanceId,
  model: string,
  options: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): Effect.Effect<ReadonlyArray<ProviderOptionSelection>, SilanWorkError> {
  const seen = new Set<string>();
  const validated: Array<ProviderOptionSelection> = [];
  for (const entry of options) {
    if (seen.has(entry.id)) {
      return Effect.fail(invalidOptions(`Duplicate model option '${entry.id}'.`));
    }
    seen.add(entry.id);
    const descriptor = descriptors.find((candidate) => candidate.id === entry.id);
    if (!descriptor) {
      return Effect.fail(
        invalidOptions(`Option '${entry.id}' is not supported by ${instanceId}/${model}.`),
      );
    }
    if (descriptor.type === "boolean") {
      if (typeof entry.value !== "boolean") {
        return Effect.fail(
          invalidOptions(
            `Option '${entry.id}' for ${instanceId}/${model} expects a boolean value.`,
          ),
        );
      }
      validated.push({ id: entry.id, value: entry.value });
      continue;
    }
    if (typeof entry.value !== "string") {
      return Effect.fail(
        invalidOptions(`Option '${entry.id}' for ${instanceId}/${model} expects a string choice.`),
      );
    }
    const allowed = descriptor.options.some((choice) => choice.id === entry.value);
    if (!allowed) {
      return Effect.fail(
        invalidOptions(
          `Value '${entry.value}' is not supported for option '${entry.id}' on ${instanceId}/${model}.`,
        ),
      );
    }
    validated.push({ id: entry.id, value: entry.value });
  }
  return Effect.succeed(validated);
}

export const validateWorkModelOptions = Effect.fn("SilanWorkModelOptions.validate")(function* (
  execution: SilanExecutionPort.SilanExecutionPort["Service"],
  input: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
  },
): Effect.fn.Return<ReadonlyArray<ProviderOptionSelection> | undefined, SilanWorkError> {
  if (input.options === undefined || input.options.length === 0) return undefined;
  if (!execution.available.providerRegistry) {
    return yield* invalidOptions(
      `Cannot validate model options for ${input.instanceId}/${input.model} without provider capabilities.`,
    );
  }
  const providers = (yield* execution.listProviders()) ?? [];
  const provider = providers.find((entry) => entry.instanceId === input.instanceId);
  if (!provider) {
    return yield* invalidOptions(
      `Provider '${input.instanceId}' capabilities are unavailable for model option validation.`,
    );
  }
  const resolvedSlug =
    provider.models.find((entry) => entry.slug === input.model)?.slug ??
    resolveSelectableModel(provider.driver, input.model, provider.models);
  const modelEntry = resolvedSlug
    ? provider.models.find((entry) => entry.slug === resolvedSlug)
    : undefined;
  const descriptors = modelEntry?.capabilities?.optionDescriptors ?? [];
  return yield* validateAgainstDescriptors(
    input.instanceId,
    input.model,
    input.options,
    descriptors,
  );
});

export function buildConfirmedWorkSelection(input: {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: ReadonlyArray<ProviderOptionSelection> | undefined;
  readonly reportedSelection?: ModelSelection | undefined;
  readonly actualModel?: string | undefined;
}): SilanWorkConfirmedSelection {
  const confirmedOptions =
    input.reportedSelection?.options && input.reportedSelection.options.length > 0
      ? input.reportedSelection.options
      : input.options && input.options.length > 0
        ? input.options
        : undefined;
  return {
    instanceId: input.reportedSelection?.instanceId ?? input.instanceId,
    model: input.actualModel ?? input.reportedSelection?.model ?? input.model,
    ...(confirmedOptions === undefined ? {} : { options: confirmedOptions }),
  };
}
