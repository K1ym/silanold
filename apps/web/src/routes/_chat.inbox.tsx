import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanInboxPage } from "../silan/inbox/SilanInboxPage";
import { validateSilanInboxSearch } from "../silan/inbox/silanInbox.logic";
import { useEnvironments } from "../state/environments";

function InboxRouteView() {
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
  return <SilanInboxPage search={search} />;
}

export const Route = createFileRoute("/_chat/inbox")({
  validateSearch: validateSilanInboxSearch,
  component: InboxRouteView,
});
