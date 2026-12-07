import { ProjectId, EnvironmentId } from "@t3tools/contracts";
import {
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTopicContextWindowBreakdown,
  buildTopicMountSelectorOptions,
  formatContextTokenCount,
  inferModelContextWindowTokens,
} from "./topicContextAndMounts.logic";

function makeMount(
  overrides: Omit<Partial<SilanSpaceMount>, "id"> & { id: string },
): SilanSpaceMount {
  const { id, ...rest } = overrides;
  return {
    id: SilanSpaceMountId.make(id),
    environmentId: EnvironmentId.make("env-1"),
    ownerScope: SilanScopeId.make("owner"),
    spaceId: SilanSpaceId.make("space-1"),
    revision: SilanRevision.make(1),
    kind: "project",
    projectId: ProjectId.make("proj-1"),
    label: null,
    isDefault: false,
    sortOrder: 0,
    repoTitle: null,
    workspaceRoot: `/workspace/${id}`,
    status: "ready",
    missing: false,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    ...rest,
  };
}

describe("topicContextAndMounts.logic", () => {
  it("returns empty options for 0 or 1 mounts and marks active mount across multi-mount spaces", () => {
    const first = makeMount({ id: "mount-web", repoTitle: "web-app", isDefault: true });
    const second = makeMount({
      id: "mount-specs",
      label: "architecture-specs",
      workspaceRoot: "/workspace/specs",
    });

    expect(buildTopicMountSelectorOptions([first], first.id)).toEqual([]);

    const options = buildTopicMountSelectorOptions([first, second], second.id);
    expect(options).toEqual([
      {
        mountId: first.id,
        title: "web-app",
        workspaceRoot: "/workspace/mount-web",
        isDefault: true,
        isSelected: false,
        missing: false,
      },
      {
        mountId: second.id,
        title: "architecture-specs",
        workspaceRoot: "/workspace/specs",
        isDefault: false,
        isSelected: true,
        missing: false,
      },
    ]);
  });

  it("computes 4-segment context window breakdown with 75% compression threshold and zero-loss ledger anchor", () => {
    expect(inferModelContextWindowTokens(null, "gpt-6.2-sol")).toBe(400_000);
    expect(inferModelContextWindowTokens(null, "gemini-4-carbon")).toBe(1_000_000);
    expect(inferModelContextWindowTokens(256_000, "gpt-6.2-sol")).toBe(256_000);

    const breakdown = buildTopicContextWindowBreakdown({
      configuredContextWindow: 400_000,
      modelId: "gpt-6.2-sol",
      observedInputTokens: 38_400,
      messageTexts: ["Implement stacked usage chart and linear gauges"],
      memoryTexts: ["Keep 95% monochrome aesthetic and two-layer container ceiling"],
      ledgerTexts: ["Ship v1.3 visual overhaul across usage, blind review, and topic details"],
      hasBoundSpace: true,
    });

    expect(breakdown.contextWindowLimit).toBe(400_000);
    expect(breakdown.totalUsedTokens).toBe(38_400);
    expect(breakdown.remainingTokens).toBe(361_600);
    expect(breakdown.usagePercent).toBe(9.6);
    expect(breakdown.compressionThresholdTokens).toBe(300_000);
    expect(breakdown.isAboveCompressionThreshold).toBe(false);
    expect(breakdown.ledgerAnchorTokens).toBeGreaterThan(640);
    expect(formatContextTokenCount(breakdown.totalUsedTokens)).toBe("38.4k");
    expect(formatContextTokenCount(breakdown.contextWindowLimit)).toBe("400k");
  });
});
