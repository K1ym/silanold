import { Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { isSettingsPath } from "../components/sidebar/mainAppLocation";
import { SidebarInset, SidebarInsetBackgroundContext } from "../components/ui/sidebar";
import {
  useShownThreadRouteTarget,
  type SilanKeepAliveRouteTarget,
} from "../hooks/useShownThreadRouteTarget";
import { SilanBotPage, SilanGroupPage } from "../silan/bots";
import { SilanSpacePage } from "../silan/spaces";
import { useEnvironments } from "../state/environments";

function SilanKeepAliveRouteView({
  target,
  authGateStatus,
}: {
  readonly target: SilanKeepAliveRouteTarget;
  readonly authGateStatus: string;
}) {
  const { environments, isReady } = useEnvironments();
  if (
    authGateStatus === "hosted-static" &&
    target.search.environmentId === undefined &&
    isReady &&
    environments.length === 0
  ) {
    return <HostedEmptyState />;
  }
  switch (target.kind) {
    case "bot":
      return <SilanBotPage key={target.botId} botId={target.botId} search={target.search} />;
    case "group":
      return (
        <SilanGroupPage key={target.groupId} groupId={target.groupId} search={target.search} />
      );
    case "space":
      return (
        <SilanSpacePage key={target.spaceId} spaceId={target.spaceId} search={target.search} />
      );
  }
}

function ChatRouteLayout() {
  // Render Silan detail routes here so Settings overlays keep them mounted.
  const { authGateState } = Route.useRouteContext();
  const { shownSilanTarget, modalOpen } = useShownThreadRouteTarget();
  const isSettingsRoute = useLocation({
    select: (location) => isSettingsPath(location.pathname),
  });
  return (
    <>
      {shownSilanTarget ? (
        <SidebarInsetBackgroundContext value={{ background: modalOpen, hidden: isSettingsRoute }}>
          <SilanKeepAliveRouteView
            target={shownSilanTarget}
            authGateStatus={authGateState.status}
          />
        </SidebarInsetBackgroundContext>
      ) : modalOpen && !isSettingsRoute ? (
        <SidebarInset className="h-dvh" />
      ) : !modalOpen ? (
        <Outlet />
      ) : null}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ChatRouteLayout,
});
