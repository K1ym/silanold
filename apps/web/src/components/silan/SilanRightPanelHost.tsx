import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  Columns2Icon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useStableCallback } from "../../hooks/useStableCallback";
import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { observeResize } from "../../lib/observeResize";
import { isPreviewFocused } from "../../lib/previewFocus";
import {
  focusActivePanelTerminal,
  focusTerminal,
  isTerminalFocused,
} from "../../lib/terminalFocus";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { setActivePreviewTab, useThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../../rightPanelStore";
import { openSilanNote } from "../../silan/shell/silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../../silan/shell/silanSearch";
import { useDeviceState } from "../../state/device";
import { previewEnvironment } from "../../state/preview";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openDeviceSetupDialog } from "../chat/ChatOverlayHosts";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { RightPanelTabs } from "../RightPanelTabs";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { useSidebarInsetBackground } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { validateSilanSearch } from "./SilanConversation.logic";
import { resolveSilanRightPanelOpenAction } from "./SilanRightPanel.logic";
import {
  canOpenSilanSurfaceFullPage,
  shouldCloseSilanRightPaperOnEscape,
} from "./SilanRightPanelHost.logic";
import {
  SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY,
  SILAN_WIDE_REVIEW_WIDTH_PX,
} from "./silanRightPanelLayout.logic";
import {
  restoreMainFocusAfterRightPanelClose,
  useSilanRightPanelInlineSize,
  useSilanRightPanelWorktreeTerminal,
} from "./workbench/useSilanRightPanelHostSupport";
import { SilanPanelTerminal } from "./workbench/WorkTerminalSection";
import { toggleSilanWideReviewMode, useSilanWideReviewMode } from "./workbench/workbench.logic";

