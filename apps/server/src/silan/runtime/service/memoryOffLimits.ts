import {
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES,
  SILAN_MEMORY_RECORDING_KEYS,
  type SilanMemoryOffLimitsCategory,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { SilanMemoryStore } from "../../memory/SilanMemoryStore.ts";
import type { ServerSettings } from "../../ports/HostPort.ts";

export const readOffLimitsCategoriesFromState = Effect.fn(
  "SilanService.readOffLimitsCategoriesFromState",
)(function* (
  suppressions: ReadonlyArray<{
    readonly scopeKind: string;
    readonly ruleKey: string;
    readonly mode: string;
  }>,
  settingsService: ServerSettings.ServerSettingsService["Service"] | undefined,
) {
  const blocked = new Set<SilanMemoryOffLimitsCategory>();
  for (const s of suppressions) {
    if (s.scopeKind !== "global" || s.mode !== "block") continue;
    for (const cat of SILAN_MEMORY_OFF_LIMITS_CATEGORIES) {
      if (s.ruleKey === SILAN_MEMORY_RECORDING_KEYS[cat]) blocked.add(cat);
    }
  }
  if (settingsService) {
    const current = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    for (const cat of current?.silanMemoryOffLimitsCategories ?? []) blocked.add(cat);
  }
  return SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter((cat) => blocked.has(cat));
});

export const syncOffLimitsSettingsFromSuppressions = Effect.fn(
  "SilanService.syncOffLimitsSettings",
)(function* (
  owner: SilanStore.SilanOwner,
  unifiedMemory: SilanMemoryStore["Service"],
  settingsService: ServerSettings.ServerSettingsService["Service"] | undefined,
) {
  if (!settingsService) return;
  const allBlocks = yield* unifiedMemory.listSuppressions(owner, { mode: "block" });
  const nextCats = SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter((cat) =>
    allBlocks.some(
      (s) => s.scopeKind === "global" && s.ruleKey === SILAN_MEMORY_RECORDING_KEYS[cat],
    ),
  );
  yield* settingsService
    .updateSettings({ silanMemoryOffLimitsCategories: nextCats })
    .pipe(Effect.ignore);
});

export const applyOffLimitsCategories = Effect.fn("SilanService.applyOffLimitsCategories")(
  function* (
    owner: SilanStore.SilanOwner,
    categories: ReadonlyArray<SilanMemoryOffLimitsCategory>,
    cutoff: number,
    unifiedMemory: SilanMemoryStore["Service"],
    settingsService: ServerSettings.ServerSettingsService["Service"] | undefined,
  ) {
    const desired = new Set(categories);
    for (const cat of SILAN_MEMORY_OFF_LIMITS_CATEGORIES) {
      const suppression = {
        scopeKind: "global" as const,
        scopeId: "",
        ruleKey: SILAN_MEMORY_RECORDING_KEYS[cat],
        evidenceCutoffSequence: cutoff,
      };
      if (desired.has(cat)) {
        yield* unifiedMemory.upsertSuppression(owner, { ...suppression, mode: "block" });
      } else {
        yield* unifiedMemory.unblockSuppression(owner, suppression);
      }
    }
    if (settingsService) {
      const ordered = SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter((cat) => desired.has(cat));
      yield* settingsService
        .updateSettings({ silanMemoryOffLimitsCategories: ordered })
        .pipe(Effect.ignore);
    }
  },
);
