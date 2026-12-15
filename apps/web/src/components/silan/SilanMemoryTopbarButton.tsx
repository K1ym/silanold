import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemoryEntryChange } from "@t3tools/contracts/silan/memory";
import { T, useGT } from "gt-react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import {
  selectActiveRightPanel,
  toggleSilanMemoryPanel,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SilanQuarterGlyph } from "../../silan/onboarding/SilanBrandMarks";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SilanMemorySidePanel, type SilanMemorySidePanelProps } from "./SilanMemorySidePanel";

export function filterContextualMemoryEntries(input: {
  readonly entries: ReadonlyArray<SilanMemoryEntry>;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
}): {
  readonly pending: ReadonlyArray<SilanMemoryEntry>;
  readonly active: ReadonlyArray<SilanMemoryEntry>;
} {
  const { entries, spaceId = null, conversationId = null } = input;
  const inContext = (entry: SilanMemoryEntry): boolean => {
    if (entry.scope.kind === "global") return true;
    if (entry.scope.kind === "space" || entry.scope.kind === "botInSpace") {
      return spaceId !== null && entry.scope.spaceId === spaceId;
    }
    if (entry.scope.kind === "conversation") {
      return (
        (conversationId !== null && entry.scope.conversationId === conversationId) ||
        (spaceId !== null && entry.scope.spaceId === spaceId)
      );
    }
    return false;
  };
  const scopeRank = (entry: SilanMemoryEntry): number => {
    if (entry.scope.kind === "conversation") return 0;
    if (entry.scope.kind === "space") return entry.pinned ? 1 : 2;
    if (entry.scope.kind === "global") return entry.pinned ? 3 : 4;
    return 5;
  };
  const pending: SilanMemoryEntry[] = [];
  const active: SilanMemoryEntry[] = [];
  for (const entry of entries) {
    if (!inContext(entry)) continue;
    if (entry.status === "candidate" || entry.conflictWithId !== null) pending.push(entry);
    else if (entry.status === "active") active.push(entry);
  }
  const byUpdatedDesc = (a: SilanMemoryEntry, b: SilanMemoryEntry) =>
    b.updatedAt.localeCompare(a.updatedAt);
  pending.sort(byUpdatedDesc);
  active.sort((a, b) => scopeRank(a) - scopeRank(b) || byUpdatedDesc(a, b));
  return { pending, active };
}

export function formatContextualMemoryScope(
  entry: SilanMemoryEntry,
  gt: ReturnType<typeof useGT>,
): string {
  if (entry.scope.kind === "conversation") return gt("Conversation");
  if (entry.scope.kind === "space" || entry.scope.kind === "botInSpace") {
    return entry.pinned ? gt("Space pinned") : gt("Space");
  }
  return entry.pinned ? gt("Global pinned") : gt("Global");
}

