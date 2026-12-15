import type { SilanNowState } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanNoteBlockId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useNavigate, useRouter } from "@tanstack/react-router";

import { useLeaveAppModal } from "../../components/sidebar/mainAppLocation";
import { useRightPanelStore } from "../../rightPanelStore";
import { silanEnvironmentSearch, silanHomeSearch } from "./silanSearch";
import { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import * as silanShellState from "./silanShellState";

type Navigate = ReturnType<typeof useNavigate>;

export type SilanReturnToChatTarget =
  | { readonly kind: "focus" }
  | {
      readonly kind: "navigate";
      readonly to: "/";
      readonly search: {
        readonly environmentId?: EnvironmentId;
        readonly conversationId?: SilanConversationId;
      };
    };

export function resolveSilanReturnToChatTarget(input: {
  readonly onSilanRoute: boolean;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly fallbackConversationId?: SilanConversationId | undefined;
}): SilanReturnToChatTarget {
  if (input.onSilanRoute) {
    return { kind: "focus" };
  }
  return {
    kind: "navigate",
    to: "/",
    search: silanHomeSearch({
      explicitEnvironmentId: input.explicitEnvironmentId,
      conversationId: input.activeConversationId ?? input.fallbackConversationId,
    }),
  };
}

export function isSilanNowSilentKind(kind: SilanNowState["kind"]): boolean {
  return kind === "idle" || kind === "work" || kind === "done";
}

export function resolveSilanCollapsedHomeAction(
  onSilanRoute: boolean,
  hasNowAlert = true,
): "popover" | "expandSidebar" | "returnToChat" {
  if (!onSilanRoute) return "returnToChat";
  return hasNowAlert ? "popover" : "expandSidebar";
}

export function resolveSilanRailSettingsAction(settingsActive: boolean): "close" | "open" {
  return settingsActive ? "close" : "open";
}

export function shouldRedirectAfterCompanionArchive(input: {
  readonly pathname: string;
  readonly archived:
    | { readonly kind: "bot"; readonly botId: string }
    | { readonly kind: "group"; readonly groupId: string };
}): boolean {
  const active = parseActiveSilanCompanionRoute(input.pathname);
  if (active === null) return false;
  if (active.kind === "bot" && input.archived.kind === "bot") {
    return active.botId === input.archived.botId;
  }
  if (active.kind === "group" && input.archived.kind === "group") {
    return active.groupId === input.archived.groupId;
  }
  return false;
}

/**
 * Shared "return to chat" primitive: navigates to `/` carrying the remembered explicit
 * environment and conversation (leaving Settings cleanly if active), then focuses the composer.
 */
export function useSilanReturnToChat() {
  const navigate = useNavigate();
  const router = useRouter();
  const leaveAppModal = useLeaveAppModal();
  const { onSilanRoute, explicitEnvironmentId, activeConversationId } =
    silanShellState.useSilanShellEnvironmentState();

  return (options?: {
    readonly fallbackConversationId?: SilanConversationId | undefined;
    readonly onBeforeNavigate?: (() => void) | undefined;
  }): Promise<void> => {
    options?.onBeforeNavigate?.();
    silanShellState.setSilanActivePanel(null);
    const target = resolveSilanReturnToChatTarget({
      onSilanRoute,
      explicitEnvironmentId,
      activeConversationId,
      fallbackConversationId: options?.fallbackConversationId,
    });
    if (target.kind === "focus") {
      silanShellState.focusSilanComposer();
      return Promise.resolve();
    }
    const targetHref = router.buildLocation({
      to: target.to,
      search: target.search,
    }).href;
    return leaveAppModal(
      ({ replace }) =>
        navigate({
          to: target.to,
          search: target.search,
          ...(replace ? { replace: true } : {}),
        }),
      { targetHref },
    ).then(() => {
      silanShellState.focusSilanComposer();
    });
  };
}

/**
 * Opens a specific note on `/notes`. The notes panel store is keyed by the resolved
 * environment, so selecting the page there is what makes the click land on that note.
 * `pageId: null` opens the standalone notes index and clears the stored selection.
 */
export function openSilanNote(
  navigate: Navigate,
  input: {
    readonly environmentId: EnvironmentId;
    readonly explicitEnvironmentId: EnvironmentId | undefined;
    readonly pageId: SilanWorkObjectId | null | undefined;
    readonly blockId?: SilanNoteBlockId | undefined;
    readonly replace?: boolean;
  },
): Promise<void> {
  useRightPanelStore
    .getState()
    .updateSilanNotesPanel(input.environmentId, { pageId: input.pageId ?? null });
  return navigate({
    to: "/notes",
    search: {
      ...silanEnvironmentSearch(input.explicitEnvironmentId),
      ...(input.pageId == null ? {} : { pageId: input.pageId }),
      ...(input.blockId === undefined ? {} : { blockId: input.blockId }),
    },
    ...(input.replace ? { replace: true } : {}),
  });
}
