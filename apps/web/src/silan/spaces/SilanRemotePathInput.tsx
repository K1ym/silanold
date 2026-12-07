import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
} from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CornerLeftUpIcon, FolderIcon, FolderOpenIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { cn } from "../../lib/utils";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";

function appendPathSeparator(basePath: string): string {
  if (basePath.endsWith("/") || basePath.endsWith("\\")) return basePath;
  return basePath.includes("\\") ? `${basePath}\\` : `${basePath}/`;
}

export function SilanRemotePathInput({
  environmentId,
  value,
  placeholder,
  ariaLabel,
  autoFocus,
  onChange,
  onSelectPath,
  onPickNativeFolder,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: string;
  readonly placeholder: string;
  readonly ariaLabel?: string | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly onChange: (nextPath: string) => void;
  readonly onSelectPath?: ((selectedPath: string) => void) | undefined;
  readonly onPickNativeFolder?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const access = useFilesystemReadAccess(environmentId);

  const effectiveQuery = value.trim().length > 0 ? value : dropdownOpen ? "~/" : "";
  const browsePath = getFilesystemBrowsePath(
    effectiveQuery,
    "",
    dropdownOpen && access.canReadFiles,
  );
  const partialPath = browsePath.isBrowsing
    ? browsePath.directoryPath || "~/"
    : dropdownOpen && access.canReadFiles
      ? "~/"
      : "";

  const browseQuery = useEnvironmentQuery(
    partialPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath },
        })
      : null,
  );

  const rawEntries = browseQuery.data?.entries ?? [];
  const { visibleEntries } = filterFilesystemBrowseEntries(rawEntries, browsePath.filterQuery);
  const clampedIndex =
    visibleEntries.length === 0 ? -1 : Math.min(activeIndex, visibleEntries.length - 1);

  const commitPath = (nextPath: string, closeDropdown: boolean) => {
    onChange(nextPath);
    onSelectPath?.(nextPath);
    setActiveIndex(0);
    if (closeDropdown) {
      setDropdownOpen(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!dropdownOpen) {
      if (event.key === "ArrowDown" && access.canReadFiles) {
        event.preventDefault();
        setDropdownOpen(true);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDropdownOpen(false);
      return;
    }
    if (event.key === "ArrowDown" && visibleEntries.length > 0) {
      event.preventDefault();
      setActiveIndex(
        (prev) => (Math.min(prev, visibleEntries.length - 1) + 1) % visibleEntries.length,
      );
      return;
    }
    if (event.key === "ArrowUp" && visibleEntries.length > 0) {
      event.preventDefault();
      setActiveIndex(
        (prev) =>
          (Math.min(prev, visibleEntries.length - 1) - 1 + visibleEntries.length) %
          visibleEntries.length,
      );
      return;
    }
    if (event.key === "Tab" && visibleEntries.length > 0) {
      const completion = getFilesystemBrowseTabCompletion(visibleEntries, browsePath.filterQuery);
      if (completion && browseQuery.data?.parentPath) {
        event.preventDefault();
        const completed = `${appendPathSeparator(browseQuery.data.parentPath)}${completion.name}`;
        onChange(completion.isComplete ? appendPathSeparator(completed) : completed);
        setActiveIndex(0);
      }
      return;
    }
    if (event.key === "Enter" && clampedIndex >= 0) {
      const entry = visibleEntries[clampedIndex];
      if (entry) {
        event.preventDefault();
        commitPath(entry.fullPath, true);
      }
    }
  };

  const hasNativePicker =
    typeof window !== "undefined" && Boolean(window.desktopBridge?.pickFolder);

  return (
    <div className="relative space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          value={value}
          aria-label={ariaLabel}
          autoFocus={autoFocus}
          placeholder={placeholder}
          onFocus={() => {
            if (access.canReadFiles && value.trim().length > 0) {
              setDropdownOpen(true);
            }
          }}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next);
            setActiveIndex(0);
            if (access.canReadFiles && (next.startsWith("/") || next.startsWith("~"))) {
              setDropdownOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
        />
        {hasNativePicker && onPickNativeFolder ? (
          <Button type="button" size="sm" variant="outline" onClick={onPickNativeFolder}>
            {gt("Browse…")}
          </Button>
        ) : null}
        {access.canReadFiles ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="silan-remote-path-browse-btn"
            aria-expanded={dropdownOpen}
            onClick={() => {
              setDropdownOpen((prev) => !prev);
              setActiveIndex(0);
            }}
          >
            <FolderOpenIcon aria-hidden="true" className="size-3.5" />
            <span>
              {hasNativePicker
                ? gt("Server folders", { $context: "silan remote path browser button" })
                : gt("Browse folders", { $context: "silan remote path browser button" })}
            </span>
          </Button>
        ) : null}
      </div>

      {dropdownOpen && access.canReadFiles ? (
        <div
          data-testid="silan-remote-path-dropdown"
          className="rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-md"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2 py-1 text-xs text-muted-foreground">
            <span data-silan-mono="" className="min-w-0 flex-1 truncate">
              {browseQuery.data?.parentPath ?? partialPath}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {browsePath.canBrowseUp && browsePath.parentPath ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange(appendPathSeparator(browsePath.parentPath!));
                    setActiveIndex(0);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
                >
                  <CornerLeftUpIcon aria-hidden="true" className="size-3" />
                  <span>{gt("Up", { $context: "silan remote path browse parent" })}</span>
                </button>
              ) : null}
              {browseQuery.data?.parentPath ? (
                <button
                  type="button"
                  onClick={() => commitPath(browseQuery.data!.parentPath, true)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-silan-row"
                >
                  {gt("Use current", { $context: "silan remote path use current directory" })}
                </button>
              ) : null}
            </div>
          </div>

          {browseQuery.isPending && browseQuery.data === null ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {gt("Loading folders…", { $context: "silan remote path loading" })}
            </p>
          ) : browseQuery.error !== null && browseQuery.data === null ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {gt("Could not read this directory.", { $context: "silan remote path error" })}
            </p>
          ) : visibleEntries.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {gt("No matching subfolders.", { $context: "silan remote path empty" })}
            </p>
          ) : (
            <div role="listbox" className="mt-1 max-h-48 overflow-y-auto">
              {visibleEntries.map((entry, index) => {
                const isActive = index === clampedIndex;
                return (
                  <div
                    key={entry.fullPath}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(index)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs",
                      isActive ? "bg-silan-row-on text-foreground" : "text-foreground/90",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onChange(appendPathSeparator(entry.fullPath));
                        onSelectPath?.(entry.fullPath);
                        setActiveIndex(0);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start outline-none"
                    >
                      <FolderIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{entry.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => commitPath(entry.fullPath, true)}
                      className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-silan-row"
                    >
                      {gt("Select", { $context: "silan remote path select folder" })}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
