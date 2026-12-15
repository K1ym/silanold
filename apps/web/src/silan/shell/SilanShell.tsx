import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSidebarBots,
  resolveSilanSurfaceGate,
  type SilanHeaderFlowerKind,
} from "@t3tools/client-runtime/state/silan";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PanelLeftIcon, SettingsIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import type { AppSidebarShell } from "../../components/AppSidebarLayout";
import { SettingsSidebarNav } from "../../components/settings/SettingsSidebarNav";
import {
  isAppModalPage,
  isSettingsPath,
  useCloseAppModal,
  useLeaveAppModal,
} from "../../components/sidebar/mainAppLocation";
import silanDoneIcon from "../../../../../assets/silan/status/silan-done.svg?url";
import silanErrorIcon from "../../../../../assets/silan/status/silan-error.svg?url";
import silanIdleIcon from "../../../../../assets/silan/status/silan-idle.svg?url";
import silanWaitingIcon from "../../../../../assets/silan/status/silan-waiting.svg?url";
import silanWorkingIcon from "../../../../../assets/silan/status/silan-working.svg?url";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { SilanCompanionAvatar } from "../silanAvatars";
import {
  navigateToSilanCompanion,
  parseActiveSilanCompanionRoute,
} from "./silanCompanionNavigation";
import { SilanUnconnectedSidebarSkeleton } from "./SilanComputerGatePopover";
import {
  isSilanNowSilentKind,
  resolveSilanCollapsedHomeAction,
  resolveSilanRailSettingsAction,
  useSilanReturnToChat,
} from "./silanNavigation";
import { silanEnvironmentSearch, silanSettingsSearch } from "./silanSearch";
import { SilanNow } from "./SilanNow";
import { SilanSidebarHeader } from "./SilanSidebarHeader";
import { SilanSidebarList } from "./SilanSidebarList";
import {
  focusSilanComposer,
  rememberSilanRouteSelection,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { resolveSilanUnconnectedNowMode } from "./silanUnconnectedSidebar.logic";

const SilanMobileDrawerAccountBar = lazy(() =>
  import("../../components/clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.SilanMobileDrawerAccountBar,
  })),
);

const SILAN_SIDEBAR_WIDTH = 244;
const SILAN_MOBILE_MEDIA_QUERY = "(max-width: 959px)";
const SILAN_SIDEBAR_WIDTH_STORAGE_KEY = "silan_sidebar_width";

function resolveSilanSidebarDefaultWidth(viewportWidth: number): number {
  if (viewportWidth >= 2300) return 280;
  if (viewportWidth >= 1800) return 260;
  return SILAN_SIDEBAR_WIDTH;
}

const COLLAPSED_STATUS_ICON: Record<SilanHeaderFlowerKind, string> = {
  idle: silanIdleIcon,
  off: silanIdleIcon,
  work: silanWorkingIcon,
  wait: silanWaitingIcon,
  done: silanDoneIcon,
  err: silanErrorIcon,
};

const railItemClass =
  "relative grid shrink-0 place-items-center rounded-lg text-muted-foreground outline-hidden hover:bg-silan-rail-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-silan-rail-on aria-[current=page]:text-foreground data-active:bg-silan-rail-on data-active:text-foreground";

function RailTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="right">{label}</TooltipPopup>
    </Tooltip>
  );
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

