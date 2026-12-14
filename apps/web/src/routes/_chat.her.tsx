import { createFileRoute, useLocation } from "@tanstack/react-router";

import { SilanDeskApp, isLegacyDeskSearch } from "../silan/desk";
import { SilanHerPage } from "../silan/her/SilanHerPage";
import { validateSilanHerSearch } from "../silan/her/silanHer.logic";

function HerRouteView() {
  const search = Route.useSearch();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  if (search.legacy === "1" || isLegacyDeskSearch(searchStr, search)) {
    return <SilanHerPage search={search} />;
  }
  return <SilanDeskApp defaultPage="memory" />;
}

export const Route = createFileRoute("/_chat/her")({
  validateSearch: validateSilanHerSearch,
  component: HerRouteView,
});
