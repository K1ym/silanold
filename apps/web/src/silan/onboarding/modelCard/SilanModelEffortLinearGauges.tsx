import type {
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  SilanReasoningEffort,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { SilanEffortFrontierPlot } from "../../../components/silan/viz";
import { cn } from "../../../lib/utils";
import {
  STANDARD_FIVE_TIER_EFFORTS,
  applyReasoningOptionChoice,
  computeLinearEffortGaugeProfile,
  normalizeSilanEffortToFiveTier,
  resolveDescriptorEffortControl,
  standardEffortToTierIndex,
  type EffortCapsuleSegment,
  type EffortGaugeTierIndex,
  type LinearEffortGaugeProfile,
  type StandardFiveTierEffort,
} from "./silanModelEffortGauges.logic";

type SilanEffortLinearGaugesProps =
  | {
      readonly mode: "silan";
      readonly modelId?: string | null | undefined;
      readonly modelTitle?: string | null | undefined;
      readonly effort: SilanReasoningEffort | "default";
      readonly disabled?: boolean | undefined;
      readonly compact?: boolean | undefined;
      readonly className?: string | undefined;
      readonly onEffortChange: (effort: StandardFiveTierEffort) => void;
    }
  | {
      readonly mode: "descriptors";
      readonly modelId?: string | null | undefined;
      readonly modelTitle?: string | null | undefined;
      readonly descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined;
      readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
      readonly disabled?: boolean | undefined;
      readonly compact?: boolean | undefined;
      readonly className?: string | undefined;
      readonly onOptionsChange: (options: ReadonlyArray<ProviderOptionSelection>) => void;
    };

function parseLatencySeconds(label: string, fallbackIndex: number): number {
  const match = /(\d+(?:\.\d+)?)/.exec(label);
  if (match?.[1]) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return [0.7, 1.0, 1.4, 1.9, 3.4][fallbackIndex] ?? 1.6;
}

export function SilanModelEffortLinearGauges(props: SilanEffortLinearGaugesProps) {
  const gt = useGT();

  const standardTierLabel = (tier: StandardFiveTierEffort): string => {
    switch (tier) {
      case "none":
        return gt("Off", { $context: "model thinking effort tier" });
      case "low":
        return gt("Low", { $context: "model thinking effort tier" });
      case "medium":
        return gt("Medium", { $context: "model thinking effort tier" });
      case "high":
        return gt("High", { $context: "model thinking effort tier" });
      case "xhigh":
        return gt("Max", { $context: "model thinking effort tier" });
    }
  };

  let segments: ReadonlyArray<EffortCapsuleSegment>;
  let activeId: string;
  let activeTierIdx: EffortGaugeTierIndex;
  let gaugeProfile: LinearEffortGaugeProfile;
  let handleSelect: (segmentId: string) => void;

  if (props.mode === "silan") {
    const activeTier = normalizeSilanEffortToFiveTier(props.effort, props.modelId);
    activeId = activeTier;
    activeTierIdx = standardEffortToTierIndex(activeTier);
    segments = STANDARD_FIVE_TIER_EFFORTS.map((tier) => ({
      id: tier,
      tierIndex: standardEffortToTierIndex(tier),
      standardEffort: tier,
    }));
    gaugeProfile = computeLinearEffortGaugeProfile(props.modelId, activeTierIdx);
    handleSelect = (segmentId: string) => {
      if (props.disabled) return;
      if ((STANDARD_FIVE_TIER_EFFORTS as ReadonlyArray<string>).includes(segmentId)) {
        props.onEffortChange(segmentId as StandardFiveTierEffort);
      }
    };
  } else {
    const resolved = resolveDescriptorEffortControl({
      descriptors: props.descriptors,
      currentOptions: props.options,
      modelId: props.modelId,
    });
    if (!resolved) return null;
    segments = resolved.segments;
    activeId = resolved.activeChoiceId;
    activeTierIdx = resolved.activeTierIndex;
    gaugeProfile = resolved.gaugeProfile;
    handleSelect = (segmentId: string) => {
      if (props.disabled) return;
      props.onOptionsChange(
        applyReasoningOptionChoice(props.options, resolved.descriptorId, segmentId),
      );
    };
  }

  const ariaGroupLabel = props.modelTitle
    ? gt("{model} thinking tier", { model: props.modelTitle })
    : gt("Thinking tier");

  const seenStandardEfforts = new Set<StandardFiveTierEffort>();
  const segmentLabels = segments.map((segment) => {
    if (segment.standardEffort && !seenStandardEfforts.has(segment.standardEffort)) {
      seenStandardEfforts.add(segment.standardEffort);
      return standardTierLabel(segment.standardEffort);
    }
    return segment.rawLabel ?? segment.id;
  });

  const activeSegmentPosition = Math.max(
    0,
    segments.findIndex((seg) => seg.id === activeId),
  );

  const frontierPoints = segments.map((segment, idx) => {
    const profile = computeLinearEffortGaugeProfile(props.modelId, segment.tierIndex);
    const label = segmentLabels[idx] ?? segment.rawLabel ?? segment.id;
    return {
      tierId: segment.id,
      tierLabel: label,
      latencySeconds: parseLatencySeconds(profile.latencyLabel, idx),
      qualityScore: profile.depthScore,
      costMultiplierLabel: profile.costLabel,
    };
  });

  const displayName =
    (props.modelTitle ?? props.modelId ?? gt("Model")).split("/").pop() ?? "Model";

  return (
    <div
      data-silan-effort-linear-gauges=""
      className={cn("flex flex-col gap-2.5", props.className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Thinking depth</T>
          </span>
          {props.modelTitle ? (
            <>
              <span className="text-muted-foreground/50 select-none">·</span>
              <span data-silan-mono="" className="truncate text-2xs text-muted-foreground">
                {props.modelTitle}
              </span>
            </>
          ) : null}
        </div>

        <div
          role="radiogroup"
          aria-label={ariaGroupLabel}
          className="inline-flex h-7 max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-lg border border-border/70 bg-silan-rail p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {segments.map((segment, segIdx) => {
            const checked = segment.id === activeId;
            const label = segmentLabels[segIdx] ?? segment.rawLabel ?? segment.id;
            return (
              <button
                key={segment.id}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={props.disabled}
                onClick={() => handleSelect(segment.id)}
                className={cn(
                  "inline-flex h-5.5 cursor-pointer items-center rounded-md px-2.5 text-2xs leading-none whitespace-nowrap transition-[background-color,color,transform] duration-150 ease-drawer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-97 disabled:pointer-events-none disabled:opacity-50",
                  checked
                    ? "bg-(--silan-paper) font-medium text-foreground shadow-2xs ring-1 ring-inset ring-border/60"
                    : "bg-transparent font-normal text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {!props.compact && frontierPoints.length >= 2 ? (
        <div className="rounded-xl bg-silan-mist px-3 py-2.5">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-2xs text-muted-foreground">
            <span>
              <T>Quality vs. wait time</T>
            </span>
            <span>
              <T>Higher is sharper · right waits longer</T>
            </span>
          </div>
          <SilanEffortFrontierPlot
            ariaLabel={gt("Quality and response speed across thinking depths")}
            recommendedZoneLabel={gt("Recommended balance")}
            fastAxisLabel={gt("~0.7s (fast)")}
            balancedAxisLabel={gt("~1.9s (balanced)")}
            deepAxisLabel={gt("~3.6s (deep)")}
            series={[
              {
                id: props.modelId ?? "active-model",
                label: displayName,
                activeTierIndex: activeSegmentPosition,
                strokeColor: "var(--silan-action)",
                points: frontierPoints,
              },
            ]}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span>
            <T>Quality</T>
          </span>
          <span
            data-silan-mono=""
            data-testid="effort-gauge-depth-val"
            className="font-medium text-foreground"
          >
            {gaugeProfile.depthScore} / 100
          </span>
        </span>

        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span>
            <T>Response wait</T>
          </span>
          <span
            data-silan-mono=""
            data-testid="effort-gauge-latency-val"
            className="font-medium text-foreground"
          >
            {gaugeProfile.latencyLabel}
          </span>
        </span>

        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span>
            <T>Cost</T>
          </span>
          <span
            data-silan-mono=""
            data-testid="effort-gauge-cost-val"
            className="font-medium text-foreground"
          >
            {gaugeProfile.costLabel}
          </span>
        </span>
      </div>
    </div>
  );
}
