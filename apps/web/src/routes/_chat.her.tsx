import { createFileRoute, useLocation } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { isLegacyDeskSearch } from "../silan/desk";
import { ConnectedSilanDeskApp } from "../silan/desk/silanDeskConnection";
import { SilanHerPage } from "../silan/her/SilanHerPage";
import { validateSilanHerSearch } from "../silan/her/silanHer.logic";
import { useEnvironments } from "../state/environments";

function HerRouteView() {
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
  if (search.legacy === "1" || isLegacyDeskSearch(searchStr, search)) {
    return <SilanHerPage search={search} />;
  }
  return <ConnectedSilanDeskApp defaultPage="memory" />;
}

export const Route = createFileRoute("/_chat/her")({
  validateSearch: validateSilanHerSearch,
  component: HerRouteView,
});
