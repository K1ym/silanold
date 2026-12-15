import { useAtomValue } from "@effect/atom-react";
import { summarizeSilanEnvironmentFacts } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  BookIcon,
  FileTextIcon,
  InboxIcon,
  PanelLeftIcon,
  SearchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { isCommandPaletteMounted } from "../../commandPaletteStore";
import { Button } from "../../components/ui/button";
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { startNewSilanTopic } from "../../shortcuts/silanShortcutNavigation";
import { useEnvironments } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { SilanComputerGatePopover } from "./SilanComputerGatePopover";
import { SilanMachineMenu } from "./SilanMachineMenu";
import { useSilanReturnToChat } from "./silanNavigation";
import { silanEnvironmentSearch } from "./silanSearch";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { isSilanComputerGated } from "./silanUnconnectedSidebar.logic";

const noCapability = Atom.make(false);

// Official assets/silan/symbol/silan-quarter.svg geometry (viewBox -1 -1 1 1).
const SILAN_QUARTER_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";

function HeaderIconTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function toolRowClass(active: boolean): string {
  return cn(
    "relative flex h-7.5 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-start text-xs leading-5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-40",
    active ? "bg-silan-row-on font-medium text-foreground" : "font-normal text-muted-foreground",
  );
}

export function SilanSidebarHeader({
  machineSlot,
}: {
  readonly machineSlot?: ReactNode;
} = {}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const { environments } = useEnvironments();
  const returnToChat = useSilanReturnToChat();
  const {
    now,
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    threads,
    delegatedUnderParentKeys,
    waitingCount,
  } = useSilanShellEnvironmentState();

  const canViewWork = useAtomValue(
    environmentId === null ? noCapability : (silan.workCapability?.(environmentId) ?? noCapability),
  );
  const canViewInbox = canViewWork;
  const canViewMemory = useAtomValue(
    environmentId === null ? noCapability : silan.memoryCapability(environmentId),
  );

  const selectedEnvironment = environments.find((env) => env.environmentId === environmentId);
  const isNoComputer = isSilanComputerGated(selection);
  const noComputerConnected = isNoComputer || environments.length === 0;
  const showEnvironmentSwitcher = !isNoComputer && environments.length > 0;
  const panelReady = !noComputerConnected && environmentId !== null && selection.status === "ready";

  const attentionByEnvironment = new Map<EnvironmentId, number>();
  if (showEnvironmentSwitcher) {
    for (const env of environments) {
      const summary = summarizeSilanEnvironmentFacts({
        now,
        threads: threads.filter((thread) => thread.environmentId === env.environmentId),
        delegatedUnderParentKeys,
      });
      attentionByEnvironment.set(env.environmentId, summary.waitingCount + summary.failedCount);
    }
  }
  const otherMachineNeedsAttention = environments.some(
    (env) =>
      env.environmentId !== environmentId &&
      (attentionByEnvironment.get(env.environmentId) ?? 0) > 0,
  );

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const rememberCurrentSelection = () => {
    if (onSilanRoute || pathname === "/notes" || pathname.startsWith("/notes/")) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
  };

  const openGlobalSearch = () => {
    closeMobile();
    if (isCommandPaletteMounted()) {
      openCommandPalette();
      return;
    }
    const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const openInboxPage = () => {
    closeMobile();
    setSilanActivePanel(null);
    if (pathname === "/inbox") {
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          ...(activeConversationId === undefined ? {} : { conversationId: activeConversationId }),
        },
      });
      return;
    }
    rememberCurrentSelection();
    void navigate({
      to: "/inbox",
      search: silanEnvironmentSearch(explicitEnvironmentId),
    });
  };

  const openRemembersPage = () => {
    closeMobile();
    setSilanActivePanel(null);
    if (pathname === "/her") {
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          ...(activeConversationId === undefined ? {} : { conversationId: activeConversationId }),
        },
      });
      return;
    }
    rememberCurrentSelection();
    void navigate({
      to: "/her",
      search: silanEnvironmentSearch(explicitEnvironmentId),
    });
  };

  const openNotesPage = () => {
    closeMobile();
    setSilanActivePanel(null);
    rememberCurrentSelection();
    void navigate({
      to: "/notes",
      search: silanEnvironmentSearch(explicitEnvironmentId),
    });
  };

  const startNewTopic = () => {
    closeMobile();
    startNewSilanTopic(router);
  };

  const switchEnvironment = (nextEnvironmentId: EnvironmentId) => {
    closeMobile();
    setSilanActivePanel(null);
    rememberSilanRouteSelection({
      explicitEnvironmentId: nextEnvironmentId,
      resolvedEnvironmentId: nextEnvironmentId,
      conversationId: undefined,
    });
    const destination =
      pathname === "/inbox"
        ? "/inbox"
        : pathname === "/notes" || pathname.startsWith("/notes/")
          ? "/notes"
          : pathname === "/her"
            ? "/her"
            : "/silan";
    void navigate({
      to: destination,
      search: { environmentId: nextEnvironmentId },
    });
  };

  const searchLabel = gt("Search");
  const needsYouLabel = gt("Pending", { $context: "silan sidebar header button" });
  const remembersLabel = gt("Memory", { $context: "silan sidebar header button" });
  const notesLabel = gt("Notes");
  const newTopicLabel = gt("New topic");
  const closeSidebarLabel = gt("Close sidebar");

  const toggleShortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const toggleSidebarLabel = toggleShortcut
    ? gt("Toggle main sidebar ({shortcut})", { shortcut: toggleShortcut })
    : gt("Toggle main sidebar");

  const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const searchShortcutLabel =
    shortcutLabelForCommand(keybindings, "commandPalette.toggle") ?? (isMac ? "⌘K" : "Ctrl+K");

  const inboxActive = pathname === "/inbox";
  const memoryActive = pathname === "/her";
  const notesActive = pathname === "/notes" || pathname.startsWith("/notes/");

  const machineMenuNode =
    machineSlot !== undefined ? (
      machineSlot
    ) : showEnvironmentSwitcher ? (
      <SilanMachineMenu
        environments={environments}
        environmentId={environmentId}
        selectedEnvironment={selectedEnvironment}
        attentionByEnvironment={attentionByEnvironment}
        otherMachineNeedsAttention={otherMachineNeedsAttention}
        isMobile={isMobile}
        onSwitchEnvironment={switchEnvironment}
        onConnectOtherDevices={() => {
          closeMobile();
          void navigate({ to: "/settings/connections" });
        }}
        onManageDevicesAndAccount={() => {
          closeMobile();
          void navigate({ to: "/settings/connections" });
        }}
      />
    ) : null;

  const brandLockup = (
    <button
      type="button"
      onClick={() => void returnToChat({ onBeforeNavigate: closeMobile })}
      className="[-webkit-app-region:no-drag] inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-md py-1 pe-1 outline-none transition-opacity hover:opacity-88 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span
        data-silan-brand-mark=""
        aria-hidden="true"
        className="inline-flex size-4.5 shrink-0 items-end justify-end overflow-hidden rounded-sm bg-(--silan-cobalt) text-(--silan-white)"
      >
        <svg viewBox="-1 -1 1 1" className="size-3.75">
          <path d={SILAN_QUARTER_PATH} fill="currentColor" />
        </svg>
      </span>
      <span data-silan-wordmark="" className="text-base leading-5 font-normal text-foreground">
        {"Silan"}
      </span>
    </button>
  );

  return (
    <header
      data-silan-header=""
      data-drawer={isMobile ? "true" : undefined}
      data-unconnected={isNoComputer ? "true" : undefined}
      className={cn(
        "relative shrink-0",
        isElectron && !isMobile && isMac && "pt-7",
        isElectron && "drag-region",
      )}
    >
      <div className="flex h-11 min-w-0 items-center gap-1.5 px-3">
        {brandLockup}
        {machineMenuNode}
        <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-0.5">
          {!isNoComputer ? (
            <HeaderIconTooltip label={newTopicLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={newTopicLabel}
                disabled={noComputerConnected}
                onClick={startNewTopic}
              >
                <SquarePenIcon strokeWidth={1.6} />
              </Button>
            </HeaderIconTooltip>
          ) : null}
          {isMobile ? (
            <HeaderIconTooltip label={closeSidebarLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={closeSidebarLabel}
                onClick={() => setOpenMobile(false)}
              >
                <XIcon strokeWidth={1.6} />
              </Button>
            </HeaderIconTooltip>
          ) : (
            <HeaderIconTooltip label={toggleSidebarLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Toggle main sidebar")}
                onClick={toggleSidebar}
              >
                <PanelLeftIcon strokeWidth={1.6} />
              </Button>
            </HeaderIconTooltip>
          )}
        </div>
      </div>

      <nav
        aria-label={gt("Workspace tools")}
        data-silan-global-tools=""
        className="[-webkit-app-region:no-drag] flex flex-col gap-0.5 px-2 pb-1.5"
      >
        <button
          type="button"
          data-silan-row=""
          data-silan-tool="search"
          aria-label={searchLabel}
          onClick={openGlobalSearch}
          className={toolRowClass(false)}
        >
          <SearchIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
          <span className="min-w-0 flex-1 truncate">{searchLabel}</span>
          <kbd className="ms-auto shrink-0 font-sans text-2xs text-muted-foreground/70">
            {searchShortcutLabel}
          </kbd>
        </button>

        {isNoComputer ? (
          <SilanComputerGatePopover
            feature="inbox"
            side="bottom"
            align="start"
            onAfterAction={closeMobile}
            trigger={
              <button
                type="button"
                data-silan-row=""
                data-silan-tool="inbox"
                data-silan-gated="no-computer"
                aria-label={needsYouLabel}
                aria-current={inboxActive ? "page" : undefined}
                className={cn(toolRowClass(inboxActive), "opacity-55 hover:opacity-80")}
              >
                <InboxIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
                <span className="min-w-0 flex-1 truncate">{needsYouLabel}</span>
              </button>
            }
          />
        ) : (
          <button
            type="button"
            data-silan-row=""
            data-silan-tool="inbox"
            data-selected={inboxActive ? "" : undefined}
            aria-label={needsYouLabel}
            aria-current={inboxActive ? "page" : undefined}
            disabled={!panelReady || !canViewInbox}
            onClick={openInboxPage}
            className={toolRowClass(inboxActive)}
          >
            <InboxIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
            <span className="min-w-0 flex-1 truncate">{needsYouLabel}</span>
            {waitingCount > 0 ? (
              <span
                data-silan-pending-badge=""
                aria-hidden="true"
                className="ms-auto inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-silan-ochre-surface px-1.5 text-2xs leading-none font-medium text-silan-ochre-foreground tabular-nums"
              >
                {waitingCount}
              </span>
            ) : null}
          </button>
        )}

        {isNoComputer ? (
          <SilanComputerGatePopover
            feature="memories"
            side="bottom"
            align="start"
            onAfterAction={closeMobile}
            trigger={
              <button
                type="button"
                data-silan-row=""
                data-silan-tool="memory"
                data-silan-gated="no-computer"
                aria-label={remembersLabel}
                aria-current={memoryActive ? "page" : undefined}
                className={cn(toolRowClass(memoryActive), "opacity-55 hover:opacity-80")}
              >
                <BookIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
                <span className="min-w-0 flex-1 truncate">{remembersLabel}</span>
              </button>
            }
          />
        ) : (
          <button
            type="button"
            data-silan-row=""
            data-silan-tool="memory"
            data-selected={memoryActive ? "" : undefined}
            aria-label={remembersLabel}
            aria-current={memoryActive ? "page" : undefined}
            disabled={!panelReady || !canViewMemory}
            onClick={openRemembersPage}
            className={toolRowClass(memoryActive)}
          >
            <BookIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
            <span className="min-w-0 flex-1 truncate">{remembersLabel}</span>
          </button>
        )}

        {isNoComputer ? (
          <SilanComputerGatePopover
            feature="notes"
            side="bottom"
            align="start"
            onAfterAction={closeMobile}
            trigger={
              <button
                type="button"
                data-silan-row=""
                data-silan-tool="notes"
                data-silan-gated="no-computer"
                aria-label={notesLabel}
                aria-current={notesActive ? "page" : undefined}
                className={cn(toolRowClass(notesActive), "opacity-55 hover:opacity-80")}
              >
                <FileTextIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
                <span className="min-w-0 flex-1 truncate">{notesLabel}</span>
              </button>
            }
          />
        ) : (
          <button
            type="button"
            data-silan-row=""
            data-silan-tool="notes"
            data-selected={notesActive ? "" : undefined}
            aria-label={notesLabel}
            aria-current={notesActive ? "page" : undefined}
            disabled={!panelReady}
            onClick={openNotesPage}
            className={toolRowClass(notesActive)}
          >
            <FileTextIcon aria-hidden="true" className="size-3.75 shrink-0" strokeWidth={1.6} />
            <span className="min-w-0 flex-1 truncate">{notesLabel}</span>
          </button>
        )}
      </nav>
    </header>
  );
}