export function SilanRightPanelHost({
  hostRef,
  environmentId,
  project,
  onAddSilanWork,
  silanWorkAvailable,
  onAddSilanNote,
  silanNoteAvailable,
  onAddSilanChat,
  silanChatAvailable,
  backLabel,
  defaultNotePageId,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly onAddSilanWork?: (() => void) | undefined;
  readonly silanWorkAvailable?: boolean | undefined;
  readonly onAddSilanNote?: (() => void) | undefined;
  readonly silanNoteAvailable?: boolean | undefined;
  readonly onAddSilanChat?: (() => void) | undefined;
  readonly silanChatAvailable?: boolean | undefined;
  readonly backLabel?: string | undefined;
  readonly defaultNotePageId?: SilanWorkObjectId | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const location = useLocation();
  const navigate = useNavigate();
  const { background } = useSidebarInsetBackground();
  const isSidePeek = useMediaQuery(SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY);
  const isUltraNarrow = useMediaQuery("(max-width: 639px)");
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const availableEditors = serverConfig?.availableEditors ?? [];

  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, hostRef),
  );
  const wideReviewSetting = useSilanWideReviewMode(hostRef);
  const isWorkSurfaceActive = activeSurface?.kind === "silan-work";
  const wideReviewActive = wideReviewSetting && isWorkSurfaceActive;

  const {
    inspectedWork,
    terminalLocation,
    canOperateTerminal,
    knownTerminalSessions,
    launchPanelTerminal,
    closePanelTerminalSession,
  } = useSilanRightPanelWorktreeTerminal({
    hostRef,
    environmentId,
    project,
    surfaces: panelState.surfaces,
    activeSurface,
  });

  const previewState = useThreadPreviewState(hostRef);
  const { state: deviceState } = useDeviceState(environmentId);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open, {
    label: "preview.open",
    reportFailure: false,
  });

  const widthStorageKey = `t3code:preview-panel-width:${scopedThreadKey(hostRef)}`;
  const maximized = panelState.maximized ?? false;
  const { inlineSize, defaultWidth } = useSilanRightPanelInlineSize({
    enabled: !isSidePeek && !maximized,
    widthStorageKey,
    wideReview: wideReviewActive,
  });

  const [measuredSidePeekMainWidth, setMeasuredSidePeekMainWidth] = useState<number | null>(null);
  const sidePeekMainWidth =
    isSidePeek && maximized && panelState.isOpen ? measuredSidePeekMainWidth : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes ResizeObserver on sibling main-paper width while SidePeek is maximized
  useLayoutEffect(() => {
    if (!isSidePeek || !maximized || !panelState.isOpen) {
      return;
    }
    const mainPaper =
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-silan-nested-shell] > [data-slot="sidebar-inset"]',
        ),
      ].find((candidate) => !candidate.classList.contains("hidden!")) ?? null;
    if (!mainPaper) {
      return;
    }
    return observeResize(mainPaper, () => {
      const next = Math.round(mainPaper.getBoundingClientRect().width);
      setMeasuredSidePeekMainWidth((prev) => (prev === next ? prev : next));
    });
  }, [isSidePeek, maximized, panelState.isOpen]);

  const terminalLabelsById = new Map<string, string>();
  for (const session of knownTerminalSessions ?? []) {
    terminalLabelsById.set(
      session.target.terminalId,
      resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
    );
  }

  const { closeSurface, closeOtherSurfaces, closeSurfacesToRight, closeAllSurfaces } =
    useRightPanelSurfaceClose({
      threadRef: hostRef,
      terminalLabelsById,
    });

  const [pendingFilePaths, setPendingFilePaths] = useState<ReadonlySet<string>>(() => new Set());
  const pendingSurfaceIds = new Set(
    [...pendingFilePaths].map((relativePath) => `file:${relativePath}`),
  );

  const getShortcutContext = useStableCallback(() => ({
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: isPreviewFocused(),
    previewOpen: activeSurface?.kind === "preview",
    editableFocus: isEditableFocused(document.activeElement),
    modelPickerOpen: false,
    rightPanelOpen: panelState.isOpen,
    isWeb: !isElectron,
    isDesktop: isElectron,
  }));

  const lastTriggerElementRef = useRef<HTMLElement | null>(null);
  const wasPanelOpenRef = useRef(panelState.isOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures the active trigger outside the right panel when it opens so closing can restore focus
  useLayoutEffect(() => {
    const opened = panelState.isOpen && !wasPanelOpenRef.current;
    wasPanelOpenRef.current = panelState.isOpen;
    if (!opened) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.closest("[data-silan-right-paper], [data-silan-side-peek]") === null
    ) {
      lastTriggerElementRef.current = active;
    }
  }, [panelState.isOpen]);

  const handleClosePanel = useStableCallback((options?: { readonly restoreFocus?: boolean }) => {
    useRightPanelStore.getState().setMaximized(hostRef, false);
    useRightPanelStore.getState().close(hostRef);
    if (options?.restoreFocus !== false) {
      restoreMainFocusAfterRightPanelClose(lastTriggerElementRef.current);
    }
  });

  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (command === "rightPanel.toggle") {
      event.preventDefault();
      event.stopPropagation();
      const store = useRightPanelStore.getState();
      if (panelState.isOpen) {
        handleClosePanel();
        return;
      }
      const action = resolveSilanRightPanelOpenAction({
        surfaceCount: panelState.surfaces.length,
        hasAssociatedWork: Boolean(onAddSilanWork && silanWorkAvailable),
      });
      if (action === "open-work") {
        onAddSilanWork?.();
      } else {
        store.show(hostRef);
        if (action === "restore") {
          focusActivePanelTerminal(hostRef);
        }
      }
      return;
    }
    if (command === "rightPanel.toggleMaximized" && panelState.isOpen) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        useRightPanelStore.getState().setMaximized(hostRef, !(panelState.maximized ?? false));
      }
      return;
    }
    if (command === "rightPanel.close" && panelState.isOpen && activeSurface) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) closeSurface(activeSurface);
    }
  });

  const onWindowEscapeKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const insideOverlay =
      isCommandPaletteOpen() ||
      (target !== null &&
        target.closest(
          '[role="dialog"], [aria-modal="true"], [data-slot$="popup"], [role="menu"], [role="listbox"], [data-keybinding-capture]',
        ) !== null);
    if (
      !shouldCloseSilanRightPaperOnEscape({
        isOpen: panelState.isOpen,
        isPortrait: isSidePeek,
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        repeat: event.repeat,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        editableFocus: isEditableFocused(target) || isEditableFocused(document.activeElement),
        terminalFocus: isTerminalFocused(),
        insideOverlay,
      })
    ) {
      return;
    }
    event.preventDefault();
    handleClosePanel();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes right-panel keyboard shortcuts and wide-screen Escape close for Silan hosts
  useEffect(() => {
    if (background) return;
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("keydown", onWindowEscapeKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("keydown", onWindowEscapeKeyDown);
    };
  }, [background]);

  const activateSurface = useStableCallback((surface: RightPanelSurface) => {
    useRightPanelStore.getState().activateSurface(hostRef, surface.id);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(hostRef, surface.resourceId);
    }
    if (surface.kind === "terminal") {
      if (terminalLocation && canOperateTerminal && knownTerminalSessions !== null) {
        const matching = knownTerminalSessions.find(
          (session) =>
            surface.terminalIds.includes(session.target.terminalId) &&
            session.state.summary?.cwd === terminalLocation.cwd,
        );
        if (matching) {
          useRightPanelStore
            .getState()
            .activateTerminal(hostRef, surface.id, matching.target.terminalId);
          focusTerminal(hostRef, matching.target.terminalId);
          return;
        }
        const activeSummary = knownTerminalSessions.find(
          (session) => session.target.terminalId === surface.activeTerminalId,
        )?.state.summary;
        if (activeSummary && activeSummary.cwd !== terminalLocation.cwd) {
          launchPanelTerminal((terminalId) =>
            useRightPanelStore.getState().openTerminal(hostRef, terminalId),
          );
          return;
        }
      }
      focusTerminal(hostRef, surface.activeTerminalId);
    }
  });

  const toggleMaximized = useStableCallback(() => {
    if (!panelState.maximized) requestWorkspaceFocus({ area: "panel" });
    useRightPanelStore.getState().setMaximized(hostRef, !(panelState.maximized ?? false));
  });

  const addBrowser = useStableCallback((profileId?: string) => {
    if (!canOperatePreview) return;
    void addBrowserSurface({
      threadRef: hostRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
    });
  });

  const addTerminal = useStableCallback(() => {
    launchPanelTerminal((terminalId) =>
      useRightPanelStore.getState().openTerminal(hostRef, terminalId),
    );
  });

  const addFiles = useStableCallback(() => {
    if (!project && !terminalLocation) return;
    useRightPanelStore.getState().open(hostRef, "files");
  });

  const addDevice = useStableCallback(() => {
    if (!deviceState.onboardingCompleted || deviceState.hostStatus === "disabled") {
      openDeviceSetupDialog(scopedThreadKey(hostRef));
      return;
    }
    useRightPanelStore.getState().open(hostRef, "device");
  });

  const effectiveWorkspaceRoot = terminalLocation?.cwd ?? project?.workspaceRoot;

  const copyFilePath = useStableCallback((relativePath: string) => {
    if (!navigator.clipboard?.writeText) return;
    const clipboardPath = formatFilePathForClipboard(
      relativePath,
      resolvePathLinkTarget(relativePath, effectiveWorkspaceRoot ?? ""),
    );
    void navigator.clipboard.writeText(clipboardPath);
  });

  const browserAvailable =
    isElectron || serverConfig?.environment.capabilities.serverBrowser === true;
  const rightPanelPresent = panelState.isOpen || panelState.surfaces.length > 0;
  if (!rightPanelPresent) return null;

  const handleOpenNoteTab = onAddSilanNote
    ? onAddSilanNote
    : defaultNotePageId
      ? () => useRightPanelStore.getState().openSilanNote(hostRef, { pageId: defaultNotePageId })
      : undefined;

  const canOpenFullPage =
    canOpenSilanSurfaceFullPage(activeSurface) || activeSurface?.kind === "silan-memory";

  const handleOpenFullPage = () => {
    if (!activeSurface) return;
    const explicitEnvironmentId = validateSilanSearch(
      location.search as Record<string, unknown>,
    ).environmentId;
    if (activeSurface.kind === "silan-note") {
      handleClosePanel({ restoreFocus: false });
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId,
        pageId: activeSurface.pageId,
      });
      return;
    }
    if (activeSurface.kind === "silan-memory") {
      handleClosePanel({ restoreFocus: false });
      void navigate({
        to: "/her",
        search: {
          ...silanEnvironmentSearch(explicitEnvironmentId),
          ...(activeSurface.spaceId ? { space: activeSurface.spaceId } : {}),
        },
      });
      return;
    }
    if (activeSurface.kind === "silan-chat") {
      handleClosePanel({ restoreFocus: false });
      void navigate({
        to: "/",
        search: silanHomeSearch({
          explicitEnvironmentId,
          conversationId: activeSurface.conversationId ?? undefined,
        }),
      });
    }
  };

  const wideReviewLabel = wideReviewSetting ? gt("Standard split width") : gt("Wide review mode");
  const wideReviewControl =
    isWorkSurfaceActive && !maximized && !isUltraNarrow ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant={wideReviewSetting ? "secondary" : "ghost-muted"}
              aria-label={wideReviewLabel}
              aria-pressed={wideReviewSetting}
              data-silan-right-panel-wide-review=""
              onClick={() => toggleSilanWideReviewMode(hostRef)}
            >
              <Columns2Icon className="size-3.5" />
            </Button>
          }
        />
        <TooltipPopup side="bottom">{wideReviewLabel}</TooltipPopup>
      </Tooltip>
    ) : null;

  const maximizeLabel = maximized ? gt("Restore panel size") : gt("Maximize panel");
  const maximizeControl = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant={maximized ? "secondary" : "ghost-muted"}
            aria-label={maximizeLabel}
            aria-pressed={maximized}
            data-silan-right-panel-maximize=""
            onClick={toggleMaximized}
          >
            {maximized ? (
              <Minimize2Icon className="size-3.5" />
            ) : (
              <Maximize2Icon className="size-3.5" />
            )}
          </Button>
        }
      />
      <TooltipPopup side="bottom">{maximizeLabel}</TooltipPopup>
    </Tooltip>
  );

  const layoutControls = panelState.isOpen ? (
    <div className="mr-px flex items-center gap-0.5 [-webkit-app-region:no-drag]">
      {wideReviewControl}
      {canOpenFullPage ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Open full page")}
                onClick={handleOpenFullPage}
              >
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
            }
          />
          <TooltipPopup side="bottom">{gt("Open full page")}</TooltipPopup>
        </Tooltip>
      ) : null}
      {maximizeControl}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Collapse panel")}
              onClick={() => handleClosePanel()}
            >
              <XIcon className="size-3.5" />
            </Button>
          }
        />
        <TooltipPopup side="bottom">{gt("Collapse panel")}</TooltipPopup>
      </Tooltip>
    </div>
  ) : null;

  const surfaceContent =
    activeSurface?.kind === "terminal" && terminalLocation ? (
      <SilanPanelTerminal
        visible={panelState.isOpen}
        threadRef={hostRef}
        surface={activeSurface}
        location={terminalLocation}
        keybindings={keybindings}
        onSplitTerminal={() => {
          launchPanelTerminal((terminalId) =>
            useRightPanelStore
              .getState()
              .splitTerminal(hostRef, activeSurface.id, terminalId, "horizontal"),
          );
        }}
        onSplitTerminalVertical={() => {
          launchPanelTerminal((terminalId) =>
            useRightPanelStore
              .getState()
              .splitTerminal(hostRef, activeSurface.id, terminalId, "vertical"),
          );
        }}
        onNewTerminal={addTerminal}
        onActiveTerminalChange={(terminalId) => {
          useRightPanelStore.getState().activateTerminal(hostRef, activeSurface.id, terminalId);
        }}
        onCloseTerminal={(terminalId) => {
          closePanelTerminalSession(terminalId);
          useRightPanelStore.getState().closeTerminal(hostRef, activeSurface.id, terminalId);
        }}
      />
    ) : (
      <RightPanelSurfaceContent
        surface={activeSurface}
        activeSurfaceId={activeSurface?.id ?? null}
        threadRef={hostRef}
        environmentId={environmentId}
        visible={panelState.isOpen}
        composerDraftTarget={hostRef}
        keybindings={keybindings}
        configuredPreviewUrls={[]}
        workspaceMutationId={null}
        getShortcutContext={getShortcutContext}
        onSendAnnotation={() => {}}
        onCloseSurface={closeSurface}
        terminal={{
          launchContext: terminalLocation
            ? { cwd: terminalLocation.cwd, worktreePath: terminalLocation.worktreePath }
            : null,
          keybindings,
          onAddTerminalContext: () => {},
          onSplitTerminal: () => {},
          onSplitTerminalVertical: () => {},
          onNewTerminal: addTerminal,
          onActiveTerminalChange: () => {},
          onCloseTerminal: () => {},
        }}
        pullRequest={{
          capabilityKnown: true,
          supported: false,
          projectId: project?.id ?? null,
          pullRequests: [],
          linkedPullRequest: null,
          branchPullRequest: null,
          onBack: undefined,
        }}
        issuesSupported={false}
        files={{
          projectId: project?.id,
          projectName: project?.title ?? inspectedWork?.title ?? null,
          workspaceRoot: effectiveWorkspaceRoot,
          availableEditors,
          pendingSurfaceIds,
          onOpenFile: (relativePath) =>
            useRightPanelStore.getState().openFile(hostRef, relativePath),
          onPendingChange: (relativePath, pending) => {
            setPendingFilePaths((prev) => {
              const next = new Set(prev);
              if (pending) next.add(relativePath);
              else next.delete(relativePath);
              return next;
            });
          },
        }}
        sideChatParentPanel={{
          openToolDiff: () => {},
          runShellCommand: () => {},
        }}
      />
    );

  const sharedTabsProps = {
    open: panelState.isOpen,
    keybindings,
    getShortcutContext,
    widthStorageKey,
    defaultWidth,
    inlineSize,
    layoutControls: isSidePeek && isUltraNarrow ? null : layoutControls,
    surfaces: panelState.surfaces,
    environmentId,
    activeSurfaceId: activeSurface?.id ?? null,
    pendingSurfaceIds,
    previewSessions: previewState.sessions,
    desktopByTabId: previewState.desktopByTabId,
    terminalLabelsById,
    onActivate: activateSurface,
    onCloseSurface: closeSurface,
    onRenameDevice: (surfaceId: string, title: string) =>
      useRightPanelStore.getState().renameDevice(hostRef, surfaceId, title),
    onCloseOtherSurfaces: closeOtherSurfaces,
    onCloseSurfacesToRight: closeSurfacesToRight,
    onCloseAllSurfaces: closeAllSurfaces,
    onMoveSurface: (surfaceId: string, toIndex: number) =>
      useRightPanelStore.getState().moveSurface(hostRef, surfaceId, toIndex),
    onCopyFilePath: copyFilePath,
    onAddBrowser: () => addBrowser(),
    onAddBrowserInProfile: addBrowser,
    onAddTerminal: addTerminal,
    onAddDiff: () => {
      if (onAddSilanWork && silanWorkAvailable) onAddSilanWork();
    },
    onAddFiles: addFiles,
    onAddPullRequest: () => {},
    onAddPullRequests: () => {},
    onAddDevice: addDevice,
    onAddSilanWork,
    silanWorkAvailable,
    silanWorkDisabledReason: silanWorkAvailable ? null : gt("No delegated tasks"),
    onAddSilanNote: handleOpenNoteTab,
    silanNoteAvailable,
    silanNoteDisabledReason: silanNoteAvailable ? null : gt("No notes yet"),
    onAddSilanChat,
    silanChatAvailable,
    browserAvailable: canOperatePreview && browserAvailable,
    terminalAvailable: terminalLocation !== null && canOperateTerminal,
    diffAvailable: Boolean(onAddSilanWork && silanWorkAvailable),
    filesAvailable: Boolean(effectiveWorkspaceRoot),
    pullRequestAvailable: false,
    pullRequestsAvailable: false,
    deviceAvailable: true,
  };

  if (isSidePeek) {
    const sidePeekStyle =
      maximized && sidePeekMainWidth !== null
        ? ({ "--silan-side-peek-max-w": `${sidePeekMainWidth}px` } as CSSProperties)
        : wideReviewActive && !isUltraNarrow
          ? ({ "--silan-side-peek-w": `${SILAN_WIDE_REVIEW_WIDTH_PX}px` } as CSSProperties)
          : undefined;
    return (
      <Sheet
        open={panelState.isOpen && !background}
        onOpenChange={(open) => {
          if (!open) handleClosePanel();
        }}
      >
        <SheetPopup
          transitionDurationMs={180}
          side="right"
          showCloseButton={false}
          initialFocus={false}
          keepMounted
          data-silan-side-peek=""
          data-wide-review={wideReviewActive ? "true" : "false"}
          data-maximized={maximized ? "true" : "false"}
          style={sidePeekStyle}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              <T>Workspace panel</T>
            </SheetTitle>
          </SheetHeader>
          {isUltraNarrow ? (
            <div data-silan-peek-mobile-bar="">
              <button type="button" data-silan-peek-back="" onClick={() => handleClosePanel()}>
                <ChevronLeftIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.7} />
                <span>{backLabel ?? gt("Back to chat")}</span>
              </button>
              <div className="flex items-center gap-1.5">
                {canOpenFullPage ? (
                  <button type="button" data-silan-peek-open-full="" onClick={handleOpenFullPage}>
                    <span>
                      {activeSurface?.kind === "silan-note"
                        ? gt("Open in Notes")
                        : gt("Open full page")}
                    </span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  </button>
                ) : null}
                {maximizeControl}
              </div>
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-hidden">
            <RightPanelTabs {...sharedTabsProps} mode="sheet">
              {surfaceContent}
            </RightPanelTabs>
          </div>
        </SheetPopup>
      </Sheet>
    );
  }

  return (
    <aside
      data-silan-right-paper=""
      hidden={background || undefined}
      inert={background || undefined}
      data-open={panelState.isOpen ? "true" : "false"}
      data-wide-review={wideReviewActive ? "true" : "false"}
      data-maximized={maximized ? "true" : "false"}
      aria-label={gt("Workspace panel")}
    >
      <RightPanelTabs {...sharedTabsProps} mode="inline" maximized={maximized}>
        {surfaceContent}
      </RightPanelTabs>
    </aside>
  );
}
