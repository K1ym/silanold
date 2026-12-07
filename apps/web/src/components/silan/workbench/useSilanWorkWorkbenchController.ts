import { useAtomValue } from "@effect/atom-react";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { useNowSecond } from "../../../hooks/useNowSecond";
import { focusTerminal } from "../../../lib/terminalFocus";
import { randomUUID } from "../../../lib/utils";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type SilanWorkSubtab,
  type SilanWorkSurface,
} from "../../../rightPanelStore";
import {
  classifySilanWork,
  formatWorkRunnerName,
  type WorkAvatarState,
} from "../../../silan/chat/thinking/WorkApproval.logic";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { silan } from "../../../state/silan";
import { terminalEnvironment } from "../../../state/terminal";
import { useKnownTerminalSessions } from "../../../state/terminalSessions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { resolveSilanRightPanelTerminalLocation } from "../SilanRightPanelHost.logic";
import { formatWorkGitFailure } from "../SilanWorkGitHandoffPanel";
import {
  evaluateWorkFastForwardMergeReadiness,
  extractWorkGitErrorReason,
  isWorkBehindTarget,
  isWorkResultReviewable,
  resolveWorkGateStatus,
  selectEligibleWorkGateCredentials,
  shortGitSha,
} from "../SilanWorkGitHandoffPanel.logic";
import { useWorkbenchDiffLoader } from "./useWorkbenchDiffLoader";
import {
  deriveWorkPipelineSteps,
  mapWorkbenchTabToStoreSubtab,
  resolveDefaultWorkbenchTab,
  resolveWorkFollowUpAction,
  useWorktreeReleased,
  type WorkbenchTabId,
  type WorkPipelineStepDescriptor,
} from "./workbench.logic";
import { resolveWorkBlindReviewStatus, resolveWorkEvalStatus } from "./workValidation.logic";

const noPermissionAtom = Atom.make(false);
const emptyWorksQuery = Atom.make(AsyncResult.initial<{ works: readonly SilanWork[] }, never>());
const emptyEnvironmentWorksAtom = Atom.make<ReadonlyArray<SilanWork>>([]);
const emptyRosterQuery = Atom.make(AsyncResult.initial<never, never>());
const emptyProgressAtom = Atom.make(undefined);
const emptyValidationAtom = Atom.make(undefined);
const emptyCredentialsAtom = Atom.make(
  AsyncResult.initial<{ readonly credentials: readonly [] }, never>(),
);
const emptySpacesAtom = Atom.make(AsyncResult.initial<never, never>());
const emptyMountableAtom = Atom.make(AsyncResult.initial<never, never>());
const emptyFiles: ReadonlyArray<string> = [];

