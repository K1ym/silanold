import { createFileRoute, useLocation } from "@tanstack/react-router";

import { validateSilanNotesSearch } from "../components/silan/SilanConversation.logic";
import { SilanDeskApp, isLegacyDeskSearch } from "../silan/desk";
import { SilanNotesPage } from "../silan/notes/SilanNotesPage";

function NotesRouteView() {
  const search = Route.useSearch();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  if (search.legacy === "1" || isLegacyDeskSearch(searchStr, search)) {
    return <SilanNotesPage search={search} />;
  }
  return <SilanDeskApp defaultCanvasOpen />;
}

export const Route = createFileRoute("/_chat/notes")({
  validateSearch: validateSilanNotesSearch,
  component: NotesRouteView,
});
