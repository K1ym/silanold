import { createFileRoute, useLocation } from "@tanstack/react-router";
import { SilanConversation } from "../components/silan/SilanConversation";
import { validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { isLegacyDeskSearch } from "../silan/desk";
import { isDeskPreviewSearch } from "../silan/desk/silanDeskClient";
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
  if (!isLegacyDeskSearch(searchStr, search) && isDeskPreviewSearch(searchStr, search)) {
    return <ConnectedSilanDeskApp />;
  }
  return <SilanConversation search={search} />;
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: validateSilanSearch,
  component: ChatIndexRouteView,
});
