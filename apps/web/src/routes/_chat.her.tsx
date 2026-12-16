import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanHerPage } from "../silan/her/SilanHerPage";
import { validateSilanHerSearch } from "../silan/her/silanHer.logic";
import { useEnvironments } from "../state/environments";

function HerRouteView() {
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
  return <SilanHerPage search={search} />;
}

export const Route = createFileRoute("/_chat/her")({
  validateSearch: validateSilanHerSearch,
  component: HerRouteView,
});
