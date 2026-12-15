import type { SilanWork } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { extractWorkFileBasename } from "../thinking/WorkApproval.logic";
import { projectSilanArtifacts, type SilanArtifact } from "./silanArtifactCard.logic";

type OpenWorkInPanel = (work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void;

/** In-stream deliverables: one hairline card per Work plus a compact file strip; detail lives in the inspector. */
export function SilanArtifactCards({
  works,
  onOpenWorkInPanel,
}: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly onOpenWorkInPanel: OpenWorkInPanel;
}) {
  const artifacts = projectSilanArtifacts(works);
  if (artifacts.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {artifacts.map((artifact) => (
        <SilanArtifactCard
          key={artifact.work.id}
          artifact={artifact}
          onOpenWorkInPanel={onOpenWorkInPanel}
        />
      ))}
    </div>
  );
}

function SilanArtifactCard({
  artifact,
  onOpenWorkInPanel,
}: {
  readonly artifact: SilanArtifact;
  readonly onOpenWorkInPanel: OpenWorkInPanel;
}) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const { work, files, fileCount, insertions, deletions, mergeState } = artifact;
  const leadPath = files[0]?.path ?? work.delegation?.result?.files[0]?.path ?? work.title;
  const openDiff = () => onOpenWorkInPanel(work, "diff");

  return (
    <div className="flex flex-col gap-1.5">
      <div data-silan-artifact-card="" data-merge-state={mergeState}>
        <div className="flex min-w-0 items-center gap-2.5">
          <PierreEntryIcon pathValue={leadPath} kind="file" theme={theme} className="size-4.5" />
          <div className="min-w-0">
            <p className="truncate text-sm leading-5 font-medium text-foreground">{work.title}</p>
            <p className="truncate text-xs leading-4.5 text-muted-foreground tabular-nums">
              {gt("{count, plural, one {# file} other {# files}}", { count: fileCount })}
              {insertions !== null && deletions !== null ? (
                <>
                  {" · "}
                  <span className="text-silan-ok-foreground">+{insertions}</span> −{deletions}
                </>
              ) : null}
              {mergeState === "merged" ? (
                <>
                  {" · "}
                  <T>Merged</T>
                </>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" data-silan-artifact-btn="ghost" onClick={openDiff}>
            <T>Inspect</T>
          </button>
          {mergeState === "ready" ? (
            <button type="button" data-silan-artifact-btn="ink" onClick={openDiff}>
              <T>Merge</T>
            </button>
          ) : null}
        </div>
      </div>
      {files.length > 0 ? (
        <div data-silan-deliv-strip="" data-count={files.length}>
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              data-silan-deliv-tile=""
              aria-label={file.path}
              onClick={openDiff}
            >
              <PierreEntryIcon pathValue={file.path} kind="file" theme={theme} />
              <span className="min-w-0">
                <span className="block truncate text-xs leading-4 font-medium text-foreground">
                  {extractWorkFileBasename(file.path)}
                </span>
                <span className="block truncate text-2xs leading-4 text-muted-foreground tabular-nums">
                  {formatFileChange(file.change, gt)}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function formatFileChange(
  change: SilanArtifact["files"][number]["change"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (change) {
    case "added":
      return gt("Added", { $context: "file change" });
    case "deleted":
      return gt("Deleted", { $context: "file change" });
    case "renamed":
      return gt("Renamed", { $context: "file change" });
    case "modified":
      return gt("Modified", { $context: "file change" });
    default:
      return gt("Produced", { $context: "file change" });
  }
}
