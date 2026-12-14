import { createFileRoute, useLocation } from "@tanstack/react-router";

import { SilanDeskApp, isLegacyDeskSearch } from "../silan/desk";
import { SilanInboxPage } from "../silan/inbox/SilanInboxPage";
import { validateSilanInboxSearch } from "../silan/inbox/silanInbox.logic";

function InboxRouteView() {
  const search = Route.useSearch();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  if (search.legacy === "1" || isLegacyDeskSearch(searchStr, search)) {
    return <SilanInboxPage search={search} />;
  }
  return <SilanDeskApp />;
}

export const Route = createFileRoute("/_chat/inbox")({
  validateSearch: validateSilanInboxSearch,
  component: InboxRouteView,
});
