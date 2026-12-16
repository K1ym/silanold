import { useNavigate, useRouter, type AnyRouter } from "@tanstack/react-router";

import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

export function isSettingsPath(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return isSettingsPath(pathname) || pathname === "/usage";
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", "/welcome"]);

let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
let initialHistoryIndex = 0;

/** Remembers where Settings and Usage lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  initialHistoryIndex = router.state.location.state.__TSR_index;
  const record = () => {
    const { pathname } = router.state.location;
    if (isAppModalPage(pathname) || SHELL_LESS_PATHS.has(pathname)) return;
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
    // Only an entry that is exactly the return location can be stepped back to.
    appModalReturnHistoryIndex =
      href === router.state.location.href ? router.state.location.state.__TSR_index : null;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      router.state.matches.at(-1)?.params ?? {},
    );
  };
  record();
  return router.subscribe("onResolved", record);
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

export type AppModalLeaveAction =
  | { readonly kind: "navigate"; readonly replace: boolean }
  | { readonly kind: "goBackThenNavigate"; readonly delta: number };

export function resolveAppModalLeaveAction(input: {
  readonly currentIndex: number;
  readonly returnIndex: number | null;
  readonly initialIndex: number;
  readonly sameAsReturnTarget: boolean;
}): AppModalLeaveAction {
  const { currentIndex, returnIndex, initialIndex, sameAsReturnTarget } = input;
  if (returnIndex === null) {
    return { kind: "navigate", replace: true };
  }
  const steps = currentIndex - returnIndex;
  // Negated comparison so a missing (NaN) history index falls back to replace navigation.
  if (!(steps > 0)) {
    return { kind: "navigate", replace: true };
  }
  if (sameAsReturnTarget) {
    // Stepping back past this document's first entry reloads the page.
    if (returnIndex > initialIndex) {
      return { kind: "goBackThenNavigate", delta: -(steps + 1) };
    }
    return { kind: "navigate", replace: true };
  }
  if (steps === 1) {
    return { kind: "navigate", replace: true };
  }
  if (returnIndex >= initialIndex) {
    return { kind: "goBackThenNavigate", delta: -steps };
  }
  return { kind: "navigate", replace: true };
}

/** Leaves Settings or Usage for a chosen destination so Back does not re-enter the modal. */
export function useLeaveAppModal() {
  const router = useRouter();
  return (
    runNavigate: (options: { readonly replace: boolean }) => Promise<void> | void,
    options?: { readonly targetHref?: string | undefined },
  ): Promise<void> => {
    if (!isAppModalPage(router.state.location.pathname)) {
      return Promise.resolve(runNavigate({ replace: false }));
    }
    const action = resolveAppModalLeaveAction({
      currentIndex: router.state.location.state.__TSR_index,
      returnIndex: appModalReturnHistoryIndex,
      initialIndex: initialHistoryIndex,
      sameAsReturnTarget:
        options?.targetHref !== undefined &&
        appModalReturnHref !== null &&
        options.targetHref === appModalReturnHref,
    });
    if (action.kind === "navigate") {
      return Promise.resolve(runNavigate({ replace: action.replace }));
    }
    return new Promise<void>((resolve) => {
      const unsubscribe = router.history.subscribe(() => {
        unsubscribe();
        void Promise.resolve(runNavigate({ replace: false })).finally(resolve);
      });
      router.history.go(action.delta);
    });
  };
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    const href = appModalReturnHref ?? "/";
    const action = resolveAppModalLeaveAction({
      currentIndex: router.state.location.state.__TSR_index,
      returnIndex: appModalReturnHistoryIndex,
      initialIndex: initialHistoryIndex,
      sameAsReturnTarget: true,
    });
    if (action.kind === "navigate") return navigate({ href, replace: action.replace });
    // Go back to the entry before the return page and push it again: only a push drops the
    // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
    const unsubscribe = router.history.subscribe(() => {
      unsubscribe();
      void navigate({ href });
    });
    router.history.go(action.delta);
  };
}
