import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import type { PreviewPanelInlineSize } from "../../../hooks/usePreviewPanelInlineSize";
import { useResizableWidth } from "../../../hooks/useResizableWidth";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { focusTerminal } from "../../../lib/terminalFocus";
import { randomUUID } from "../../../lib/utils";
import type { RightPanelSurface } from "../../../rightPanelStore";
import { readEnvironmentScope, useEnvironmentScope } from "../../../state/session";
import { silan } from "../../../state/silan";
import { terminalEnvironment } from "../../../state/terminal";
import { useKnownTerminalSessions } from "../../../state/terminalSessions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { closingTerminalIds, holdTerminalIdWhileClosing } from "../../terminal/closingTerminals";
import { resolveSilanRightPanelTerminalLocation } from "../SilanRightPanelHost.logic";
import {
  estimateInitialSilanAvailableMainWidth,
  resolveSilanRightPanelInlineBounds,
} from "../silanRightPanelLayout.logic";
import { useWorktreeReleased } from "./workbench.logic";

const emptyWorksQuery = Atom.make(AsyncResult.initial<{ works: readonly SilanWork[] }, never>());
const emptyEnvironmentWorksAtom = Atom.make<ReadonlyArray<SilanWork>>([]);
const emptySpacesAtom = Atom.make(AsyncResult.initial<never, never>());
const emptyMountableAtom = Atom.make(AsyncResult.initial<never, never>());

export function restoreMainFocusAfterRightPanelClose(triggerElement: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const composers = document.querySelectorAll<HTMLElement>("[data-silan-composer-input]");
    for (const composer of composers) {
      if (
        composer.closest("[data-silan-right-paper], [data-silan-side-peek]") === null &&
        !composer.hasAttribute("disabled") &&
        composer.getClientRects().length > 0
      ) {
        composer.focus();
        return;
      }
    }
    if (
      triggerElement !== null &&
      triggerElement.isConnected &&
      triggerElement.closest("[data-silan-right-paper], [data-silan-side-peek]") === null
    ) {
      triggerElement.focus();
    }
  });
}

function measureSilanAvailableMainWidth(shell: HTMLElement): number {
  const cs = getComputedStyle(shell);
  const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
  const padRight = Number.parseFloat(cs.paddingRight) || 0;
  const gap = Number.parseFloat(cs.getPropertyValue("--silan-shell-gap")) || 0;
  const rail = shell.querySelector<HTMLElement>(":scope > [data-silan-rail]");
  const sidebar = shell.querySelector<HTMLElement>(":scope > [data-slot='sidebar']");
  const railWidth = rail ? rail.getBoundingClientRect().width : 0;
  const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : 0;
  const sidebarGap = sidebarWidth > 0 ? gap : 0;
  return Math.max(
    0,
    Math.floor(
      shell.clientWidth - padLeft - padRight - railWidth - sidebarWidth - sidebarGap - gap,
    ),
  );
}

export function useSilanRightPanelInlineSize({
  enabled,
  widthStorageKey,
  wideReview,
}: {
  readonly enabled: boolean;
  readonly widthStorageKey: string;
  readonly wideReview: boolean;
}): { readonly inlineSize: PreviewPanelInlineSize; readonly defaultWidth: number } {
  const [availableWidth, setAvailableWidth] = useState(() =>
    estimateInitialSilanAvailableMainWidth(
      typeof window === "undefined" ? 1440 : window.innerWidth,
    ),
  );
  const standardBounds = resolveSilanRightPanelInlineBounds(availableWidth);
  const wideBounds = resolveSilanRightPanelInlineBounds(availableWidth, { wideReview: true });
  const { width: storedSplitWidth, handlers } = useResizableWidth({
    storageKey: widthStorageKey,
    defaultWidth: standardBounds.defaultWidth,
    minWidth: standardBounds.minWidth,
    maxWidth: standardBounds.maxWidth,
    edge: "left",
  });

  const effectiveWidth = wideReview ? wideBounds.defaultWidth : storedSplitWidth;

  const observeRow = (host: HTMLElement) => {
    const shell = host.closest<HTMLElement>("[data-silan-nested-shell]");
    const sidebar = shell?.querySelector<HTMLElement>(":scope > [data-slot='sidebar']") ?? null;
    const measure = () => {
      const next = shell
        ? measureSilanAvailableMainWidth(shell)
        : estimateInitialSilanAvailableMainWidth(window.innerWidth);
      setAvailableWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("resize", onResize);
    const stopShell = enabled && shell ? observeResize(shell, measure) : undefined;
    const stopSidebar = enabled && sidebar ? observeResize(sidebar, measure) : undefined;
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      stopShell?.();
      stopSidebar?.();
    };
  };

  return {
    inlineSize: { width: effectiveWidth, handlers, observeRow },
    defaultWidth: wideReview ? wideBounds.defaultWidth : standardBounds.defaultWidth,
  };
}

