import type {
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  SilanReasoningEffort,
} from "@t3tools/contracts";

export type StandardFiveTierEffort = "none" | "low" | "medium" | "high" | "xhigh";

export const STANDARD_FIVE_TIER_EFFORTS: ReadonlyArray<StandardFiveTierEffort> = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
];

export type EffortGaugeTierIndex = 0 | 1 | 2 | 3 | 4;

/** Honest, qualitative pace for a thinking tier. No fabricated scores, latencies, or prices. */
export type EffortPace = "faster" | "balanced" | "deeper";

export interface EffortCapsuleSegment {
  readonly id: string;
  readonly tierIndex: EffortGaugeTierIndex;
  readonly standardEffort?: StandardFiveTierEffort | undefined;
  readonly rawLabel?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

export interface ResolvedDescriptorEffortControl {
  readonly descriptorId: string;
  readonly activeChoiceId: string;
  readonly activeTierIndex: EffortGaugeTierIndex;
  readonly isExplicitlySelected: boolean;
  readonly segments: ReadonlyArray<EffortCapsuleSegment>;
  readonly pace: EffortPace;
}

type SelectOptionDescriptor = Extract<ProviderOptionDescriptor, { readonly type: "select" }>;

const REASONING_DESCRIPTOR_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoningEffort",
  "reasoning_effort",
  "thinkingLevel",
  "thinking_level",
  "thoughtLevel",
  "thought_level",
  "thinkingEffort",
  "variant",
]);

function clampTierIndex(index: number): EffortGaugeTierIndex {
  const clamped = Math.max(0, Math.min(4, Math.round(index)));
  return clamped as EffortGaugeTierIndex;
}

export function resolveEffortPace(tierIndex: EffortGaugeTierIndex): EffortPace {
  const clamped = clampTierIndex(tierIndex);
  if (clamped <= 1) return "faster";
  if (clamped === 2) return "balanced";
  return "deeper";
}

export function normalizeSilanEffortToFiveTier(
  effort: SilanReasoningEffort | "default" | null | undefined,
  modelId?: string | null | undefined,
): StandardFiveTierEffort {
  if (!effort || effort === "default") {
    const lower = (modelId ?? "").trim().toLowerCase();
    if (/gpt-6|gpt-5|opus|gemini-4|gemini-3|o3|o4|deepseek-r1/.test(lower)) {
      return "high";
    }
    return "medium";
  }
  if (effort === "minimal") return "low";
  return effort;
}

export function standardEffortToTierIndex(effort: StandardFiveTierEffort): EffortGaugeTierIndex {
  const idx = STANDARD_FIVE_TIER_EFFORTS.indexOf(effort);
  return clampTierIndex(idx >= 0 ? idx : 2);
}

function mapChoiceIdToStandardEffort(choiceId: string): StandardFiveTierEffort | null {
  const normalized = choiceId.trim().toLowerCase();
  if (
    normalized === "none" ||
    normalized === "off" ||
    normalized === "disabled" ||
    normalized === "0"
  ) {
    return "none";
  }
  if (
    normalized === "minimal" ||
    normalized === "low" ||
    normalized === "lite" ||
    normalized === "fast"
  ) {
    return "low";
  }
  if (
    normalized === "medium" ||
    normalized === "med" ||
    normalized === "normal" ||
    normalized === "balanced" ||
    normalized === "standard" ||
    normalized === "default"
  ) {
    return "medium";
  }
  if (normalized === "high" || normalized === "deep" || normalized === "think") {
    return "high";
  }
  if (
    normalized === "xhigh" ||
    normalized === "extra_high" ||
    normalized === "extra-high" ||
    normalized === "max" ||
    normalized === "ultra" ||
    normalized === "extreme"
  ) {
    return "xhigh";
  }
  return null;
}

function resolveChoiceTierIndex(
  choiceId: string,
  index: number,
  totalChoices: number,
): EffortGaugeTierIndex {
  const mapped = mapChoiceIdToStandardEffort(choiceId);
  if (mapped !== null) {
    return standardEffortToTierIndex(mapped);
  }
  if (totalChoices <= 1) return 2;
  return clampTierIndex((index / (totalChoices - 1)) * 4);
}

export function findReasoningOptionDescriptor(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): SelectOptionDescriptor | null {
  if (!descriptors || descriptors.length === 0) return null;
  for (const descriptor of descriptors) {
    if (descriptor.type === "select" && descriptor.options.length > 0) {
      if (descriptor.role === "reasoning") return descriptor;
    }
  }
  for (const descriptor of descriptors) {
    if (descriptor.type === "select" && descriptor.options.length > 0) {
      if (REASONING_DESCRIPTOR_IDS.has(descriptor.id)) return descriptor;
    }
  }
  return null;
}

export function resolveDescriptorEffortControl(input: {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined;
  readonly currentOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  readonly modelId?: string | null | undefined;
}): ResolvedDescriptorEffortControl | null {
  const descriptor = findReasoningOptionDescriptor(input.descriptors);
  if (!descriptor) return null;

  const segments: EffortCapsuleSegment[] = descriptor.options.map((choice, idx) => {
    const standard = mapChoiceIdToStandardEffort(choice.id);
    return {
      id: choice.id,
      tierIndex: resolveChoiceTierIndex(choice.id, idx, descriptor.options.length),
      ...(standard ? { standardEffort: standard } : {}),
      rawLabel: choice.label,
      ...(choice.isDefault ? { isDefault: true } : {}),
    };
  });

  if (segments.length === 0) return null;

  const selectedEntry = input.currentOptions?.find(
    (entry) =>
      entry.id === descriptor.id &&
      typeof entry.value === "string" &&
      segments.some((seg) => seg.id === entry.value),
  );

  const fallbackDefaultId =
    (typeof descriptor.currentValue === "string" &&
    segments.some((seg) => seg.id === descriptor.currentValue)
      ? descriptor.currentValue
      : undefined) ??
    segments.find((seg) => seg.isDefault)?.id ??
    segments[Math.min(segments.length - 1, Math.floor(segments.length / 2))]!.id;

  const activeChoiceId =
    typeof selectedEntry?.value === "string" ? selectedEntry.value : fallbackDefaultId;
  const activeSegment = segments.find((seg) => seg.id === activeChoiceId) ?? segments[0]!;

  return {
    descriptorId: descriptor.id,
    activeChoiceId: activeSegment.id,
    activeTierIndex: activeSegment.tierIndex,
    isExplicitlySelected: selectedEntry !== undefined,
    segments,
    pace: resolveEffortPace(activeSegment.tierIndex),
  };
}

export function applyReasoningOptionChoice(
  currentOptions: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptorId: string,
  nextChoiceId: string,
): ReadonlyArray<ProviderOptionSelection> {
  const preserved = (currentOptions ?? []).filter((entry) => entry.id !== descriptorId);
  return [...preserved, { id: descriptorId, value: nextChoiceId }];
}
