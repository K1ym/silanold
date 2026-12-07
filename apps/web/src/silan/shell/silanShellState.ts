import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanEnvironment,
  resolveSilanHeaderState,
  resolveSilanNowState,
  summarizeSilanEnvironmentFacts,
  type SilanHeaderState,
  type SilanNowState,
  type SilanNowThreadInput,
  type SilanSidebarProjectInput,
  type SilanSidebarThreadInput,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useLocation } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import {
  isSilanEntryPath,
  validateSilanSearch,
} from "../../components/silan/SilanConversation.logic";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { silanNowAgendaQueryAtom } from "../her/inProgress/silanTemporalQueries";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { isSilanCompanionPath } from "./silanCompanionNavigation";

export const silanEnvironmentSelectionAtom = Atom.family(
  (environmentId: EnvironmentId | undefined) =>
    Atom.make((get) => {
      const catalog = get(environmentCatalog.catalogValueAtom);
      return resolveSilanEnvironment({
        explicit: environmentId,
        primary: get(primaryEnvironmentIdAtom),
        catalogReady: catalog.isReady,
        environments: new Map(
          [...catalog.entries.keys()].map((id) => [id, get(silan.readinessAtom(id))]),
        ),
      });
    }),
);

export type SilanPanel = "history" | "understanding" | "matters" | "memory";

export const silanActivePanelAtom = Atom.make<SilanPanel | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("silan-active-panel"),
);

export function setSilanActivePanel(panel: SilanPanel | null): void {
  if (appAtomRegistry.get(silanActivePanelAtom) !== panel) {
    appAtomRegistry.set(silanActivePanelAtom, panel);
  }
}

export function toggleSilanActivePanel(panel: SilanPanel): void {
  const current = appAtomRegistry.get(silanActivePanelAtom);
  appAtomRegistry.set(silanActivePanelAtom, current === panel ? null : panel);
}

interface SilanRouteMemory {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly conversationByEnvironment: ReadonlyMap<EnvironmentId, SilanConversationId>;
}

const silanRouteMemoryAtom = Atom.make<SilanRouteMemory>({
  explicitEnvironmentId: undefined,
  conversationByEnvironment: new Map(),
}).pipe(Atom.keepAlive, Atom.withLabel("silan-route-memory"));

export function readSilanRouteMemory(): SilanRouteMemory {
  return appAtomRegistry.get(silanRouteMemoryAtom);
}

export function rememberSilanRouteSelection(input: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly resolvedEnvironmentId: EnvironmentId | null;
  readonly conversationId: SilanConversationId | undefined;
}): void {
  const current = appAtomRegistry.get(silanRouteMemoryAtom);
  const existingConv =
    input.resolvedEnvironmentId === null
      ? undefined
      : current.conversationByEnvironment.get(input.resolvedEnvironmentId);
  const nextConvMap =
    input.resolvedEnvironmentId !== null && input.conversationId !== existingConv
      ? (() => {
          const map = new Map(current.conversationByEnvironment);
          if (input.conversationId === undefined) map.delete(input.resolvedEnvironmentId);
          else map.set(input.resolvedEnvironmentId, input.conversationId);
          return map;
        })()
      : current.conversationByEnvironment;
  if (
    current.explicitEnvironmentId === input.explicitEnvironmentId &&
    nextConvMap === current.conversationByEnvironment
  ) {
    return;
  }
  appAtomRegistry.set(silanRouteMemoryAtom, {
    explicitEnvironmentId: input.explicitEnvironmentId,
    conversationByEnvironment: nextConvMap,
  });
}

export function useSilanRememberedConversationId(
  environmentId: EnvironmentId,
): SilanConversationId | undefined {
  const routeMemory = useAtomValue(silanRouteMemoryAtom);
  return routeMemory.conversationByEnvironment.get(environmentId);
}

const lastSyncedAtAtom = Atom.family((environmentId: EnvironmentId) => {
  let lastReadyAt: string | null = null;
  return Atom.make((get) => {
    if (get(silan.readinessAtom(environmentId)).status === "ready") {
      lastReadyAt = new Date().toISOString();
    }
    return lastReadyAt;
  }).pipe(Atom.keepAlive, Atom.withLabel(`silan-last-synced-at:${environmentId}`));
});

