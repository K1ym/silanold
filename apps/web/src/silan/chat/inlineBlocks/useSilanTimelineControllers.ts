import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanMessageId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type UIEvent } from "react";

import { nextSilanScrollFollowState } from "../../../components/silan/SilanConversation.logic";
import { toastManager } from "../../../components/ui/toast";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  readSilanConversationScroll,
  saveSilanConversationScroll,
  silanConversationScrollKey,
} from "../../shell/silanThreadReturn";
import type { SilanCitationEntity, SilanEntityPauseState } from "../stream/SilanEntityChip";

export function useSilanTimelineScrollController(input: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly messagesCount: number;
  readonly newest: string | undefined;
  readonly newestCredentialRequestId: string | undefined;
  readonly focusMessageId: SilanMessageId | undefined;
  readonly focusRunId: SilanRunId | undefined;
  readonly hasFocusMessage: boolean;
  readonly focusPending: boolean;
  readonly focusNotFound: boolean;
  readonly pending: boolean;
}) {
  const gt = useGT();
  const viewport = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [behind, setBehind] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(() => {
    const saved = readSilanConversationScroll(input.environmentId, input.conversationId);
    return Boolean(saved && !saved.followBottom && saved.scrollTop > 0);
  });
  const [behindNewCount, setBehindNewCount] = useState(0);

  const scrollKey = silanConversationScrollKey(input.environmentId, input.conversationId);
  const focusKey =
    input.conversationId && input.focusMessageId
      ? `${input.conversationId}:${input.focusMessageId}:${input.focusRunId ?? ""}`
      : null;

  const handledFocusKeyRef = useRef<string | null>(null);
  const [arrivedFocusKey, setArrivedFocusKey] = useState<string | null>(null);
  const settledScrollKeyRef = useRef<string | null>(null);
  const pendingRestoreScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const prevNewestMessageRef = useRef<string | undefined>(undefined);
  const appliedScrollStateRef = useRef<{ key: string; hadMessages: boolean } | null>(null);
  const prevCredentialReqRef = useRef<{ key: string | null; newestId: string | undefined }>({
    key: null,
    newestId: undefined,
  });

  const scrollToEnd = useStableCallback(() => {
    const element = viewport.current;
    if (!element) return;
    const prevTop = element.scrollTop;
    element.scrollTop = element.scrollHeight;
    if (element.scrollTop !== prevTop) {
      programmaticScrollTargetRef.current = element.scrollTop;
      lastScrollTopRef.current = element.scrollTop;
    }
  });

  const applyPendingScrollRestore = useStableCallback(() => {
    const targetTop = pendingRestoreScrollTopRef.current;
    const element = viewport.current;
    if (targetTop === null || !element) return;
    const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const nextTop = Math.min(targetTop, maxTop);
    if (element.scrollTop !== nextTop) {
      element.scrollTop = nextTop;
      programmaticScrollTargetRef.current = element.scrollTop;
      lastScrollTopRef.current = element.scrollTop;
    }
    if (maxTop >= targetTop) {
      pendingRestoreScrollTopRef.current = null;
    }
  });

  const followEnd = useStableCallback((countAsUpdate = true) => {
    if (pendingRestoreScrollTopRef.current !== null) {
      applyPendingScrollRestore();
      return;
    }
    if (settledScrollKeyRef.current !== scrollKey) return;
    if (follow.current) {
      scrollToEnd();
    } else if (countAsUpdate) {
      setBehind(true);
      setBehindNewCount((prev) => prev + 1);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved DOM scrollTop on mount and follows newly appended messages while at the bottom
  useLayoutEffect(() => {
    const hasMessages = input.messagesCount > 0;
    const prev = appliedScrollStateRef.current;
    const isNewConversation = prev === null || prev.key !== scrollKey;
    const justLoadedMessages = !isNewConversation && !prev.hadMessages && hasMessages;

    if (isNewConversation || justLoadedMessages) {
      appliedScrollStateRef.current = { key: scrollKey, hadMessages: hasMessages };
      prevNewestMessageRef.current = input.newest;
      if (focusKey !== null && handledFocusKeyRef.current !== focusKey) {
        pendingRestoreScrollTopRef.current = null;
        follow.current = false;
        settledScrollKeyRef.current = hasMessages || !input.pending ? scrollKey : null;
        return;
      }
      const saved = readSilanConversationScroll(input.environmentId, input.conversationId);
      if (saved && !saved.followBottom) {
        follow.current = false;
        pendingRestoreScrollTopRef.current = saved.scrollTop;
        applyPendingScrollRestore();
      } else {
        pendingRestoreScrollTopRef.current = null;
        follow.current = true;
        scrollToEnd();
      }
      settledScrollKeyRef.current = hasMessages || !input.pending ? scrollKey : null;
      return;
    }

    settledScrollKeyRef.current = scrollKey;
    if (prevNewestMessageRef.current !== input.newest) {
      prevNewestMessageRef.current = input.newest;
      followEnd();
    }
  }, [
    applyPendingScrollRestore,
    focusKey,
    followEnd,
    input.conversationId,
    input.environmentId,
    input.messagesCount,
    input.newest,
    input.pending,
    scrollKey,
    scrollToEnd,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to and briefly highlights the targeted fork-point message DOM anchor
  useEffect(() => {
    if (focusKey === null || handledFocusKeyRef.current === focusKey) return;
    if (input.pending || input.focusPending) {
      follow.current = false;
      pendingRestoreScrollTopRef.current = null;
      return;
    }
    const anchor = input.hasFocusMessage
      ? (viewport.current?.querySelector<HTMLElement>('[data-silan-fork-anchor="true"]') ?? null)
      : null;
    if (anchor) {
      handledFocusKeyRef.current = focusKey;
      follow.current = false;
      pendingRestoreScrollTopRef.current = null;
      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof anchor.scrollIntoView === "function") {
        anchor.scrollIntoView({
          block: "center",
          behavior: reducedMotion ? "auto" : "smooth",
        });
      }
      setArrivedFocusKey(focusKey);
      return;
    }
    if (input.focusNotFound || !input.pending) {
      handledFocusKeyRef.current = focusKey;
      toastManager.add({
        type: "info",
        title: gt(
          "Returned to the original topic, but the forked message is no longer in this history.",
          { $context: "silan fork anchor missing toast" },
        ),
      });
      follow.current = true;
      scrollToEnd();
    }
  }, [
    focusKey,
    gt,
    input.focusNotFound,
    input.focusPending,
    input.hasFocusMessage,
    input.pending,
    scrollToEnd,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary fork-point arrival highlight after 2.2s
  useEffect(() => {
    if (arrivedFocusKey === null) return;
    const timer = window.setTimeout(() => {
      setArrivedFocusKey((current) => (current === arrivedFocusKey ? null : current));
    }, 2_200);
    return () => window.clearTimeout(timer);
  }, [arrivedFocusKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes timeline content ResizeObserver to restore saved DOM scrollTop or follow streaming/expanded growth when pinned at bottom
  useLayoutEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl) return;
    return observeResize(contentEl, () => {
      if (pendingRestoreScrollTopRef.current !== null) {
        applyPendingScrollRestore();
        return;
      }
      if (follow.current && settledScrollKeyRef.current === scrollKey) {
        scrollToEnd();
      }
    });
  }, [applyPendingScrollRestore, scrollKey, scrollToEnd]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls timeline to follow newly arriving credential request cards while pinned at bottom
  useLayoutEffect(() => {
    const prev = prevCredentialReqRef.current;
    const isInitial = prev.key !== scrollKey;
    prevCredentialReqRef.current = { key: scrollKey, newestId: input.newestCredentialRequestId };
    if (
      !isInitial &&
      input.newestCredentialRequestId &&
      input.newestCredentialRequestId !== prev.newestId
    ) {
      followEnd(true);
    }
  }, [followEnd, input.newestCredentialRequestId, scrollKey]);

  const clearPendingRestore = () => {
    pendingRestoreScrollTopRef.current = null;
  };

  const handleViewportScroll = (event: UIEvent<HTMLDivElement>) => {
    if (pendingRestoreScrollTopRef.current !== null) return;
    const element = event.currentTarget;
    const programmaticTarget = programmaticScrollTargetRef.current;
    const isProgrammatic =
      programmaticTarget !== null && Math.abs(element.scrollTop - programmaticTarget) <= 2;
    if (isProgrammatic) {
      programmaticScrollTargetRef.current = null;
    }
    const atBottom = nextSilanScrollFollowState({
      currentlyFollowing: follow.current,
      scrollTop: element.scrollTop,
      prevScrollTop: lastScrollTopRef.current,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      userInitiated: !isProgrammatic,
    });
    lastScrollTopRef.current = element.scrollTop;
    follow.current = atBottom;
    setScrolledUp(!atBottom);
    saveSilanConversationScroll(input.environmentId, input.conversationId, {
      scrollTop: element.scrollTop,
      followBottom: atBottom,
    });
    if (atBottom) {
      setBehind(false);
      setBehindNewCount(0);
    }
  };

  const jumpToLatest = () => {
    pendingRestoreScrollTopRef.current = null;
    follow.current = true;
    setBehind(false);
    setScrolledUp(false);
    setBehindNewCount(0);
    scrollToEnd();
    saveSilanConversationScroll(input.environmentId, input.conversationId, {
      scrollTop: viewport.current?.scrollTop ?? 0,
      followBottom: true,
    });
  };

  return {
    viewport,
    contentRef,
    behind,
    scrolledUp,
    behindNewCount,
    focusKey,
    arrivedFocusKey,
    followEnd,
    clearPendingRestore,
    handleViewportScroll,
    jumpToLatest,
  };
}

export function useSilanTimelineEntityPauseController(input: {
  readonly environmentId: EnvironmentId;
  readonly canMutateMemory: boolean;
  readonly onDenied: () => void;
}) {
  const mutateMemoryEntry = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const [entityPauseMap, setEntityPauseMap] = useState<
    ReadonlyMap<string, SilanEntityPauseState & { readonly revision: SilanRevision }>
  >(() => new Map());

  const entityPauseKey = (entity: SilanCitationEntity): string | null =>
    entity.kind === "memory" ? `memory:${entity.memoryId}` : null;

  const getEntityPauseState = (entity: SilanCitationEntity): SilanEntityPauseState | undefined => {
    const key = entityPauseKey(entity);
    return key ? entityPauseMap.get(key) : undefined;
  };

  const retainedPausedEntityKeys =
    entityPauseMap.size > 0 ? new Set(entityPauseMap.keys()) : undefined;

  const handlePauseEntity = async (entity: SilanCitationEntity, action: "pause" | "resume") => {
    const key = entityPauseKey(entity);
    if (!key) return;
    const existing = entityPauseMap.get(key);
    if (existing?.pending) return;

    if (entity.kind === "memory" && input.canMutateMemory) {
      const expectedRevision = SilanRevision.make(
        Math.max(entity.revision, existing?.revision ?? 0),
      );
      const previousPaused = existing?.paused ?? false;
      setEntityPauseMap((prev) =>
        new Map(prev).set(key, {
          paused: previousPaused,
          pending: true,
          revision: expectedRevision,
        }),
      );
      const result = await mutateMemoryEntry({
        environmentId: input.environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action,
            memoryId: entity.memoryId,
            expectedRevision,
          },
        },
      });
      if (result._tag === "Success") {
        setEntityPauseMap((prev) =>
          new Map(prev).set(key, {
            paused: action === "pause",
            pending: false,
            revision: result.value.entry?.revision ?? SilanRevision.make(expectedRevision + 1),
          }),
        );
        return;
      }
      if (isSilanAccessDenied(squashAtomCommandFailure(result))) input.onDenied();
      setEntityPauseMap((prev) =>
        new Map(prev).set(key, {
          paused: previousPaused,
          pending: false,
          failed: true,
          revision: expectedRevision,
        }),
      );
    }
  };

  return {
    retainedPausedEntityKeys,
    getEntityPauseState,
    handlePauseEntity,
  };
}
