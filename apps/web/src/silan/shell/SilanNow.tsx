import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSurfaceGate,
  type SilanNowDecisionAction,
  type SilanNowJumpTarget,
  type SilanNowRetryAction,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { exitHostedPreview, useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useSidebar } from "../../components/ui/sidebar";
import { environmentCatalog } from "../../connection/catalog";
import { randomUUID } from "../../lib/utils";
import { useEnvironments, useRelayEnvironmentDiscovery } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveSilanTopicDisplayTitle } from "../spaces/silanSpaces.logic";
import { useSilanSpacesState } from "../spaces/silanSpacesState";
import {
  SilanNowErrCard,
  SilanNowWaitCard,
  SilanNowWorkCard,
  type SilanNowStartStatus,
} from "./now/SilanNowActiveCards";
import {
  SilanNowDoneCard,
  SilanNowIdleCard,
  SilanNowOffCard,
  SilanNowUnconnectedCard,
} from "./now/SilanNowPassiveCards";
import { parseActiveSilanSpaceId } from "./silanCompanionNavigation";
import { resolveSilanMachineDisplayLabel } from "./silanMachineLabel.logic";
import { useSilanReturnToChat } from "./silanNavigation";
import { SilanNowReminderCard } from "./SilanNowReminderCard";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanRememberedConversationId,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { resolveSilanUnconnectedNowMode } from "./silanUnconnectedSidebar.logic";

const noPermissionAtom = Atom.make(false);
const emptyConvStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<{
    readonly id: SilanConversationId;
    readonly title: string | null;
    readonly spaceId?: string | null | undefined;
  }>;
  readonly details: ReadonlyMap<
    SilanConversationId,
    { readonly messages: ReadonlyArray<{ readonly content: string }> }
  >;
}>({ conversations: [], details: new Map() });