export function buildPendingMemoryActions(
  entry: SilanMemoryEntry,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<{
  readonly label: string;
  readonly primary?: boolean;
  readonly change: SilanMemoryEntryChange;
}> {
  if (entry.conflictWithId !== null) {
    return [
      {
        label: gt("Use new"),
        primary: true,
        change: {
          action: "resolveConflict",
          memoryId: entry.id,
          expectedRevision: entry.revision,
          resolution: "replaceWithCandidate",
        },
      },
      {
        label: gt("Keep existing"),
        change: {
          action: "resolveConflict",
          memoryId: entry.id,
          expectedRevision: entry.revision,
          resolution: "keepExisting",
        },
      },
      {
        label: gt("Keep both"),
        change: {
          action: "resolveConflict",
          memoryId: entry.id,
          expectedRevision: entry.revision,
          resolution: "keepBoth",
        },
      },
    ];
  }
  return [
    {
      label: gt("Keep"),
      primary: true,
      change: { action: "confirm", memoryId: entry.id, expectedRevision: entry.revision },
    },
    {
      label: gt("Dismiss"),
      change: { action: "retract", memoryId: entry.id, expectedRevision: entry.revision },
    },
  ];
}

export interface SilanMemoryTopbarButtonProps {
  readonly environmentId: EnvironmentId;
  readonly hostRef?: ScopedThreadRef | null | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly open?: boolean | undefined;
  readonly panelId?: string | undefined;
  readonly onToggle?: (() => void) | undefined;
}

export function SilanMemoryTopbarButton({
  environmentId,
  hostRef = null,
  spaceId = null,
  conversationId = null,
  open,
  panelId,
  onToggle,
}: SilanMemoryTopbarButtonProps) {
  const gt = useGT();
  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const entriesQuery = useEnvironmentQuery(
    memorySupported
      ? silan.memoryEntriesAtom(environmentId, { statuses: ["active", "candidate"], limit: 120 })
      : null,
  );
  const storeActiveKind = useRightPanelStore((state) =>
    hostRef ? selectActiveRightPanel(state.byThreadKey, hostRef) : null,
  );

  if (!memorySupported) return null;

  const isPressed = open ?? storeActiveKind === "silan-memory";
  const { pending, active } = filterContextualMemoryEntries({
    entries: entriesQuery.data?.entries ?? [],
    spaceId,
    conversationId,
  });
  const activeCount = active.length;
  const waitingCount = pending.length;

  const handleClick = () => {
    if (onToggle) {
      onToggle();
      return;
    }
    if (hostRef) {
      toggleSilanMemoryPanel(hostRef, {
        spaceId,
        conversationId,
        title: gt("Memory", { $context: "silan memory side panel title" }),
      });
    }
  };

  const tooltipText =
    waitingCount > 0
      ? gt("{count} pending memory items to review", { count: waitingCount })
      : gt("View active memory for this context");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-pressed={isPressed}
            aria-controls={panelId}
            aria-label={
              activeCount > 0
                ? gt("Memory ({count})", { count: activeCount })
                : gt("Memory", { $context: "silan memory side panel title" })
            }
            data-silan-memory-trigger=""
            onClick={handleClick}
            className={cn(
              "inline-flex h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs leading-none tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              isPressed
                ? "bg-foreground font-medium text-background"
                : "bg-silan-mist text-muted-foreground hover:bg-silan-row-on hover:text-foreground",
            )}
          >
            <SilanQuarterGlyph size={13} />
            <span className="hidden sm:inline">
              <T context="silan memory side panel title">Memory</T>
            </span>
            {activeCount > 0 ? <span>{activeCount}</span> : null}
            {waitingCount > 0 ? (
              <span
                data-silan-memory-pending-dot=""
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
              />
            ) : null}
          </button>
        }
      />
      <TooltipPopup side="bottom">{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}

export function SilanMemoryDrawer({
  open,
  onClose,
  panelId,
  background = false,
  ...panelProps
}: SilanMemorySidePanelProps & {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly panelId: string;
  readonly background?: boolean | undefined;
}) {
  const gt = useGT();
  const isOverlay = useMediaQuery("(max-width: 1199px)");
  if (!open) return null;
  const content = <SilanMemorySidePanel {...panelProps} showHeader onClose={onClose} />;
  if (isOverlay) {
    return (
      <Sheet
        open={open && !background}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
      >
        <SheetPopup
          transitionDurationMs={180}
          side="right"
          showCloseButton={false}
          data-silan-side-peek=""
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              <T context="silan memory side panel title">Memory</T>
            </SheetTitle>
          </SheetHeader>
          <div id={panelId} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {content}
          </div>
        </SheetPopup>
      </Sheet>
    );
  }
  return (
    <aside
      id={panelId}
      data-silan-right-paper=""
      hidden={background || undefined}
      inert={background || undefined}
      data-open="true"
      aria-label={gt("Memory", { $context: "silan memory side panel title" })}
      className="flex w-76 shrink-0 flex-col border-s border-border/70 bg-background"
    >
      {content}
    </aside>
  );
}