/** Minimal collapsed-only desktop rail: re-expand trigger, pending/status indicator, busy companions, and Settings. */
function SilanCollapsedRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { setOpen, toggleSidebar } = useSidebar();
  const closeAppModal = useCloseAppModal();
  const leaveAppModal = useLeaveAppModal();
  const returnToChat = useSilanReturnToChat();
  const cloudAuth = useCloudAuthSnapshot();
  const {
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    offline,
    projects,
    botRoster,
    waitingCount,
    headerState,
    nowState,
  } = useSilanShellEnvironmentState();

  const unconnectedMode = resolveSilanUnconnectedNowMode({
    surfaceGate: resolveSilanSurfaceGate(selection, true),
    cloudEnabled: hasCloudPublicConfig(),
    clerkLoaded: cloudAuth.loaded,
    clerkSignedIn: cloudAuth.signedIn,
  });
  const hasNowAlert = unconnectedMode !== "connected" || !isSilanNowSilentKind(nowState.kind);
  const collapsedAction = resolveSilanCollapsedHomeAction(onSilanRoute, hasNowAlert);

  const [nowPopoverOpen, setNowPopoverOpen] = useState(false);
  const effectiveNowPopoverOpen = collapsedAction === "popover" && nowPopoverOpen;

  const railBusyBots = resolveSilanSidebarBots({
    offline: Boolean(offline),
    ...(botRoster
      ? {
          bots: botRoster.bots,
          categories: botRoster.categories,
          groups: botRoster.groups,
          pendingDecisions: botRoster.pendingDecisions,
        }
      : {}),
    ...(projects ? { projects } : {}),
  }).railBusyBots;

  const activeCompanion = parseActiveSilanCompanionRoute(pathname);
  const toggleShortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const toggleLabel = toggleShortcut
    ? gt("Toggle main sidebar ({shortcut})", { shortcut: toggleShortcut })
    : gt("Toggle main sidebar");
  const silanLabel = "Silan";
  const current = (active: boolean) => (active ? ("page" as const) : undefined);
  const settingsRailActive = isSettingsPath(pathname);

  const handleRailNavigate = () => {
    if (!isSettingsPath(pathname)) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
  };

  const envSearch = silanEnvironmentSearch(explicitEnvironmentId);
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const handleSettingsClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    if (resolveSilanRailSettingsAction(settingsRailActive) === "close") {
      event.preventDefault();
      void closeAppModal();
      return;
    }
    handleRailNavigate();
    setOpen(true);
  };

  const collapsedSilanBadge = (
    <>
      <img alt="" src={COLLAPSED_STATUS_ICON[headerState.kind]} className="size-6 rounded-md" />
      {waitingCount > 0 ? (
        <span
          data-silan-rail-badge=""
          className="pointer-events-none absolute top-0 right-0 tabular-nums"
        >
          {waitingCount}
        </span>
      ) : null}
    </>
  );

  return (
    <nav
      aria-label={gt("Navigation")}
      data-silan-rail=""
      className={cn(
        "relative z-20 flex h-dvh w-12 shrink-0 flex-col items-center gap-1.5 bg-silan-rail py-3",
        isElectron && "drag-region",
        isElectron && isMacPlatform(navigator.platform) && "pt-(--workspace-topbar-height)",
      )}
    >
      <RailTooltip label={toggleLabel}>
        <button
          type="button"
          data-silan-rail-btn=""
          aria-label={gt("Toggle main sidebar")}
          aria-expanded={false}
          className={railItemClass}
          onClick={toggleSidebar}
        >
          <PanelLeftIcon className="size-4.5" strokeWidth={1.5} />
        </button>
      </RailTooltip>

      {collapsedAction === "popover" ? (
        <Popover open={effectiveNowPopoverOpen} onOpenChange={setNowPopoverOpen}>
          <RailTooltip label={silanLabel}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-silan-rail-btn=""
                  data-active={onSilanRoute ? "" : undefined}
                  aria-label={silanLabel}
                  aria-current={current(onSilanRoute)}
                  className={railItemClass}
                />
              }
            >
              {collapsedSilanBadge}
            </PopoverTrigger>
          </RailTooltip>
          <PopoverPopup side="right" align="start" sideOffset={8} padding="none" width="sm">
            <SilanNow surface="popover" onAfterNavigate={() => setNowPopoverOpen(false)} />
          </PopoverPopup>
        </Popover>
      ) : (
        <RailTooltip label={silanLabel}>
          <button
            type="button"
            data-silan-rail-btn=""
            data-active={onSilanRoute ? "" : undefined}
            aria-label={silanLabel}
            aria-current={current(onSilanRoute)}
            className={railItemClass}
            onClick={() => {
              if (collapsedAction === "expandSidebar") {
                setOpen(true);
                focusSilanComposer();
                return;
              }
              void returnToChat({ onBeforeNavigate: handleRailNavigate });
            }}
          >
            {collapsedSilanBadge}
          </button>
        </RailTooltip>
      )}

      {railBusyBots.length > 0 ? (
        <>
          <span aria-hidden className="h-2 shrink-0" />
          {railBusyBots.map((bot) => {
            const isSelected = activeCompanion?.kind === "bot" && activeCompanion.botId === bot.id;
            const label =
              bot.subtitle?.kind === "activity"
                ? `${bot.name} · ${bot.subtitle.headline}`
                : bot.name;
            return (
              <RailTooltip key={bot.id} label={label}>
                <button
                  type="button"
                  data-silan-rail-btn=""
                  data-silan-rail-bot={bot.id}
                  data-active={isSelected ? "" : undefined}
                  aria-label={label}
                  aria-current={current(isSelected)}
                  className={railItemClass}
                  onClick={() => {
                    handleRailNavigate();
                    if (isAppModalPage(pathname)) {
                      const targetHref = router.buildLocation({
                        to: "/bots/$botId",
                        params: { botId: bot.id },
                        search: envSearch,
                      }).href;
                      void leaveAppModal(
                        ({ replace }) =>
                          navigate({
                            to: "/bots/$botId",
                            params: { botId: bot.id },
                            search: envSearch,
                            ...(replace ? { replace: true } : {}),
                          }),
                        { targetHref },
                      );
                      return;
                    }
                    navigateToSilanCompanion(
                      router,
                      { kind: "bot", botId: bot.id },
                      explicitEnvironmentId,
                    );
                  }}
                >
                  <SilanCompanionAvatar avatar={bot.avatar} diameterPx={24} state={bot.ringState} />
                </button>
              </RailTooltip>
            );
          })}
        </>
      ) : null}

      <span aria-hidden className="flex-1" />
      <RailTooltip label={gt("Settings")}>
        <Link
          to="/settings"
          search={settingsSearch}
          data-silan-rail-btn=""
          data-active={settingsRailActive ? "" : undefined}
          aria-label={gt("Settings")}
          aria-current={current(settingsRailActive)}
          className={railItemClass}
          onClick={handleSettingsClick}
        >
          <SettingsIcon className="size-4.5" strokeWidth={1.5} />
        </Link>
      </RailTooltip>
    </nav>
  );
}

