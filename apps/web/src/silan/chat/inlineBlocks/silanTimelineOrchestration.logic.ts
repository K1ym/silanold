import { CommandId, type ChatFileAttachment, type ServerConfig } from "@t3tools/contracts";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanCodingProviderSetupCard,
  SilanConversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageId,
  SilanRevision,
  SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanAppendUserMessageInput,
  SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";

import type { CodingProviderSetupReadyItem } from "../../../components/silan/CodingProviderSetupCard";
import {
  buildSilanComposerModelChoices,
  buildSilanRunRequestOverrides,
  resolveEffectiveComposerSelection,
} from "../../../components/silan/silanComposerPill.logic";
import { readComposerOverrideState } from "../composer/composerOverridesStore";
import { resolveCredentialRequestDisplayStatus } from "../credentials/silanChatCredentials.logic";
import { shouldRetryAsResendWithModelOverride } from "../stream/runRecovery.logic";
import { classifySilanWork, partitionConversationWorks } from "../thinking/WorkApproval.logic";
import { extractMergeProposalEntries, shouldShowWorkWaveMatrix } from "./workWaveMatrix.logic";

export function isCoordinatorContinuationTurn(
  message: Pick<SilanConversationMessage, "origin">,
  run?: Pick<SilanRunSummary, "origin"> | undefined,
): boolean {
  return (
    message.origin === "coordinator_continuation" || run?.origin === "coordinator_continuation"
  );
}

export interface TimelineWavePlacement {
  readonly anchoredByMessageId: ReadonlyMap<SilanMessageId, ReadonlyArray<SilanWork>>;
  readonly trailing: ReadonlyArray<SilanWork>;
  readonly suppressVerificationByMessageId: ReadonlySet<SilanMessageId>;
  readonly continuationReviewWorksByMessageId: ReadonlyMap<
    SilanMessageId,
    ReadonlyArray<SilanWork>
  >;
  readonly continuationReturnedCountByMessageId: ReadonlyMap<SilanMessageId, number>;
}

export function resolveTimelineWavePlacement(
  works: ReadonlyArray<SilanWork>,
  visibleMessages: ReadonlyArray<SilanConversationMessage>,
  runs: ReadonlyMap<SilanMessageId, SilanRunSummary>,
): TimelineWavePlacement {
  const runIdByMessageId = new Map<SilanMessageId, SilanRunId>();
  for (const [messageId, summary] of runs) {
    runIdByMessageId.set(messageId, summary.id);
  }

  const basePartition = partitionConversationWorks(works, runIdByMessageId);
  const anchoredByMessageId = new Map<SilanMessageId, SilanWork[]>();
  const anchorMessageByCorrelation = new Map<string, SilanMessageId>();

  for (const [msgId, bucket] of basePartition.byMessageId) {
    const copy = [...bucket];
    anchoredByMessageId.set(msgId, copy);
    for (const work of copy) {
      if (work.correlationId && !anchorMessageByCorrelation.has(work.correlationId)) {
        anchorMessageByCorrelation.set(work.correlationId, msgId);
      }
    }
  }

  const trailing: SilanWork[] = [];
  for (const work of basePartition.trailing) {
    const siblingAnchor =
      work.correlationId !== undefined
        ? anchorMessageByCorrelation.get(work.correlationId)
        : undefined;
    if (siblingAnchor !== undefined) {
      anchoredByMessageId.get(siblingAnchor)?.push(work);
    } else {
      trailing.push(work);
    }
  }

  const suppressVerificationByMessageId = new Set<SilanMessageId>();
  const continuationReviewWorksByMessageId = new Map<SilanMessageId, SilanWork[]>();
  const continuationReturnedCountByMessageId = new Map<SilanMessageId, number>();

  for (let i = 0; i < visibleMessages.length; i += 1) {
    const msg = visibleMessages[i]!;
    const run = runs.get(msg.id);
    if (isCoordinatorContinuationTurn(msg, run)) {
      let returnedCount = 0;
      for (let prevIdx = 0; prevIdx <= i; prevIdx += 1) {
        const prevWorks = anchoredByMessageId.get(visibleMessages[prevIdx]!.id) ?? [];
        for (const work of prevWorks) {
          if (
            work.delegation?.result !== undefined ||
            work.delegation?.status === "needsVerification" ||
            work.delegation?.status === "executed" ||
            work.status === "completed"
          ) {
            returnedCount += 1;
          }
        }
      }
      continuationReturnedCountByMessageId.set(msg.id, returnedCount);
    }

    const bucket = anchoredByMessageId.get(msg.id);
    if (!bucket || bucket.length === 0) continue;

    let latestContinuationMessageId: SilanMessageId | null = null;
    for (let nextIdx = i + 1; nextIdx < visibleMessages.length; nextIdx += 1) {
      const candidate = visibleMessages[nextIdx]!;
      const candidateRun = runs.get(candidate.id);
      if (isCoordinatorContinuationTurn(candidate, candidateRun)) {
        latestContinuationMessageId = candidate.id;
      } else {
        break;
      }
    }

    if (
      latestContinuationMessageId !== null &&
      (shouldShowWorkWaveMatrix(bucket) || extractMergeProposalEntries(bucket).length > 0)
    ) {
      suppressVerificationByMessageId.add(msg.id);
      const existing = continuationReviewWorksByMessageId.get(latestContinuationMessageId) ?? [];
      const seenIds = new Set(existing.map((item) => item.id));
      const merged = [...existing, ...bucket.filter((item) => !seenIds.has(item.id))];
      continuationReviewWorksByMessageId.set(latestContinuationMessageId, merged);
    }
  }

  return {
    anchoredByMessageId,
    trailing,
    suppressVerificationByMessageId,
    continuationReviewWorksByMessageId,
    continuationReturnedCountByMessageId,
  };
}