export function useSilanRightPanelWorktreeTerminal({
  hostRef,
  environmentId,
  project,
  surfaces,
  activeSurface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurface: RightPanelSurface | null;
}) {
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId,
    threadId: hostRef.threadId,
  });

  const inspectedWorkSurface =
    activeSurface?.kind === "silan-work"
      ? activeSurface
      : (surfaces.findLast((s) => s.kind === "silan-work") ?? null);
  const inspectedConvId =
    (inspectedWorkSurface?.conversationId as SilanConversationId | undefined) ?? null;
  const inspectedWorkId = inspectedWorkSurface?.workId ?? null;

  const convWorksResult = useAtomValue(
    inspectedConvId && typeof silan.workAtom === "function"
      ? silan.workAtom(environmentId, inspectedConvId)
      : emptyWorksQuery,
  );
  const environmentWorks = useAtomValue(
    inspectedWorkId && !inspectedConvId && typeof silan.environmentWorksAtom === "function"
      ? silan.environmentWorksAtom(environmentId)
      : emptyEnvironmentWorksAtom,
  );
  const inspectedWork: SilanWork | null =
    inspectedWorkId && AsyncResult.isSuccess(convWorksResult)
      ? (convWorksResult.value.works.find((candidate) => candidate.id === inspectedWorkId) ?? null)
      : inspectedWorkId
        ? (environmentWorks.find((candidate) => candidate.id === inspectedWorkId) ?? null)
        : null;

  const worktreeReleased = useWorktreeReleased(inspectedWork);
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

  const terminalLocation = resolveSilanRightPanelTerminalLocation({
    inspectedWork,
    worktreeReleased,
    hostProject: project,
    spaces,
    mountableProjects,
  });

  const openTerminalCommand = useAtomCommand(terminalEnvironment.open, {
    label: "terminal.open",
    reportFailure: false,
  });
  const closeTerminalCommand = useAtomCommand(terminalEnvironment.close, {
    label: "terminal.close",
    reportFailure: false,
  });
  const writeTerminalCommand = useAtomCommand(terminalEnvironment.write, {
    label: "terminal.write",
    reportFailure: false,
  });

  const allocatePanelTerminalId = useStableCallback(() => {
    const ids = new Set([
      ...(knownTerminalSessions ?? []).map((session) => session.target.terminalId),
      ...surfaces.flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : [])),
      ...closingTerminalIds(hostRef),
    ]);
    const canReuse =
      knownTerminalSessions !== null && readEnvironmentScope(environmentId, AuthTerminalReadScope);
    return nextTerminalId([...ids], canReuse ? undefined : randomUUID());
  });

  const launchPanelTerminal = useStableCallback((place: (terminalId: string) => void) => {
    if (!terminalLocation || !canOperateTerminal) return;
    const terminalId = allocatePanelTerminalId();
    place(terminalId);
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
  });

  const closePanelTerminalSession = useStableCallback((terminalId: string) => {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    void holdTerminalIdWhileClosing(hostRef, terminalId, async () => {
      const closeResult = await closeTerminalCommand({
        environmentId,
        input: { threadId: hostRef.threadId, terminalId, deleteHistory: true },
      });
      if (
        closeResult._tag === "Failure" &&
        !isAtomCommandInterrupted(closeResult) &&
        readEnvironmentScope(environmentId, AuthTerminalOperateScope)
      ) {
        await writeTerminalCommand({
          environmentId,
          input: { threadId: hostRef.threadId, terminalId, data: "exit\n" },
        });
      }
    });
  });

  return {
    inspectedWork,
    terminalLocation,
    canOperateTerminal,
    knownTerminalSessions,
    launchPanelTerminal,
    closePanelTerminalSession,
  };
}
