import { createFileRoute } from "@tanstack/react-router";
import { SilanConversation } from "../components/silan/SilanConversation";
import { validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";

function ChatIndexRouteView() {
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
  return <SilanConversation search={search} />;
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: validateSilanSearch,
  component: ChatIndexRouteView,
});