export function collectPriorFileAttachments(
  visibleMessages: ReadonlyArray<SilanConversationMessage>,
  index: number,
): ReadonlyArray<ChatFileAttachment> {
  const message = visibleMessages[index];
  if (!message) return [];
  const seenAttachmentIds = new Set<string>();
  const availableFileAttachments: ChatFileAttachment[] = [];
  for (const candidateMsg of [message, ...visibleMessages.slice(0, index).toReversed()]) {
    for (const att of candidateMsg.attachments ?? []) {
      if (att.type === "file" && !seenAttachmentIds.has(att.id)) {
        seenAttachmentIds.add(att.id);
        availableFileAttachments.push({
          type: "file",
          id: att.id,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
        });
      }
    }
  }
  return availableFileAttachments;
}

export function buildConversationTitlesMap(
  conversations: ReadonlyArray<SilanConversation>,
  conversation: SilanConversation | null,
): ReadonlyMap<SilanConversationId, string> {
  const titles = new Map<SilanConversationId, string>();
  for (const conv of conversations) {
    if (conv.title) titles.set(conv.id, conv.title);
  }
  if (conversation?.title) {
    titles.set(conversation.id, conversation.title);
  }
  return titles;
}

export function countTimelineWaitingAndRunning(input: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly credentialRequests: ReadonlyArray<SilanCredentialRequestRecord>;
  readonly nowMs: number;
  readonly behindNewCount: number;
}): {
  readonly waitingOnYouCount: number;
  readonly runningUpdatesCount: number;
} {
  const pendingCredentialRequestCount = input.credentialRequests.filter(
    (request) => resolveCredentialRequestDisplayStatus(request, input.nowMs) === "pending",
  ).length;
  const pendingBlindDecisions = input.works.filter((work) => {
    const receipts = work.delegation?.result?.verification?.blindReviewReceipts;
    const latest = receipts?.at(-1);
    return (
      work.status !== "revoked" &&
      work.delegation?.result?.mergeReceipt === undefined &&
      latest?.verdict === "needs_owner_decision" &&
      !latest.ownerDecision
    );
  }).length;
  const pendingMergeProposals = input.works.filter(
    (work) =>
      work.status !== "revoked" &&
      work.delegation?.result?.mergeProposed !== undefined &&
      work.delegation.result.mergeReceipt === undefined,
  ).length;
  const waitingOnYouCount =
    input.works.filter((work) => classifySilanWork(work, false).surface.kind === "ask").length +
    pendingCredentialRequestCount +
    pendingBlindDecisions +
    pendingMergeProposals;
  const runningUpdatesCount =
    input.works.filter((work) => classifySilanWork(work, false).state.running).length +
    Math.max(0, input.behindNewCount);
  return { waitingOnYouCount, runningUpdatesCount };
}

export function buildTimelineRecoverRunDecision(input: {
  readonly conversationId: SilanConversationId;
  readonly conversationRevision: SilanRevision;
  readonly runId: SilanRunId;
  readonly action: "continue" | "continueNewTurn" | "resend";
  readonly sourceMessage: SilanConversationMessage;
  readonly runSummary: SilanRunSummary | undefined;
  readonly scopeKey: string;
  readonly serverConfig: ServerConfig | null;
  readonly commandIdRaw: string;
  readonly surface: "desktop" | "web";
  readonly timeZone: string | undefined;
  readonly continueFallbackText: string;
}): {
  readonly effectiveAction: "continue" | "continueNewTurn" | "resend";
  readonly appendInput: SilanAppendUserMessageInput;
} {
  const savedModel = input.serverConfig?.settings.silanModel ?? null;
  const overrideState = readComposerOverrideState(input.scopeKey);
  const choices = buildSilanComposerModelChoices(savedModel);
  const selection = resolveEffectiveComposerSelection({
    state: overrideState,
    savedModel,
    choices,
  });
  const runOverrides = buildSilanRunRequestOverrides({ selection, savedModel });
  const effectiveAction =
    input.action === "continue" &&
    shouldRetryAsResendWithModelOverride({
      runModel: input.runSummary?.model,
      overrideModel: runOverrides.model,
    })
      ? "resend"
      : input.action;

  const commandId = CommandId.make(input.commandIdRaw);
  const appendInput: SilanAppendUserMessageInput =
    effectiveAction === "continue"
      ? {
          commandId,
          conversationId: input.conversationId,
          expectedRevision: input.conversationRevision,
          continueFromRunId: input.runId,
        }
      : {
          commandId,
          conversationId: input.conversationId,
          expectedRevision: input.conversationRevision,
          content:
            effectiveAction === "resend" ? input.sourceMessage.content : input.continueFallbackText,
          ...(effectiveAction === "resend" && input.sourceMessage.attachments?.length
            ? { attachments: input.sourceMessage.attachments }
            : {}),
          clientMetadata: {
            surface: input.surface,
            ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
          },
          runRequest: {
            materials: [],
            ...runOverrides,
          },
        };

  return { effectiveAction, appendInput };
}

export function formatProviderReadyNames(
  _card: SilanCodingProviderSetupCard,
  readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
): string {
  return readyProviders.map((provider) => provider.displayName).join(", ");
}
