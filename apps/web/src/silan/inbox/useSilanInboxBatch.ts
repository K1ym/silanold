import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanRevision } from "@t3tools/contracts/silan/domain";
import type { SilanWorkId } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  groupSilanInboxBatches,
  normalizeSilanInboxBatchSelection,
  silanInboxBatchCandidate,
  toggleSilanInboxBatchSelection,
} from "./silanInboxBatch.logic";
import type { SilanInboxCard } from "./silanInbox.types";

const UNDO_WINDOW_MS = 10_000;

interface ApprovedWork {
  readonly cardKey: string;
  readonly conversationId: SilanConversationId;
  readonly workId: SilanWorkId;
  readonly revision: SilanRevision;
  readonly attempt: number;
}

export interface SilanInboxBatchFeedback {
  readonly message: string;
  readonly tone: "done" | "partial";
  readonly canUndo: boolean;
}

export function useSilanInboxBatch({
  environmentId,
  cards,
  onRefreshWorks,
}: {
  readonly environmentId: EnvironmentId;
  readonly cards: ReadonlyArray<SilanInboxCard>;
  readonly onRefreshWorks: () => void;
}) {
  const gt = useGT();
  const approveWork = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const cancelWork = useAtomCommand(silan.cancelWork, { reportFailure: false });

  const [selected, setSelected] = useState<ReadonlyArray<string>>([]);
  const [hiddenKeys, setHiddenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SilanInboxBatchFeedback | null>(null);
  const [approved, setApproved] = useState<ReadonlyArray<ApprovedWork>>([]);

  const visibleCards = cards.filter((card) => !hiddenKeys.has(card.key));
  const groups = groupSilanInboxBatches(visibleCards);
  const selection = normalizeSilanInboxBatchSelection(selected, groups);
  const batchableKeys = new Set(groups.flatMap((group) => group.cardKeys));

  const toggle = (cardKey: string) => {
    setFeedback(null);
    setSelected(toggleSilanInboxBatchSelection(selection.cardKeys, cardKey, groups));
  };

  const selectWholeGroup = () => {
    if (selection.group) setSelected(selection.group.cardKeys);
  };

  const clear = () => setSelected([]);

  const approveSelected = async () => {
    if (busy || selection.cardKeys.length === 0) return;
    const targets = selection.cardKeys
      .map((key) => visibleCards.find((card) => card.key === key))
      .flatMap((card) => {
        const candidate = card ? silanInboxBatchCandidate(card) : null;
        return candidate ? [candidate] : [];
      });
    setBusy(true);
    setFeedback(null);
    // Optimistic: the selected rows leave the list now and come back if their approval fails.
    setHiddenKeys((prev) => new Set([...prev, ...targets.map((target) => target.cardKey)]));
    const done: ApprovedWork[] = [];
    const failedKeys: string[] = [];
    for (const target of targets) {
      const { mutation } = target;
      const res = await approveWork({
        environmentId,
        input: {
          conversationId: mutation.conversationId,
          workId: mutation.workId,
          expectedRevision: mutation.expectedRevision,
          commandId: CommandId.make(randomUUID()),
          ...(mutation.instanceId ? { instanceId: mutation.instanceId } : {}),
          ...(mutation.model ? { model: mutation.model } : {}),
          ...(mutation.options ? { options: mutation.options } : {}),
        },
      });
      if (AsyncResult.isSuccess(res)) {
        done.push({
          cardKey: target.cardKey,
          conversationId: mutation.conversationId,
          workId: mutation.workId,
          revision: res.value.work.revision,
          attempt: res.value.work.delegation?.attempt ?? 1,
        });
      } else {
        failedKeys.push(target.cardKey);
      }
    }
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      for (const key of failedKeys) next.delete(key);
      return next;
    });
    setSelected([]);
    setApproved(done);
    setBusy(false);
    onRefreshWorks();
    setFeedback(
      failedKeys.length === 0
        ? {
            tone: "done",
            canUndo: done.length > 0,
            message: gt("{count, plural, one {Allowed # item} other {Allowed # items}}", {
              count: done.length,
            }),
          }
        : {
            tone: "partial",
            canUndo: done.length > 0,
            message: gt(
              "Allowed {done} of {total}. {failed} could not be allowed; they stay in the list. Refresh and try again.",
              { done: done.length, total: targets.length, failed: failedKeys.length },
            ),
          },
    );
    if (done.length > 0) {
      window.setTimeout(() => {
        setFeedback((current) => (current?.canUndo ? { ...current, canUndo: false } : current));
      }, UNDO_WINDOW_MS);
    }
  };

  const undo = async () => {
    if (busy || approved.length === 0) return;
    setBusy(true);
    let stillRunning = 0;
    for (const item of approved) {
      const base = {
        conversationId: item.conversationId,
        workId: item.workId,
        expectedRevision: item.revision,
        commandId: CommandId.make(randomUUID()),
      };
      const revoked = await revokeWork({ environmentId, input: base });
      if (AsyncResult.isSuccess(revoked)) continue;
      const cancelled = await cancelWork({
        environmentId,
        input: { ...base, commandId: CommandId.make(randomUUID()), attempt: item.attempt },
      });
      if (!AsyncResult.isSuccess(cancelled)) stillRunning += 1;
    }
    setApproved([]);
    setBusy(false);
    onRefreshWorks();
    setFeedback({
      tone: stillRunning === 0 ? "done" : "partial",
      canUndo: false,
      message:
        stillRunning === 0
          ? gt(
              "{count, plural, one {Stopped # task. It won't run; ask again from its topic if you still need it.} other {Stopped # tasks. They won't run; ask again from their topics if you still need them.}}",
              { count: approved.length },
            )
          : gt(
              "{count, plural, one {# task had already finished or changed and could not be undone. Open it from its topic to review.} other {# tasks had already finished or changed and could not be undone. Open them from their topics to review.}}",
              { count: stillRunning },
            ),
    });
  };

  return {
    groups,
    batchableKeys,
    selection,
    hiddenKeys,
    busy,
    feedback,
    toggle,
    selectWholeGroup,
    clear,
    approveSelected,
    undo,
    dismissFeedback: () => setFeedback(null),
  };
}
