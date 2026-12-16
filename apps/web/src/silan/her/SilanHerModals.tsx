import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SILAN_MEMORY_PINNED_LIMIT } from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { T, useGT } from "gt-react";
import { CircleHelpIcon, GlobeIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import { SilanQuarterGlyph } from "../onboarding/SilanBrandMarks";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import type { SilanHerTab } from "./silanHer.logic";
import type { SilanHerTypingDeleteConfirmMode } from "./silanHerTyping.logic";

export function SilanHerShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const rows: ReadonlyArray<readonly [string, string]> = [
    [gt("Move focus up or down", { $context: "silan her shortcut" }), "J / K"],
    [gt("Toggle details & provenance panel", { $context: "silan her shortcut" }), "Enter"],
    [gt("Select or deselect row for batch actions", { $context: "silan her shortcut" }), "X"],
    [gt("Pin or unpin always-on (up to 8)", { $context: "silan her shortcut" }), "P"],
    [gt("Revise focused memory inline", { $context: "silan her shortcut" }), "E"],
    [gt("Move to another space or global", { $context: "silan her shortcut" }), "M"],
    [gt("Pause or resume memory", { $context: "silan her shortcut" }), "S"],
    [gt("Forget selection (5s Undo)", { $context: "silan her shortcut" }), "⌫"],
    [gt("Unblock next blocked inference category", { $context: "silan her shortcut" }), "U"],
    [gt("Focus search / Record new", { $context: "silan her shortcut" }), "/ · N"],
    [gt("Close modal, panel, or clear selection", { $context: "silan her shortcut" }), "Esc"],
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-105">
        <DialogHeader>
          <DialogTitle>
            <T context="silan her shortcuts dialog">Keyboard shortcuts</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3.5 gap-y-2 pb-4 text-sm text-muted-foreground">
            {rows.map(([label, keys]) => (
              <div key={keys} className="contents">
                <span>{label}</span>
                <span data-silan-her-kbd-hint="">{keys}</span>
              </div>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function SilanHerMoveScopeDialog({
  open,
  targetCount,
  spaces,
  globalLabel,
  busy,
  onOpenChange,
  onSelectScope,
}: {
  readonly open: boolean;
  readonly targetCount: number;
  readonly spaces: ReadonlyArray<Pick<SilanSpaceEntry, "id" | "title">>;
  readonly globalLabel: string;
  readonly busy: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectScope: (spaceId: SilanSpaceId | null) => void;
}) {
  const gt = useGT();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-90">
        <DialogHeader>
          <DialogTitle>
            {targetCount > 1
              ? gt("Move {count} memories to scope", {
                  count: targetCount,
                  $context: "silan her move scope dialog",
                })
              : gt("Move to scope", { $context: "silan her move scope dialog" })}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <div
            className="flex flex-col gap-0.5 pb-4"
            role="listbox"
            aria-label={gt("Target scope")}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectScope(null)}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-start text-sm text-foreground transition-colors duration-(--silan-dur-press,120ms) hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{globalLabel}</span>
            </button>
            {spaces.map((space) => (
              <button
                key={space.id}
                type="button"
                disabled={busy}
                onClick={() => onSelectScope(space.id)}
                className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-start text-sm text-foreground transition-colors duration-(--silan-dur-press,120ms) hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
              >
                <SilanSpaceSeal space={space} size="xs" />
                <span className="truncate">{space.title}</span>
              </button>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function SilanHerBatchBar({
  count,
  allPaused,
  canMutate,
  busy,
  onPin,
  onMove,
  onPauseToggle,
  onForget,
  onClear,
}: {
  readonly count: number;
  readonly allPaused: boolean;
  readonly canMutate: boolean;
  readonly busy: boolean;
  readonly onPin: () => void;
  readonly onMove: () => void;
  readonly onPauseToggle: () => void;
  readonly onForget: () => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  if (count === 0) return null;

  return (
    <div
      data-silan-her-batch-bar=""
      role="toolbar"
      aria-label={gt("Batch memory actions", { $context: "silan her batch bar" })}
    >
      <span className="me-1 text-xs font-medium whitespace-nowrap text-foreground tabular-nums">
        {gt("{count} selected", { count, $context: "silan her batch bar" })}
      </span>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <Button
        type="button"
        variant="ghost-muted"
        size="compact"
        disabled={!canMutate || busy}
        onClick={onPin}
      >
        <span>
          <T context="silan her batch action">Pin</T>
        </span>
        <span className="font-mono text-2xs opacity-65">P</span>
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="compact"
        disabled={!canMutate || busy}
        onClick={onMove}
      >
        <span>
          <T context="silan her batch action">Move</T>
        </span>
        <span className="font-mono text-2xs opacity-65">M</span>
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="compact"
        disabled={!canMutate || busy}
        onClick={onPauseToggle}
      >
        <span>
          {allPaused ? (
            <T context="silan her batch action">Resume</T>
          ) : (
            <T context="silan her batch action">Pause</T>
          )}
        </span>
        <span className="font-mono text-2xs opacity-65">S</span>
      </Button>
      <Button
        type="button"
        variant="destructive-text"
        size="compact"
        disabled={!canMutate || busy}
        onClick={onForget}
      >
        <span>
          <T context="silan her batch action">Forget</T>
        </span>
        <span className="font-mono text-2xs opacity-75">⌫</span>
      </Button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <Button type="button" variant="ghost-muted" size="compact" onClick={onClear}>
        <T context="silan her batch action">Clear</T>
      </Button>
    </div>
  );
}

export function SilanHerUndoBatchDialog({
  open,
  batchSummary,
  batchTimeLabel,
  busy,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly batchSummary: string;
  readonly batchTimeLabel: string;
  readonly busy: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-105">
        <DialogHeader>
          <DialogTitle>
            <T context="silan her undo batch dialog">Undo this organize pass?</T>
          </DialogTitle>
          <DialogDescription>
            <T context="silan her undo batch dialog">
              Memories changed by this pass will return to their earlier versions, and merged or
              rewritten copies created by it will be removed. If any touched memory changed since
              then, nothing will be altered.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <div className="rounded-lg bg-silan-mist px-3 py-2.5">
            <div className="text-sm font-medium text-foreground">{batchSummary}</div>
            {batchTimeLabel ? (
              <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                {batchTimeLabel}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            type="button"
            variant="ghost-muted"
            size="compact"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            variant="default"
            size="compact"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? (
              <T context="silan her undo batch dialog">Undoing…</T>
            ) : (
              <T context="silan her undo batch dialog">Confirm undo</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function SilanHerTypingDeleteDialog({
  open,
  mode,
  matchingCount,
  filterSummary,
  deleteUnconfirmedMemories,
  busy,
  onDeleteUnconfirmedMemoriesChange,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly mode: SilanHerTypingDeleteConfirmMode;
  readonly matchingCount: number;
  readonly filterSummary: string;
  readonly deleteUnconfirmedMemories: boolean;
  readonly busy: boolean;
  readonly onDeleteUnconfirmedMemoriesChange: (checked: boolean) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const isAll = mode === "all";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-105">
        <DialogHeader>
          <DialogTitle>
            {isAll ? (
              <T context="silan her typing delete dialog">Clear all typing data?</T>
            ) : (
              <T context="silan her typing delete dialog">Delete matching typing entries?</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {isAll
              ? gt(
                  "This permanently removes all synced Silan IME typing entries from this computer. Confirmed long-term memories are kept.",
                  { $context: "silan her typing delete dialog" },
                )
              : gt(
                  "This permanently removes {count} matching typing entries from this computer. Confirmed long-term memories are kept.",
                  {
                    count: matchingCount,
                    $context: "silan her typing delete dialog",
                  },
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          {!isAll && filterSummary ? (
            <div className="mb-3 rounded-lg bg-silan-mist px-3 py-2.5">
              <div className="text-xs font-medium text-muted-foreground">
                <T context="silan her typing delete dialog">Current filter</T>
              </div>
              <div className="mt-0.5 text-sm text-foreground">{filterSummary}</div>
            </div>
          ) : null}
          <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-4.5 text-muted-foreground">
            <Checkbox
              checked={deleteUnconfirmedMemories}
              disabled={busy}
              onCheckedChange={(checked) => onDeleteUnconfirmedMemoriesChange(checked === true)}
            />
            <span>
              <T context="silan her typing delete dialog">
                Also delete unconfirmed candidate memories promoted from these entries
              </T>
            </span>
          </label>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            type="button"
            variant="ghost-muted"
            size="compact"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="compact"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? (
              <T context="silan her typing delete dialog">Deleting…</T>
            ) : isAll ? (
              <T context="silan her typing delete dialog">Clear all</T>
            ) : (
              <T context="silan her typing delete dialog">Delete matching</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function SilanHerTopbar({
  canRunConsolidation,
  llmConsolidationEnabled,
  busyKey,
  onRunConsolidation,
  onOpenHelp,
}: {
  readonly canRunConsolidation: boolean;
  readonly llmConsolidationEnabled: boolean;
  readonly busyKey: string | null;
  readonly onRunConsolidation: () => void;
  readonly onOpenHelp: () => void;
}) {
  const gt = useGT();
  return (
    <>
      {isElectron ? (
        <div
          aria-hidden="true"
          className={cn(
            "drag-region shrink-0",
            isMacPlatform(navigator.platform) ? "h-7 md:h-4" : "h-3",
          )}
        />
      ) : null}
      <WorkspacePageHeader electron={isElectron} className="justify-between">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
          <SilanQuarterGlyph size={14} className="text-muted-foreground" />
          <span className="truncate">
            <T context="silan her page title">Memory</T>
          </span>
        </span>
        <div className="flex items-center gap-1.5">
          {canRunConsolidation ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busyKey !== null}
                    onClick={onRunConsolidation}
                  />
                }
              >
                {busyKey === "consolidate" ? (
                  <T context="silan her consolidation trigger">Organizing…</T>
                ) : (
                  <T context="silan her consolidation trigger">Organize</T>
                )}
              </TooltipTrigger>
              <TooltipPopup>
                {llmConsolidationEnabled
                  ? gt("Run model organization within daily limit", {
                      $context: "silan her consolidation trigger tooltip",
                    })
                  : gt("Local checks only (model organization is off in Settings)", {
                      $context: "silan her consolidation trigger tooltip",
                    })}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt("Keyboard shortcuts", { $context: "silan her shortcuts button" })}
            onClick={onOpenHelp}
          >
            <CircleHelpIcon aria-hidden="true" />
          </Button>
        </div>
      </WorkspacePageHeader>
    </>
  );
}

export function SilanHerHeadingAndTabs({
  activeCount,
  pinnedCount,
  waitingCount,
  activeTab,
  inProgressActiveCount,
  inProgressHasAttention,
  hasUnacknowledgedRestorations,
  onSelectTab,
}: {
  readonly activeCount: number;
  readonly pinnedCount: number;
  readonly waitingCount: number;
  readonly activeTab: SilanHerTab;
  readonly inProgressActiveCount: number;
  readonly inProgressHasAttention: boolean;
  readonly hasUnacknowledgedRestorations: boolean;
  readonly onSelectTab: (tab: SilanHerTab) => void;
}) {
  const gt = useGT();
  return (
    <>
      <section className="pt-2 pb-4.5">
        <div className="flex items-center gap-2">
          <SilanQuarterGlyph size={16} className="text-muted-foreground" />
          <h1 className="text-lg leading-7 font-medium tracking-tight text-balance text-foreground sm:text-xl">
            <T>Memory &amp; habits</T>
          </h1>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
          <span>
            <span className="font-medium text-foreground">{activeCount}</span>{" "}
            <T context="silan her stats">active</T>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="font-medium text-foreground">
              {`${pinnedCount} / ${SILAN_MEMORY_PINNED_LIMIT}`}
            </span>{" "}
            <T context="silan her stats">always-on</T>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className={cn(waitingCount > 0 && "font-medium text-foreground")}>
              {waitingCount}
            </span>{" "}
            <T context="silan her stats">to review</T>
          </span>
        </div>
      </section>

      <div className="mb-4.5 flex items-center justify-between gap-4 border-b border-border">
        <div className="flex items-center gap-5.5 overflow-x-auto" role="tablist">
          <button
            type="button"
            role="tab"
            data-silan-her-tab=""
            aria-selected={activeTab === "about"}
            onClick={() => onSelectTab("about")}
          >
            <T context="silan her tab">About you</T>
          </button>
          <button
            type="button"
            role="tab"
            data-silan-her-tab=""
            aria-selected={activeTab === "inProgress"}
            onClick={() => onSelectTab("inProgress")}
          >
            <span>
              <T context="silan her tab">In progress</T>
            </span>
            {inProgressActiveCount > 0 ? (
              <span className="text-2xs text-muted-foreground tabular-nums">
                {inProgressActiveCount}
              </span>
            ) : null}
            {inProgressHasAttention ? (
              <span
                data-silan-her-tab-dot=""
                aria-label={gt("Overdue items or due reminders", {
                  $context: "silan her in progress tab dot",
                })}
              />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            data-silan-her-tab=""
            aria-selected={activeTab === "tidy"}
            onClick={() => onSelectTab("tidy")}
          >
            <span>
              <T context="silan her tab">Organize history</T>
            </span>
            {hasUnacknowledgedRestorations ? (
              <span
                data-silan-her-tab-dot=""
                aria-label={gt("System-restored memories to review", {
                  $context: "silan her tidy tab dot",
                })}
              />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            data-silan-her-tab=""
            aria-selected={activeTab === "decided"}
            onClick={() => onSelectTab("decided")}
          >
            <T context="silan her tab">Decided for you</T>
          </button>
          <button
            type="button"
            role="tab"
            data-silan-her-tab=""
            aria-selected={activeTab === "typing"}
            onClick={() => onSelectTab("typing")}
          >
            <T context="silan her tab">Typing</T>
          </button>
        </div>
      </div>
    </>
  );
}
