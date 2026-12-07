export type SilanVizTone = "neutral" | "subtle" | "cobalt" | "ochre" | "ok" | "danger";

export interface SilanProportionalSegmentInput {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string | undefined;
  readonly weight: number;
  readonly meta?: string | undefined;
  readonly tone?: SilanVizTone | undefined;
}

interface SilanComputedProportionalSegment extends SilanProportionalSegmentInput {
  readonly rawPercent: number;
  readonly flexPercent: number;
  readonly labelDensity: "full" | "meta-only" | "hidden";
}

export function computeProportionalSegments(
  segments: ReadonlyArray<SilanProportionalSegmentInput>,
  minFlexPercent = 4.5,
): ReadonlyArray<SilanComputedProportionalSegment> {
  if (segments.length === 0) return [];
  const total = segments.reduce((sum, item) => sum + Math.max(item.weight, 0), 0);
  const safeTotal = total > 0 ? total : segments.length;

  return segments.map((segment) => {
    const safeWeight = total > 0 ? Math.max(segment.weight, 0) : 1;
    const rawPercent = (safeWeight / safeTotal) * 100;
    const flexPercent = Math.max(rawPercent, minFlexPercent);
    const labelDensity = rawPercent >= 20 ? "full" : rawPercent >= 9 ? "meta-only" : "hidden";
    return {
      ...segment,
      rawPercent,
      flexPercent,
      labelDensity,
    };
  });
}

export function computeChurnRatio(
  additions: number,
  deletions: number,
): { readonly addPercent: number; readonly delPercent: number } {
  const safeAdd = Math.max(0, additions);
  const safeDel = Math.max(0, deletions);
  const total = safeAdd + safeDel;
  if (total === 0) {
    return { addPercent: 50, delPercent: 50 };
  }
  const addPercent = Math.round((safeAdd / total) * 100);
  return {
    addPercent,
    delPercent: 100 - addPercent,
  };
}

interface SilanDeltaVectorGeometry {
  readonly x1: number;
  readonly x2: number;
  readonly minX: number;
  readonly maxX: number;
  readonly direction: "up" | "down" | "flat";
}

export function computeDeltaVector(
  fromRatio: number,
  toRatio: number,
  viewWidth = 260,
  padX = 14,
): SilanDeltaVectorGeometry {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const span = Math.max(1, viewWidth - padX * 2);
  const x1 = Math.round(padX + clamp(fromRatio) * span);
  const x2 = Math.round(padX + clamp(toRatio) * span);
  const direction = x2 > x1 + 1 ? "up" : x2 < x1 - 1 ? "down" : "flat";
  return {
    x1,
    x2,
    minX: Math.min(x1, x2),
    maxX: Math.max(x1, x2),
    direction,
  };
}

interface SilanSmoothAreaGeometry {
  readonly linePath: string;
  readonly areaPath: string;
  readonly endX: number;
  readonly endY: number;
}

export function buildSmoothAreaSvgPath(
  values: ReadonlyArray<number>,
  width = 112,
  height = 32,
  pad = 4,
): SilanSmoothAreaGeometry {
  if (values.length === 0) {
    const midY = Math.round(height / 2);
    return {
      linePath: `M ${pad} ${midY} L ${width - pad} ${midY}`,
      areaPath: `M ${pad} ${midY} L ${width - pad} ${midY} L ${width - pad} ${height - 2} L ${pad} ${height - 2} Z`,
      endX: width - pad,
      endY: midY,
    };
  }
  if (values.length === 1) {
    const midY = Math.round(height / 2);
    return {
      linePath: `M ${pad} ${midY} L ${width - pad} ${midY}`,
      areaPath: `M ${pad} ${midY} L ${width - pad} ${midY} L ${width - pad} ${height - 2} L ${pad} ${height - 2} Z`,
      endX: width - pad,
      endY: midY,
    };
  }

  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal || 1;
  const usableW = width - pad * 2;
  const usableH = height - pad * 2 - 2;

  const coords = values.map((v, idx) => {
    const x = Number((pad + (idx / (values.length - 1)) * usableW).toFixed(1));
    const y = Number((pad + usableH - ((v - minVal) / range) * usableH).toFixed(1));
    return { x, y };
  });

  let linePath = `M ${coords[0]!.x} ${coords[0]!.y}`;
  for (let i = 1; i < coords.length; i += 1) {
    const prev = coords[i - 1]!;
    const curr = coords[i]!;
    const cpx = Number(((prev.x + curr.x) / 2).toFixed(1));
    linePath += ` C ${cpx} ${prev.y}, ${cpx} ${curr.y}, ${curr.x} ${curr.y}`;
  }

  const last = coords[coords.length - 1]!;
  const bottomY = height - 2;
  const areaPath = `${linePath} L ${last.x} ${bottomY} L ${coords[0]!.x} ${bottomY} Z`;

  return {
    linePath,
    areaPath,
    endX: last.x,
    endY: last.y,
  };
}

