// @effect-diagnostics globalDate:off -- Minute-aligned expiry refresh and 5s undo countdown follow the user's device clock.
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotDecisionId } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useState, type RefObject } from "react";

import { randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { extractBotCommandErrorMessage, silanBots } from "../bots/botOperations";
import type { SilanInboxActionMutation, SilanInboxCard } from "./silanInbox.logic";

const GIT_SHA_RE = /^[a-f0-9]{40}$/u;

export interface InboxUndoState {
  readonly cardKey: string;
  readonly message: string;
  readonly expiresAtMs: number;
  readonly remainingSec: number;
  readonly kind: "snooze" | "botDecision" | "focus";
  readonly decisionId?: SilanBotDecisionId;
}

export function useSilanInboxActions({
  environmentId,
  explicitEnvironmentId,
  visibleCards,
  cardElementsRef,
  onNavigate,
  onOpenConversation,
  onRefreshWorks,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly visibleCards: ReadonlyArray<SilanInboxCard>;
  readonly cardElementsRef: RefObject<Map<string, HTMLElement>>;
  readonly onNavigate: (args: {
    readonly to: string;
    readonly params?: Record<string, string>;
    readonly search?: Record<string, unknown>;
  }) => void;
  readonly onOpenConversation: (conversationId: SilanConversationId) => void;
  readonly onRefreshWorks: () => void;
}) {
  const gt = useGT();

  const hasStartWork = Boolean(silan.startWork);
  const hasRequestWorkRework = Boolean(silan.requestWorkRework);
  const decideBotRequest = useAtomCommand(silanBots.decideBotRequest, { reportFailure: false });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const approveWork = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const startWork = useAtomCommand(silan.startWork ?? silan.approveWork, {
    reportFailure: false,
  });
  const requestWorkRework = useAtomCommand(silan.requestWorkRework ?? silan.rejectWork, {
    reportFailure: false,
  });

  const [busyCardKey, setBusyCardKey] = useState<string | null>(null);
  const [selectedCardKey, setSelectedCardKey] = useState<string | null>(null);
  const [previewOpenByKey, setPreviewOpenByKey] = useState<Record<string, boolean>>({});
  const [returnNotesByKey, setReturnNotesByKey] = useState<Record<string, string>>({});
  const [snoozedCardKeys, setSnoozedCardKeys] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [undoState, setUndoState] = useState<InboxUndoState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const displayedCards = visibleCards.filter((card) => !snoozedCardKeys.has(card.key));
  const undoExpiresAtMs = undoState?.expiresAtMs ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts down and auto-dismisses the 5-second undo capsule
  useEffect(() => {
    if (undoExpiresAtMs === null) return;
    const tick = window.setInterval(() => {
      const remainingMs = undoExpiresAtMs - Date.now();
      if (remainingMs <= 0) {
        setUndoState(null);
      } else {
        const nextSec = Math.max(1, Math.ceil(remainingMs / 1_000));
        setUndoState((prev) =>
          prev && prev.remainingSec !== nextSec ? { ...prev, remainingSec: nextSec } : prev,
        );
      }
    }, 500);
    return () => window.clearInterval(tick);
  }, [undoExpiresAtMs]);

  const focusCardByKey = (nextKey: string | null) => {
    setSelectedCardKey(nextKey);
    if (nextKey !== null) {
      const element = cardElementsRef.current.get(nextKey);
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: "nearest" });
    }
  };

  const advanceSelectionPast = (resolvedKey: string) => {
    if (selectedCardKey !== resolvedKey) return;
    const idx = displayedCards.findIndex((card) => card.key === resolvedKey);
    if (idx === -1) return;
    const nextCard = displayedCards[Math.min(idx + 1, displayedCards.length - 1)];
    if (nextCard && nextCard.key !== resolvedKey) {
      focusCardByKey(nextCard.key);
    }
  };

  const showUndoCapsule = (entry: Omit<InboxUndoState, "expiresAtMs" | "remainingSec">) => {
    setUndoState({
      ...entry,
      expiresAtMs: Date.now() + 5_000,
      remainingSec: 5,
    });
  };

  const handleSnoozeCard = (cardKey: string, cardTitle: string) => {
    const remaining = displayedCards.filter((card) => card.key !== cardKey);
    const idx = displayedCards.findIndex((card) => card.key === cardKey);
    const nextFocus =
      remaining.length > 0
        ? (remaining[Math.min(Math.max(0, idx), remaining.length - 1)]?.key ?? null)
        : null;
    setSnoozedCardKeys((prev) => {
      const next = new Set(prev);
      next.add(cardKey);
      return next;
    });
    focusCardByKey(nextFocus);
    showUndoCapsule({
      cardKey,
      kind: "snooze",
      message: gt("Deferred “{title}” for later", { title: cardTitle.slice(0, 22) }),
    });
  };

  const handleUndoLastAction = async () => {
    if (!undoState) return;
    const current = undoState;
    setUndoState(null);
    if (current.kind === "snooze") {
      setSnoozedCardKeys((prev) => {
        const next = new Set(prev);
        next.delete(current.cardKey);
        return next;
      });
      focusCardByKey(current.cardKey);
      return;
    }
    if (current.kind === "botDecision" && current.decisionId) {
      await decideBotRequest({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          decisionId: current.decisionId,
          decision: "undo",
        },
      });
    }
    focusCardByKey(current.cardKey);
  };

  const toggleCardPreview = (cardKey: string) => {
    const targetCard = displayedCards.find((c) => c.key === cardKey);
    const hasHighRisk = Boolean(
      targetCard?.work?.delegation?.result?.gitHandoff &&
      targetCard.work.delegation.result.gitHandoff.highRiskPaths.length > 0,
    );
    const defaultOpen = Boolean(targetCard?.credentialRequest) || hasHighRisk;
    setPreviewOpenByKey((prev) => ({
      ...prev,
      [cardKey]: !(prev[cardKey] ?? defaultOpen),
    }));
  };

  const executeMutation = async (
    cardKey: string,
    mutation: SilanInboxActionMutation,
    rawNote?: string,
  ) => {
    if (busyCardKey !== null) return;
    const trimmedNote = (rawNote ?? "").trim();
    const targetCard = displayedCards.find((c) => c.key === cardKey);
    const envSearch =
      explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };

    if (mutation.kind === "openProposalEditor") {
      onNavigate({ to: "/bots", search: { ...envSearch, proposalBotId: mutation.botId } });
      return;
    }
    if (mutation.kind === "openConversation") {
      onOpenConversation(mutation.conversationId);
      return;
    }
    if (mutation.kind === "openGroup") {
      onNavigate({
        to: "/groups/$groupId",
        params: { groupId: mutation.groupId },
        search: envSearch,
      });
      return;
    }
    if (mutation.kind === "openBot") {
      onNavigate({ to: "/bots/$botId", params: { botId: mutation.botId }, search: envSearch });
      return;
    }
    if (mutation.kind === "openSpace") {
      onNavigate({
        to: "/spaces/$spaceId",
        params: { spaceId: mutation.spaceId },
        search: envSearch,
      });
      return;
    }

    advanceSelectionPast(cardKey);
    setBusyCardKey(cardKey);
    setActionError(null);

    if (mutation.kind === "botDecision") {
      const effectiveReason =
        mutation.decision === "deny" && trimmedNote ? trimmedNote : mutation.reason;
      const res = await decideBotRequest({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          decisionId: mutation.decisionId,
          decision: mutation.decision,
          ...(effectiveReason ? { reason: effectiveReason } : {}),
        },
      });
      setBusyCardKey(null);
      const err = extractBotCommandErrorMessage(res, gt);
      if (err !== null) {
        setActionError(err);
      } else {
        setReturnNotesByKey((prev) => ({ ...prev, [cardKey]: "" }));
        showUndoCapsule({
          cardKey,
          kind: "botDecision",
          decisionId: mutation.decisionId,
          message:
            mutation.decision === "approve" ? gt("Approved request") : gt("Returned request"),
        });
      }
      return;
    }

    if (mutation.kind === "botProposal") {
      const res = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: mutation.accept ? "acceptProposal" : "rejectProposal",
            botId: mutation.botId,
            expectedRevision: mutation.expectedRevision,
          },
        },
      });
      setBusyCardKey(null);
      const err = extractBotCommandErrorMessage(res, gt);
      if (err !== null) {
        setActionError(err);
      } else {
        showUndoCapsule({
          cardKey,
          kind: "focus",
          message: mutation.accept ? gt("Enabled proposed Bot") : gt("Dismissed Bot proposal"),
        });
      }
      return;
    }

    const commandId = CommandId.make(randomUUID());

    if (mutation.kind === "workRetry") {
      if (!hasStartWork) {
        setBusyCardKey(null);
        onOpenConversation(mutation.conversationId);
        return;
      }
      const res = await startWork({
        environmentId,
        input: {
          conversationId: mutation.conversationId,
          workId: mutation.workId,
          expectedRevision: mutation.expectedRevision,
          commandId,
          instanceId: mutation.instanceId,
          model: mutation.model,
          ...(mutation.options ? { options: mutation.options } : {}),
          ...(trimmedNote ? { repairNote: trimmedNote } : {}),
        },
      });
      setBusyCardKey(null);
      onRefreshWorks();
      if (!AsyncResult.isSuccess(res)) {
        setActionError(gt("Could not restart this task. Refresh and try again."));
      } else {
        setReturnNotesByKey((prev) => ({ ...prev, [cardKey]: "" }));
        showUndoCapsule({ cardKey, kind: "focus", message: gt("Restarted task") });
      }
      return;
    }

    const baseInput = {
      conversationId: mutation.conversationId,
      workId: mutation.workId,
      expectedRevision: mutation.expectedRevision,
      commandId,
    };
    const headCommit = targetCard?.work?.delegation?.result?.gitHandoff?.headCommit;
    const useReworkWithNote =
      mutation.action === "reject" &&
      trimmedNote.length > 0 &&
      hasRequestWorkRework &&
      typeof headCommit === "string" &&
      GIT_SHA_RE.test(headCommit);

    const res =
      mutation.action === "approve"
        ? await approveWork({
            environmentId,
            input: {
              ...baseInput,
              ...(mutation.instanceId ? { instanceId: mutation.instanceId } : {}),
              ...(mutation.model ? { model: mutation.model } : {}),
              ...(mutation.options ? { options: mutation.options } : {}),
            },
          })
        : mutation.action === "revoke"
          ? await revokeWork({ environmentId, input: baseInput })
          : mutation.action === "accept"
            ? await acceptWork({
                environmentId,
                input: { ...baseInput, attempt: mutation.attempt ?? 1 },
              })
            : useReworkWithNote && headCommit
              ? await requestWorkRework({
                  environmentId,
                  input: {
                    ...baseInput,
                    attempt: mutation.attempt ?? 1,
                    expectedHeadCommit: headCommit,
                    instructions: trimmedNote,
                  },
                })
              : await rejectWork({
                  environmentId,
                  input: { ...baseInput, attempt: mutation.attempt ?? 1 },
                });

    setBusyCardKey(null);
    onRefreshWorks();
    if (!AsyncResult.isSuccess(res)) {
      setActionError(gt("Could not update this item. Refresh and try again."));
    } else {
      setReturnNotesByKey((prev) => ({ ...prev, [cardKey]: "" }));
      showUndoCapsule({
        cardKey,
        kind: "focus",
        message:
          mutation.action === "approve" || mutation.action === "accept"
            ? gt("Approved item")
            : gt("Returned item for changes"),
      });
    }
  };

  return {
    displayedCards,
    busyCardKey,
    selectedCardKey,
    setSelectedCardKey,
    focusCardByKey,
    previewOpenByKey,
    toggleCardPreview,
    returnNotesByKey,
    setReturnNoteForCard: (cardKey: string, next: string) =>
      setReturnNotesByKey((prev) => ({ ...prev, [cardKey]: next })),
    snoozedCardKeys,
    clearSnoozedCards: () => setSnoozedCardKeys(new Set()),
    handleSnoozeCard,
    undoState,
    handleUndoLastAction,
    actionError,
    executeMutation,
  };
}
