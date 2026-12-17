import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { APP_VERSION } from "../../branding";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { listSilanReadyProviders } from "../../silan/onboarding/silanOnboarding.logic";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import {
  isSettingsPathAvailableWithoutComputer,
  orderSettingsMobileGroups,
} from "./settingsLanding.logic";
import {
  revealSettingsSearchTarget,
  searchSettings,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";

const T3ConnectSidebarSignIn = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarSignIn,
  })),
);
const T3ConnectSidebarAvatar = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarAvatar,
  })),
);

const SETTINGS_DETAIL_TITLE_PARENTS: Readonly<Record<string, SettingsPath>> = {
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

function useActiveSettingsEnvironmentId() {
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  if (scope?.environment?.environmentId) return scope.environment.environmentId;
  const connected = environments.find((env) => env.connection.phase === "connected");
  return connected?.environmentId ?? primaryEnvironmentId;
}

function SilanModelSummary({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const activeModel = settings.silanModel?.model?.trim();
  if (activeModel) {
    return (
      <span
        data-silan-settings-mono=""
        className="max-w-36 truncate text-xs text-muted-foreground tabular-nums"
      >
        {activeModel}
      </span>
    );
  }
  const savedCount = settings.silanModel?.models?.length ?? 0;
  if (savedCount > 0) {
    return (
      <span data-silan-settings-mono="" className="text-xs text-muted-foreground tabular-nums">
        {savedCount}
      </span>
    );
  }
  return null;
}

function ProvidersSummary({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const gt = useGT();
  const { machines } = useProviderUpdates();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const updateCount = machines.reduce((sum, machine) => sum + machine.candidates.length, 0);
  if (updateCount > 0) {
    return (
      <span className="rounded-md bg-silan-row px-1.5 py-0.5 text-2xs font-medium text-foreground tabular-nums">
        {gt("{count} updates", { count: updateCount })}
      </span>
    );
  }
  if (!providers) return null;
  const readyCount = listSilanReadyProviders({ providers, settings }).length;
  if (readyCount === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 rounded-full bg-silan-ochre" aria-hidden="true" />
        <T context="coding provider sidebar badge">Not set up</T>
      </span>
    );
  }
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {gt("{count} ready", { count: readyCount })}
    </span>
  );
}

function DelegationSummary({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const catalog = useAtomValue(silan.mcpSettingsAtom(environmentId));
  if (!AsyncResult.isSuccess(catalog) || catalog.value.servers.length === 0) return null;
  return (
    <span data-silan-settings-mono="" className="text-xs text-muted-foreground tabular-nums">
      {`MCP ${catalog.value.servers.length}`}
    </span>
  );
}

function CredentialsSummary({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const catalog = useAtomValue(silan.credentialsAtom(environmentId));
  if (!AsyncResult.isSuccess(catalog)) return null;
  const activeCount = catalog.value.credentials.filter((cred) => cred.revokedAt === null).length;
  if (activeCount <= 0) return null;
  return (
    <span data-silan-settings-mono="" className="text-xs text-muted-foreground tabular-nums">
      {activeCount}
    </span>
  );
}

function AppearanceSummary() {
  const { appearanceMode } = useTheme();
  return (
    <span className="text-xs text-muted-foreground">
      {appearanceMode === "system" ? (
        <T context="appearance summary value">System</T>
      ) : appearanceMode === "dark" ? (
        <T context="appearance summary value">Dark</T>
      ) : (
        <T context="appearance summary value">Light</T>
      )}
    </span>
  );
}

function ConnectionsSummary() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const connectedCount = environments.filter((env) => env.connection.phase === "connected").length;
  if (connectedCount > 1) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
        <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
        {gt("{count} online", { count: connectedCount })}
      </span>
    );
  }
  if (connectedCount === 1) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
        <T context="connections summary value">Online</T>
      </span>
    );
  }
  if (environments.length > 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 rounded-full bg-silan-ochre" aria-hidden="true" />
        <T>Offline</T>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="size-1.5 rounded-full bg-silan-ochre" aria-hidden="true" />
      <T context="connections summary value">Not connected</T>
    </span>
  );
}

