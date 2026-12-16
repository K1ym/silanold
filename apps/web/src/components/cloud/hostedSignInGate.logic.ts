const HOSTED_SIGN_IN_BYPASS_PATHS = new Set([
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
]);

export const HOSTED_PREVIEW_STORAGE_KEY = "silan_hosted_preview_v1";

export type HostedPreviewStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultPreviewStorage(): HostedPreviewStorage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function readHostedPreviewChoice(
  storage: HostedPreviewStorage | null | undefined = defaultPreviewStorage(),
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(HOSTED_PREVIEW_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeHostedPreviewChoice(
  enabled: boolean,
  storage: HostedPreviewStorage | null | undefined = defaultPreviewStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (enabled) {
      storage.setItem(HOSTED_PREVIEW_STORAGE_KEY, "1");
    } else {
      storage.removeItem(HOSTED_PREVIEW_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

export type HostedSignInGateMode = "app" | "loading" | "sign-in";

export interface HostedSignInGateInput {
  readonly isHostedStatic: boolean;
  readonly isElectron: boolean;
  readonly cloudEnabled: boolean;
  readonly pathname: string;
  readonly environmentsReady: boolean;
  /** Currently connected computers; saved-but-offline computers must not bypass the gate. */
  readonly onlineEnvironmentCount: number;
  /** Computers reconnecting after a transient drop (treated as previously online, not offline). */
  readonly reconnectingEnvironmentCount?: number;
  /** Saved computers still on their first connect attempt (excludes offline/error). */
  readonly connectingEnvironmentCount?: number;
  /** True once this session has been admitted by an online computer so drops don't kick back to cover. */
  readonly admittedByComputer?: boolean;
  readonly clerkLoaded: boolean;
  readonly clerkSignedIn: boolean;
  readonly clerkLoadFailed: boolean;
  readonly previewDismissed?: boolean;
}

export function isHostedSignInBypassPath(pathname: string): boolean {
  return HOSTED_SIGN_IN_BYPASS_PATHS.has(pathname);
}

/**
 * Only the hosted static web app (`app.silan.io` / `VITE_HOSTED_APP_CHANNEL`) gates
 * signed-out visitors with no online computers behind the full-page sign-in cover.
 * Self-hosted web, local dev, and desktop builds never show a login wall.
 */
export function resolveHostedSignInGate(input: HostedSignInGateInput): HostedSignInGateMode {
  if (!input.isHostedStatic || input.isElectron || !input.cloudEnabled) {
    return "app";
  }

  if (isHostedSignInBypassPath(input.pathname)) {
    return "app";
  }

  if (
    input.admittedByComputer ||
    input.onlineEnvironmentCount > 0 ||
    (input.reconnectingEnvironmentCount ?? 0) > 0 ||
    input.clerkSignedIn
  ) {
    return "app";
  }

  if (input.previewDismissed) {
    return "app";
  }

  if (input.clerkLoadFailed) {
    return "sign-in";
  }

  if (
    !input.clerkLoaded ||
    !input.environmentsReady ||
    (input.connectingEnvironmentCount ?? 0) > 0
  ) {
    return "loading";
  }

  return "sign-in";
}

export function resolveHostedPreviewMode(input: {
  readonly isHostedStatic: boolean;
  readonly isElectron: boolean;
  readonly cloudEnabled: boolean;
  readonly onlineEnvironmentCount: number;
  readonly clerkSignedIn: boolean;
}): boolean {
  return (
    input.isHostedStatic &&
    !input.isElectron &&
    input.cloudEnabled &&
    input.onlineEnvironmentCount === 0 &&
    !input.clerkSignedIn
  );
}
