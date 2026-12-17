import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** True only when the browser positively reports no network; unknown counts as online. */
export function useBrowserOffline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => typeof navigator !== "undefined" && navigator.onLine === false,
    () => false,
  );
}
