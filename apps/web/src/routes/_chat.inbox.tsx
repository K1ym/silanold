import { createFileRoute, useLocation } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { isLegacyDeskSearch } from "../silan/desk";
import { isDeskPreviewSearch } from "../silan/desk/silanDeskClient";
import { ConnectedSilanDeskApp } from "../silan/desk/silanDeskConnection";
import { SilanInboxPage } from "../silan/inbox/SilanInboxPage";
import { validateSilanInboxSearch } from "../silan/inbox/silanInbox.logic";
import { useEnvironments } from "../state/environments";

function InboxRouteView() {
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
    return <ConnectedSilanDeskApp />;
  }
  return <SilanInboxPage search={search} />;
}

export const Route = createFileRoute("/_chat/inbox")({
  validateSearch: validateSilanInboxSearch,
  component: InboxRouteView,
});
