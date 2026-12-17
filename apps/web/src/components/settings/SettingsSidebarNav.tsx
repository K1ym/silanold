import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  BarChart3Icon,
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  createLucideIcon,
  FileDiffIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MicIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { resolveEventKeys } from "@t3tools/shared/keybindings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";

import { APP_VERSION } from "../../branding";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { GlideMenu } from "../../silan/settings/GlideMenu";
import "../../silan/settings/silanSettings.css";
import { listSilanReadyProviders } from "../../silan/onboarding/silanOnboarding.logic";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  SidebarContent,
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  revealSettingsSearchTarget,
  searchSettings,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";

const SnapShotIcon = createLucideIcon("snap-shot", [
  [
    "path",
    {
      d: "M8 3H6a3 3 0 0 0-3 3v2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2",
      key: "capture-frame",
    },
  ],
  ["rect", { width: "10", height: "8", x: "7", y: "8", rx: "2", key: "window" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "lens" }],
]);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/silan-model": MessageCircleIcon,
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/snap-shot": SnapShotIcon,
  "/settings/providers": BotIcon,
  "/settings/delegation": ShieldAlertIcon,
  "/settings/mcp": BlocksIcon,
  "/settings/usage": BarChart3Icon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/browser": GlobeIcon,
  "/settings/devices": SmartphoneIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

// Detail or consolidated sub-routes highlight the Unified Settings v3 item that owns them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/mcp": "/settings/delegation",
  "/settings/general": "/settings/appearance",
  "/settings/voice": "/settings/chat",
  "/settings/threads": "/settings/chat",
  "/settings/scheduled-tasks": "/settings/chat",
  "/settings/snap-shot": "/settings/keybindings",
  "/settings/browser": "/settings/projects",
  "/settings/diffs": "/settings/projects",
  "/settings/source-control": "/settings/projects",
  "/settings/worktrees": "/settings/projects",
  "/settings/devices": "/settings/projects",
  "/settings/access": "/settings/connections",
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/labs": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

// Attached only to the highlighted result, so it runs whenever the highlight lands on a row.
function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="size-4 h-5 shrink-0 text-(--sidebar-icon-color)" />;
}

function useSettingsSidebarEnvironmentId() {
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const machineParam = useLocation({
    select: (location) => {
      const search = location.search as Record<string, unknown> | undefined;
      return typeof search?.machine === "string" ? search.machine : undefined;
    },
  });
  if (scope?.environment?.environmentId) return scope.environment.environmentId;
  if (machineParam) {
    const matched = environments.find((environment) => environment.environmentId === machineParam);
    if (matched) return matched.environmentId;
  }
  return primaryEnvironmentId;
}

function SilanModelCountBadge() {
  const environmentId = useSettingsSidebarEnvironmentId();
  if (!environmentId) return null;
  return <EnvironmentSilanModelCountBadge environmentId={environmentId} />;
}

