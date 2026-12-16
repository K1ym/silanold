import type { ScopedThreadRef } from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";

import {
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../threadRoutes";

// No Silan route carries thread or draft params, so these resolve to null unless one is mounted.
function useRouteParam(name: "environmentId" | "threadId" | "draftId") {
  return useParams({
    strict: false,
    select: (params: Readonly<Partial<Record<string, string | undefined>>>) => params[name],
  });
}

function useThreadRouteIds() {
  const environmentId = useRouteParam("environmentId");
  const threadId = useRouteParam("threadId");
  return { environmentId, threadId };
}

export function useThreadRouteTarget(): ThreadRouteTarget | null {
  const { environmentId, threadId } = useThreadRouteIds();
  const draftId = useRouteParam("draftId");
  return resolveThreadRouteTarget({ environmentId, threadId, draftId });
}

export function useThreadRouteRef(): ScopedThreadRef | null {
  return resolveThreadRouteRef(useThreadRouteIds());
}