export function useSilanWorkWorkbenchController({
  hostRef,
  environmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanWorkSurface;
}) {
  const gt = useGT();
  const now = useNowSecond();

  const surfaceConversationId = (surface.conversationId as SilanConversationId | undefined) ?? null;
  const workId = (surface.workId as SilanWorkId | undefined) ?? null;

  const worksResult = useAtomValue(
    surfaceConversationId ? silan.workAtom(environmentId, surfaceConversationId) : emptyWorksQuery,
  );
  const environmentWorks = useAtomValue(
    !surfaceConversationId && typeof silan.environmentWorksAtom === "function"
      ? silan.environmentWorksAtom(environmentId)
      : emptyEnvironmentWorksAtom,
  );

  const storeWork =
    workId && AsyncResult.isSuccess(worksResult)
      ? (worksResult.value.works.find((candidate) => candidate.id === workId) ?? null)
      : workId
        ? (environmentWorks.find((candidate) => candidate.id === workId) ?? null)
        : null;

  const [localWork, setLocalWork] = useState<SilanWork | null>(null);
  const effectiveWork =
    localWork &&
    storeWork &&
    localWork.id === storeWork.id &&
    localWork.revision >= storeWork.revision
      ? localWork
      : (storeWork ?? localWork);

  const conversationId = effectiveWork?.conversationId ?? surfaceConversationId;
  const resolvedWorkId = effectiveWork?.id ?? workId;

  const streamedProgress = useAtomValue(
    conversationId && resolvedWorkId && typeof silan.workProgress === "function"
      ? silan.workProgress(environmentId)(conversationId)(resolvedWorkId)
      : emptyProgressAtom,
  );
  const liveBlindProgress = useAtomValue(
    resolvedWorkId && typeof silan.workValidationProgress === "function"
      ? silan.workValidationProgress(environmentId, { workId: resolvedWorkId, kind: "blindReview" })
      : emptyValidationAtom,
  );
  const liveGateProgress = useAtomValue(
    resolvedWorkId && typeof silan.workValidationProgress === "function"
      ? silan.workValidationProgress(environmentId, { workId: resolvedWorkId, kind: "gate" })
      : emptyValidationAtom,
  );

  const rosterResult = useAtomValue(
    typeof silan.botRosterAtom === "function"
      ? silan.botRosterAtom(environmentId)
      : emptyRosterQuery,
  );
  const roster = AsyncResult.isSuccess(rosterResult) ? rosterResult.value : null;

  const spacesResult = useAtomValue(
    typeof silan.spacesAtom === "function" ? silan.spacesAtom(environmentId) : emptySpacesAtom,
  );
  const spaces = AsyncResult.isSuccess(spacesResult) ? spacesResult.value.entries : [];

  const mountableResult = useAtomValue(
    typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : emptyMountableAtom,
  );
  const mountableProjects = AsyncResult.isSuccess(mountableResult)
    ? mountableResult.value.projects
    : [];

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const credentialsResult = useAtomValue(
    typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsAtom,
  );
  const eligibleCredentials = AsyncResult.isSuccess(credentialsResult)
    ? selectEligibleWorkGateCredentials(
        credentialsResult.value.credentials,
        effectiveWork?.spaceId ?? null,
      )
    : [];

  const canReadDiff = useAtomValue(
    typeof silan.readWorkDiff?.permissionAtom === "function"
      ? silan.readWorkDiff.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canRebase = useAtomValue(
    typeof silan.rebaseWork?.permissionAtom === "function"
      ? silan.rebaseWork.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canMerge = useAtomValue(
    typeof silan.mergeWorkFastForward?.permissionAtom === "function"
      ? silan.mergeWorkFastForward.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canSteer = useAtomValue(
    typeof silan.steerWork?.permissionAtom === "function"
      ? silan.steerWork.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canRework = useAtomValue(
    typeof silan.requestWorkRework?.permissionAtom === "function"
      ? silan.requestWorkRework.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId,
    threadId: hostRef.threadId,
  });

  const acceptWork = useAtomCommand(silan.acceptWork, {
    label: "acceptWork",
    reportFailure: false,
  });
  const rejectWork = useAtomCommand(silan.rejectWork, {
    label: "rejectWork",
    reportFailure: false,
  });
  const rebaseWork = useAtomCommand(silan.rebaseWork, {
    label: "rebaseWork",
    reportFailure: false,
  });
  const mergeWorkFastForward = useAtomCommand(silan.mergeWorkFastForward, {
    label: "mergeWorkFastForward",
    reportFailure: false,
  });
  const steerWork = useAtomCommand(silan.steerWork, { label: "steerWork", reportFailure: false });
  const requestWorkRework = useAtomCommand(silan.requestWorkRework, {
    label: "requestWorkRework",
    reportFailure: false,
  });
  const openTerminalCommand = useAtomCommand(terminalEnvironment.open, {
    label: "terminal.open",
    reportFailure: false,
  });

  const delegation = effectiveWork?.delegation;
  const progress =
    delegation && streamedProgress?.attempt === delegation.attempt
      ? streamedProgress.progress
      : delegation?.progress;
  const gitHandoff = delegation?.result?.gitHandoff;
  const mergeReceipt = delegation?.result?.mergeReceipt;
  const verification = delegation?.result?.verification;

  const changedFiles =
    gitHandoff?.changedEntries.map((entry) => entry.path) ??
    delegation?.result?.files.map(({ path }) => path) ??
    progress?.files ??
    effectiveWork?.approval?.boundary?.writes ??
    (effectiveWork && effectiveWork.inputs.length > 0
      ? effectiveWork.inputs.map((inp) => inp.name)
      : emptyFiles);

  const classified = effectiveWork ? classifySilanWork(effectiveWork, false) : null;
  const running = classified?.state.running ?? false;
  const hasGitHandoff = Boolean(gitHandoff);
  const fileCount = gitHandoff?.diffStat.filesChanged ?? changedFiles.length;

  const [tabState, setTabState] = useState<{
    readonly syncedSubtab: SilanWorkSubtab | undefined;
    readonly tab: WorkbenchTabId;
  }>(() => ({
    syncedSubtab: surface.subtab,
    tab: resolveDefaultWorkbenchTab({
      surfaceSubtab: surface.subtab,
      hasGitHandoff,
      running,
      fileCount,
    }),
  }));

  const activeTab: WorkbenchTabId =
    tabState.syncedSubtab !== surface.subtab
      ? resolveDefaultWorkbenchTab({
          surfaceSubtab: surface.subtab,
          hasGitHandoff,
          running,
          fileCount,
        })
      : tabState.tab;

  const selectTab = (nextTab: WorkbenchTabId) => {
    const mapped = mapWorkbenchTabToStoreSubtab(nextTab);
    setTabState({ syncedSubtab: mapped, tab: nextTab });
    useRightPanelStore.getState().setSilanWorkSubtab(hostRef, surface.id, mapped);
  };

  const {
    diffState,
    fileDiffState,
    activeFilePath,
    focusLine,
    loadFullDiff,
    handleSelectDiffFile,
    resetLoadedDiff,
  } = useWorkbenchDiffLoader({
    environmentId,
    effectiveWork: effectiveWork ?? null,
    gitHandoff,
    canReadDiff,
  });
  const [confirmedHighRiskByHead, setConfirmedHighRiskByHead] = useState<{
    readonly headCommit: string;
    readonly paths: ReadonlyArray<string>;
  }>({ headCommit: "", paths: [] });
  const [pendingGitOp, setPendingGitOp] = useState<"rebase" | "merge" | "decision" | null>(null);
  const [gitFeedbackError, setGitFeedbackError] = useState<string | null>(null);
  const [gitFeedbackNotice, setGitFeedbackNotice] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);

  const handleJumpToDiff = (filePath: string, line?: number) => {
    const matched =
      gitHandoff?.changedEntries.find(
        (entry) => entry.path === filePath || entry.path.endsWith(`/${filePath}`),
      )?.path ?? filePath;
    selectTab("diff");
    void handleSelectDiffFile(matched, line);
  };

  const behindTarget = isWorkBehindTarget(gitHandoff, diffState);
  const gateStatus = gitHandoff
    ? resolveWorkGateStatus(gitHandoff, verification?.gateReceipts)
    : ({ kind: "missing" } as const);
  const blindReviewStatus = resolveWorkBlindReviewStatus(
    gitHandoff,
    verification?.blindReviewReceipts,
  );
  const evalStatus = resolveWorkEvalStatus(gitHandoff, verification?.evalReceipts);

  const acknowledgedHighRiskSet = new Set(
    gitHandoff && confirmedHighRiskByHead.headCommit === gitHandoff.headCommit
      ? confirmedHighRiskByHead.paths
      : [],
  );

  const gitBusy = pendingGitOp !== null || sendingFollowUp;
  const mergeReadiness = gitHandoff
    ? evaluateWorkFastForwardMergeReadiness({
        gitHandoff,
        mergeReceipt,
        gateStatus,
        acknowledgedHighRiskPaths: acknowledgedHighRiskSet,
        hasMergePermission: canMerge,
        busy: gitBusy,
        behindTarget,
      })
    : { allowed: false, blockingReason: null, unconfirmedHighRiskPaths: [] };

  const startMs = delegation ? Date.parse(delegation.startedAt ?? delegation.requestedAt) : null;
  const durationLabel =
    startMs !== null && Number.isFinite(startMs)
      ? running
        ? formatDuration(Math.max(0, now - startMs))
        : delegation?.finishedAt
          ? formatDuration(Math.max(0, Date.parse(delegation.finishedAt) - startMs))
          : null
      : null;

  const pipelineSteps = deriveWorkPipelineSteps({
    work: effectiveWork ?? null,
    progress,
    gitHandoff,
    mergeReceipt,
    behindTarget,
    blindReviewStatus,
    blindReviewRunning: liveBlindProgress?.status === "running",
    gateStatus,
    gateRunningPhase: liveGateProgress?.status === "running" ? liveGateProgress.phase : null,
    mergeAllowed: mergeReadiness.allowed,
    running,
    durationLabel,
  });

  const handlePipelineStepClick = (
    step: WorkPipelineStepDescriptor,
    scrollRoot: HTMLElement | null,
  ) => {
    selectTab(step.targetTab);
    if (step.targetTab === "review" && step.targetAnchor) {
      const anchorId =
        step.targetAnchor === "gate"
          ? "sec-gate-eval"
          : step.targetAnchor === "merge"
            ? "sec-merge"
            : "sec-blind-review";
      requestAnimationFrame(() => {
        scrollRoot
          ?.querySelector<HTMLElement>(`#${anchorId}`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  };

  const handleRebase = async () => {
    if (!effectiveWork || gitBusy || !canRebase) return;
    setPendingGitOp("rebase");
    setGitFeedbackError(null);
    setGitFeedbackNotice(null);
    const outcome = await rebaseWork({ environmentId, input: { workId: effectiveWork.id } });
    setPendingGitOp(null);
    if (AsyncResult.isFailure(outcome)) {
      setGitFeedbackError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    setLocalWork(outcome.value.work);
    if (outcome.value.status === "conflict") {
      setGitFeedbackError(
        gt("Rebase onto {branch} hit conflicts ({count} files) and rolled back cleanly.", {
          branch: outcome.value.targetBranch,
          count: outcome.value.conflictFiles.length,
        }),
      );
      return;
    }
    resetLoadedDiff();
    setGitFeedbackNotice(
      gt("Rebased onto {branch} at {sha}. Re-run the gate on the new commit before merging.", {
        branch: outcome.value.targetBranch,
        sha: shortGitSha(outcome.value.headCommit),
      }),
    );
  };

  const handleMergeFastForward = async () => {
    if (!effectiveWork || !gitHandoff || !mergeReadiness.allowed) return;
    setPendingGitOp("merge");
    setGitFeedbackError(null);
    setGitFeedbackNotice(null);
    const outcome = await mergeWorkFastForward({
      environmentId,
      input: {
        workId: effectiveWork.id,
        expectedHeadCommit: gitHandoff.headCommit,
        ...(gitHandoff.highRiskPaths.length > 0 ? { acknowledgeHighRiskPaths: true } : {}),
      },
    });
    setPendingGitOp(null);
    if (AsyncResult.isFailure(outcome)) {
      setGitFeedbackError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    setLocalWork(outcome.value.work);
    setGitFeedbackNotice(
      gt("Fast-forward merged {sha} into {branch}.", {
        sha: shortGitSha(outcome.value.mergedCommit),
        branch: outcome.value.targetBranch,
      }),
    );
  };

  const handleFallbackWorkDecision = async (action: "accept" | "reject") => {
    if (!effectiveWork || !effectiveWork.delegation || gitBusy) return;
    setPendingGitOp("decision");
    const input = {
      conversationId: effectiveWork.conversationId,
      workId: effectiveWork.id,
      expectedRevision: effectiveWork.revision,
      commandId: SilanCommandId.make(randomUUID()),
      attempt: effectiveWork.delegation.attempt,
    };
    const outcome =
      action === "accept"
        ? await acceptWork({ environmentId, input })
        : await rejectWork({ environmentId, input });
    setPendingGitOp(null);
    if (AsyncResult.isSuccess(outcome)) {
      setLocalWork(outcome.value.work);
    }
  };

  const dispatchReworkWithContext = async (options: {
    readonly instructions: string;
    readonly gateReceiptId?: string;
    readonly blindReviewId?: string;
    readonly onFocusFallbackInput?: (() => void) | undefined;
  }) => {
    if (!effectiveWork || !effectiveWork.delegation || !gitHandoff || !canRework) {
      setComposerText(options.instructions);
      options.onFocusFallbackInput?.();
      return;
    }
    setSendingFollowUp(true);
    setFollowUpError(null);
    const outcome = await requestWorkRework({
      environmentId,
      input: {
        conversationId: effectiveWork.conversationId,
        workId: effectiveWork.id,
        expectedRevision: effectiveWork.revision,
        commandId: SilanCommandId.make(randomUUID()),
        attempt: effectiveWork.delegation.attempt,
        expectedHeadCommit: gitHandoff.headCommit,
        instructions: options.instructions,
        ...(options.gateReceiptId ? { gateReceiptId: options.gateReceiptId } : {}),
        ...(options.blindReviewId ? { blindReviewId: options.blindReviewId } : {}),
      },
    });
    setSendingFollowUp(false);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setFollowUpError(detail ?? gt("Could not dispatch rework to this branch."));
      return;
    }
    setLocalWork(outcome.value.work);
    selectTab("trace");
  };

  const handleSubmitComposer = async () => {
    const action = resolveWorkFollowUpAction(effectiveWork, composerText);
    if (!effectiveWork || !effectiveWork.delegation || sendingFollowUp) return;
    if (action.kind === "unavailable") return;

    setSendingFollowUp(true);
    setFollowUpError(null);
    if (action.kind === "steer") {
      if (!canSteer) {
        setSendingFollowUp(false);
        return;
      }
      const outcome = await steerWork({
        environmentId,
        input: {
          conversationId: effectiveWork.conversationId,
          workId: effectiveWork.id,
          expectedRevision: effectiveWork.revision,
          commandId: SilanCommandId.make(randomUUID()),
          attempt: action.attempt,
          text: action.text,
          threadId: effectiveWork.delegation.threadId,
          ...(effectiveWork.delegation.runId ? { runId: effectiveWork.delegation.runId } : {}),
        },
      });
      setSendingFollowUp(false);
      if (AsyncResult.isFailure(outcome)) {
        const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
        setFollowUpError(detail ?? gt("Could not send steer instruction to running task."));
        return;
      }
      setLocalWork(outcome.value.work);
      setComposerText("");
      selectTab("trace");
      return;
    }

    if (!canRework) {
      setSendingFollowUp(false);
      return;
    }
    const outcome = await requestWorkRework({
      environmentId,
      input: {
        conversationId: effectiveWork.conversationId,
        workId: effectiveWork.id,
        expectedRevision: effectiveWork.revision,
        commandId: SilanCommandId.make(randomUUID()),
        attempt: action.attempt,
        expectedHeadCommit: action.expectedHeadCommit,
        instructions: action.instructions,
      },
    });
    setSendingFollowUp(false);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setFollowUpError(detail ?? gt("Could not start rework on this branch."));
      return;
    }
    setLocalWork(outcome.value.work);
    setComposerText("");
    selectTab("trace");
  };

  const worktreeReleased = useWorktreeReleased(effectiveWork);
  const terminalLocation = resolveSilanRightPanelTerminalLocation({
    inspectedWork: effectiveWork ?? null,
    worktreeReleased,
    spaces,
    mountableProjects,
  });

  const handleOpenWorktreeTerminalTab = () => {
    if (!terminalLocation || !canOperateTerminal) return;
    const panelSurfaces = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      hostRef,
    ).surfaces;
    const existingTerminalSurface = panelSurfaces.find((s) => s.kind === "terminal");
    const matchingSession = (knownTerminalSessions ?? []).find(
      (session) =>
        existingTerminalSurface?.terminalIds.includes(session.target.terminalId) &&
        session.state.summary?.cwd === terminalLocation.cwd,
    );
    if (existingTerminalSurface && matchingSession) {
      useRightPanelStore.getState().activateSurface(hostRef, existingTerminalSurface.id);
      useRightPanelStore
        .getState()
        .activateTerminal(hostRef, existingTerminalSurface.id, matchingSession.target.terminalId);
      focusTerminal(hostRef, matchingSession.target.terminalId);
      return;
    }
    const existingIds = [
      ...(knownTerminalSessions ?? []).map((s) => s.target.terminalId),
      ...panelSurfaces.flatMap((s) => (s.kind === "terminal" ? s.terminalIds : [])),
    ];
    const terminalId = nextTerminalId(existingIds);
    useRightPanelStore.getState().openTerminal(hostRef, terminalId);
    focusTerminal(hostRef, terminalId);
    void openTerminalCommand({
      environmentId,
      input: {
        threadId: hostRef.threadId,
        terminalId,
        cwd: terminalLocation.cwd,
        ...(terminalLocation.worktreePath !== null
          ? { worktreePath: terminalLocation.worktreePath }
          : {}),
        env: projectScriptRuntimeEnv({
          project: { cwd: terminalLocation.workspaceRoot },
          worktreePath: terminalLocation.worktreePath,
        }),
      },
    });
  };

  const resolvedBotId = effectiveWork?.botId ?? surface.botId;
  const bot = resolvedBotId
    ? roster?.bots.find((candidate) => candidate.id === resolvedBotId)
    : undefined;
  const actorName =
    bot?.name ?? (delegation ? formatWorkRunnerName(delegation.instanceId) : null) ?? gt("Bot");

  const avatarState: WorkAvatarState =
    classified?.surface.kind === "ask"
      ? "wait"
      : classified?.surface.kind === "failure"
        ? "err"
        : running
          ? "work"
          : "idle";

  const companionAvatar: SilanCompanionAvatarInput = {
    seed: bot?.avatar.seed ?? surface.avatarSeed,
    title: bot?.name ?? effectiveWork?.title ?? surface.title ?? actorName,
    summary: bot?.summary ?? effectiveWork?.goal ?? surface.title ?? "",
    runnerInstanceId: delegation?.instanceId ?? effectiveWork?.approval?.selectedInstanceId,
  };

  const followUpPreview = resolveWorkFollowUpAction(effectiveWork, composerText || "check");
  const canSendInCurrentMode =
    followUpPreview.kind === "steer"
      ? canSteer
      : followUpPreview.kind === "rework"
        ? canRework
        : false;

  const toggleHighRiskPath = (filePath: string) => {
    if (!gitHandoff) return;
    const base =
      confirmedHighRiskByHead.headCommit === gitHandoff.headCommit
        ? confirmedHighRiskByHead.paths
        : [];
    const next = base.includes(filePath)
      ? base.filter((entry) => entry !== filePath)
      : [...base, filePath];
    setConfirmedHighRiskByHead({ headCommit: gitHandoff.headCommit, paths: next });
  };

  return {
    now,
    effectiveWork,
    setLocalWork,
    delegation,
    progress,
    gitHandoff,
    mergeReceipt,
    changedFiles,
    fileCount,
    running,
    durationLabel,
    activeTab,
    selectTab,
    diffState,
    fileDiffState,
    activeFilePath,
    focusLine,
    loadFullDiff,
    handleSelectDiffFile,
    handleJumpToDiff,
    behindTarget,
    gateStatus,
    blindReviewStatus,
    evalStatus,
    acknowledgedHighRiskSet,
    toggleHighRiskPath,
    gitBusy,
    pendingGitOp,
    gitFeedbackError,
    gitFeedbackNotice,
    mergeReadiness,
    pipelineSteps,
    handlePipelineStepClick,
    handleRebase,
    handleMergeFastForward,
    handleFallbackWorkDecision,
    dispatchReworkWithContext,
    composerText,
    setComposerText,
    sendingFollowUp,
    followUpError,
    canSendInCurrentMode,
    handleSubmitComposer,
    terminalLocation,
    canOperateTerminal,
    handleOpenWorktreeTerminalTab,
    canReadDiff,
    canRebase,
    serverSettings: serverConfig?.settings ?? null,
    eligibleCredentials,
    companionAvatar,
    avatarState,
    actorName,
    reviewState: effectiveWork
      ? isWorkResultReviewable(effectiveWork)
      : { canAccept: false, canReject: false },
  };
}