const noLastSyncedAtAtom = Atom.make<string | null>(null);
const noCapabilityAtom = Atom.make(false);
const emptyWorksAtom = Atom.make(
  AsyncResult.initial<{ readonly works: ReadonlyArray<SilanWork> }>(),
);
const emptyEnvironmentWorksAtom = Atom.make<ReadonlyArray<SilanWork>>([]);
const emptyBotRosterAtom = Atom.make(AsyncResult.initial<SilanGetBotRosterResult>());
const emptyPendingCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>(
  [],
);

type SilanShellThreadStub = SilanNowThreadInput &
  SilanSidebarThreadInput & { readonly environmentId: EnvironmentId };

const EMPTY_DELEGATED_UNDER_PARENT: ReadonlySet<string> = new Set();
const EMPTY_SHELL_THREADS: ReadonlyArray<SilanShellThreadStub> = [];

const dismissedNowDoneKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("silan-dismissed-now-done"),
);

export function dismissSilanNowDoneItem(key: string): void {
  const current = appAtomRegistry.get(dismissedNowDoneKeysAtom);
  if (current.has(key)) return;
  const next = new Set(current);
  next.add(key);
  appAtomRegistry.set(dismissedNowDoneKeysAtom, next);
}

export function focusSilanComposer(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>("[data-silan-composer-input]")?.focus();
  });
}

/** Minute-aligned local Date so day-period transitions update without per-second ticks. */
export function useMinuteNow(): Date {
  const [now, setNow] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to local wall-clock minute boundaries while mounted
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const current = new Date();
      setNow(current);
      const msToNextMinute = 60_000 - (current.getSeconds() * 1_000 + current.getMilliseconds());
      timer = setTimeout(schedule, Math.max(1_000, msToNextMinute));
    };
    const start = new Date();
    const initialDelay = 60_000 - (start.getSeconds() * 1_000 + start.getMilliseconds());
    timer = setTimeout(schedule, Math.max(1_000, initialDelay));
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
  return now;
}

