import { createFileRoute, useLocation } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { validateSilanNotesSearch } from "../components/silan/SilanConversation.logic";
import { isLegacyDeskSearch } from "../silan/desk";
import { isDeskPreviewSearch } from "../silan/desk/silanDeskClient";
import { ConnectedSilanDeskApp } from "../silan/desk/silanDeskConnection";
import { SilanNotesPage } from "../silan/notes/SilanNotesPage";
import { useEnvironments } from "../state/environments";

function NotesRouteView() {
  const { authGateState } = Route.useRouteContext();
  const search = Route.useSearch();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const { environments, isReady } = useEnvironments();
  if (
    authGateState.status === "hosted-static" &&
    search.environmentId === undefined &&
    isReady &&
    environments.length === 0
  ) {
    return <HostedEmptyState />;
  }
  if (!isLegacyDeskSearch(searchStr, search) && isDeskPreviewSearch(searchStr, search)) {
    return <ConnectedSilanDeskApp defaultCanvasOpen />;
  }
  return <SilanNotesPage search={search} />;
}

export const Route = createFileRoute("/_chat/notes")({
  validateSearch: validateSilanNotesSearch,
  component: NotesRouteView,
});
