import { useAtomValue } from "@effect/atom-react";
import { resolveSilanSurfaceGate } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanNoteBlockId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanQuarterGlyph } from "../onboarding/SilanBrandMarks";
import { openSilanNote } from "../shell/silanNavigation";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanHerAboutSection } from "./SilanHerAboutSection";
import {
  SilanHerConsolidationTab,
  formatConsolidationBatchSummary,
} from "./SilanHerConsolidationTab";
import { resolveSilanListTruncation } from "../shell/silanListTruncation.logic";
import { SilanHerDecidedWorksSection } from "./SilanHerDecidedWorksSection";
import { SilanHerDetailPanel } from "./SilanHerDetailPanel";
import {
  SilanHerBatchBar,
  SilanHerHeadingAndTabs,
  SilanHerMoveScopeDialog,
  SilanHerShortcutsDialog,
  SilanHerTopbar,
  SilanHerUndoBatchDialog,
} from "./SilanHerModals";
import { SilanHerInProgressTab } from "./inProgress/SilanHerInProgressTab";
import { SilanInProgressDetailPanel } from "./inProgress/SilanInProgressDetailPanel";
import { useSilanInProgressController } from "./inProgress/useSilanInProgressController";
import {
  filterSilanHerDecidedWorks,
  parseSilanHerScopeFilter,
  serializeSilanHerScopeFilter,
  type SilanHerScopeFilter,
  type SilanHerSearch,
  type SilanHerTab,
} from "./silanHer.logic";
import { createSilanHerLabelFormatters } from "./silanHerLabels";
import { silanOwnerWorkQueryAtom } from "./silanHerQueries";
import { useSilanHerConsolidationController } from "./useSilanHerConsolidationController";
import { useSilanHerMemoryController } from "./useSilanHerMemoryController";
import "./silanHer.css";

const noCapability = Atom.make(false);
const emptyBotRosterAtom = Atom.make(AsyncResult.initial(false));

