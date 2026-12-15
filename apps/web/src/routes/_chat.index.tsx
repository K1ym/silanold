import { createFileRoute, useLocation } from "@tanstack/react-router";
import { SilanConversation } from "../components/silan/SilanConversation";
import { validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { isLegacyDeskSearch } from "../silan/desk";
import { ConnectedSilanDeskApp } from "../silan/desk/silanDeskConnection";
import { useEnvironments } from "../state/environments";

function ChatIndexRouteView() {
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
    return <SilanConversation search={search} />;
  }
  return <ConnectedSilanDeskApp />;
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: validateSilanSearch,
  component: ChatIndexRouteView,
});
