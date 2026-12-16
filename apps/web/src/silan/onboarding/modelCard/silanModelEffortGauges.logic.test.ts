import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  STANDARD_FIVE_TIER_EFFORTS,
  applyReasoningOptionChoice,
  findReasoningOptionDescriptor,
  normalizeSilanEffortToFiveTier,
  resolveDescriptorEffortControl,
  resolveEffortPace,
  standardEffortToTierIndex,
} from "./silanModelEffortGauges.logic";

describe("silanModelEffortGauges.logic", () => {
  it("labels the 5 thinking tiers qualitatively instead of fabricated scores", () => {
    const paces = STANDARD_FIVE_TIER_EFFORTS.map((tier) =>
      resolveEffortPace(standardEffortToTierIndex(tier)),
    );
    expect(paces).toEqual(["faster", "faster", "balanced", "deeper", "deeper"]);
    // No numeric quality, latency, or price fields survive on the resolved control.
    const control = resolveDescriptorEffortControl({
      descriptors: [
        {
          id: "effort",
          type: "select",
          label: "Effort",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
      ],
      currentOptions: undefined,
    });
    expect(control?.pace).toBe("deeper");
    expect(Object.keys(control ?? {})).not.toContain("gaugeProfile");
    expect(JSON.stringify(control)).not.toMatch(/\/ 100|×|~\d/u);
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
    expect(afterSelect?.pace).toBe("deeper");
  });
});
