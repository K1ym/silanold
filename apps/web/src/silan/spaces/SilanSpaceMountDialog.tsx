import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { extractSilanProjectMonogram } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { SilanMountableProject } from "@t3tools/contracts/silan/spaces";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  FolderOpenIcon,
  GitBranchIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { cn, newProjectId } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanRemotePathInput } from "./SilanRemotePathInput";
import {
  executeSpaceDialogSubmit,
  filterMountableProjects,
  shortenSilanDisplayPath,
  type SilanMountShareTarget,
  type SilanSpaceDialogSubmitResult,
} from "./silanSpaces.logic";

export { SilanCreateSpaceDialog } from "./SilanCreateSpaceDialog";

type MountDialogTab = "existing" | "create";
type AddMountMode = "local" | "clone";

function formatSpaceMutationFailure(failure: unknown): string | null {
  if (failure && typeof failure === "object" && "_tag" in failure) {
    const err = squashAtomCommandFailure(failure as never);
    return err instanceof Error && err.message.trim().length > 0 ? err.message.trim() : null;
  }
  return null;
}

export function SilanSpaceMountDialog({
  open,
  onOpenChange,
  environmentId,
  spaceId,
  spaceTitle,
  currentMountProjectIds,
  mountableProjects,
  mountSharingMap,
  onSaveMounts,
  onCreateAndAttachLocalMount,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly spaceId: string;
  readonly spaceTitle: string;
  readonly currentMountProjectIds: ReadonlyArray<ProjectId>;
  readonly mountableProjects: ReadonlyArray<SilanMountableProject>;
  readonly mountSharingMap: ReadonlyMap<ProjectId, ReadonlyArray<SilanMountShareTarget>>;
  readonly onSaveMounts: (
    nextProjectIds: ReadonlyArray<ProjectId>,
  ) => SilanSpaceDialogSubmitResult | Promise<SilanSpaceDialogSubmitResult>;
  readonly onCreateAndAttachLocalMount: (input: {
    readonly workspaceRoot: string;
    readonly title?: string;
  }) => Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly message?: string; readonly failure?: unknown }
  >;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const activeEnvironment = environments.find((env) => env.environmentId === environmentId);
  const canUseNativeLocalPicker =
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge?.pickFolder) &&
    activeEnvironment !== undefined &&
    (activeEnvironment.entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(activeEnvironment.entry.target));
  const startClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });

  const [activeTab, setActiveTab] = useState<MountDialogTab>(() =>
    mountableProjects.length > 0 ? "existing" : "create",
  );
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<ProjectId>>(
    () => new Set(currentMountProjectIds),
  );

  const [addMode, setAddMode] = useState<AddMountMode>("local");
  const [localPath, setLocalPath] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [destinationPath, setDestinationPath] = useState("");
  const [savingMounts, setSavingMounts] = useState(false);
  const [submittingNew, setSubmittingNew] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const filteredProjects = filterMountableProjects(mountableProjects, query);

  const toggleProject = (projectId: ProjectId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const handlePickNativeFolder = async () => {
    const picker = window.desktopBridge?.pickFolder;
    if (!picker) return;
    const picked = await picker();
    if (picked) {
      setLocalPath(picked);
      if (!customTitle.trim()) {
        setCustomTitle(inferProjectTitleFromPath(picked));
      }
    }
  };

  const handleSaveExistingMounts = async () => {
    if (savingMounts) return;
    setSavingMounts(true);
    setErrorMessage(null);
    const outcome = await executeSpaceDialogSubmit({
      submit: () => onSaveMounts([...selectedIds]),
      onClose: () => onOpenChange(false),
      fallbackError: gt("Could not save mounts."),
      formatFailure: formatSpaceMutationFailure,
    });
    setSavingMounts(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.error);
    }
  };

  const handleAddAndBind = async () => {
    if (submittingNew) return;
    setErrorMessage(null);

    if (addMode === "local") {
      const trimmedPath = localPath.trim();
      if (!trimmedPath) {
        setErrorMessage(gt("Enter a local workspace path first."));
        return;
      }
      setSubmittingNew(true);
      const title = customTitle.trim() || inferProjectTitleFromPath(trimmedPath);
      const outcome = await onCreateAndAttachLocalMount({
        workspaceRoot: trimmedPath,
        title,
      });
      setSubmittingNew(false);
      if (!outcome.ok) {
        if (outcome.failure && typeof outcome.failure === "object" && "_tag" in outcome.failure) {
          const err = squashAtomCommandFailure(outcome.failure as never);
          setErrorMessage(err instanceof Error ? err.message : gt("Could not add this mount."));
        } else {
          setErrorMessage(outcome.message ?? gt("Could not add this mount."));
        }
        return;
      }
      onOpenChange(false);
      return;
    }

    const trimmedRemote = remoteUrl.trim();
    const trimmedDest = destinationPath.trim();
    if (!trimmedRemote || !trimmedDest) {
      setErrorMessage(gt("Enter both the repository URL and target path."));
      return;
    }
    setSubmittingNew(true);
    const projectId = newProjectId();
    const title = customTitle.trim() || inferProjectTitleFromPath(trimmedDest);
    const outcome = await startClone({
      environmentId,
      input: {
        projectId,
        title,
        createdAt: new Date().toISOString(),
        remoteUrl: trimmedRemote,
        destinationPath: trimmedDest,
      },
    });
    if (outcome._tag === "Failure") {
      setSubmittingNew(false);
      const err = squashAtomCommandFailure(outcome);
      setErrorMessage(err instanceof Error ? err.message : gt("Could not clone repository."));
      return;
    }
    const resolvedProjectId = outcome.value.projectId;
    const next = new Set(selectedIds);
    next.add(resolvedProjectId);
    const saveOutcome = await executeSpaceDialogSubmit({
      submit: () => onSaveMounts([...next]),
      onClose: () => onOpenChange(false),
      fallbackError: gt("Could not save mounts."),
      formatFailure: formatSpaceMutationFailure,
    });
    setSubmittingNew(false);
    if (!saveOutcome.ok) {
      setErrorMessage(saveOutcome.error);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt("Manage mounts for “{space}”", { space: spaceTitle })}</DialogTitle>
          <DialogDescription>
            <T>
              A single repository can be mounted into multiple spaces at the same time; topics and
              notes stay isolated per space.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-3">
            <div className="flex items-center gap-4 border-b border-border/75 text-xs">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("existing");
                  setErrorMessage(null);
                }}
                className={cn(
                  "-mb-px cursor-pointer rounded-sm border-b-2 pb-2 font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  activeTab === "existing"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {gt("Choose existing mounts ({count})", { count: mountableProjects.length })}
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("create");
                  setErrorMessage(null);
                }}
                className={cn(
                  "-mb-px cursor-pointer rounded-sm border-b-2 pb-2 font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  activeTab === "create"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {gt("Add local mount or clone repo")}
              </button>
            </div>

            {activeTab === "existing" ? (
              <div className="space-y-2.5">
                {mountableProjects.length > 3 ? (
                  <div className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5">
                    <SearchIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <input
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={gt("Filter by name or path…")}
                      aria-label={gt("Filter mounts")}
                      className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
                    />
                    {query ? (
                      <button
                        type="button"
                        aria-label={gt("Clear search")}
                        onClick={() => setQuery("")}
                        className="inline-grid size-4 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
                      >
                        <XIcon aria-hidden="true" className="size-3" />
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {filteredProjects.length === 0 ? (
                  <div className="rounded-lg bg-silan-mist px-3.5 py-5 text-center text-xs text-muted-foreground">
                    <p>
                      <T>No matching mounts available yet.</T>
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="mt-2.5"
                      onClick={() => setActiveTab("create")}
                    >
                      <PlusIcon />
                      <T>Add local mount or clone repo</T>
                    </Button>
                  </div>
                ) : (
                  <div className="max-h-64 space-y-1 overflow-y-auto pe-1">
                    {filteredProjects.map((project) => {
                      const checked = selectedIds.has(project.projectId);
                      const sharedElsewhere = (mountSharingMap.get(project.projectId) ?? []).filter(
                        (s) => s.spaceId !== spaceId,
                      );
                      return (
                        <button
                          key={project.projectId}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          onClick={() => toggleProject(project.projectId)}
                          className={cn(
                            "flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-start transition-colors",
                            checked
                              ? "border-primary/45 bg-silan-accent-surface/55"
                              : "border-border/70 bg-background hover:bg-silan-row",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "grid size-4 shrink-0 place-items-center rounded border",
                              checked
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-input bg-background",
                            )}
                          >
                            {checked ? <CheckIcon className="size-3" /> : null}
                          </span>
                          <span
                            aria-hidden="true"
                            data-silan-project-tile="idle"
                            className="grid size-6 shrink-0 place-items-center rounded-md text-xs font-medium text-muted-foreground"
                          >
                            {extractSilanProjectMonogram(project.title)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {project.title}
                              </span>
                              {sharedElsewhere.length > 0 ? (
                                <span className="rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground">
                                  {gt("Also mounted in “{space}”", {
                                    space: sharedElsewhere.map((s) => s.spaceTitle).join("、"),
                                  })}
                                </span>
                              ) : null}
                            </span>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <span
                                    data-silan-mono=""
                                    className="block truncate text-xs font-normal text-muted-foreground"
                                  />
                                }
                              >
                                {shortenSilanDisplayPath(project.workspaceRoot)}
                              </TooltipTrigger>
                              <TooltipPopup side="bottom">{project.workspaceRoot}</TooltipPopup>
                            </Tooltip>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="inline-flex rounded-lg bg-silan-mist p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setAddMode("local");
                      setErrorMessage(null);
                    }}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors",
                      addMode === "local"
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <FolderOpenIcon aria-hidden="true" className="size-3.5" />
                    <T>Local path</T>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddMode("clone");
                      setErrorMessage(null);
                    }}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors",
                      addMode === "clone"
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <GitBranchIcon aria-hidden="true" className="size-3.5" />
                    <T>Clone Git repo</T>
                  </button>
                </div>

                {addMode === "local" ? (
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-foreground">
                        <T>Local workspace path</T>
                      </label>
                      <SilanRemotePathInput
                        environmentId={environmentId}
                        value={localPath}
                        placeholder="/Users/you/code/my-repo"
                        ariaLabel={gt("Local workspace path")}
                        onChange={setLocalPath}
                        onSelectPath={(selectedPath) => {
                          if (!customTitle.trim()) {
                            setCustomTitle(inferProjectTitleFromPath(selectedPath));
                          }
                        }}
                        onPickNativeFolder={
                          canUseNativeLocalPicker ? () => void handlePickNativeFolder() : undefined
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-foreground">
                        <T>Display name (optional)</T>
                      </label>
                      <Input
                        size="sm"
                        value={customTitle}
                        onChange={(event) => setCustomTitle(event.target.value)}
                        placeholder={gt("Defaults to path basename")}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-foreground">
                        <T>Git repository URL</T>
                      </label>
                      <Input
                        size="sm"
                        value={remoteUrl}
                        onChange={(event) => setRemoteUrl(event.target.value)}
                        placeholder="https://github.com/org/repo.git"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-foreground">
                        <T>Clone destination path</T>
                      </label>
                      <SilanRemotePathInput
                        environmentId={environmentId}
                        value={destinationPath}
                        placeholder="/Users/you/code/repo"
                        ariaLabel={gt("Clone destination path")}
                        onChange={setDestinationPath}
                        onSelectPath={(selectedPath) => {
                          if (!customTitle.trim()) {
                            setCustomTitle(inferProjectTitleFromPath(selectedPath));
                          }
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <span className="me-auto text-xs text-muted-foreground">
            <T>Unmounting only unbinds from this space; local files are never deleted.</T>
          </span>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          {activeTab === "existing" ? (
            <Button
              type="button"
              disabled={savingMounts}
              onClick={() => void handleSaveExistingMounts()}
            >
              {gt("Save mounts ({count})", { count: selectedIds.size })}
            </Button>
          ) : (
            <Button type="button" disabled={submittingNew} onClick={() => void handleAddAndBind()}>
              <T>Add & mount</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