interface SilanFrontierPointInput {
  readonly tierId: string;
  readonly tierLabel: string;
  readonly latencySeconds: number;
  readonly qualityScore: number;
  readonly costMultiplierLabel: string;
}

export interface SilanFrontierSeriesInput {
  readonly id: string;
  readonly label: string;
  readonly activeTierIndex: number;
  readonly strokeColor: string;
  readonly dashed?: boolean | undefined;
  readonly points: ReadonlyArray<SilanFrontierPointInput>;
}

interface SilanComputedFrontierSeries {
  readonly id: string;
  readonly label: string;
  readonly strokeColor: string;
  readonly dashed: boolean;
  readonly pathD: string;
  readonly coords: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly active: boolean;
  }>;
  readonly activeCoord: { readonly x: number; readonly y: number };
  readonly activePoint: SilanFrontierPointInput;
  readonly labelX: number;
  readonly labelY: number;
  readonly labelAnchor: "start" | "end";
}

export function computeParetoFrontierSeries(
  seriesList: ReadonlyArray<SilanFrontierSeriesInput>,
  options?: {
    readonly minLatency?: number;
    readonly maxLatency?: number;
    readonly minScore?: number;
    readonly maxScore?: number;
    readonly left?: number;
    readonly right?: number;
    readonly top?: number;
    readonly bottom?: number;
  },
): ReadonlyArray<SilanComputedFrontierSeries> {
  const minLat = options?.minLatency ?? 0.4;
  const maxLat = options?.maxLatency ?? 4.0;
  const minScore = options?.minScore ?? 60;
  const maxScore = options?.maxScore ?? 95;
  const left = options?.left ?? 52;
  const right = options?.right ?? 590;
  const top = options?.top ?? 20;
  const bottom = options?.bottom ?? 150;

  const latSpan = Math.max(0.1, maxLat - minLat);
  const scoreSpan = Math.max(1, maxScore - minScore);

  const mapX = (lat: number) =>
    Math.round(
      left + ((Math.min(maxLat, Math.max(minLat, lat)) - minLat) / latSpan) * (right - left),
    );
  const mapY = (score: number) =>
    Math.round(
      bottom -
        ((Math.min(maxScore, Math.max(minScore, score)) - minScore) / scoreSpan) * (bottom - top),
    );

  return seriesList
    .filter((series) => series.points.length > 0)
    .map((series, seriesIndex) => {
      const safeActive = Math.min(series.points.length - 1, Math.max(0, series.activeTierIndex));
      const coords = series.points.map((pt, idx) => ({
        x: mapX(pt.latencySeconds),
        y: mapY(pt.qualityScore),
        active: idx === safeActive,
      }));
      const pathD = `M ${coords.map((c) => `${c.x} ${c.y}`).join(" L ")}`;
      const activeCoord = coords[safeActive]!;
      const activePoint = series.points[safeActive]!;
      const placeLeft = seriesIndex % 3 === 1 && activeCoord.x > left + 90;
      const labelAnchor: "start" | "end" = placeLeft ? "end" : "start";
      const labelX = placeLeft
        ? Math.max(left + 8, activeCoord.x - 10)
        : Math.min(right - 76, activeCoord.x + 10);
      const verticalOffset = seriesIndex % 3 === 0 ? -9 : seriesIndex % 3 === 1 ? -7 : 15;
      const labelY = Math.min(bottom - 4, Math.max(top + 10, activeCoord.y + verticalOffset));

      return {
        id: series.id,
        label: series.label,
        strokeColor: series.strokeColor,
        dashed: series.dashed === true,
        pathD,
        coords,
        activeCoord,
        activePoint,
        labelX,
        labelY,
        labelAnchor,
      };
    });
}

export function buildMetroBranchPath(
  baseX: number,
  trunkY: number,
  nodeX: number,
  laneY: number,
): string {
  const dx = Math.max(16, nodeX - baseX);
  const bend = Math.min(44, Math.max(18, Math.round(dx * 0.55)));
  const joinX = Math.min(nodeX, baseX + bend);
  const c1x = Math.round(baseX + bend * 0.42);
  const c2x = Math.round(joinX - bend * 0.38);
  return joinX < nodeX
    ? `M ${baseX} ${trunkY} C ${c1x} ${trunkY}, ${c2x} ${laneY}, ${joinX} ${laneY} L ${nodeX} ${laneY}`
    : `M ${baseX} ${trunkY} C ${c1x} ${trunkY}, ${c2x} ${laneY}, ${nodeX} ${laneY}`;
}