export function SilanHerPage({ search }: { readonly search: SilanHerSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const memorySupported = useAtomValue(
    environmentId === null ? noCapability : silan.memoryCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, memorySupported);
  const unavailableMessage =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.")
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Memory is not available on this computer.")
            : null;

  return (
    <SidebarInset
      role="main"
      aria-label={gt("Memory", { $context: "silan her page main label" })}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {unavailableMessage === null && environmentId !== null ? (
        <SilanHerConnectedView
          key={environmentId}
          environmentId={environmentId}
          explicitEnvironmentId={search.environmentId}
          search={search}
        />
      ) : (
        <>
          <WorkspacePageHeader electron={isElectron}>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <SilanQuarterGlyph size={14} className="text-muted-foreground" />
              <h1 className="min-w-0 truncate text-sm font-medium">
                <T context="silan her page title">Memory</T>
              </h1>
            </span>
          </WorkspacePageHeader>
          <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
            <SilanPaper
              width="note"
              className="mx-auto flex w-full max-w-165 flex-col items-center gap-3 px-6 text-center sm:px-12 lg:px-16"
            >
              <p className="text-sm text-muted-foreground">{unavailableMessage}</p>
            </SilanPaper>
          </div>
        </>
      )}
    </SidebarInset>
  );
}

function SilanHerConnectedView({
  environmentId,
  explicitEnvironmentId,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly search: SilanHerSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { background: sidebarBackground } = useSidebarInsetBackground();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // Expiry labels only need the time the page opened.
  const [openedAtMs] = useState(() => Date.now());

  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const botsSupported = useAtomValue(silan.botsCapability(environmentId));
  const canRevokeWork = useAtomValue(silan.revokeWork.permissionAtom(environmentId));

  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const botRosterResult = useAtomValue(
    botsSupported ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const worksQuery = useEnvironmentQuery(
    workSupported ? silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }) : null,
  );
  const { spaces, spacesById } = useSilanSpaces(environmentId);
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });

  const activeTab: SilanHerTab =
    search.tab === "inProgress" || search.tab === "upcoming"
      ? "inProgress"
      : search.tab === "tidy"
        ? "tidy"
        : search.tab === "decided" || search.tab === "done"
          ? "decided"
          : "about";
  const scopeFilter: SilanHerScopeFilter = parseSilanHerScopeFilter(search.space);

  const updateUrlSearch = (patch: Partial<SilanHerSearch>) => {
    const nextTab = patch.tab ?? search.tab;
    const nextSpace = "space" in patch ? patch.space : search.space;
    const nextFocus = "focus" in patch ? patch.focus : search.focus;
    void navigate({
      to: "/her",
      replace: true,
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(nextTab && nextTab !== "about" ? { tab: nextTab } : {}),
        ...(nextSpace && nextSpace !== "all" ? { space: nextSpace } : {}),
        ...(nextFocus ? { focus: nextFocus } : {}),
      },
    });
  };

  const conversationTitles = new Map<SilanConversationId, string>();
  for (const conv of silanEnvState.conversations) {
    if (conv.title) conversationTitles.set(conv.id, conv.title);
  }
  const botNameById = new Map<string, string>();
  if (botRoster) {
    for (const bot of botRoster.bots) botNameById.set(bot.id, bot.name);
  }

  const globalLabel = gt("Global", { $context: "silan her space scope" });
  const labels = createSilanHerLabelFormatters(gt, { globalLabel, botNameById, spacesById });

  const mem = useSilanHerMemoryController({
    environmentId,
    search,
    activeTab,
    scopeFilter,
    memorySequence: silanEnvState.memorySequence,
    sidebarBackground,
    scrollContainerRef,
    spaces,
    spacesById,
    botNameById,
    globalLabel,
    labels,
    updateUrlSearch,
  });

  const consolidation = useSilanHerConsolidationController({
    environmentId,
    scopeFilter,
    entryById: mem.view.entryById,
    busyKey: mem.busyKey,
    setBusyKey: mem.setBusyKey,
    setActionError: mem.setActionError,
    refreshEntries: mem.refreshEntries,
    updateUrlSearch,
  });

  const openTopic = (conversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        conversationId,
      },
    });
  };

  const openNote = (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => {
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId,
      ...(blockId === undefined ? {} : { blockId }),
    });
  };

  const decidedWorks = filterSilanHerDecidedWorks({
    works: worksQuery.data?.works ?? [],
    scope: scopeFilter,
    searchQuery: mem.searchQuery,
  });

  const inProgress = useSilanInProgressController({
    environmentId,
    activeTab,
    scopeFilter,
    spaces,
    globalLabel,
    conversationTitles,
    focus: search.focus,
    onSelectScope: (nextScope) =>
      updateUrlSearch({ space: serializeSilanHerScopeFilter(nextScope) }),
    onOpenTopic: openTopic,
  });

  const aboutSectionProps = mem.buildAboutSectionProps({
    canAcknowledgeRestoration: consolidation.canAcknowledgeRestoration,
    latestUnacknowledgedRestoration: consolidation.restorationView.latestUnacknowledged,
    unacknowledgedRestorationCount: consolidation.restorationView.unacknowledged.length,
    onAcknowledgeRestoration: (id) => void consolidation.handleAcknowledgeRestoration(id),
    onOpenNote: openNote,
  });

  return (
    <div
      data-silan-her-console=""
      data-silan-her-batch-active={mem.visibleSelectedIds.size > 0 ? "true" : undefined}
    >
      <div data-silan-her-main="">
        <SilanHerTopbar
          canRunConsolidation={consolidation.canRunConsolidation}
          llmConsolidationEnabled={consolidation.llmConsolidationEnabled}
          busyKey={mem.busyKey}
          onRunConsolidation={() => void consolidation.handleRunConsolidation()}
          onOpenHelp={() => mem.setHelpOpen(true)}
        />

        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea className="h-full">
            <div className="px-6 pt-3 pb-24 sm:px-12 sm:pt-6 lg:px-16">
              <div className="mx-auto max-w-165">
                <SilanHerHeadingAndTabs
                  activeCount={mem.view.stats.activeCount}
                  pinnedCount={mem.view.stats.pinnedCount}
                  waitingCount={mem.view.stats.waitingCount}
                  activeTab={activeTab}
                  inProgressActiveCount={inProgress.activeCount}
                  inProgressHasAttention={inProgress.hasAttention}
                  hasUnacknowledgedRestorations={consolidation.restorationView.hasUnacknowledged}
                  onSelectTab={(tab) => updateUrlSearch({ tab })}
                />

                {mem.actionError ? (
                  <div className="mb-4">
                    <SilanPaperCallout tone="danger" role="alert">
                      {mem.actionError}
                    </SilanPaperCallout>
                  </div>
                ) : null}

                {activeTab === "about" ? (
                  <SilanHerAboutSection {...aboutSectionProps} />
                ) : activeTab === "inProgress" ? (
                  <SilanHerInProgressTab {...inProgress.tabProps} />
                ) : activeTab === "tidy" ? (
                  <SilanHerConsolidationTab
                    {...consolidation.buildTabProps({
                      explicitEnvironmentId,
                      spacesById,
                      globalLabel,
                      onInspectMemory: mem.handleInspectRestoredMemory,
                    })}
                  />
                ) : (
                  <SilanHerDecidedWorksSection
                    works={decidedWorks}
                    truncation={resolveSilanListTruncation({
                      shown: worksQuery.data?.works.length ?? 0,
                      hasMore: worksQuery.data?.hasMore,
                      totalCount: worksQuery.data?.totalCount,
                    })}
                    spacesById={spacesById}
                    conversationTitles={conversationTitles}
                    globalLabel={globalLabel}
                    canRevoke={canRevokeWork}
                    busyKey={mem.busyKey}
                    onOpenTopic={openTopic}
                    onRevoke={async (work) => {
                      if (!canRevokeWork || mem.busyKey !== null) return;
                      mem.setBusyKey(`work:${work.id}`);
                      mem.setActionError(null);
                      const res = await revokeWork({
                        environmentId,
                        input: {
                          conversationId: work.conversationId,
                          workId: work.id,
                          expectedRevision: work.revision,
                          commandId: CommandId.make(randomUUID()),
                        },
                      });
                      mem.setBusyKey(null);
                      if (res._tag === "Failure") {
                        mem.setActionError(gt("Could not undo this decision."));
                      }
                      worksQuery.refresh();
                    }}
                  />
                )}
              </div>
            </div>
          </ScrollArea>
        </div>

        {activeTab === "about" ? (
          <SilanHerBatchBar
            count={mem.visibleSelectedIds.size}
            allPaused={mem.allSelectedPaused}
            canMutate={mem.canMutateMemory}
            busy={mem.busyKey !== null}
            onPin={() => void mem.handleTogglePin([...mem.visibleSelectedIds])}
            onMove={() => mem.setMoveScopeTargets([...mem.visibleSelectedIds])}
            onPauseToggle={() => void mem.handleTogglePause([...mem.visibleSelectedIds])}
            onForget={() => mem.handleForgetEntries([...mem.visibleSelectedIds])}
            onClear={() => mem.setSelectedIds(new Set())}
          />
        ) : null}
      </div>

      {activeTab === "inProgress" && inProgress.detailPanelProps !== null ? (
        <SilanInProgressDetailPanel {...inProgress.detailPanelProps} />
      ) : activeTab !== "inProgress" && mem.detailEntry !== null ? (
        <SilanHerDetailPanel
          environmentId={environmentId}
          entry={mem.detailEntry}
          scopeLabel={labels.formatScopeLabel(mem.detailEntry)}
          scopeReason={labels.formatScopeReason(mem.detailEntry)}
          expiryLabel={labels.formatExpiry(mem.detailEntry, openedAtMs)}
          kindLabel={labels.formatKindLabel(mem.detailEntry.kind)}
          sensitivityLabel={labels.formatSensitivityLabel(mem.detailEntry.sensitivity)}
          originLabel={labels.formatOriginLabel(mem.detailEntry)}
          spacesById={spacesById}
          conversationTitles={conversationTitles}
          botRoster={botRoster}
          canMutate={mem.canMutateMemory}
          canRevokeGrant={mem.canRevokeGrant}
          busy={mem.busyKey !== null}
          onClose={() => mem.setDetailId(null)}
          onTogglePin={(entry) => void mem.handleTogglePin([entry.id])}
          onStartEdit={(entry) => {
            mem.setEditingId(entry.id);
            mem.setEditingBody(entry.body);
          }}
          onForget={(entry) => mem.handleForgetEntries([entry.id])}
          onChangeScope={(entry) => mem.setMoveScopeTargets([entry.id])}
          onRevokeGrant={mem.handleRevokeGrant}
          onOpenTopic={openTopic}
          onOpenNote={openNote}
        />
      ) : null}

      <SilanHerShortcutsDialog open={mem.helpOpen} onOpenChange={mem.setHelpOpen} />
      <SilanHerMoveScopeDialog
        open={mem.moveScopeTargets !== null}
        targetCount={mem.moveScopeTargets?.length ?? 0}
        spaces={spaces}
        globalLabel={globalLabel}
        busy={mem.busyKey !== null}
        onOpenChange={(open) => {
          if (!open) mem.setMoveScopeTargets(null);
        }}
        onSelectScope={(spaceId) => {
          if (mem.moveScopeTargets) void mem.handleMoveScope(mem.moveScopeTargets, spaceId);
        }}
      />
      <SilanHerUndoBatchDialog
        open={consolidation.undoConfirmBatch !== null}
        batchSummary={
          consolidation.undoConfirmBatch
            ? formatConsolidationBatchSummary(consolidation.undoConfirmBatch, gt)
            : ""
        }
        batchTimeLabel={
          consolidation.undoConfirmBatch
            ? formatShortSilanMonthDay(consolidation.undoConfirmBatch.batch.createdAt)
            : ""
        }
        busy={mem.busyKey === "undo-batch"}
        onOpenChange={(open) => {
          if (!open) consolidation.setUndoConfirmBatch(null);
        }}
        onConfirm={() => void consolidation.handleConfirmUndoBatch()}
      />
    </div>
  );
}
