import { useMatches } from "@tanstack/react-router";
import { useState } from "react";

import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import {
  validateBotDetailSearch,
  validateBotGroupSearch,
  type BotDetailSearch,
  type BotGroupSearch,
} from "../silan/bots/botState.logic";
import { validateSpaceRouteSearch, type SpaceRouteSearch } from "../silan/spaces/silanSpaces.logic";

export type SilanKeepAliveRouteTarget =
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly search: BotDetailSearch;
    }
  | {
      readonly kind: "group";
      readonly groupId: string;
      readonly search: BotGroupSearch;
    }
  | {
      readonly kind: "space";
      readonly spaceId: string;
      readonly search: SpaceRouteSearch;
    };

function resolveSilanKeepAliveRouteTarget(
  match:
    | {
        readonly params?: Record<string, unknown>;
        readonly search?: unknown;
      }
    | undefined,
): SilanKeepAliveRouteTarget | null {
  if (!match) return null;
  const params = match.params ?? {};
  const rawSearch = (match.search ?? {}) as Record<string, unknown>;
  if (typeof params.botId === "string" && params.botId.length > 0) {
    return {
      kind: "bot",
      botId: params.botId,
      search: validateBotDetailSearch(rawSearch),
    };
  }
  if (typeof params.groupId === "string" && params.groupId.length > 0) {
    return {
      kind: "group",
      groupId: params.groupId,
      search: validateBotGroupSearch(rawSearch),
    };
  }
  if (typeof params.spaceId === "string" && params.spaceId.length > 0) {
    return {
      kind: "space",
      spaceId: params.spaceId,
      search: validateSpaceRouteSearch(rawSearch),
    };
  }
  return null;
}

function silanKeepAliveTargetKey(target: SilanKeepAliveRouteTarget | null): string | null {
  if (!target) return null;
  const id =
    target.kind === "bot"
      ? target.botId
      : target.kind === "group"
        ? target.groupId
        : target.spaceId;
  return `${target.kind}:${id}:${JSON.stringify(target.search)}`;
}

/** Settings and Usage render over the Silan detail page that opened them. */
export function useShownThreadRouteTarget() {
  // Read matches, not location, so this agrees with the leaf match's params.
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const leafMatch = useMatches({ select: (matches) => matches.at(-1) });
  const routeSilanTarget = resolveSilanKeepAliveRouteTarget(leafMatch);
  const [backgroundSilanTarget, setBackgroundSilanTarget] =
    useState<SilanKeepAliveRouteTarget | null>(() => (modalOpen ? null : routeSilanTarget));
  if (
    !modalOpen &&
    silanKeepAliveTargetKey(backgroundSilanTarget) !== silanKeepAliveTargetKey(routeSilanTarget)
  ) {
    setBackgroundSilanTarget(routeSilanTarget);
  }
  return {
    shownSilanTarget: modalOpen ? backgroundSilanTarget : routeSilanTarget,
    modalOpen,
  };
}
