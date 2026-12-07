import type {
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  SilanReasoningEffort,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { cn } from "../../../lib/utils";
import {
  STANDARD_FIVE_TIER_EFFORTS,
  applyReasoningOptionChoice,
  computeLinearEffortGaugeProfile,
  normalizeSilanEffortToFiveTier,
  resolveDescriptorEffortControl,
  standardEffortToTierIndex,
  type EffortCapsuleSegment,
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
  let gaugeProfile: LinearEffortGaugeProfile;
  let handleSelect: (segmentId: string) => void;

  if (props.mode === "silan") {
    const activeTier = normalizeSilanEffortToFiveTier(props.effort, props.modelId);
    activeId = activeTier;
    segments = STANDARD_FIVE_TIER_EFFORTS.map((tier) => ({
      id: tier,
      tierIndex: standardEffortToTierIndex(tier),
      standardEffort: tier,
    }));
    gaugeProfile = computeLinearEffortGaugeProfile(
      props.modelId,
      standardEffortToTierIndex(activeTier),
    );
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

  return (
    <div data-silan-effort-linear-gauges="" className={cn("flex flex-col gap-3", props.className)}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Thinking tier</T>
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
          {segments.map((segment) => {
            const checked = segment.id === activeId;
            const label = segment.standardEffort
              ? standardTierLabel(segment.standardEffort)
              : (segment.rawLabel ?? segment.id);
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

      <div
        className={cn(
          "grid grid-cols-1 gap-2.5",
          props.compact ? "sm:grid-cols-3 sm:gap-3" : "sm:grid-cols-3 sm:gap-5",
        )}
      >
        <div key="depth" className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground whitespace-nowrap">
              <T>Reasoning depth</T>
            </span>
            <span
              data-silan-mono=""
              data-testid="effort-gauge-depth-val"
              className="text-2xs text-foreground tabular-nums whitespace-nowrap"
            >
              {gaugeProfile.depthScore} / 100
            </span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-xs bg-silan-rail">
            <div
              data-testid="effort-gauge-depth-bar"
              style={{ width: `${gaugeProfile.depthPercent}%` }}
              className="h-full rounded-xs bg-foreground transition-[width] duration-150 ease-drawer"
            />
          </div>
        </div>

        <div key="latency" className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground whitespace-nowrap">
              <T>First-token latency</T>
            </span>
            <span
              data-silan-mono=""
              data-testid="effort-gauge-latency-val"
              className="text-2xs text-foreground tabular-nums whitespace-nowrap"
            >
              {gaugeProfile.latencyLabel}
            </span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-xs bg-silan-rail">
            <div
              data-testid="effort-gauge-latency-bar"
              style={{ width: `${gaugeProfile.latencyPercent}%` }}
              className="h-full rounded-xs bg-muted-foreground transition-[width] duration-150 ease-drawer"
            />
          </div>
        </div>

        <div key="cost" className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground whitespace-nowrap">
              <T>Relative turn cost</T>
            </span>
            <span
              data-silan-mono=""
              data-testid="effort-gauge-cost-val"
              className="text-2xs text-foreground tabular-nums whitespace-nowrap"
            >
              {gaugeProfile.costLabel}
            </span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-xs bg-silan-rail">
            <div
              data-testid="effort-gauge-cost-bar"
              style={{ width: `${gaugeProfile.costPercent}%` }}
              className="h-full rounded-xs bg-muted-foreground/70 transition-[width] duration-150 ease-drawer"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
