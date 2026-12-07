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

export interface LinearEffortGaugeProfile {
  readonly tierIndex: EffortGaugeTierIndex;
  readonly depthScore: number;
  readonly depthPercent: number;
  readonly latencyLabel: string;
  readonly latencyPercent: number;
  readonly costLabel: string;
  readonly costPercent: number;
}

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
  readonly gaugeProfile: LinearEffortGaugeProfile;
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

type ModelCurveFamily = "fast" | "balanced" | "deep";

const CURVE_PROFILES: Record<
  ModelCurveFamily,
  readonly [
    LinearEffortGaugeProfile,
    LinearEffortGaugeProfile,
    LinearEffortGaugeProfile,
    LinearEffortGaugeProfile,
    LinearEffortGaugeProfile,
  ]
> = {
  fast: [
    {
      tierIndex: 0,
      depthScore: 32,
      depthPercent: 32,
      latencyLabel: "~0.5s",
      latencyPercent: 12,
      costLabel: "0.5×",
      costPercent: 14,
    },
    {
      tierIndex: 1,
      depthScore: 52,
      depthPercent: 52,
      latencyLabel: "~0.8s",
      latencyPercent: 20,
      costLabel: "0.8×",
      costPercent: 22,
    },
    {
      tierIndex: 2,
      depthScore: 70,
      depthPercent: 70,
      latencyLabel: "~1.2s",
      latencyPercent: 32,
      costLabel: "1.2×",
      costPercent: 35,
    },
    {
      tierIndex: 3,
      depthScore: 85,
      depthPercent: 85,
      latencyLabel: "~1.6s",
      latencyPercent: 46,
      costLabel: "1.7×",
      costPercent: 50,
    },
    {
      tierIndex: 4,
      depthScore: 94,
      depthPercent: 94,
      latencyLabel: "~2.9s",
      latencyPercent: 72,
      costLabel: "2.6×",
      costPercent: 76,
    },
  ],
  balanced: [
    {
      tierIndex: 0,
      depthScore: 34,
      depthPercent: 34,
      latencyLabel: "~0.6s",
      latencyPercent: 14,
      costLabel: "0.7×",
      costPercent: 18,
    },
    {
      tierIndex: 1,
      depthScore: 54,
      depthPercent: 54,
      latencyLabel: "~0.9s",
      latencyPercent: 24,
      costLabel: "1.0×",
      costPercent: 28,
    },
    {
      tierIndex: 2,
      depthScore: 72,
      depthPercent: 72,
      latencyLabel: "~1.4s",
      latencyPercent: 38,
      costLabel: "1.5×",
      costPercent: 44,
    },
    {
      tierIndex: 3,
      depthScore: 88,
      depthPercent: 88,
      latencyLabel: "~1.9s",
      latencyPercent: 54,
      costLabel: "2.2×",
      costPercent: 64,
    },
    {
      tierIndex: 4,
      depthScore: 98,
      depthPercent: 98,
      latencyLabel: "~3.8s",
      latencyPercent: 86,
      costLabel: "3.4×",
      costPercent: 92,
    },
  ],
  deep: [
    {
      tierIndex: 0,
      depthScore: 38,
      depthPercent: 38,
      latencyLabel: "~0.8s",
      latencyPercent: 18,
      costLabel: "0.9×",
      costPercent: 24,
    },
    {
      tierIndex: 1,
      depthScore: 58,
      depthPercent: 58,
      latencyLabel: "~1.2s",
      latencyPercent: 30,
      costLabel: "1.3×",
      costPercent: 36,
    },
    {
      tierIndex: 2,
      depthScore: 76,
      depthPercent: 76,
      latencyLabel: "~1.7s",
      latencyPercent: 46,
      costLabel: "1.8×",
      costPercent: 52,
    },
    {
      tierIndex: 3,
      depthScore: 90,
      depthPercent: 90,
      latencyLabel: "~2.5s",
      latencyPercent: 66,
      costLabel: "2.6×",
      costPercent: 76,
    },
    {
      tierIndex: 4,
      depthScore: 97,
      depthPercent: 97,
      latencyLabel: "~4.2s",
      latencyPercent: 92,
      costLabel: "3.8×",
      costPercent: 96,
    },
  ],
};

function clampTierIndex(index: number): EffortGaugeTierIndex {
  const clamped = Math.max(0, Math.min(4, Math.round(index)));
  return clamped as EffortGaugeTierIndex;
}

function classifyModelCurveFamily(modelId: string | null | undefined): ModelCurveFamily {
  const normalized = (modelId ?? "").trim().toLowerCase();
  if (!normalized) return "balanced";
  if (
    /opus|o1|o3-pro|gpt-5-pro|gpt-6.*pro|deepseek-r1|deepseek-reasoner|qwq|reasoner/.test(
      normalized,
    )
  ) {
    return "deep";
  }
  if (/gemini|flash|haiku|mini|nano|lite|fast/.test(normalized)) {
    return "fast";
  }
  return "balanced";
}

export function computeLinearEffortGaugeProfile(
  modelId: string | null | undefined,
  tierIndex: EffortGaugeTierIndex,
): LinearEffortGaugeProfile {
  const family = classifyModelCurveFamily(modelId);
  return CURVE_PROFILES[family][clampTierIndex(tierIndex)]!;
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
    gaugeProfile: computeLinearEffortGaugeProfile(input.modelId, activeSegment.tierIndex),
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
