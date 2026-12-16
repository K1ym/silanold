// Screenshot bench for the renders project; `vp run theme:shots` writes PNGs per theme
// x appearance by mounting the real app on the fake environment and applying palettes
// through the real theme path. Candidates come from ./themeShots.themes.json.
import { createMemoryHistory } from "@tanstack/react-router";
import { TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode, setTheme } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import { CUSTOM_THEMES_STORAGE_KEY, invalidateCustomThemes } from "~/themePalette";
import {
  ENVIRONMENT_ID,
  assistantItem,
  installFakeEnvironment,
  threadWithHistory,
  userItem,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { commitsSoFar } from "./renderCounter";
import { fakeTimers, render } from "./render";

// scripts/theme-shots.ts writes the merged --theme files to this gitignored path before
// running; an absent file globs to nothing, so candidates are optional.
const themeModules = import.meta.glob<unknown>("../../../.t3/theme-shots/themes.json", {
  eager: true,
  import: "default",
});

// The socket is the only fake layer; see ./fakeEnvironment.ts.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Unanswered fake-server calls must not raise the slow-request toast mid-shot.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

// The open thread: one user prompt, a work section (command + file edit), and a rich
// assistant markdown answer with a paragraph, inline code, a fenced block and a list.
const SHOWCASE = ((): FakeThread => {
  const base = threadWithHistory("sidebar-spacing", 1);
  const id = base.id;
  const runId = base.runs[0]!.id;
  const item = (
    itemId: string,
    ordinal: number,
    fields: Record<string, unknown>,
  ): OrchestrationV2TurnItem =>
    ({
      id: TurnItemId.make(itemId),
      threadId: id,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: null,
      startedAt: AT,
      completedAt: AT,
      updatedAt: AT,
      ...fields,
    }) as OrchestrationV2TurnItem;
  return {
    ...base,
    title: "Tighten sidebar spacing",
    items: [
      userItem(
        id,
        runId,
        "shot-user-1",
        0,
        "Can you tighten the sidebar spacing and make the selected thread easier to spot?",
      ),
      item("shot-cmd-1", 1, {
        type: "command_execution",
        input: "vp run --filter web typecheck",
        output:
          "Scope: 1 of 44 workspace projects\n$ effect-tsgo tsrs --noEmit\nDone in 9s using pnpm v12.14.0",
        exitCode: 0,
      }),
      item("shot-edit-1", 2, {
        type: "file_change",
        fileName: "apps/web/src/components/sidebar/SidebarThreadRow.tsx",
        additions: 42,
        deletions: 18,
      }),
      assistantItem(
        id,
        runId,
        "shot-assistant-1",
        3,
        [
          "Done. The row now reads as one unit, and the selected thread gets a filled rail plus a stronger surface.",
          "",
          "The spacing constant moved to a shared token:",
          "",
          "```ts",
          'const rowPadding = "calc(var(--spacing) * 2.5)";',
          "const selectedRailWidth = 3;",
          "```",
          "",
          "What changed:",
          "",
          "- Selected threads use `accentSurface` with a left rail",
          "- Hover keeps the `toolbarControlHover` tint",
          "- Timestamps inherit `textMuted`",
          "",
          "Run `vp test run sidebar` to verify.",
        ].join("\n"),
      ),
    ],
  };
})();

const THREADS: ReadonlyArray<FakeThread> = [
  SHOWCASE,
  threadWithHistory("theme-review", 4),
  threadWithHistory("keyboard-shortcuts", 6),
  threadWithHistory("mobile-pairing", 2),
  threadWithHistory("release-notes", 3),
  threadWithHistory("archive-cleanup", 8),
];

installFakeEnvironment(THREADS);
await page.viewport(1440, 900);
// A returning user: the first-run gate would otherwise wait on onboarding evidence.
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

// Screenshot paths resolve against this file's directory and must stay inside the
// workspace (server.fs); .t3 is gitignored, and scripts/theme-shots.ts copies the PNGs
// to the caller's output directory afterwards.
const SHOTS_DIR = "../../../.t3/theme-shots";

interface CandidateTheme {
  readonly id: string;
  readonly label?: string;
  readonly appearance?: string;
}

const stagedThemes: unknown = Object.values(themeModules)[0];
const candidates = (Array.isArray(stagedThemes) ? stagedThemes : [])
  .filter(
    (theme): theme is CandidateTheme =>
      typeof theme === "object" &&
      theme !== null &&
      typeof (theme as CandidateTheme).id === "string",
  )
  .map((theme) => theme.id);

if (candidates.length > 0) {
  window.localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(stagedThemes));
  invalidateCustomThemes();
}

// Same settle rule as the render scenarios: two consecutive checks with no commit.
async function quiet() {
  let seen = -1;
  await vi.waitFor(
    () => {
      const now = commitsSoFar();
      const settled = now === seen;
      seen = now;
      expect(settled).toBe(true);
    },
    { interval: 100, timeout: 15_000 },
  );
}

async function shot(fileStem: string) {
  using _clock = fakeTimers({ toFake: ["Date"], now: new Date("2026-03-18T09:00:30.000Z") });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${SHOWCASE.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1440px;";
  await using _screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(page.getByText("easier to spot", { exact: false })).toBeVisible();
  await document.fonts.ready;
  await quiet();
  await page.screenshot({ path: `${SHOTS_DIR}/${fileStem}.png` });
}

// A first mount loads lazy route chunks, fonts and the connection at varying times; warm it
// once so every shot mounts the same set of chunks.
it("warm up", async () => {
  setTheme("t3-chat");
  setAppearanceMode("light");
  await shot("_warmup");
});

it("baseline t3-chat light", async () => {
  setTheme("t3-chat");
  setAppearanceMode("light");
  await shot("baseline-light");
});

it("baseline t3-chat dark", async () => {
  setTheme("t3-chat");
  setAppearanceMode("dark");
  await shot("baseline-dark");
});

for (const themeId of candidates) {
  for (const appearance of ["light", "dark"] as const) {
    it(`theme ${themeId} ${appearance}`, async () => {
      setTheme(themeId);
      setAppearanceMode(appearance);
      await shot(`${themeId}-${appearance}`);
    });
  }
}