/** 6px ochre dot on the narrow (< 960px) [◧] topbar trigger when any item needs attention. */
function SilanNarrowTriggerDot() {
  const { waitingCount, headerState } = useSilanShellEnvironmentState();
  if (waitingCount <= 0 && headerState.kind !== "wait" && headerState.kind !== "err") {
    return null;
  }
  return <span data-silan-trigger-dot="" aria-hidden="true" />;
}

/** Quiet Notion-style bottom footer linking to `/settings`. */
function SilanSidebarFooter() {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();
  const closeAppModal = useCloseAppModal();
  const { explicitEnvironmentId, environmentId, activeConversationId } =
    useSilanShellEnvironmentState();
  const settingsActive = isSettingsPath(pathname);
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const handleSettingsClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    if (resolveSilanRailSettingsAction(settingsActive) === "close") {
      event.preventDefault();
      if (isMobile) setOpenMobile(false);
      void closeAppModal();
      return;
    }
    if (!isSettingsPath(pathname)) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    if (isMobile) setOpenMobile(false);
  };

  return (
    <footer
      data-silan-sidebar-footer=""
      className="[-webkit-app-region:no-drag] shrink-0 border-t border-border/50 px-2 py-1.5"
    >
      <Link
        to="/settings"
        search={settingsSearch}
        data-silan-row=""
        data-selected={settingsActive ? "" : undefined}
        aria-current={settingsActive ? "page" : undefined}
        onClick={handleSettingsClick}
        className={cn(
          "relative flex h-7.5 w-full items-center gap-2.5 rounded-md px-2.5 text-xs leading-5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          settingsActive
            ? "bg-silan-row-on font-medium text-foreground"
            : "font-normal text-muted-foreground",
        )}
      >
        <SettingsIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
        <span className="truncate">{gt("Settings")}</span>
      </Link>
    </footer>
  );
}

