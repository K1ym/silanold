export interface SilanAvatarsManifestEntry {
  readonly id: string;
  readonly kind: "builtin" | "pool";
  readonly labelZh: string;
  readonly labelEn: string;
  readonly sm: string;
  readonly lg: string;
}

export interface SilanAvatarsManifest {
  readonly version: number;
  readonly avatars: ReadonlyArray<SilanAvatarsManifestEntry>;
}

export type SilanComposerSlotId = "b" | "c" | "f" | "h" | "g";

export interface SilanComposerParts {
  readonly b: string;
  readonly c: string;
  readonly h: string;
  readonly f: string;
  readonly g: string;
}

export interface SilanComposerCatalogItem {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly tallCrop?: boolean;
  readonly conflictWithHat?: boolean;
  readonly hasFront?: boolean;
  readonly isHat?: boolean;
}

export interface SilanComposerZOrderLayer {
  readonly z: number;
  readonly slot: SilanComposerSlotId;
  readonly sprite: string;
  readonly when: string;
}

export interface SilanComposerCropWindow {
  readonly diameter: number;
  readonly renderPx: number;
  readonly sourceSide: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceYTall: number;
}

export interface SilanComposerPreset {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly seed: string;
}

export interface SilanAvatarComposerManifest {
  readonly version: number;
  readonly seedPrefix: string;
  readonly seedRegex: string;
  readonly spriteDir: string;
  readonly canvas: {
    readonly width: number;
    readonly height: number;
  };
  readonly crop: {
    readonly background: string;
    readonly centerX: number;
    readonly tallBackHairIds: ReadonlyArray<string>;
    readonly lg: SilanComposerCropWindow;
    readonly sm: SilanComposerCropWindow;
  };
  readonly zOrder: ReadonlyArray<SilanComposerZOrderLayer>;
  readonly invariants: {
    readonly forbidBald: {
      readonly when: { readonly b: ReadonlyArray<string> };
      readonly forbidH: ReadonlyArray<string>;
      readonly fallbackH: string;
    };
    readonly forbidTallBunWithHat: {
      readonly when: { readonly h: ReadonlyArray<string> };
      readonly forbidB: ReadonlyArray<string>;
      readonly fallbackB: string;
    };
  };
  readonly catalog: {
    readonly b: ReadonlyArray<SilanComposerCatalogItem>;
    readonly c: ReadonlyArray<SilanComposerCatalogItem>;
    readonly f: ReadonlyArray<SilanComposerCatalogItem>;
    readonly h: ReadonlyArray<SilanComposerCatalogItem>;
    readonly g: ReadonlyArray<SilanComposerCatalogItem>;
  };
  readonly presets: ReadonlyArray<SilanComposerPreset>;
}

export interface SilanComposerCropPosition {
  readonly widthPercent: number;
  readonly heightPercent: number;
  readonly leftPercent: number;
  readonly topPercent: number;
}

export function parseAvatarsManifest(rawJson: string): SilanAvatarsManifest {
  return JSON.parse(rawJson) as SilanAvatarsManifest;
}

export function parseAvatarComposerManifest(rawJson: string): SilanAvatarComposerManifest {
  return JSON.parse(rawJson) as SilanAvatarComposerManifest;
}

export function parseComposerSeed(
  seed: string,
  manifest: Pick<SilanAvatarComposerManifest, "seedRegex">,
): SilanComposerParts | null {
  const match = new RegExp(manifest.seedRegex).exec(seed.trim());
  if (!match) return null;
  const [, b, c, h, f, g] = match;
  if (!b || !c || !h || !f || !g) return null;
  return { b, c, h, f, g };
}

export function normalizeComposerParts(
  parts: SilanComposerParts,
  manifest: Pick<SilanAvatarComposerManifest, "invariants">,
): SilanComposerParts {
  let { b, h } = parts;
  const { forbidTallBunWithHat, forbidBald } = manifest.invariants;

  if (forbidTallBunWithHat.when.h.includes(h) && forbidTallBunWithHat.forbidB.includes(b)) {
    b = forbidTallBunWithHat.fallbackB;
  }
  if (forbidBald.when.b.includes(b) && forbidBald.forbidH.includes(h)) {
    h = forbidBald.fallbackH;
  }

  return {
    b,
    c: parts.c,
    h,
    f: parts.f,
    g: parts.g,
  };
}

