import { describe, expect, it } from "vite-plus/test";

import {
  buildMetroBranchPath,
  buildSmoothAreaSvgPath,
  computeChurnRatio,
  computeDeltaVector,
  computeParetoFrontierSeries,
  computeProportionalSegments,
} from "./silanViz.logic";

describe("silanViz.logic", () => {
  it("normalizes proportional segments and suppresses clipped labels on narrow slices", () => {
    const result = computeProportionalSegments([
      { id: "fmt", label: "Format", weight: 1.1, meta: "1.1s" },
      { id: "type", label: "Typecheck", weight: 14.2, meta: "14.2s" },
      { id: "lint", label: "Lint", weight: 5.5, meta: "5.5s" },
      { id: "test", label: "Unit tests", weight: 31.2, meta: "31.2s" },
    ]);

    expect(result).toHaveLength(4);
    expect(result[0]?.labelDensity).toBe("hidden");
    expect(result[0]?.flexPercent).toBe(4.5);
    expect(result[1]?.labelDensity).toBe("full");
    expect(result[2]?.labelDensity).toBe("meta-only");
    expect(result[3]?.labelDensity).toBe("full");
  });

  it("computes balanced churn percentages including zero-diff fallback", () => {
    expect(computeChurnRatio(0, 0)).toEqual({ addPercent: 50, delPercent: 50 });
    expect(computeChurnRatio(150, 50)).toEqual({ addPercent: 75, delPercent: 25 });
  });

  it("computes directional dumbbell delta vectors on a circular viewBox", () => {
    const gain = computeDeltaVector(0.5, 0.9, 260, 10);
    expect(gain.direction).toBe("up");
    expect(gain.x2).toBeGreaterThan(gain.x1);

    const reduction = computeDeltaVector(0.8, 0.4, 260, 10);
    expect(reduction.direction).toBe("down");
    expect(reduction.minX).toBe(reduction.x2);
  });

  it("builds smooth area and line paths for multi-point spark series", () => {
    const spark = buildSmoothAreaSvgPath([4, 7, 6, 11, 15], 108, 32, 4);
    expect(spark.linePath.startsWith("M 4 ")).toBe(true);
    expect(spark.linePath.includes(" C ")).toBe(true);
    expect(spark.areaPath.endsWith(" Z")).toBe(true);
    expect(spark.endX).toBe(104);
  });

  it("Separates 2D Pareto frontier callout anchors across overlapping multi-model curves", () => {
    const mkPoints = (offset: number) => [
      {
        tierId: "low",
        tierLabel: "Low",
        latencySeconds: 0.9,
        qualityScore: 72 + offset,
        costMultiplierLabel: "1.1x",
      },
      {
        tierId: "high",
        tierLabel: "High",
        latencySeconds: 1.7,
        qualityScore: 86 + offset,
        costMultiplierLabel: "2.0x",
      },
    ];
    const computed = computeParetoFrontierSeries([
      { id: "sol", label: "GPT-6.2", activeTierIndex: 1, strokeColor: "#111", points: mkPoints(3) },
      {
        id: "carbon",
        label: "Gemini 4",
        activeTierIndex: 1,
        strokeColor: "#2F5FA8",
        points: mkPoints(1),
      },
      {
        id: "opus",
        label: "Claude",
        activeTierIndex: 1,
        strokeColor: "#777",
        dashed: true,
        points: mkPoints(0),
      },
    ]);

    expect(computed).toHaveLength(3);
    expect(computed[0]?.labelAnchor).toBe("start");
    expect(computed[1]?.labelAnchor).toBe("end");
    expect(computed[2]?.dashed).toBe(true);
    expect(computed[2]?.labelY).toBeGreaterThan(computed[0]!.labelY);
  });

  it("builds orthogonal-bezier metro branch paths without crossing loops", () => {
    const longLane = buildMetroBranchPath(140, 86, 260, 40);
    expect(longLane.startsWith("M 140 86 C ")).toBe(true);
    expect(longLane.endsWith(" L 260 40")).toBe(true);
  });
});
