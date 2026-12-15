import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanWork,
  SilanWorkExecutorOption,
  SilanWorkId,
} from "@t3tools/contracts/silan/work";
import { useState } from "react";

import { useNowSecond } from "../../../hooks/useNowSecond";
import { openWorkInWorkbenchFallback } from "../../../silan/chat/inlineBlocks/SilanRecoveryCard";
import type { WorkExecutorCatalogEntry } from "../../../silan/chat/inlineBlocks/workWaveModelOptions.logic";
import { useWorkModelSelections } from "../../../silan/chat/thinking/WorkApproval";
import { SilanWorkBatchApprovalWave } from "./SilanWorkBatchApprovalWave";
import { SilanWorkMergeProposalList } from "./SilanWorkMergeProposalBlock";
import { SilanWorkWaveMatrix } from "./SilanWorkWaveMatrix";
import { SilanWorkWaveTopology } from "./SilanWorkWaveTopology";

type OpenWorkInPanel = (work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void;

/** Multi-Work wave inspector: topology, batch approval, health matrix, and merge proposals. */
export function WorkWaveOverviewSection({
  environmentId,
  works,
  refresh,
  onOpenWorkInPanel,
  executorOptions,
}: {
  readonly environmentId: EnvironmentId;
  readonly works: ReadonlyArray<SilanWork>;
  readonly refresh: () => void;
  readonly onOpenWorkInPanel?: OpenWorkInPanel | undefined;
  readonly executorOptions?:
    | ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>
    | undefined;
}) {
  const now = useNowSecond();
  const { executors, updateDraftSelection, resolveSelectionForWork } = useWorkModelSelections(
    environmentId,
    executorOptions,
  );
  const [selectedWorkId, setSelectedWorkId] = useState<SilanWorkId | null>(null);

  if (works.length === 0) return null;

  const proposedWorks = works.filter(
    (work) => work.status === "proposed" && Date.parse(work.expiresAt) > now,
  );
  const selectWork = (work: SilanWork) => {
    setSelectedWorkId((prev) => (prev === work.id ? null : work.id));
    const result = work.delegation?.result;
    openWorkInWorkbenchFallback(
      environmentId,
      work,
      result?.gitHandoff || (result?.files.length ?? 0) > 0 ? "diff" : "steps",
      onOpenWorkInPanel,
    );
  };

  return (
    <section data-silan-work-wave-overview="" className="flex flex-col gap-3.5">
      <SilanWorkWaveTopology
        works={works}
        selectedWorkId={selectedWorkId}
        onSelectWork={selectWork}
      />
      {proposedWorks.length >= 2 ? (
        <SilanWorkBatchApprovalWave
          environmentId={environmentId}
          works={proposedWorks}
          executors={executors}
          selectedWorkId={selectedWorkId}
          resolveSelection={resolveSelectionForWork}
          onChangeSelection={updateDraftSelection}
          onSelectWork={selectWork}
          refresh={refresh}
        />
      ) : null}
      <SilanWorkWaveMatrix
        environmentId={environmentId}
        works={works}
        selectedWorkId={selectedWorkId}
        onSelectWork={selectWork}
        onRefresh={refresh}
      />
      <SilanWorkMergeProposalList
        environmentId={environmentId}
        works={works}
        onOpenWorkInPanel={(work) =>
          openWorkInWorkbenchFallback(environmentId, work, "diff", onOpenWorkInPanel)
        }
        onRefresh={refresh}
      />
    </section>
  );
}