export function formatComposerSeed(parts: SilanComposerParts): string {
  return `mod:${parts.b}-${parts.c}-${parts.h}-${parts.f}-${parts.g}`;
}

function evaluateLayerCondition(when: string, parts: SilanComposerParts): boolean {
  switch (when) {
    case "always":
      return true;
    case "b !== 'b00'":
      return parts.b !== "b00";
    case "b === 'b06'":
      return parts.b === "b06";
    case "b !== 'b00' && h === 'h00'":
      return parts.b !== "b00" && parts.h === "h00";
    case "g !== 'g00'":
      return parts.g !== "g00";
    case "h !== 'h00'":
      return parts.h !== "h00";
    default:
      return false;
  }
}

export function resolveComposerSpriteRelativePaths(
  rawParts: SilanComposerParts,
  manifest: Pick<SilanAvatarComposerManifest, "spriteDir" | "zOrder" | "invariants">,
): ReadonlyArray<string> {
  const parts = normalizeComposerParts(rawParts, manifest);
  return [...manifest.zOrder]
    .sort((left, right) => left.z - right.z)
    .filter((layer) => evaluateLayerCondition(layer.when, parts))
    .map((layer) => {
      const filename = layer.sprite
        .replace("{b}", parts.b)
        .replace("{c}", parts.c)
        .replace("{h}", parts.h)
        .replace("{f}", parts.f)
        .replace("{g}", parts.g);
      return `${manifest.spriteDir}/${filename}`;
    });
}

export function resolveComposerCropPosition(
  rawParts: SilanComposerParts,
  diameterPx: number,
  manifest: Pick<SilanAvatarComposerManifest, "canvas" | "crop" | "invariants">,
): SilanComposerCropPosition {
  const parts = normalizeComposerParts(rawParts, manifest);
  const windowSpec = diameterPx >= 40 ? manifest.crop.lg : manifest.crop.sm;
  const isTall = manifest.crop.tallBackHairIds.includes(parts.b);
  const sourceY = isTall ? windowSpec.sourceYTall : windowSpec.sourceY;

  return {
    widthPercent: (manifest.canvas.width / windowSpec.sourceSide) * 100,
    heightPercent: (manifest.canvas.height / windowSpec.sourceSide) * 100,
    leftPercent: (-windowSpec.sourceX / windowSpec.sourceSide) * 100,
    topPercent: (-sourceY / windowSpec.sourceSide) * 100,
  };
}

function pickCatalogId(
  items: ReadonlyArray<SilanComposerCatalogItem>,
  random: () => number,
): string {
  const clamped = Math.min(0.999999, Math.max(0, random()));
  const index = Math.floor(clamped * items.length);
  return items[index]?.id ?? items[0]!.id;
}

export function shuffleComposerSeed(
  currentSeed: string | null | undefined,
  manifest: Pick<SilanAvatarComposerManifest, "catalog" | "invariants" | "presets">,
  random: () => number = Math.random,
): string {
  const current = currentSeed?.trim() ?? "";
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = normalizeComposerParts(
      {
        b: pickCatalogId(manifest.catalog.b, random),
        c: pickCatalogId(manifest.catalog.c, random),
        h: pickCatalogId(manifest.catalog.h, random),
        f: pickCatalogId(manifest.catalog.f, random),
        g: pickCatalogId(manifest.catalog.g, random),
      },
      manifest,
    );
    const formatted = formatComposerSeed(candidate);
    if (formatted !== current) {
      return formatted;
    }
  }
  const fallbackPreset = manifest.presets.find((preset) => preset.seed !== current);
  return fallbackPreset?.seed ?? "mod:b04-c05-h03-f08-g08";
}

export function resolvePresetAvatarRelativePath(
  seed: string,
  diameterPx: number,
  manifest: SilanAvatarsManifest,
): string {
  const normalized = seed.trim();
  const matched =
    manifest.avatars.find((entry) => entry.id === normalized) ??
    manifest.avatars[0] ??
    ({ sm: "24/eng.webp", lg: "84/eng.webp" } as const);
  return diameterPx >= 40 ? matched.lg : matched.sm;
}
