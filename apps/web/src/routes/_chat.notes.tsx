import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { validateSilanNotesSearch } from "../components/silan/SilanConversation.logic";
import { SilanNotesPage } from "../silan/notes/SilanNotesPage";
import { useEnvironments } from "../state/environments";

function NotesRouteView() {
  const { authGateState } = Route.useRouteContext();
  const search = Route.useSearch();
  const { environments, isReady } = useEnvironments();
  if (
    authGateState.status === "hosted-static" &&
    search.environmentId === undefined &&
    isReady &&
    environments.length === 0
  ) {
    return <HostedEmptyState />;
  }
  return <SilanNotesPage search={search} />;
}

export const Route = createFileRoute("/_chat/notes")({
  validateSearch: validateSilanNotesSearch,
  component: NotesRouteView,
});
