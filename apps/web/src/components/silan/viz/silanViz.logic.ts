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