function AboutSummary() {
  const updateState = useDesktopUpdateState();
  const hasUpdate =
    isElectron &&
    updateState !== null &&
    (updateState.status === "available" || updateState.status === "downloaded");
  if (hasUpdate) {
    return (
      <span className="text-xs font-medium text-foreground">
        {updateState.status === "available" && updateState.manualDownloadOnly ? (
          <T>Update available</T>
        ) : (
          <T>Update ready</T>
        )}
      </span>
    );
  }
  return (
    <span data-silan-settings-mono="" className="text-xs text-muted-foreground tabular-nums">
      v{APP_VERSION}
    </span>
  );
}

function MobileRowSummary({
  to,
  environmentId,
}: {
  readonly to: SettingsPath;
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>> | null;
}) {
  if (to === "/settings/appearance") return <AppearanceSummary />;
  if (to === "/settings/connections") return <ConnectionsSummary />;
  if (to === "/settings/about") return <AboutSummary />;
  if (!environmentId) return null;
  if (to === "/settings/silan-model") {
    return <SilanModelSummary environmentId={environmentId} />;
  }
  if (to === "/settings/providers") {
    return <ProvidersSummary environmentId={environmentId} />;
  }
  if (to === "/settings/delegation") {
    return <DelegationSummary environmentId={environmentId} />;
  }
  if (to === "/settings/secrets") {
    return <CredentialsSummary environmentId={environmentId} />;
  }
  return null;
}

export function SettingsMobileDetailHeader({ pathname }: { readonly pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const closeAppModal = useCloseAppModal();
  const resolvedPath = (SETTINGS_DETAIL_TITLE_PARENTS[pathname] ?? pathname) as SettingsPath;
  const titleKey =
    SETTINGS_NAV_LABELS[resolvedPath] ?? SETTINGS_SECTION_LABELS[resolvedPath] ?? null;
  const title = titleKey ? m(titleKey) : gt("Settings");

  return (
    <header
      data-silan-settings-mobile-header="detail"
      className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/80 bg-background px-2"
    >
      <div className="flex min-w-0 items-center justify-start">
        <button
          type="button"
          data-settings-mobile-back=""
          onClick={() => {
            void navigate({ to: "/settings", search: true });
          }}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
          <span>
            <T>Settings</T>
          </span>
        </button>
      </div>

      <h1 className="min-w-0 truncate text-center text-sm font-medium text-foreground">{title}</h1>

      <div className="flex min-w-0 items-center justify-end">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt("Close settings")}
          data-settings-mobile-close=""
          onClick={() => {
            void closeAppModal();
          }}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </header>
  );
}

