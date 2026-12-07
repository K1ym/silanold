import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  STANDARD_FIVE_TIER_EFFORTS,
  applyReasoningOptionChoice,
  computeLinearEffortGaugeProfile,
  findReasoningOptionDescriptor,
  normalizeSilanEffortToFiveTier,
  resolveDescriptorEffortControl,
  standardEffortToTierIndex,
} from "./silanModelEffortGauges.logic";

describe("silanModelEffortGauges.logic", () => {
  it("computes monotonic 3-column continuous gauge profiles across the 5 thinking tiers", () => {
    const profiles = STANDARD_FIVE_TIER_EFFORTS.map((tier) =>
      computeLinearEffortGaugeProfile("gpt-6.2-sol", standardEffortToTierIndex(tier)),
    );

    expect(profiles.map((p) => p.depthScore)).toEqual([34, 54, 72, 88, 98]);
    expect(profiles.map((p) => p.latencyLabel)).toEqual([
      "~0.6s",
      "~0.9s",
      "~1.4s",
      "~1.9s",
      "~3.8s",
    ]);
    expect(profiles.map((p) => p.costLabel)).toEqual(["0.7×", "1.0×", "1.5×", "2.2×", "3.4×"]);

    const geminiHigh = computeLinearEffortGaugeProfile("gemini-4-carbon", 3);
    const opusHigh = computeLinearEffortGaugeProfile("claude-opus-5.5", 3);
    expect(geminiHigh.latencyPercent).toBeLessThan(opusHigh.latencyPercent);
    expect(opusHigh.depthScore).toBeGreaterThan(geminiHigh.depthScore);
  });

  it("normalizes default and minimal Silan reasoning efforts cleanly to the 5-tier scale", () => {
    expect(normalizeSilanEffortToFiveTier("default", "gpt-6.2-sol")).toBe("high");
    expect(normalizeSilanEffortToFiveTier("default", "qwen-2.5-coder")).toBe("medium");
    expect(normalizeSilanEffortToFiveTier("minimal", "gpt-6.2-sol")).toBe("low");
    expect(normalizeSilanEffortToFiveTier("xhigh", "gpt-6.2-sol")).toBe("xhigh");
  });

  it("resolves provider model optionDescriptors and updates ProviderOptionSelection without clobbering sibling options", () => {
    const descriptors: ReadonlyArray<ProviderOptionDescriptor> = [
      {
        id: "fastMode",
        type: "boolean",
        label: "Fast mode",
        currentValue: false,
      },
      {
        id: "reasoningEffort",
        type: "select",
        role: "reasoning",
        label: "Reasoning effort",
        currentValue: "medium",
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium", isDefault: true },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High" },
        ],
      },
    ];

    expect(findReasoningOptionDescriptor(descriptors)?.id).toBe("reasoningEffort");

    const initial = resolveDescriptorEffortControl({
      descriptors,
      currentOptions: [{ id: "fastMode", value: true }],
      modelId: "gpt-5.4-codex",
    });
    expect(initial).not.toBeNull();
    expect(initial?.activeChoiceId).toBe("medium");
    expect(initial?.activeTierIndex).toBe(2);
    expect(initial?.isExplicitlySelected).toBe(false);

    const updatedOptions = applyReasoningOptionChoice(
      [{ id: "fastMode", value: true }],
      initial!.descriptorId,
      "xhigh",
    );
    expect(updatedOptions).toEqual([
      { id: "fastMode", value: true },
      { id: "reasoningEffort", value: "xhigh" },
    ]);

    const afterSelect = resolveDescriptorEffortControl({
      descriptors,
      currentOptions: updatedOptions,
      modelId: "gpt-5.4-codex",
    });
    expect(afterSelect?.activeChoiceId).toBe("xhigh");
    expect(afterSelect?.activeTierIndex).toBe(4);
    expect(afterSelect?.isExplicitlySelected).toBe(true);
    expect(afterSelect?.gaugeProfile.depthScore).toBe(98);
  });
});
