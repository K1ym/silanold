import type { SilanWork } from "@t3tools/contracts/silan/work";

export type SilanArtifactFileChange = "added" | "modified" | "deleted" | "renamed";

export interface SilanArtifactFile {
  readonly path: string;
  readonly change: SilanArtifactFileChange | null;
  readonly sizeBytes: number | null;
}

export interface SilanArtifact {
  readonly work: SilanWork;
  readonly fileCount: number;
  readonly insertions: number | null;
  readonly deletions: number | null;
  readonly mergeState: "ready" | "merged" | "none";
  readonly files: ReadonlyArray<SilanArtifactFile>;
}

const MAX_STRIP_FILES = 3;

/** One in-stream deliverable per Work that produced files or a git handoff. */
export function projectSilanArtifacts(
  works: ReadonlyArray<SilanWork>,
): ReadonlyArray<SilanArtifact> {
  const artifacts: SilanArtifact[] = [];
  for (const work of works) {
    if (work.status === "revoked") continue;
    const result = work.delegation?.result;
    if (!result || result.status === "userRejected") continue;
    const handoff = result.gitHandoff;
    const changed = handoff?.changedEntries ?? [];
    if (result.files.length === 0 && changed.length === 0) continue;

    const sizeByPath = new Map(result.files.map((file) => [file.path, file.sizeBytes]));
    const files: SilanArtifactFile[] =
      changed.length > 0
        ? changed.map((entry) => ({
            path: entry.path,
            change: entry.status,
            sizeBytes: sizeByPath.get(entry.path) ?? null,
          }))
        : result.files.map((file) => ({
            path: file.path,
            change: null,
            sizeBytes: file.sizeBytes,
          }));

    artifacts.push({
      work,
      fileCount: handoff ? Math.max(handoff.diffStat.filesChanged, files.length) : files.length,
      insertions: handoff ? handoff.diffStat.insertions : null,
      deletions: handoff ? handoff.diffStat.deletions : null,
      mergeState: result.mergeReceipt ? "merged" : result.mergeProposed ? "ready" : "none",
      files: files.length >= 2 ? files.slice(0, MAX_STRIP_FILES) : [],
    });
  }
  return artifacts;
}
