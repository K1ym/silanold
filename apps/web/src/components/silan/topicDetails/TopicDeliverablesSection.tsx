import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useGT } from "gt-react";

import { useRenderedAppearance } from "../../../hooks/useTheme";
import type { SilanArtifact } from "../../../silan/chat/stream/silanArtifactCard.logic";
import { PierreEntryIcon } from "../../chat/PierreEntryIcon";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import { TopicSectionHeading, TopicSectionLink } from "./TopicSectionHeading";

const MAX_ROWS = 6;

function artifactLeadPath(artifact: SilanArtifact): string {
  const result = artifact.work.delegation?.result;
  return (
    artifact.files[0]?.path ??
    result?.gitHandoff?.changedEntries[0]?.path ??
    result?.files[0]?.path ??
    artifact.work.title
  );
}

/** Everything this topic produced: Work outputs first, then the notes it wrote or linked. */
export function TopicDeliverablesSection({
  artifacts,
  notes,
  onOpenWork,
  onOpenNote,
  onOpenPanel,
}: {
  readonly artifacts: ReadonlyArray<SilanArtifact>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly onOpenWork: (work: SilanWork) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId, title: string) => void;
  readonly onOpenPanel: () => void;
}) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const total = artifacts.length + notes.length;
  const readyCount = artifacts.filter((artifact) => artifact.mergeState === "ready").length;
  const visibleArtifacts = artifacts.slice(0, MAX_ROWS);
  const visibleNotes = notes.slice(0, Math.max(0, MAX_ROWS - visibleArtifacts.length));
  const hiddenCount = total - visibleArtifacts.length - visibleNotes.length;
  if (total === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="silan-topic-deliverables-heading"
      title={gt("Deliverables")}
      showHeading={false}
      data-testid="silan-topic-deliverables"
    >
      <TopicSectionHeading
        id="silan-topic-deliverables-heading"
        label={gt("Deliverables")}
        count={total}
        attention={readyCount > 0}
        attentionLabel={gt("{count, plural, one {# ready to merge} other {# ready to merge}}", {
          count: readyCount,
        })}
        action={<TopicSectionLink label={gt("Open panel")} onClick={onOpenPanel} />}
      />
      <div className="flex flex-col">
        {visibleArtifacts.map((artifact) => {
          const { work, insertions, deletions, fileCount, mergeState } = artifact;
          return (
            <button
              key={work.id}
              type="button"
              data-silan-topic-deliverable="work"
              data-merge-state={mergeState}
              onClick={() => onOpenWork(work)}
              className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-start text-xs outline-none hover:bg-silan-row focus-visible:bg-silan-row"
            >
              <PierreEntryIcon
                pathValue={artifactLeadPath(artifact)}
                kind="file"
                theme={theme}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate text-foreground">{work.title}</span>
              {mergeState === "ready" ? (
                <span
                  aria-hidden="true"
                  className="size-[5.5px] shrink-0 rounded-full bg-silan-ochre"
                />
              ) : null}
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {insertions !== null && deletions !== null ? (
                  <>
                    <span className="text-silan-ok-foreground">+{insertions}</span>{" "}
                    <span>−{deletions}</span>
                  </>
                ) : mergeState === "merged" ? (
                  gt("Merged")
                ) : (
                  gt("{count, plural, one {# file} other {# files}}", { count: fileCount })
                )}
              </span>
            </button>
          );
        })}
        {visibleNotes.map((note) => {
          const noteTitle = note.title.trim() || gt("Untitled note");
          return (
            <button
              key={note.id}
              type="button"
              data-silan-topic-deliverable="note"
              onClick={() => onOpenNote(note.id, noteTitle)}
              className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-start text-xs outline-none hover:bg-silan-row focus-visible:bg-silan-row"
            >
              <PierreEntryIcon
                pathValue={`${noteTitle}.md`}
                kind="file"
                theme={theme}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate text-foreground">{noteTitle}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">{gt("Note")}</span>
            </button>
          );
        })}
        {hiddenCount > 0 ? (
          <button
            type="button"
            onClick={onOpenPanel}
            className="mx-2.5 mt-0.5 cursor-pointer self-start text-2xs text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:text-foreground"
          >
            {gt("{count} more in panel", { count: hiddenCount })}
          </button>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
