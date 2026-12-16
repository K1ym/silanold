import { msg } from "gt-react";
import { m } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { ClientSettings } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import { silanEnvironmentSearch, silanHomeSearch } from "../silan/shell/silanSearch";
import { rememberSilanRouteSelection } from "../silan/shell/silanShellState";
import { environmentSummaries } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { silan } from "../state/silan";
import { environmentThreadShells } from "../state/threads";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import { resolveSidebarThreadStatus, type SidebarThreadStatus } from "./Sidebar.logic";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  loadThreadNotificationTarget,
  shouldSuppressThreadCompletionNotification,
  type SilanNotificationOwnershipSource,
  type ThreadNotificationDestination,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { toastManager } from "./ui/toast";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly completionConsumed: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly status: SidebarThreadStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  reconnecting: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<
    string,
    {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      kind: ThreadNotificationKind;
      notification: Notification;
    }
  >();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const primedOwnership = new Map<EnvironmentId, () => void>();
  let disposed = false;
  let openRequestSeq = 0;

  const releaseUnusedPrimedOwnership = () => {
    const needed = new Set<EnvironmentId>();
    for (const entry of pending.values()) needed.add(entry.environmentId);
    for (const key of openToasts.keys()) needed.add(parseThreadKey(key).environmentId);
    for (const [environmentId, stop] of primedOwnership) {
      if (needed.has(environmentId)) continue;
      stop();
      primedOwnership.delete(environmentId);
    }
  };
  const primeEnvironmentOwnership = (environmentId: EnvironmentId) => {
    if (primedOwnership.has(environmentId)) return;
    const serverConfig = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (
      serverConfig?.silanConversations !== true ||
      !registry.get(silan.workCapability(environmentId))
    ) {
      return;
    }
    const unsubWorks = registry.subscribe(silan.environmentWorksAtom(environmentId), () => {});
    const unsubRoster = registry.subscribe(silan.botRosterAtom(environmentId), () => {});
    primedOwnership.set(environmentId, () => {
      unsubWorks();
      unsubRoster();
    });
  };

  const readSilanAttentionContext = (environmentId: EnvironmentId) => {
    const serverConfig = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (
      serverConfig?.silanConversations !== true ||
      !registry.get(silan.workCapability(environmentId))
    ) {
      return null;
    }
    const rosterResult = registry.get(silan.botRosterAtom(environmentId));
    const botRoster = AsyncResult.isSuccess(rosterResult) ? rosterResult.value : null;
    return {
      works: registry.get(silan.environmentWorksAtom(environmentId)),
      threadAssignments: botRoster?.threadAssignments,
    };
  };

  const trackNotification = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    kind: ThreadNotificationKind,
    notification: Notification,
  ) => {
    pending.get(notification.tag)?.notification.close();
    pending.set(notification.tag, { environmentId, threadId, kind, notification });
    primeEnvironmentOwnership(environmentId);
    setNotificationBadge(pending.size);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<
    string,
    Array<{ readonly id: ToastId; readonly kind: ThreadNotificationKind }>
  >();
  const forgetToast = (key: string, toastId: ToastId) => {
    const remaining = (openToasts.get(key) ?? []).filter((toast) => toast.id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, remaining);
    releaseUnusedPrimedOwnership();
  };
  const closeToasts = (shouldClose: (key: string) => boolean) => {
    for (const [key, toasts] of openToasts) {
      if (!shouldClose(key)) continue;
      for (const toast of toasts) toastManager.close(toast.id);
      openToasts.delete(key);
    }
    releaseUnusedPrimedOwnership();
  };
  const closeConsumedCompletionNotifications = (
    environmentId: EnvironmentId,
    context: ReturnType<typeof readSilanAttentionContext>,
  ) => {
    if (context === null) return;
    let closedAnyToast = false;
    for (const [key, toasts] of openToasts) {
      const parsed = parseThreadKey(key);
      if (parsed.environmentId !== environmentId) continue;
      if (!toasts.some((toast) => toast.kind === "completion")) continue;
      if (
        !shouldSuppressThreadCompletionNotification({
          threadId: parsed.threadId,
          ...context,
        })
      ) {
        continue;
      }
      const remaining: Array<{ readonly id: ToastId; readonly kind: ThreadNotificationKind }> = [];
      for (const toast of toasts) {
        if (toast.kind === "completion") {
          toastManager.close(toast.id);
          closedAnyToast = true;
        } else {
          remaining.push(toast);
        }
      }
      if (remaining.length === 0) openToasts.delete(key);
      else openToasts.set(key, remaining);
    }
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (entry.environmentId !== environmentId || entry.kind !== "completion") continue;
      if (
        !shouldSuppressThreadCompletionNotification({
          threadId: entry.threadId,
          ...context,
        })
      ) {
        continue;
      }
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) {
      setNotificationBadge(pending.size);
    }
    if (closedAnyToast || count !== pending.size) {
      releaseUnusedPrimedOwnership();
    }
  };
  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  const closeOpenedThreadToasts = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened);
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string) => hidden.has(key) || (live !== null && !live.has(key));
    closeToasts(shouldClose);
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (!shouldClose(threadKey(entry))) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) {
      setNotificationBadge(pending.size);
      releaseUnusedPrimedOwnership();
    }
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) notification.close();
    pending.clear();
    setNotificationBadge(0);
    releaseUnusedPrimedOwnership();
  };

  const createOwnershipSource = (
    environmentId: EnvironmentId,
  ): SilanNotificationOwnershipSource => {
    const isAvailable = () => {
      if (!registry.get(silan.workCapability(environmentId))) return false;
      const status = registry.get(silan.readinessAtom(environmentId)).status;
      return status === "ready" || status === "loading";
    };
    const readWorksLoaded = () => {
      if (!isAvailable()) return true;
      if (registry.get(silan.readinessAtom(environmentId)).status !== "ready") return false;
      const listResult = registry.get(silan.listAtom(environmentId));
      if (AsyncResult.isInitial(listResult) || listResult.waiting) return false;
      if (AsyncResult.isFailure(listResult)) return true;
      let inspected = 0;
      for (const conversation of registry.get(silan.stateAtom(environmentId)).conversations) {
        if (conversation.lifecycle !== "active") continue;
        inspected += 1;
        if (inspected > 6) break;
        const workResult = registry.get(silan.workAtom(environmentId, conversation.id));
        if (AsyncResult.isInitial(workResult) || workResult.waiting) return false;
      }
      return true;
    };
    return {
      isAvailable,
      readWorks: () => registry.get(silan.environmentWorksAtom(environmentId)),
      readBotRoster: () => registry.get(silan.botRosterAtom(environmentId)),
      readWorksLoaded,
      subscribe: (onUpdate) => {
        const unsubs = [
          registry.subscribe(silan.readinessAtom(environmentId), onUpdate),
          registry.subscribe(silan.listAtom(environmentId), onUpdate),
          registry.subscribe(silan.environmentWorksAtom(environmentId), onUpdate),
          registry.subscribe(silan.botRosterAtom(environmentId), onUpdate),
        ];
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
    };
  };

  const navigateToDestination = (
    environmentId: EnvironmentId,
    destination: ThreadNotificationDestination,
    explicitEnvironmentId: EnvironmentId | undefined,
  ) => {
    switch (destination.kind) {
      case "silan-inbox":
        void router.navigate({
          to: "/inbox",
          search: silanEnvironmentSearch(destination.explicitEnvironmentId),
        });
        return;
      case "silan-topic":
        rememberSilanRouteSelection({
          explicitEnvironmentId: destination.explicitEnvironmentId,
          resolvedEnvironmentId: environmentId,
          conversationId: destination.conversationId,
        });
        void router.navigate({
          to: "/",
          search: silanHomeSearch({
            explicitEnvironmentId: destination.explicitEnvironmentId,
            conversationId: destination.conversationId,
          }),
        });
        return;
      case "silan-group":
        void router.navigate({
          to: "/groups/$groupId",
          params: { groupId: destination.groupId },
          search: silanEnvironmentSearch(destination.explicitEnvironmentId),
        });
        return;
      case "silan-bot":
        void router.navigate({
          to: "/bots/$botId",
          params: { botId: destination.botId },
          search: silanEnvironmentSearch(destination.explicitEnvironmentId),
        });
        return;
      case "thread":
        // Thread pages are retired; the inbox is where a thread asks for the user.
        void router.navigate({
          to: "/inbox",
          search: silanEnvironmentSearch(explicitEnvironmentId),
        });
    }
  };

  const openNotificationTarget = (environmentId: EnvironmentId, state: NotificationState) => {
    const primaryEnvironmentId = registry.get(primaryEnvironmentIdAtom);
    const explicitEnvironmentId =
      primaryEnvironmentId !== null && environmentId === primaryEnvironmentId
        ? undefined
        : environmentId;
    const serverConfig = registry.get(serverEnvironment.configValueAtom(environmentId));
    const silanEnabled = serverConfig?.silanConversations === true;
    const requestSeq = ++openRequestSeq;

    const resolved = loadThreadNotificationTarget({
      environmentId,
      threadId: state.thread.id,
      status: state.status,
      explicitEnvironmentId,
      silanEnabled,
      ownership: createOwnershipSource(environmentId),
    });

    if (resolved instanceof Promise) {
      void resolved.then((destination) => {
        if (disposed || requestSeq !== openRequestSeq) return;
        navigateToDestination(environmentId, destination, explicitEnvironmentId);
      });
      return;
    }

    navigateToDestination(environmentId, resolved, explicitEnvironmentId);
  };

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
  ) => {
    const { thread, status } = state;
    if (
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: thread.id }))
    )
      return;
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    const active = activeThread();
    const title =
      kind === "completion"
        ? m(msg("Thread completed"))
        : status === "approval"
          ? m(msg("Approval needed"))
          : status === "limited"
            ? m(msg("Usage limit reached"))
            : status === "failed"
              ? m(msg("Thread failed"))
              : status === "request"
                ? m(msg("Guest request"))
                : m(msg("Input needed"));
    if (hasNotificationSound(mode)) {
      void playNotificationSound(kind, () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      (active.environmentId !== environmentId || active.threadId !== thread.id)
    ) {
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        description: thread.title,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            openNotificationTarget(environmentId, state);
          },
        },
      });
      openToasts.set(toastKey, [...(openToasts.get(toastKey) ?? []), { id: toastId, kind }]);
      primeEnvironmentOwnership(environmentId);
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus()) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body: thread.title,
        tag: threadNotificationTag(environmentId, thread.id),
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: kind === "completion" && isWindowsPlatform(navigator.platform),
      });
      trackNotification(environmentId, thread.id, kind, notification);
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openNotificationTarget(environmentId, state);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const silanAttention = readSilanAttentionContext(environmentId);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      if (
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      const completionConsumed =
        silanAttention !== null &&
        shouldSuppressThreadCompletionNotification({
          threadId: rawThread.id,
          ...silanAttention,
        });
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest &&
        prior.completionConsumed === completionConsumed
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveSidebarThreadStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      const needsAttention =
        status === "input" ||
        status === "request" ||
        status === "approval" ||
        status === "failed" ||
        status === "limited";
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        subagentRequest,
        completionConsumed,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet: state.raw.latestRunStopRequested === true || state.completionConsumed,
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (state) present(environmentId, state, kind);
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const onSilanUpdate = () => {
      closeConsumedCompletionNotifications(environmentId, readSilanAttentionContext(environmentId));
      reobserve();
    };
    let watchingSilan = false;
    let stopSilanWatch = () => {};
    const syncSilanWatch = () => {
      const serverConfig = registry.get(serverEnvironment.configValueAtom(environmentId));
      const shouldWatch =
        serverConfig?.silanConversations === true &&
        registry.get(silan.workCapability(environmentId));
      if (shouldWatch === watchingSilan) return;
      stopSilanWatch();
      stopSilanWatch = () => {};
      watchingSilan = shouldWatch;
      if (!shouldWatch) return;
      const unsubWorks = registry.subscribe(
        silan.environmentWorksAtom(environmentId),
        onSilanUpdate,
      );
      const unsubRoster = registry.subscribe(silan.botRosterAtom(environmentId), onSilanUpdate);
      stopSilanWatch = () => {
        unsubWorks();
        unsubRoster();
      };
    };
    syncSilanWatch();
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        threads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (threads !== null) {
          observeThreads(environmentId, entry, threads);
          return;
        }
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    const onSilanAvailabilityChange = () => {
      syncSilanWatch();
      onSilanUpdate();
    };
    const unsubscribeConfig = registry.subscribe(
      serverEnvironment.configValueAtom(environmentId),
      onSilanAvailabilityChange,
    );
    const unsubscribeWorkCapability = registry.subscribe(
      silan.workCapability(environmentId),
      onSilanAvailabilityChange,
    );
    entry.unsubscribe = () => {
      stopSilanWatch();
      unsubscribeConfig();
      unsubscribeWorkCapability();
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    if (!enabled) closeToasts(() => true);
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeToasts((key) => !activeIds.has(parseThreadKey(key).environmentId));
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) {
      setNotificationBadge(pending.size);
      releaseUnusedPrimedOwnership();
    }
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: ClientSettings["notificationMode"] | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const nextMode = getClientSettings().notificationMode;
    if (nextMode === appliedMode) return;
    appliedMode = nextMode;
    stopModeListeners();
    clearPending();
    const stops: Array<() => void> = [];
    if (hasDesktopNotifications(nextMode)) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear(clearPending);
      window.addEventListener("focus", clearPending);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearPending);
        clearPending();
      });
    }
    if (hasNotificationSound(nextMode)) {
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const onSettings = () => {
    applyMode();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadToasts);
  onSettings();

  return () => {
    disposed = true;
    unsubscribeSettings();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    stopModeListeners();
    closeToasts(() => true);
    for (const stop of primedOwnership.values()) stop();
    primedOwnership.clear();
  };
}
