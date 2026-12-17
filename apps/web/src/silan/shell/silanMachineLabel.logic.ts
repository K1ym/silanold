/**
 * Detects auto-generated container hostnames (e.g. Docker 12-char or 64-char hex IDs like
 * `94f4171bf12b`) and generic internal fallback labels so Silan displays a human-friendly name
 * ("This machine" / "这台机器") instead of a raw container hash when the user hasn't named the host.
 */
const OPAQUE_CONTAINER_HEX_RE = /^[0-9a-f]{12,64}$/i;

export function isOpaqueMachineHostname(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length === 0) return true;
  if (trimmed === "T3 environment") return true;
  if (OPAQUE_CONTAINER_HEX_RE.test(trimmed)) return true;
  return false;
}

export function resolveSilanMachineDisplayLabel(
  rawLabel: string | null | undefined,
  fallback: string,
): string {
  if (!rawLabel) return fallback;
  const trimmed = rawLabel.trim();
  if (isOpaqueMachineHostname(trimmed)) return fallback;
  return trimmed;
}

/**
 * The name shown for an environment in primary UI: the desktop app's own backend is
 * "This computer"; other environments keep their name unless it is an opaque hostname.
 */
export function resolveSilanEnvironmentDisplayLabel(
  input: {
    readonly rawLabel: string | null | undefined;
    readonly isPrimary: boolean;
    readonly isDesktopApp: boolean;
  },
  labels: { readonly thisComputer: string; readonly thisMachine: string },
): string {
  if (input.isPrimary && input.isDesktopApp) return labels.thisComputer;
  return resolveSilanMachineDisplayLabel(input.rawLabel, labels.thisMachine);
}

/** The last folder name of a path, for showing a mount without the machine's full path. */
export function silanFolderDisplayName(rawPath: string): string {
  const parts = rawPath.trim().replace(/\\/gu, "/").split("/").filter(Boolean);
  return parts.at(-1) ?? "";
}
