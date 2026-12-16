import { describe, expect, it } from "vite-plus/test";

import {
  HOSTED_PREVIEW_STORAGE_KEY,
  isHostedSignInBypassPath,
  readHostedPreviewChoice,
  resolveHostedPreviewMode,
  resolveHostedSignInGate,
  writeHostedPreviewChoice,
  type HostedPreviewStorage,
  type HostedSignInGateInput,
} from "./hostedSignInGate.logic";

function baseInput(overrides: Partial<HostedSignInGateInput> = {}): HostedSignInGateInput {
  return {
    isHostedStatic: true,
    isElectron: false,
    cloudEnabled: true,
    pathname: "/",
    environmentsReady: true,
    onlineEnvironmentCount: 0,
    reconnectingEnvironmentCount: 0,
    connectingEnvironmentCount: 0,
    admittedByComputer: false,
    clerkLoaded: true,
    clerkSignedIn: false,
    clerkLoadFailed: false,
    previewDismissed: false,
    ...overrides,
  };
}

function makeMemoryStorage(initial?: Record<string, string>): HostedPreviewStorage {
  const map = new Map(Object.entries(initial ?? {}));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("resolveHostedSignInGate", () => {
  it("shows full-page sign-in only on hosted static web when signed out with no computers", () => {
    expect(resolveHostedSignInGate(baseInput())).toBe("sign-in");
    expect(resolveHostedSignInGate(baseInput({ pathname: "/silan" }))).toBe("sign-in");
  });

  it("never shows a login wall on self-hosted web, local dev, desktop, or cloudless builds", () => {
    expect(resolveHostedSignInGate(baseInput({ isHostedStatic: false }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ isElectron: true }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ cloudEnabled: false }))).toBe("app");
  });

  it("enters the app once signed in, when an online computer exists, or when preview mode was chosen", () => {
    expect(resolveHostedSignInGate(baseInput({ clerkSignedIn: true }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ onlineEnvironmentCount: 1 }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ previewDismissed: true }))).toBe("app");
    expect(
      resolveHostedSignInGate(
        baseInput({
          previewDismissed: true,
          clerkLoaded: false,
          clerkLoadFailed: true,
          connectingEnvironmentCount: 1,
        }),
      ),
    ).toBe("app");
  });

  it("keeps a session admitted by an online computer in the app when it later drops offline or reconnects", () => {
    expect(
      resolveHostedSignInGate(
        baseInput({
          admittedByComputer: true,
          onlineEnvironmentCount: 0,
          reconnectingEnvironmentCount: 0,
          connectingEnvironmentCount: 0,
        }),
      ),
    ).toBe("app");
    expect(
      resolveHostedSignInGate(
        baseInput({
          admittedByComputer: false,
          onlineEnvironmentCount: 0,
          reconnectingEnvironmentCount: 1,
        }),
      ),
    ).toBe("app");
  });

  it("still gates signed-out visitors on cold start when saved computers are offline without prior admission", () => {
    expect(
      resolveHostedSignInGate(
        baseInput({
          admittedByComputer: false,
          onlineEnvironmentCount: 0,
          reconnectingEnvironmentCount: 0,
          connectingEnvironmentCount: 0,
        }),
      ),
    ).toBe("sign-in");
  });

  it("waits in the quiet loading state while Clerk, catalog, or an initial computer connection is resolving", () => {
    expect(resolveHostedSignInGate(baseInput({ clerkLoaded: false }))).toBe("loading");
    expect(resolveHostedSignInGate(baseInput({ environmentsReady: false }))).toBe("loading");
    expect(resolveHostedSignInGate(baseInput({ connectingEnvironmentCount: 1 }))).toBe("loading");
  });

  it("falls through to the sign-in error state immediately when Clerk fails to load", () => {
    expect(
      resolveHostedSignInGate(
        baseInput({
          clerkLoaded: false,
          environmentsReady: false,
          clerkLoadFailed: true,
        }),
      ),
    ).toBe("sign-in");
  });

  it("bypasses the gate on pairing and CLI/agent approval routes", () => {
    for (const pathname of ["/pair", "/connect", "/connect-agent", "/approve-agent"]) {
      expect(isHostedSignInBypassPath(pathname)).toBe(true);
      expect(resolveHostedSignInGate(baseInput({ pathname }))).toBe("app");
    }
    expect(isHostedSignInBypassPath("/settings/connections")).toBe(false);
  });
});

describe("hosted preview persistence and active state", () => {
  it("persists and clears the browse-first choice and falls back to cover when storage throws", () => {
    const storage = makeMemoryStorage();
    expect(readHostedPreviewChoice(storage)).toBe(false);
    expect(writeHostedPreviewChoice(true, storage)).toBe(true);
    expect(storage.getItem(HOSTED_PREVIEW_STORAGE_KEY)).toBe("1");
    expect(readHostedPreviewChoice(storage)).toBe(true);
    expect(writeHostedPreviewChoice(false, storage)).toBe(true);
    expect(readHostedPreviewChoice(storage)).toBe(false);

    const broken: HostedPreviewStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readHostedPreviewChoice(broken)).toBe(false);
    expect(writeHostedPreviewChoice(true, broken)).toBe(false);
    expect(readHostedPreviewChoice(null)).toBe(false);
  });

  it("activates preview mode only for signed-out hosted web visitors with zero online computers", () => {
    expect(
      resolveHostedPreviewMode({
        isHostedStatic: true,
        isElectron: false,
        cloudEnabled: true,
        onlineEnvironmentCount: 0,
        clerkSignedIn: false,
      }),
    ).toBe(true);

    expect(
      resolveHostedPreviewMode({
        isHostedStatic: true,
        isElectron: false,
        cloudEnabled: true,
        onlineEnvironmentCount: 0,
        clerkSignedIn: true,
      }),
    ).toBe(false);

    expect(
      resolveHostedPreviewMode({
        isHostedStatic: true,
        isElectron: false,
        cloudEnabled: true,
        onlineEnvironmentCount: 1,
        clerkSignedIn: false,
      }),
    ).toBe(false);

    expect(
      resolveHostedPreviewMode({
        isHostedStatic: false,
        isElectron: false,
        cloudEnabled: true,
        onlineEnvironmentCount: 0,
        clerkSignedIn: false,
      }),
    ).toBe(false);

    expect(
      resolveHostedPreviewMode({
        isHostedStatic: true,
        isElectron: true,
        cloudEnabled: true,
        onlineEnvironmentCount: 0,
        clerkSignedIn: false,
      }),
    ).toBe(false);
  });
});