function EnvironmentSilanModelCountBadge({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const savedModelsCount = settings.silanModel?.models?.length ?? 0;
  const count = savedModelsCount > 0 ? savedModelsCount : settings.silanModel?.model ? 1 : 0;
  if (count <= 0) return null;
  return (
    <span
      data-silan-settings-mono=""
      aria-hidden="true"
      className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
    >
      {count}
    </span>
  );
}

function ProviderSidebarBadge() {
  const environmentId = useSettingsSidebarEnvironmentId();
  const gt = useGT();
  const { machines } = useProviderUpdates();
  const updateCount = machines.reduce((sum, machine) => sum + machine.candidates.length, 0);
  if (updateCount > 0) {
    return (
      <span
        data-silan-provider-updates-badge=""
        aria-hidden="true"
        className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 rounded-md bg-silan-row px-1.75 py-0.5 text-2xs leading-tight font-medium text-foreground tabular-nums"
      >
        {gt("{count} updates", { count: updateCount })}
      </span>
    );
  }
  if (!environmentId) return null;
  return <EnvironmentProviderReadinessBadge environmentId={environmentId} />;
}

function EnvironmentProviderReadinessBadge({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  if (!providers) return null;
  const readyCount = listSilanReadyProviders({ providers, settings }).length;
  if (readyCount === 0) {
    return (
      <span
        data-silan-provider-unconfigured-badge=""
        aria-hidden="true"
        className="pointer-events-none absolute end-2.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1.25 text-2xs text-sidebar-muted-foreground"
      >
        <span className="size-1.5 rounded-full bg-silan-ochre" />
        <span>
          <T context="coding provider sidebar badge">Not set up</T>
        </span>
      </span>
    );
  }
  return (
    <span
      data-silan-settings-mono=""
      aria-hidden="true"
      className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
    >
      {readyCount}
    </span>
  );
}

function McpCountBadge() {
  const environmentId = useSettingsSidebarEnvironmentId();
  if (!environmentId) return null;
  return <EnvironmentMcpCountBadge environmentId={environmentId} />;
}

function CredentialsCountBadge() {
  const environmentId = useSettingsSidebarEnvironmentId();
  if (!environmentId) return null;
  return <EnvironmentCredentialsCountBadge environmentId={environmentId} />;
}

function EnvironmentCredentialsCountBadge({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const catalog = useAtomValue(silan.credentialsAtom(environmentId));
  if (!AsyncResult.isSuccess(catalog)) return null;
  const activeCount = catalog.value.credentials.filter((cred) => cred.revokedAt === null).length;
  if (activeCount <= 0) return null;
  return (
    <span
      data-silan-settings-mono=""
      aria-hidden="true"
      className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
    >
      {activeCount}
    </span>
  );
}

function EnvironmentMcpCountBadge({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const catalog = useAtomValue(silan.mcpSettingsAtom(environmentId));
  if (!AsyncResult.isSuccess(catalog) || catalog.value.servers.length === 0) return null;
  return (
    <span
      data-silan-settings-mono=""
      aria-hidden="true"
      className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
    >
      {`MCP ${catalog.value.servers.length}`}
    </span>
  );
}

function AboutFooterVersionRow({
  active,
  onClick,
}: {
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  const updateState = useDesktopUpdateState();
  const statusLabel = (() => {
    if (!isElectron || !updateState) return null;
    if (updateState.status === "available" && updateState.manualDownloadOnly) {
      return <T>Update available</T>;
    }
    if (updateState.status === "available" || updateState.status === "downloaded") {
      return <T>Update ready</T>;
    }
    if (updateState.status === "up-to-date") {
      return <T>Up to date</T>;
    }
    return null;
  })();

  return (
    <div className="mt-auto shrink-0 border-t border-sidebar-border/80 px-3 pt-2.5 pb-3 min-[1800px]:px-3.5 min-[1800px]:pb-3.5">
      <button
        type="button"
        data-settings-about-footer=""
        aria-current={active ? "page" : undefined}
        onClick={onClick}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
          active
            ? "bg-silan-row-on font-medium text-foreground"
            : "text-sidebar-muted-foreground hover:bg-silan-row hover:text-sidebar-foreground",
        )}
      >
        <span className="truncate">
          <T>About Silan</T> ·{" "}
          <span data-silan-settings-mono="" className="tabular-nums">
            v{APP_VERSION}
          </span>
        </span>
        {statusLabel ? (
          <span className="shrink-0 font-medium text-primary">{statusLabel}</span>
        ) : null}
      </button>
    </div>
  );
}

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0, gt("Settings sections"));
  const navigate = useNavigate();
  const closeAppModal = useCloseAppModal();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environments } = useEnvironments();
  const currentHash = useLocation({ select: (location) => location.hash });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems, m);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setActiveResultIndex(maxResultIndex);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleSectionClick = (to: SettingsPath) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to,
      search: true,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setActiveResultIndex(0);
  };
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    clearSearch();
    if (isMobile) setOpenMobile(false);
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      search: true,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && isSearching) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  const machineCount = environments.length > 1 ? environments.length : 0;

  const renderBadge = (to: SettingsPath) => {
    if (to === "/settings/silan-model") {
      return <SilanModelCountBadge />;
    }
    if (to === "/settings/providers") {
      return <ProviderSidebarBadge />;
    }
    if (to === "/settings/delegation") {
      return <McpCountBadge />;
    }
    if (to === "/settings/secrets") {
      return <CredentialsCountBadge />;
    }
    const count = to === "/settings/connections" ? machineCount : 0;
    if (count <= 0) return null;
    return (
      <span
        data-silan-settings-mono=""
        aria-hidden="true"
        className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
      >
        {count}
      </span>
    );
  };

  const renderNavGroup = (group: (typeof SETTINGS_NAV_GROUPS)[number], index: number) => (
    <div key={group.heading} className="flex flex-col gap-0.5">
      <h3
        id={`settings-nav-group-${index}`}
        className={cn(
          "px-2.5 pt-1 text-xs font-medium text-sidebar-muted-foreground",
          group.headingHidden && "sr-only",
        )}
      >
        {m(group.heading)}
      </h3>
      {group.subtitle && !group.headingHidden ? (
        <p className="px-2.5 pb-0.5 text-2xs text-sidebar-muted-foreground">{m(group.subtitle)}</p>
      ) : null}
      {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
      <div role="group" aria-labelledby={`settings-nav-group-${index}`}>
        <SidebarMenu>
          {group.paths.map((to) => {
            const isActive = activePath === to || activePath.startsWith(`${to}/`);
            return (
              <SidebarMenuItem key={to} className="relative">
                <SidebarMenuButton
                  data-settings-section={to}
                  data-glide-item=""
                  aria-current={isActive ? "page" : undefined}
                  isActive={isActive}
                  onClick={() => handleSectionClick(to)}
                >
                  <span className="truncate">{m(SETTINGS_NAV_LABELS[to])}</span>
                </SidebarMenuButton>
                {renderBadge(to)}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </div>
    </div>
  );

  return (
    <nav
      {...navArea}
      data-silan-settings-nav=""
      role="navigation"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent text-sidebar-foreground"
    >
      <SidebarContent>
        <SidebarGroup>
          <div className="flex min-h-full flex-1 flex-col gap-2.5 min-[1800px]:gap-3">
            {/* Back to chat */}
            <button
              type="button"
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void closeAppModal();
              }}
              className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-silan-row hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ArrowLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                <T>Back to chat</T>
              </span>
            </button>

            {/* Search settings */}
            <div className="flex h-8 items-center gap-2 rounded-md bg-silan-mist px-2.5 text-xs text-sidebar-muted-foreground ring-1 ring-inset ring-border/60 transition-colors focus-within:bg-(--silan-paper) focus-within:ring-ring">
              <SearchIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground/80" />
              {/* Native search inputs clear on Escape even during IME composition. */}
              <SidebarInput
                ref={searchInputRef}
                nativeInput
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setActiveResultIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder={gt("Search")}
                aria-label={gt("Search settings")}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isSearching && hasResults}
                aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
                aria-activedescendant={
                  isSearching && results[activeResultIndex]
                    ? `settings-search-result-${results[activeResultIndex].id}`
                    : undefined
                }
                className="min-w-0 flex-1"
              />
              {isSearching ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt("Clear settings search")}
                  onClick={() => {
                    clearSearch();
                    searchInputRef.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : (
                <Kbd>/</Kbd>
              )}
            </div>

            {isSearching && results.length === 0 ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                <T>No settings found</T>
              </p>
            ) : null}

            {isSearching ? (
              <GlideMenu skipActiveSelector={null}>
                <SidebarMenu
                  id={hasResults ? "settings-search-results" : undefined}
                  role={hasResults ? "listbox" : undefined}
                  aria-label={hasResults ? gt("Settings search results") : undefined}
                >
                  {results.map((item, index) => (
                    <SidebarMenuItem
                      key={item.id}
                      role="presentation"
                      ref={index === activeResultIndex ? scrollResultIntoView : undefined}
                    >
                      <SidebarMenuButton
                        id={`settings-search-result-${item.id}`}
                        data-glide-item=""
                        role="option"
                        aria-selected={index === activeResultIndex}
                        tabIndex={-1}
                        size="sm"
                        isActive={index === activeResultIndex}
                        className="h-auto min-h-10 items-start"
                        onMouseMove={() => setActiveResultIndex(index)}
                        onClick={() => handleSearchResultClick(item)}
                      >
                        <SettingsSectionIcon to={item.to} />
                        <span className="min-w-0 flex-1">
                          <span
                            data-silan-settings-search-title=""
                            className="block truncate font-medium text-sidebar-foreground"
                          >
                            {m(item.title)}
                          </span>
                          <span className="block truncate text-2xs text-sidebar-muted-foreground/75">
                            {m(SETTINGS_SECTION_LABELS[item.to])}
                          </span>
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </GlideMenu>
            ) : (
              <GlideMenu className="flex min-h-0 flex-1 flex-col">
                <div
                  onKeyDown={handleSettingsSectionKeyDown}
                  className="flex flex-col gap-2.5 min-[1800px]:gap-3"
                >
                  {SETTINGS_NAV_GROUPS.map((group, index) => renderNavGroup(group, index))}
                </div>
              </GlideMenu>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
      {isSearching ? null : (
        <AboutFooterVersionRow
          active={activePath === "/settings/about"}
          onClick={() => handleSectionClick("/settings/about")}
        />
      )}
    </nav>
  );
}