/** Unified Notion-style sidebar panel across Chat, Notes, Spaces, Companions, Memory, and Pending; Settings nav on `/settings/*`. */
function SilanSidebarPanel({
  machineSlot,
  mobileDrawerFooter,
}: {
  readonly machineSlot?: ReactNode;
  readonly mobileDrawerFooter?: ReactNode;
} = {}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const { selection } = useSilanShellEnvironmentState();
  const cloudAuth = useCloudAuthSnapshot();
  const unconnectedMode = resolveSilanUnconnectedNowMode({
    surfaceGate: resolveSilanSurfaceGate(selection, true),
    cloudEnabled: hasCloudPublicConfig(),
    clerkLoaded: cloudAuth.loaded,
    clerkSignedIn: cloudAuth.signedIn,
  });
  const pathname = useLocation({ select: (location) => location.pathname });
  const isSettingsRoute = isSettingsPath(pathname);

  if (isSettingsRoute) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-(--silan-side-panel) md:bg-transparent">
        <div className="min-h-0 flex-1 overflow-hidden">
          <SettingsSidebarNav pathname={pathname} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--silan-side-panel) md:bg-transparent">
      <SilanSidebarHeader {...(machineSlot !== undefined ? { machineSlot } : {})} />
      <div
        data-silan-sidebar-scroll=""
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto",
          isMobile ? "px-1.5 pt-0.5 pb-2.5" : "px-2 pt-0.5 pb-3",
        )}
      >
        <SilanNow />
        {unconnectedMode !== "connected" ? (
          <SilanUnconnectedSidebarSkeleton mode={unconnectedMode} isMobile={isMobile} />
        ) : (
          <SilanSidebarList />
        )}
      </div>
      {isMobile && unconnectedMode === "connected"
        ? (mobileDrawerFooter ?? (
            <Suspense fallback={null}>
              <SilanMobileDrawerAccountBar onNavigateSettings={() => setOpenMobile(false)} />
            </Suspense>
          ))
        : null}
      <SilanSidebarFooter />
    </div>
  );
}

function SilanDesktopRail() {
  const { state, isMobile, setOpen } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const settingsActive = isSettingsPath(pathname);
  const collapsed = !isMobile && state === "collapsed";

  const wasOnSettingsRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the collapsed desktop sidebar when entering Settings so the settings directory stays reachable
  useEffect(() => {
    const enteredSettings = settingsActive && !wasOnSettingsRef.current;
    wasOnSettingsRef.current = settingsActive;
    if (enteredSettings && collapsed) {
      setOpen(true);
    }
  }, [collapsed, setOpen, settingsActive]);

  if (!collapsed) return null;
  return <SilanCollapsedRail />;
}

export const silanAppShell: AppSidebarShell = {
  label: "Silan",
  rail: <SilanDesktopRail />,
  sidebar: <SilanSidebarPanel />,
  triggerBadge: <SilanNarrowTriggerDot />,
  mobileMediaQuery: SILAN_MOBILE_MEDIA_QUERY,
  resolveDefaultWidth: resolveSilanSidebarDefaultWidth,
  defaultWidth: SILAN_SIDEBAR_WIDTH,
  widthStorageKey: SILAN_SIDEBAR_WIDTH_STORAGE_KEY,
};
