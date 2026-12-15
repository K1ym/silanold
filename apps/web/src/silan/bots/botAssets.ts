import avatarsManifestRaw from "../../../../../assets/silan/avatars/manifest.json?raw";
import composerManifestRaw from "../../../../../assets/silan/avatar-composer/manifest.json?raw";

import {
  formatComposerSeed,
  normalizeComposerParts,
  parseAvatarComposerManifest,
  parseAvatarsManifest,
  parseComposerSeed,
  resolveComposerCropPosition,
  resolveComposerSpriteRelativePaths,
  resolvePresetAvatarRelativePath,
  shuffleComposerSeed,
  type SilanComposerCropPosition,
} from "./botAssets.logic";

export const SILAN_AVATARS_MANIFEST = parseAvatarsManifest(avatarsManifestRaw);
export const SILAN_COMPOSER_MANIFEST = parseAvatarComposerManifest(composerManifestRaw);

const AVATAR_WEBP_PREFIX = "../../../../../assets/silan/avatars/";
const COMPOSER_WEBP_PREFIX = "../../../../../assets/silan/avatar-composer/";

const avatarUrlModules = import.meta.glob<string>("../../../../../assets/silan/avatars/**/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

const composerUrlModules = import.meta.glob<string>(
  "../../../../../assets/silan/avatar-composer/**/*.webp",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
);

function indexGlobByRelativePath(
  modules: Readonly<Record<string, string>>,
  prefix: string,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(modules)) {
    const relative = key.startsWith(prefix) ? key.slice(prefix.length) : key;
    map.set(relative, value);
  }
  return map;
}

const avatarUrlByRelativePath = indexGlobByRelativePath(avatarUrlModules, AVATAR_WEBP_PREFIX);
const composerUrlByRelativePath = indexGlobByRelativePath(composerUrlModules, COMPOSER_WEBP_PREFIX);

export type SilanBotAvatarRenderSpec =
  | {
      readonly kind: "preset";
      readonly url: string;
    }
  | {
      readonly kind: "composer";
      readonly layerUrls: ReadonlyArray<string>;
      readonly crop: SilanComposerCropPosition;
    };

export function resolveBotAvatarRenderSpec(
  seed: string | null | undefined,
  diameterPx: number,
): SilanBotAvatarRenderSpec {
  const effectiveSeed = seed?.trim() || "eng";
  const parsedComposer = parseComposerSeed(effectiveSeed, SILAN_COMPOSER_MANIFEST);
  if (parsedComposer !== null) {
    const normalized = normalizeComposerParts(parsedComposer, SILAN_COMPOSER_MANIFEST);
    const relativePaths = resolveComposerSpriteRelativePaths(normalized, SILAN_COMPOSER_MANIFEST);
    const layerUrls = relativePaths.flatMap((relPath) => {
      const url = composerUrlByRelativePath.get(relPath);
      return url ? [url] : [];
    });
    if (layerUrls.length > 0) {
      return {
        kind: "composer",
        layerUrls,
        crop: resolveComposerCropPosition(normalized, diameterPx, SILAN_COMPOSER_MANIFEST),
      };
    }
  }

  const presetRelPath = resolvePresetAvatarRelativePath(
    effectiveSeed,
    diameterPx,
    SILAN_AVATARS_MANIFEST,
  );
  const fallbackRelPath = resolvePresetAvatarRelativePath(
    "eng",
    diameterPx,
    SILAN_AVATARS_MANIFEST,
  );
  const url =
    avatarUrlByRelativePath.get(presetRelPath) ??
    avatarUrlByRelativePath.get(fallbackRelPath) ??
    "";
  return {
    kind: "preset",
    url,
  };
}

export function shuffleBotPortraitSeed(
  currentSeed: string | null | undefined,
  random?: () => number,
): string {
  return shuffleComposerSeed(currentSeed, SILAN_COMPOSER_MANIFEST, random);
}

export function normalizeBotAvatarSeed(seed: string): string {
  const parsed = parseComposerSeed(seed, SILAN_COMPOSER_MANIFEST);
  if (!parsed) return seed.trim() || "eng";
  return formatComposerSeed(normalizeComposerParts(parsed, SILAN_COMPOSER_MANIFEST));
}

export const BUILTIN_BOT_AVATAR_PRESETS = SILAN_AVATARS_MANIFEST.avatars.filter(
  (entry) => entry.kind === "builtin",
);