export function SilanNow({
  surface = "sidebar",
  onAfterNavigate,
}: {
  readonly surface?: "sidebar" | "popover";
  readonly onAfterNavigate?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environments } = useEnvironments();
  const {
    now,
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    botRoster,
    nowState,
  } = useSilanShellEnvironmentState();
  const { spaces } = useSilanSpacesState(environmentId);
  const envReady = environmentId !== null && selection.status === "ready";
  useEnvironmentQuery(
    envReady && typeof silan.listAtom === "function" ? silan.listAtom(environmentId) : null,
  );
  const rememberedConvId = useSilanRememberedConversationId(environmentId ?? ("" as EnvironmentId));
  const convState = useAtomValue(
    environmentId === null ? emptyConvStateAtom : silan.stateAtom(environmentId),
  );
  const activeSpaceId = parseActiveSilanSpaceId(pathname);
  const preferredTopicId =
    activeConversationId ?? (environmentId !== null ? rememberedConvId : undefined);
  const targetTopic =
    (preferredTopicId
      ? convState.conversations.find((c) => c.id === preferredTopicId)
      : undefined) ??
    (activeSpaceId
      ? convState.conversations.find((c) => c.spaceId === activeSpaceId)
      : undefined) ??
    convState.conversations[0];
  const awayTopicRawTitle = targetTopic
    ? resolveSilanTopicDisplayTitle({
        title: targetTopic.title,
        messages: convState.details.get(targetTopic.id)?.messages,
        fallback: gt("New topic"),
      })
    : null;
  const rememberedTopicTitle = awayTopicRawTitle
    ? awayTopicRawTitle.startsWith("《") && awayTopicRawTitle.endsWith("》")
      ? awayTopicRawTitle
      : `《${awayTopicRawTitle}》`
    : null;
  const activeSpaceCount = spaces.filter((s) => s.status === "active").length;

  const canApproveWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.approveWork.permissionAtom(environmentId),
  );
  const canRevokeWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.revokeWork.permissionAtom(environmentId),
  );
  const canAcceptWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.acceptWork.permissionAtom(environmentId),
  );
  const canRejectWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.rejectWork.permissionAtom(environmentId),
  );
  const canStartWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.startWork.permissionAtom(environmentId),
  );
  const canDecideBot = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : silan.decideBotRequest.permissionAtom(environmentId),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBot.permissionAtom(environmentId),
  );

  const approveWork = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const startWork = useAtomCommand(silan.startWork, { reportFailure: false });
  const decideBotRequest = useAtomCommand(silan.decideBotRequest, { reportFailure: false });
  const mutateBot = useAtomCommand(silan.mutateBot, { reportFailure: false });
  const retryConnection = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const discovery = useRelayEnvironmentDiscovery();
  const cloudAuth = useCloudAuthSnapshot();

  const [selectedIndexByKind, setSelectedIndexByKind] = useState<Record<string, number>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [startReceipts, setStartReceipts] = useState<Record<string, SilanNowStartStatus>>({});
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const selectedEnvironment = environments.find((env) => env.environmentId === environmentId);
  const machineLabel = resolveSilanMachineDisplayLabel(
    selectedEnvironment?.label,
    gt("This machine", { $context: "silan machine fallback label" }),
  );

  const closeSurfaces = () => {
    if (isMobile) setOpenMobile(false);
    onAfterNavigate?.();
  };

  const scrollActiveConversationCard = (targetConvId: SilanConversationId): boolean => {
    if (!onSilanRoute || activeConversationId !== targetConvId) return false;
    const selector =
      nowState.kind === "err"
        ? "[data-silan-card='err'], [data-silan-credential-request-card='pending'], [data-silan-ask]"
        : "[data-silan-credential-request-card='pending'], [data-silan-ask], [data-silan-card='err']";
    const anchorCard = document.querySelector<HTMLElement>(selector);
    if (!anchorCard) return false;
    anchorCard.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  };

  const navigateToTarget = (target: SilanNowJumpTarget, targetEnvId: EnvironmentId | null) => {
    closeSurfaces();
    setSilanActivePanel(null);
    if (target.kind === "conversation") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: targetEnvId,
        conversationId: target.conversationId,
      });
      if (scrollActiveConversationCard(target.conversationId)) return;
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          conversationId: target.conversationId,
        },
      });
      return;
    }
    if (targetEnvId === null) return;
    const envSearch =
      explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };
    const assignment = botRoster?.threadAssignments.find((a) => a.threadId === target.threadId);
    const targetConvId = target.conversationId ?? assignment?.conversationId ?? null;
    if (targetConvId !== null) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: targetEnvId,
        conversationId: targetConvId,
      });
      if (scrollActiveConversationCard(targetConvId)) return;
      void navigate({ to: "/silan", search: { ...envSearch, conversationId: targetConvId } });
      return;
    }
    if (assignment?.groupId) {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId: assignment.groupId },
        search: envSearch,
      });
      return;
    }
    if (assignment?.botId) {
      void navigate({
        to: "/bots/$botId",
        params: { botId: assignment.botId },
        search: envSearch,
      });
      return;
    }
    if (assignment?.spaceId) {
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId: assignment.spaceId },
        search: envSearch,
      });
      return;
    }
    void navigate({ to: "/inbox", search: envSearch });
  };

  const returnToChat = useSilanReturnToChat();

  const handleIdleClick = () => {
    void returnToChat({
      fallbackConversationId: targetTopic?.id,
      onBeforeNavigate: closeSurfaces,
    });
  };

  const canRunDecisionAction = (action: SilanNowDecisionAction | null): boolean => {
    if (!action || environmentId === null) return false;
    switch (action.kind) {
      case "work":
        return {
          approve: canApproveWork,
          revoke: canRevokeWork,
          accept: canAcceptWork,
          reject: canRejectWork,
        }[action.action];
      case "botDecision":
        return canDecideBot;
      case "botProposal":
        return canMutateBot;
    }
  };

  const executeDecision = async (itemKey: string, action: SilanNowDecisionAction) => {
    if (environmentId === null || pendingKey !== null) return;
    setPendingKey(itemKey);
    setFailedKey(null);
    const commandId = CommandId.make(randomUUID());

    const outcome = await (async () => {
      switch (action.kind) {
        case "work": {
          const baseInput = {
            conversationId: action.conversationId,
            workId: action.workId,
            expectedRevision: action.expectedRevision,
            commandId,
          };
          if (action.action === "approve") {
            return approveWork({
              environmentId,
              input: {
                ...baseInput,
                startImmediately: true,
                ...(action.instanceId === undefined ? {} : { instanceId: action.instanceId }),
                ...(action.model === undefined ? {} : { model: action.model }),
                ...(action.options === undefined ? {} : { options: action.options }),
              },
            });
          }
          if (action.action === "revoke") {
            return revokeWork({ environmentId, input: baseInput });
          }
          if (action.attempt === undefined) return { _tag: "Failure" as const };
          return (action.action === "accept" ? acceptWork : rejectWork)({
            environmentId,
            input: { ...baseInput, attempt: action.attempt },
          });
        }
        case "botDecision":
          return decideBotRequest({
            environmentId,
            input: {
              commandId,
              decisionId: action.decisionId,
              decision: action.decision,
            },
          });
        case "botProposal":
          return mutateBot({
            environmentId,
            input: {
              commandId,
              change: {
                action: action.accept ? "acceptProposal" : "rejectProposal",
                botId: action.botId,
                expectedRevision: action.expectedRevision,
              },
            },
          });
      }
    })();

    if (outcome._tag === "Failure") {
      setFailedKey(itemKey);
    } else if (action.kind === "work" && action.action === "approve") {
      const nextStatus =
        outcome.value && "startStatus" in outcome.value ? outcome.value.startStatus : undefined;
      if (nextStatus !== undefined) {
        setStartReceipts((previous) => ({ ...previous, [itemKey]: nextStatus }));
      }
    }
    setPendingKey(null);
  };

  const executeRetry = async (itemKey: string, retry: SilanNowRetryAction) => {
    if (environmentId === null || pendingKey !== null || !canStartWork) return;
    setPendingKey(itemKey);
    setFailedKey(null);
    const outcome = await startWork({
      environmentId,
      input: {
        conversationId: retry.conversationId,
        workId: retry.workId,
        expectedRevision: retry.expectedRevision,
        commandId: CommandId.make(randomUUID()),
        instanceId: retry.instanceId,
        model: retry.model,
        ...(retry.options === undefined ? {} : { options: retry.options }),
      },
    });
    if (outcome._tag === "Failure") {
      setFailedKey(itemKey);
    } else {
      setStartReceipts((previous) => ({ ...previous, [itemKey]: "started" }));
    }
    setPendingKey(null);
  };

  const lookLabel = gt("View", { $context: "silan now jump action" });
  const compactDrawer = isMobile && surface === "sidebar";
  const unconnectedMode = resolveSilanUnconnectedNowMode({
    surfaceGate: resolveSilanSurfaceGate(selection, true),
    cloudEnabled: hasCloudPublicConfig(),
    clerkLoaded: cloudAuth.loaded,
    clerkSignedIn: cloudAuth.signedIn,
  });

  if (unconnectedMode !== "connected") {
    return (
      <SilanNowUnconnectedCard
        mode={unconnectedMode}
        refreshing={discovery.refreshing}
        pairingOpen={pairingOpen}
        pairingError={pairingError}
        onSignIn={() => {
          closeSurfaces();
          if (cloudAuth.openSignIn) {
            cloudAuth.openSignIn();
          } else {
            exitHostedPreview();
          }
        }}
        onOpenPairing={() => {
          setPairingError(null);
          setPairingOpen(true);
        }}
        onRefreshRelay={() => void refreshRelayEnvironments()}
        onPairingOpenChange={setPairingOpen}
        onPairingErrorChange={setPairingError}
      />
    );
  }

  if (nowState.kind === "idle") {
    return (
      <SilanNowIdleCard
        environmentId={environmentId}
        onSilanRoute={onSilanRoute}
        rememberedTopicTitle={rememberedTopicTitle}
        compactDrawer={compactDrawer}
        activeSpaceCount={activeSpaceCount}
        onIdleClick={handleIdleClick}
      />
    );
  }

  if (nowState.kind === "off") {
    return (
      <SilanNowOffCard
        environmentId={environmentId}
        machineLabel={machineLabel}
        lastSyncedAt={nowState.lastSyncedAt}
        offlineBusy={pendingKey === "offline-reconnect"}
        onReconnect={(envId) => {
          setPendingKey("offline-reconnect");
          void retryConnection(envId).finally(() => setPendingKey(null));
        }}
      />
    );
  }

  if (nowState.kind === "reminder") {
    return (
      <SilanNowReminderCard
        environmentId={environmentId}
        explicitEnvironmentId={explicitEnvironmentId}
        items={nowState.items}
        now={now}
        onAfterNavigate={closeSurfaces}
      />
    );
  }

  if (nowState.kind === "done") {
    return (
      <SilanNowDoneCard
        item={nowState.item}
        lookLabel={lookLabel}
        onJump={(target) => navigateToTarget(target, environmentId)}
      />
    );
  }

  const itemCount = nowState.items.length;
  const rawIndex = selectedIndexByKind[nowState.kind] ?? 0;
  const activeIndex = itemCount > 0 ? Math.min(rawIndex, itemCount - 1) : 0;
  const setActiveIndex = (next: number) => {
    setSelectedIndexByKind((previous) => ({
      ...previous,
      [nowState.kind]: ((next % itemCount) + itemCount) % itemCount,
    }));
  };

  const showStackedLayers = surface === "sidebar" && itemCount > 1;
  const stackDepth = !showStackedLayers ? 0 : itemCount >= 3 ? 2 : 1;

  if (nowState.kind === "wait") {
    const item = nowState.items[activeIndex]!;
    return (
      <SilanNowWaitCard
        item={item}
        itemCount={itemCount}
        activeIndex={activeIndex}
        stackDepth={stackDepth}
        busy={pendingKey === item.key}
        failed={failedKey === item.key}
        startStatus={startReceipts[item.key] ?? null}
        primaryReady={canRunDecisionAction(item.primaryAction)}
        secondaryReady={canRunDecisionAction(item.secondaryAction)}
        lookLabel={lookLabel}
        onSelectIndex={setActiveIndex}
        onExecuteDecision={(key, action) => void executeDecision(key, action)}
        onJump={(target) => navigateToTarget(target, environmentId)}
      />
    );
  }

  if (nowState.kind === "err") {
    const item = nowState.items[activeIndex]!;
    return (
      <SilanNowErrCard
        item={item}
        itemCount={itemCount}
        activeIndex={activeIndex}
        stackDepth={stackDepth}
        busy={pendingKey === item.key}
        failed={failedKey === item.key}
        canStartWork={canStartWork}
        lookLabel={lookLabel}
        onSelectIndex={setActiveIndex}
        onExecuteRetry={(key, retry) => void executeRetry(key, retry)}
        onJump={(target) => navigateToTarget(target, environmentId)}
      />
    );
  }

  const item = nowState.items[activeIndex]!;
  return (
    <SilanNowWorkCard
      item={item}
      itemCount={itemCount}
      activeIndex={activeIndex}
      stackDepth={stackDepth}
      startStatus={startReceipts[item.key] ?? null}
      lookLabel={lookLabel}
      onSelectIndex={setActiveIndex}
      onJump={(target) => navigateToTarget(target, environmentId)}
    />
  );
}