export function useSilanShellEnvironmentState() {
  const location = useLocation();
  const routeMemory = useAtomValue(silanRouteMemoryAtom);
  const onSilanSurface =
    isSilanEntryPath(location.pathname) ||
    location.pathname === "/notes" ||
    location.pathname === "/her" ||
    location.pathname === "/inbox" ||
    isSilanCompanionPath(location.pathname);
  const urlSearch = onSilanSurface
    ? validateSilanSearch(location.search as Record<string, unknown>)
    : {};
  const explicitEnvironmentId = onSilanSurface
    ? urlSearch.environmentId
    : routeMemory.explicitEnvironmentId;
  const selection = useAtomValue(silanEnvironmentSelectionAtom(explicitEnvironmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const activeConversationId =
    isSilanEntryPath(location.pathname) && urlSearch.conversationId !== undefined
      ? urlSearch.conversationId
      : environmentId !== null
        ? routeMemory.conversationByEnvironment.get(environmentId)
        : undefined;

  const lastSyncedAt = useAtomValue(
    environmentId === null ? noLastSyncedAtAtom : lastSyncedAtAtom(environmentId),
  );
  const now = useMinuteNow();
  const dismissedDoneKeys = useAtomValue(dismissedNowDoneKeysAtom);
  const environmentReady = environmentId !== null && selection.status === "ready";
  const spacesView = useSilanSpaces(environmentReady ? environmentId : null);
  const spacesSupported = useAtomValue(
    environmentReady && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noCapabilityAtom,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    environmentReady && spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );
  const environmentWorks = useAtomValue(
    environmentReady ? silan.environmentWorksAtom(environmentId) : emptyEnvironmentWorksAtom,
  );
  const activeWorkResult = useAtomValue(
    environmentReady && activeConversationId !== undefined
      ? silan.workAtom(environmentId, activeConversationId)
      : emptyWorksAtom,
  );
  const botRosterResult = useAtomValue(
    environmentReady ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const pendingCredentialRequests = useAtomValue(
    environmentReady && typeof silan.pendingCredentialRequestsAtom === "function"
      ? silan.pendingCredentialRequestsAtom(environmentId)
      : emptyPendingCredentialRequestsAtom,
  );
  const memorySupported = useAtomValue(
    environmentReady && typeof silan.memoryCapability === "function"
      ? silan.memoryCapability(environmentId)
      : noCapabilityAtom,
  );
  const nowAgendaQuery = useEnvironmentQuery(
    environmentReady && memorySupported
      ? silanNowAgendaQueryAtom({ environmentId, input: { environmentId } })
      : null,
  );

  const activeWorks: ReadonlyArray<SilanWork> = AsyncResult.isSuccess(activeWorkResult)
    ? activeWorkResult.value.works
    : [];
  const works: ReadonlyArray<SilanWork> =
    activeWorks.length === 0
      ? environmentWorks
      : environmentWorks.length === 0
        ? activeWorks
        : (() => {
            const seen = new Set(activeWorks.map((work) => work.id));
            return [...activeWorks, ...environmentWorks.filter((work) => !seen.has(work.id))];
          })();

  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const bots = botRoster?.bots;
  const botDecisions = botRoster?.pendingDecisions;
  const threadAssignments = botRoster?.threadAssignments;

  const envProjects: ReadonlyArray<SilanSidebarProjectInput> = (() => {
    if (environmentId === null) return [];
    const byId = new Map<ProjectId, SilanSidebarProjectInput>();
    for (const space of spacesView.spaces) {
      for (const mount of space.mounts) {
        if (mount.workspaceRoot === null || byId.has(mount.projectId)) continue;
        byId.set(mount.projectId, {
          id: mount.projectId,
          environmentId,
          title: mount.label ?? mount.repoTitle ?? mount.workspaceRoot,
          workspaceRoot: mount.workspaceRoot,
          createdAt: mount.createdAt,
          updatedAt: mount.updatedAt,
        });
      }
    }
    const fallbackIso = now.toISOString();
    for (const project of mountableProjectsQuery.data?.projects ?? []) {
      if (byId.has(project.projectId)) continue;
      byId.set(project.projectId, {
        id: project.projectId,
        environmentId,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        createdAt: fallbackIso,
        updatedAt: fallbackIso,
      });
    }
    return [...byId.values()];
  })();
  const threads = EMPTY_SHELL_THREADS;
  const envThreads = EMPTY_SHELL_THREADS;
  const delegatedUnderParentKeys = EMPTY_DELEGATED_UNDER_PARENT;

  const offline = environmentId !== null && selection.status === "offline";
  const botRosterLoading = environmentReady && AsyncResult.isInitial(botRosterResult);
  const facts = summarizeSilanEnvironmentFacts({
    now,
    offline,
    lastSyncedAt,
    threads: envThreads,
    works,
    ...(bots === undefined ? {} : { bots }),
    ...(botDecisions === undefined ? {} : { botDecisions }),
    credentialRequests: pendingCredentialRequests,
    ...(threadAssignments === undefined ? {} : { threadAssignments }),
    delegatedUnderParentKeys,
  });
  const headerState: SilanHeaderState = resolveSilanHeaderState(facts);
  const nowState: SilanNowState = resolveSilanNowState({
    now,
    offline,
    lastSyncedAt,
    threads: envThreads,
    works,
    ...(bots === undefined ? {} : { bots }),
    ...(botDecisions === undefined ? {} : { botDecisions }),
    credentialRequests: pendingCredentialRequests,
    ...(nowAgendaQuery.data?.items ? { agendaItems: nowAgendaQuery.data.items } : {}),
    ...(threadAssignments === undefined ? {} : { threadAssignments }),
    delegatedUnderParentKeys,
    dismissedDoneKeys,
  });

  return {
    now,
    pathname: location.pathname,
    onSilanRoute: isSilanEntryPath(location.pathname),
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    offline,
    projects: envProjects,
    threads,
    envThreads,
    works,
    botRoster,
    botRosterLoading,
    delegatedUnderParentKeys,
    waitingCount: facts.waitingCount,
    headerState,
    nowState,
  };
}
