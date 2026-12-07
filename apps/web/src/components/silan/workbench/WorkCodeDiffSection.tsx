import { cloneFileDiffMetadata, type SelectedLineRange } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { SilanWorkGitChangedEntry, SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useRenderedAppearance } from "../../../hooks/useTheme";
import {
  getRenderablePatch,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "../../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../../lib/syntaxHighlighting";
import { cn } from "../../../lib/utils";
import { DIFF_VIEW_UNSAFE_CSS } from "../../diffs/StyledDiffCodeView";
import { Button, InlineButton } from "../../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import type { DiffPreviewState } from "../SilanWorkGitHandoffDiffAndGate";
import {
  buildFallbackUnifiedDiffRows,
  computeModuleDiffBreakdown,
  extractModuleKeyForPath,
  parseUnifiedDiffFileStats,
} from "./workTelemetry.logic";

const MODULE_TONE_CLASSES = [
  "bg-foreground",
  "bg-foreground/72",
  "bg-muted-foreground/75",
  "bg-muted-foreground/50",
  "bg-muted-foreground/30",
] as const;

export function WorkCodeDiffSection({
  gitHandoff,
  fallbackFiles,
  diffState,
  fileDiffState,
  activeFilePath,
  focusLine,
  canReadDiff,
  keyboardShortcutsActive,
  onSelectFile,
  onLoadMoreFullDiff,
}: {
  readonly gitHandoff: SilanWorkGitHandoff | undefined;
  readonly fallbackFiles: ReadonlyArray<string>;
  readonly diffState: DiffPreviewState | null;
  readonly fileDiffState: DiffPreviewState | null;
  readonly activeFilePath: string | null;
  readonly focusLine: number | null;
  readonly canReadDiff: boolean;
  readonly keyboardShortcutsActive: boolean;
  readonly onSelectFile: (filePath: string) => void;
  readonly onLoadMoreFullDiff: () => void;
}) {
  const gt = useGT();
  const resolvedTheme = useRenderedAppearance();
  const [moduleFilter, setModuleFilter] = useState<string | null>(null);
  const [showAllFiles, setShowAllFiles] = useState(false);

  const entries: ReadonlyArray<SilanWorkGitChangedEntry> =
    gitHandoff?.changedEntries ??
    fallbackFiles.map((path) => ({ path, status: "modified" as const }));

  const highRiskSet = new Set(gitHandoff?.highRiskPaths ?? []);
  const statsByPath = parseUnifiedDiffFileStats(diffState?.diffText ?? "");
  const modules = computeModuleDiffBreakdown(entries, statsByPath);

  const filteredEntries = moduleFilter
    ? entries.filter((entry) => extractModuleKeyForPath(entry.path) === moduleFilter)
    : entries;

  const selectedPath =
    activeFilePath && filteredEntries.some((entry) => entry.path === activeFilePath)
      ? activeFilePath
      : (filteredEntries[0]?.path ?? entries[0]?.path ?? null);

  const stepFile = useEffectEvent((delta: -1 | 1) => {
    if (filteredEntries.length === 0) return;
    const curIdx = selectedPath
      ? filteredEntries.findIndex((entry) => entry.path === selectedPath)
      : 0;
    const nextIdx =
      ((curIdx < 0 ? 0 : curIdx) + delta + filteredEntries.length) % filteredEntries.length;
    const next = filteredEntries[nextIdx];
    if (next) onSelectFile(next.path);
  });

  const onBracketKey = useEffectEvent((event: KeyboardEvent) => {
    if (!keyboardShortcutsActive) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "[") {
      event.preventDefault();
      stepFile(-1);
    } else if (event.key === "]") {
      event.preventDefault();
      stepFile(1);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds [ / ] previous/next file navigation while the Changes tab is active
  useEffect(() => {
    if (!keyboardShortcutsActive || filteredEntries.length < 2) return;
    window.addEventListener("keydown", onBracketKey);
    return () => window.removeEventListener("keydown", onBracketKey);
  }, [keyboardShortcutsActive, filteredEntries.length]);

  if (entries.length === 0) {
    return (
      <div className="p-6 text-xs text-muted-foreground">
        <T>No file changes recorded for this task yet.</T>
      </div>
    );
  }

  const visibleEntries =
    showAllFiles || moduleFilter !== null ? filteredEntries : filteredEntries.slice(0, 6);

  const patchSource =
    selectedPath && fileDiffState?.pathPrefix === selectedPath && fileDiffState.diffText.length > 0
      ? fileDiffState.diffText
      : (diffState?.diffText ?? "");

  const parsedPatch =
    patchSource.trim().length > 0 ? getRenderablePatch(patchSource, "silan-workbench-diff") : null;

  const matchedFileDiff =
    parsedPatch?.kind === "files"
      ? (parsedPatch.files.find((candidate) => resolveFileDiffPath(candidate) === selectedPath) ??
        (fileDiffState?.pathPrefix === selectedPath ? parsedPatch.files[0] : undefined))
      : undefined;

  const selectedStat = selectedPath ? statsByPath.get(selectedPath) : undefined;
  const selectedRange: SelectedLineRange | null =
    focusLine !== null && focusLine > 0
      ? { start: focusLine, end: focusLine, side: "additions" }
      : null;

  const isLoadingSelected =
    Boolean(diffState?.loading && !diffState.diffText) ||
    Boolean(fileDiffState?.loading && fileDiffState.pathPrefix === selectedPath);

  return (
    <div data-testid="silan-work-code-diff" className="flex flex-col px-6 py-5">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="m-0 text-sm font-medium tracking-tight whitespace-nowrap text-foreground">
          <T>Module change distribution</T>
        </h2>
        <span
          data-silan-mono=""
          className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {gt("{count, plural, one {# file} other {# files}}", { count: entries.length })}
          {gitHandoff ? (
            <>
              {" · "}
              <span className="text-silan-ok-foreground">
                +{gitHandoff.diffStat.insertions}
              </span>{" "}
              <span className="text-destructive-foreground">−{gitHandoff.diffStat.deletions}</span>
            </>
          ) : null}
        </span>
      </div>

      {modules.length > 0 ? (
        <>
          <div
            aria-label={gt("Module diff breakdown")}
            className="flex h-1 w-full gap-0.5 overflow-hidden rounded-full"
          >
            {modules.map((mod) => {
              const toneClass =
                MODULE_TONE_CLASSES[mod.toneIndex % MODULE_TONE_CLASSES.length] ??
                "bg-muted-foreground/30";
              const label = `${mod.moduleKey} ${mod.percentage}%`;
              return (
                <Tooltip key={mod.moduleKey}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={label}
                        onClick={() =>
                          setModuleFilter((cur) => (cur === mod.moduleKey ? null : mod.moduleKey))
                        }
                        style={{ width: `${mod.percentage}%` }}
                        className={cn(
                          "h-1 cursor-pointer rounded-full border-0 p-0 transition-opacity duration-120",
                          toneClass,
                          moduleFilter && moduleFilter !== mod.moduleKey
                            ? "opacity-25"
                            : "opacity-100",
                        )}
                      />
                    }
                  />
                  <TooltipPopup side="top">{label}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-3">
              {modules.map((mod) => {
                const pressed = moduleFilter === mod.moduleKey;
                const toneClass =
                  MODULE_TONE_CLASSES[mod.toneIndex % MODULE_TONE_CLASSES.length] ??
                  "bg-muted-foreground/30";
                return (
                  <button
                    key={mod.moduleKey}
                    type="button"
                    aria-pressed={pressed}
                    onClick={() =>
                      setModuleFilter((cur) => (cur === mod.moduleKey ? null : mod.moduleKey))
                    }
                    className={cn(
                      "-mx-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs whitespace-nowrap tabular-nums transition-colors",
                      pressed
                        ? "bg-silan-row font-medium text-foreground"
                        : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
                    )}
                  >
                    <i className={cn("inline-block size-1.5 shrink-0 rounded-full", toneClass)} />
                    <span>
                      {mod.moduleKey} {mod.percentage}%
                    </span>
                  </button>
                );
              })}
            </div>

            {moduleFilter === null && filteredEntries.length > 6 ? (
              <InlineButton tone="muted" onClick={() => setShowAllFiles((prev) => !prev)}>
                {showAllFiles
                  ? gt("Collapse file list")
                  : gt("Show all {count} files", { count: filteredEntries.length })}
              </InlineButton>
            ) : null}
          </div>
        </>
      ) : null}

      <div
        role="listbox"
        aria-label={gt("Changed files")}
        className="mt-3.5 border-y border-border/75"
      >
        {visibleEntries.map((entry) => {
          const isSelected = entry.path === selectedPath;
          const parts = entry.path.split("/");
          const fileName = parts.at(-1) ?? entry.path;
          const dirName = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
          const stat = statsByPath.get(entry.path);
          const add = stat?.additions ?? (entry.status === "added" ? 1 : 0);
          const del = stat?.deletions ?? (entry.status === "deleted" ? 1 : 0);
          const total = Math.max(1, add + del);
          const addPct = Math.round((add / total) * 100);
          const delPct = 100 - addPct;

          return (
            <button
              key={`${entry.status}:${entry.path}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              onClick={() => onSelectFile(entry.path)}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-3 border-b border-border/45 px-2.5 py-2 text-start transition-colors duration-100 last:border-b-0",
                isSelected ? "bg-silan-mist" : "hover:bg-silan-row",
              )}
            >
              <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden">
                <span
                  data-silan-mono=""
                  className="text-xs font-medium whitespace-nowrap text-foreground"
                >
                  {fileName}
                </span>
                {dirName ? (
                  <span
                    data-silan-mono=""
                    className="truncate text-2xs whitespace-nowrap text-muted-foreground/80"
                  >
                    {dirName}
                  </span>
                ) : null}
                {highRiskSet.has(entry.path) ? (
                  <ShieldAlertIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 self-center text-silan-ochre-foreground"
                  />
                ) : null}
              </span>

              <span
                data-silan-mono=""
                className="inline-flex shrink-0 items-center gap-2 text-2xs whitespace-nowrap tabular-nums"
              >
                {stat ? (
                  <>
                    <span className="text-silan-ok-foreground">+{stat.additions}</span>
                    <span className="text-destructive-foreground">−{stat.deletions}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{entry.status}</span>
                )}
                <span
                  aria-hidden="true"
                  className="inline-flex h-1 w-9 overflow-hidden rounded-full bg-silan-row"
                >
                  <span style={{ width: `${addPct}%` }} className="bg-silan-ok" />
                  <span
                    style={{ width: `${delPct}%` }}
                    className={del > 0 ? "bg-silan-danger" : "bg-transparent"}
                  />
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {canReadDiff && gitHandoff && selectedPath ? (
        <div className="mt-4 overflow-hidden rounded-lg border border-border/75">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/75 bg-silan-mist px-3.5 py-2">
            <span data-silan-mono="" className="truncate text-xs text-foreground">
              {selectedPath}
            </span>
            <div className="flex items-center gap-2.5">
              {selectedStat ? (
                <span data-silan-mono="" className="text-2xs tabular-nums">
                  <span className="text-silan-ok-foreground">+{selectedStat.additions}</span>{" "}
                  <span className="text-destructive-foreground">−{selectedStat.deletions}</span>
                </span>
              ) : null}
              {filteredEntries.length > 1 ? (
                <>
                  <InlineButton tone="muted" onClick={() => stepFile(-1)}>
                    <T>‹ Prev</T>
                  </InlineButton>
                  <InlineButton tone="muted" onClick={() => stepFile(1)}>
                    <T>Next ›</T>
                  </InlineButton>
                </>
              ) : null}
            </div>
          </div>

          {diffState?.error ? (
            <p role="alert" className="px-3.5 py-3 text-xs text-destructive-foreground">
              {diffState.error}
            </p>
          ) : isLoadingSelected ? (
            <p className="px-3.5 py-3 text-xs text-muted-foreground">
              <T>Loading code diff…</T>
            </p>
          ) : matchedFileDiff ? (
            <div className="overflow-x-auto">
              <FileDiff
                fileDiff={cloneFileDiffMetadata(matchedFileDiff)}
                selectedLines={selectedRange}
                options={{
                  diffStyle: "unified",
                  lineDiffType: "none",
                  overflow: "scroll",
                  disableFileHeader: true,
                  theme: resolveDiffThemeName(resolvedTheme),
                  themeType: resolvedTheme,
                  preferredHighlighter: PREFERRED_HIGHLIGHTER,
                  unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
                }}
              />
            </div>
          ) : patchSource.trim().length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs leading-relaxed">
                <tbody data-silan-mono="">
                  {buildFallbackUnifiedDiffRows(patchSource).map((row) => (
                    <tr
                      key={row.rowKey}
                      className={cn(
                        row.kind === "add" && "bg-silan-ok/8",
                        row.kind === "del" && "bg-silan-danger/8",
                        row.kind === "hunk" && "border-b border-border/50 bg-background",
                      )}
                    >
                      <td className="w-10 px-2 text-end text-2xs text-muted-foreground/75 select-none">
                        {row.lineNo}
                      </td>
                      <td
                        className={cn(
                          "px-3 whitespace-pre",
                          row.kind === "add"
                            ? "text-silan-ok-foreground"
                            : row.kind === "del"
                              ? "text-destructive-foreground"
                              : row.kind === "hunk"
                                ? "py-1 text-2xs text-muted-foreground"
                                : "text-foreground",
                        )}
                      >
                        {row.text}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-3.5 py-3 text-xs text-muted-foreground">
              <T>No line-level patch diff recorded for this file.</T>
            </p>
          )}

          {diffState?.nextCursor ? (
            <div className="flex items-center justify-end border-t border-border/70 px-3.5 py-2">
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={diffState.loading}
                onClick={onLoadMoreFullDiff}
              >
                {diffState.loading ? <T>Loading…</T> : <T>Load more patch</T>}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