export function SettingsMobileIndex() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const closeAppModal = useCloseAppModal();
  const { environments } = useEnvironments();
  const connectedEnvironments = environments.filter((env) => env.connection.phase === "connected");
  const hasConnectedEnvironment = connectedEnvironments.length > 0;
  const activeEnvironmentId = useActiveSettingsEnvironmentId();
  const activeConnectedEnv =
    connectedEnvironments.find((env) => env.environmentId === activeEnvironmentId) ??
    connectedEnvironments[0] ??
    null;

  const [query, setQuery] = useState("");
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems, m);
  const isSearching = query.trim().length > 0;

  const orderedGroups = orderSettingsMobileGroups({
    groups: SETTINGS_NAV_GROUPS,
    hasConnectedEnvironment,
  });

  const handleOpenSection = (to: SettingsPath) => {
    void navigate({
      to,
      search: true,
      hash: "",
      hashScrollIntoView: false,
    });
  };

  const handleSearchResultClick = (item: SettingsSearchItem) => {
    setQuery("");
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    void navigate({
      to: item.to,
      search: true,
      hash: targetId,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  return (
    <div
      data-silan-settings-mobile-index=""
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <header
        data-silan-settings-mobile-header="index"
        className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/80 bg-background px-2"
      >
        <div className="flex min-w-0 items-center justify-start">
          <button
            type="button"
            data-settings-mobile-exit=""
            onClick={() => {
              void closeAppModal();
            }}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
            <span>
              <T>Back</T>
            </span>
          </button>
        </div>

        <h1 className="min-w-0 truncate text-center text-sm font-medium text-foreground">
          <T>Settings</T>
        </h1>

        <div className="flex min-w-0 items-center justify-end">
          {activeConnectedEnv ? (
            <span className="max-w-28 truncate rounded-md bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
              {activeConnectedEnv.label}
            </span>
          ) : null}
        </div>
      </header>

      <div className="scrollbar-gutter-both flex-1 overflow-y-auto px-4 pt-3 pb-8">
        <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
          <div className="flex h-9 items-center gap-2 rounded-lg bg-silan-mist px-2.5 text-sm text-muted-foreground ring-1 ring-inset ring-border/60 focus-within:bg-(--silan-paper) focus-within:ring-ring">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={gt("Search settings")}
              aria-label={gt("Search settings")}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
            />
            {isSearching ? (
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt("Clear settings search")}
                onClick={() => setQuery("")}
              >
                <XIcon className="size-3" />
              </Button>
            ) : null}
          </div>

          {isSearching ? (
            results.length === 0 ? (
              <p role="status" className="py-8 text-center text-sm text-muted-foreground">
                <T>No settings found</T>
              </p>
            ) : (
              <div className="divide-y divide-border/60 overflow-hidden rounded-xl bg-(--silan-side-panel) ring-1 ring-inset ring-border/60">
                {results.map((item) => {
                  const disabled =
                    !hasConnectedEnvironment && !isSettingsPathAvailableWithoutComputer(item.to);
                  if (disabled) {
                    return (
                      <div
                        key={item.id}
                        aria-disabled="true"
                        className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2.5 text-muted-foreground opacity-55"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{m(item.title)}</span>
                          <span className="block truncate text-xs text-muted-foreground/80">
                            {m(SETTINGS_SECTION_LABELS[item.to])}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs">
                          <T>Computer required</T>
                        </span>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSearchResultClick(item)}
                      className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-silan-row active:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-foreground">
                          {m(item.title)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {m(SETTINGS_SECTION_LABELS[item.to])}
                        </span>
                      </span>
                      <ChevronRightIcon
                        className="size-3.5 shrink-0 text-muted-foreground/70"
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <>
              {orderedGroups.map((group) => (
                <section key={group.heading} className="space-y-1.5">
                  <div className="px-1.5">
                    <h2 className="text-xs font-medium text-muted-foreground">
                      {m(group.heading)}
                    </h2>
                    {group.subtitle ? (
                      <p className="text-2xs text-muted-foreground">{m(group.subtitle)}</p>
                    ) : null}
                  </div>
                  <div className="divide-y divide-border/60 overflow-hidden rounded-xl bg-(--silan-side-panel) ring-1 ring-inset ring-border/60">
                    {group.paths.map((to) => {
                      const available =
                        hasConnectedEnvironment || isSettingsPathAvailableWithoutComputer(to);
                      if (!available) {
                        return (
                          <div
                            key={to}
                            aria-disabled="true"
                            data-settings-mobile-item={to}
                            className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2.5 text-sm text-muted-foreground opacity-55"
                          >
                            <span className="min-w-0 truncate">{m(SETTINGS_NAV_LABELS[to])}</span>
                            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                              <T>Computer required</T>
                              <ChevronRightIcon
                                className="size-3.5 shrink-0 opacity-50"
                                aria-hidden="true"
                              />
                            </span>
                          </div>
                        );
                      }
                      return (
                        <button
                          key={to}
                          type="button"
                          data-settings-mobile-item={to}
                          onClick={() => handleOpenSection(to)}
                          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-silan-row active:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          <span className="min-w-0 truncate">{m(SETTINGS_NAV_LABELS[to])}</span>
                          <span className="inline-flex shrink-0 items-center gap-1.5">
                            <MobileRowSummary
                              to={to}
                              environmentId={hasConnectedEnvironment ? activeEnvironmentId : null}
                            />
                            <ChevronRightIcon
                              className="size-3.5 shrink-0 text-muted-foreground/70"
                              aria-hidden="true"
                            />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}

              <section className="space-y-1.5">
                <div className="divide-y divide-border/60 overflow-hidden rounded-xl bg-(--silan-side-panel) ring-1 ring-inset ring-border/60">
                  <button
                    type="button"
                    data-settings-mobile-item="/settings/about"
                    onClick={() => handleOpenSection("/settings/about")}
                    className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-silan-row active:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="min-w-0 truncate">
                      {m(SETTINGS_NAV_LABELS["/settings/about"])}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5">
                      <MobileRowSummary to="/settings/about" environmentId={null} />
                      <ChevronRightIcon
                        className="size-3.5 shrink-0 text-muted-foreground/70"
                        aria-hidden="true"
                      />
                    </span>
                  </button>
                </div>
              </section>

              <div className={cn("empty:hidden")}>
                <Suspense fallback={null}>
                  <T3ConnectSidebarSignIn />
                </Suspense>
                <Suspense fallback={null}>
                  <T3ConnectSidebarAvatar />
                </Suspense>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
