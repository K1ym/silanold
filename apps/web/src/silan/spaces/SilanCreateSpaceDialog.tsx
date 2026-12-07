import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { FolderOpenIcon, XIcon } from "lucide-react";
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
import { Textarea } from "../../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import * as silanShellState from "../shell/silanShellState";
import { SilanRemotePathInput } from "./SilanRemotePathInput";
import { SilanSpaceSeal } from "./SilanSpaceSeal";
import {
  executeSpaceDialogSubmit,
  shortenSilanDisplayPath,
  shouldSubmitSpaceTitleOnKeyDown,
  stageCreateSpaceLocalFolder,
  type SilanLocalMountDraft,
  type SilanMountShareTarget,
  type SilanSpaceDialogSubmitResult,
} from "./silanSpaces.logic";

const fallbackSelectionAtom = Atom.make<{
  readonly status: "select-environment" | "ready";
  readonly environmentId?: EnvironmentId;
}>({ status: "select-environment" });

function formatSpaceMutationFailure(failure: unknown): string | null {
  if (failure && typeof failure === "object" && "_tag" in failure) {
    const err = squashAtomCommandFailure(failure as never);
    return err instanceof Error && err.message.trim().length > 0 ? err.message.trim() : null;
  }
  return null;
}

export function SilanCreateSpaceDialog({
  mode = "create",
  open,
  onOpenChange,
  environmentId,
  initialTitle = "",
  initialGoal = "",
  initialMountProjectIds = [],
  mountableProjects,
  mountSharingMap,
  onSubmit,
}: {
  readonly mode?: "create" | "edit";
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly initialTitle?: string;
  readonly initialGoal?: string;
  readonly initialMountProjectIds?: ReadonlyArray<ProjectId>;
  readonly mountableProjects: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly mountSharingMap: ReadonlyMap<ProjectId, ReadonlyArray<SilanMountShareTarget>>;
  readonly onSubmit: (values: {
    readonly title: string;
    readonly goal: string;
    readonly mountProjectIds: ReadonlyArray<ProjectId>;
    readonly localMounts: ReadonlyArray<SilanLocalMountDraft>;
  }) => SilanSpaceDialogSubmitResult | Promise<SilanSpaceDialogSubmitResult>;
}) {
  const gt = useGT();
  const shellSelection = useAtomValue(
    silanShellState.silanEnvironmentSelectionAtom?.(undefined) ?? fallbackSelectionAtom,
  );
  const { environments } = useEnvironments();
  const shellEnvironmentId =
    shellSelection.status === "ready" && "environmentId" in shellSelection
      ? shellSelection.environmentId
      : null;
  const resolvedEnvironmentId =
    (environmentId === undefined ? shellEnvironmentId : environmentId) ?? null;
  const activeEnvironment =
    resolvedEnvironmentId === null
      ? undefined
      : environments.find((env) => env.environmentId === resolvedEnvironmentId);
  const isLocalComputer =
    activeEnvironment === undefined
      ? false
      : activeEnvironment.entry.target._tag === "PrimaryConnectionTarget" ||
        isDesktopLocalConnectionTarget(activeEnvironment.entry.target);
  const canUseNativeLocalPicker =
    typeof window !== "undefined" && Boolean(window.desktopBridge?.pickFolder) && isLocalComputer;

  const isEdit = mode === "edit";
  const [title, setTitle] = useState(initialTitle);
  const [goal, setGoal] = useState(initialGoal);
  const [selectedMounts, setSelectedMounts] = useState<ReadonlySet<ProjectId>>(
    () => new Set(initialMountProjectIds),
  );
  const [stagedLocalMounts, setStagedLocalMounts] = useState<ReadonlyArray<SilanLocalMountDraft>>(
    [],
  );
  const [showLocalPathInput, setShowLocalPathInput] = useState(false);
  const [localPathDraft, setLocalPathDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const toggleMount = (id: ProjectId) => {
    setSelectedMounts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const stageLocalFolderPath = (rawPath: string) => {
    const trimmed = rawPath.trim();
    if (!trimmed) return;
    const next = stageCreateSpaceLocalFolder({
      rawPath: trimmed,
      inferredTitle: inferProjectTitleFromPath(trimmed),
      mountableProjects,
      selectedProjectIds: selectedMounts,
      stagedLocalMounts,
    });
    setSelectedMounts(next.selectedProjectIds);
    setStagedLocalMounts(next.stagedLocalMounts);
    setLocalPathDraft("");
    setShowLocalPathInput(false);
  };

  const handlePickNativeFolder = async () => {
    const picker = typeof window !== "undefined" ? window.desktopBridge?.pickFolder : undefined;
    if (!picker || !canUseNativeLocalPicker) return;
    const picked = await picker();
    if (picked) {
      stageLocalFolderPath(picked);
    }
  };

  const handleChooseFolder = async () => {
    if (canUseNativeLocalPicker) {
      await handlePickNativeFolder();
      return;
    }
    setShowLocalPathInput(true);
  };

  const removeStagedLocalMount = (workspaceRoot: string) => {
    setStagedLocalMounts((prev) => prev.filter((item) => item.workspaceRoot !== workspaceRoot));
  };

  const handleSave = async () => {
    if (submitting || !title.trim()) return;
    let nextSelectedMounts = selectedMounts;
    let nextLocalMounts = stagedLocalMounts;
    if (localPathDraft.trim()) {
      const staged = stageCreateSpaceLocalFolder({
        rawPath: localPathDraft.trim(),
        inferredTitle: inferProjectTitleFromPath(localPathDraft.trim()),
        mountableProjects,
        selectedProjectIds: selectedMounts,
        stagedLocalMounts,
      });
      nextSelectedMounts = staged.selectedProjectIds;
      nextLocalMounts = staged.stagedLocalMounts;
      setSelectedMounts(nextSelectedMounts);
      setStagedLocalMounts(nextLocalMounts);
      setLocalPathDraft("");
      setShowLocalPathInput(false);
    }
    setSubmitting(true);
    setErrorMessage(null);
    const outcome = await executeSpaceDialogSubmit({
      submit: () =>
        onSubmit({
          title: title.trim(),
          goal: goal.trim(),
          mountProjectIds: [...nextSelectedMounts],
          localMounts: nextLocalMounts,
        }),
      onClose: () => onOpenChange(false),
      fallbackError: isEdit ? gt("Could not save space changes.") : gt("Could not create space."),
      formatFailure: formatSpaceMutationFailure,
    });
    setSubmitting(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.error);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{isEdit ? <T>Edit space</T> : <T>New space</T>}</DialogTitle>
          <DialogDescription>
            {isEdit ? (
              <T>Update this space’s name, goal, and mounts.</T>
            ) : (
              <T>
                A space is an ongoing effort you and Silan push forward together: topics, notes,
                companions, and optional code mounts in one home.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-foreground">
                <T>Space name</T>
              </label>
              <div className="flex items-center gap-2">
                <SilanSpaceSeal space={{ title: title || gt("Space") }} size="md" />
                <Input
                  autoFocus
                  size="sm"
                  maxLength={120}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      shouldSubmitSpaceTitleOnKeyDown({
                        key: event.key,
                        isComposing: event.nativeEvent.isComposing,
                        keyCode: event.keyCode,
                        shiftKey: event.shiftKey,
                        altKey: event.altKey,
                        title,
                        submitting,
                      })
                    ) {
                      event.preventDefault();
                      void handleSave();
                    }
                  }}
                  placeholder={gt("e.g. Q4 pricing experiment, Firmware serial protocol…")}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-foreground">
                <T>One-line goal (optional)</T>
              </label>
              <Textarea
                rows={2}
                maxLength={240}
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={gt("What outcome are you aiming for in this space?")}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  <T>Mounts (optional)</T>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void handleChooseFolder()}
                >
                  <FolderOpenIcon className="size-3.5" />
                  {canUseNativeLocalPicker ? (
                    <T>Choose local folder</T>
                  ) : (
                    <T context="silan create space remote folder">Browse folders</T>
                  )}
                </Button>
              </div>
              {showLocalPathInput ? (
                resolvedEnvironmentId !== null ? (
                  <div className="space-y-1.5">
                    <SilanRemotePathInput
                      environmentId={resolvedEnvironmentId}
                      value={localPathDraft}
                      placeholder="/Users/you/code/my-repo"
                      ariaLabel={gt("Local workspace path")}
                      onChange={setLocalPathDraft}
                      onSelectPath={(selectedPath) => {
                        stageLocalFolderPath(selectedPath);
                      }}
                      onPickNativeFolder={
                        canUseNativeLocalPicker ? () => void handlePickNativeFolder() : undefined
                      }
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setShowLocalPathInput(false);
                          setLocalPathDraft("");
                        }}
                      >
                        <T>Cancel</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={!localPathDraft.trim()}
                        onClick={() => stageLocalFolderPath(localPathDraft)}
                      >
                        <T>Add</T>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Input
                      autoFocus
                      size="sm"
                      value={localPathDraft}
                      onChange={(event) => setLocalPathDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.nativeEvent.isComposing &&
                          event.keyCode !== 229
                        ) {
                          event.preventDefault();
                          stageLocalFolderPath(localPathDraft);
                        } else if (event.key === "Escape") {
                          event.stopPropagation();
                          setShowLocalPathInput(false);
                          setLocalPathDraft("");
                        }
                      }}
                      placeholder="/Users/you/code/my-repo"
                      aria-label={gt("Local workspace path")}
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={!localPathDraft.trim()}
                      onClick={() => stageLocalFolderPath(localPathDraft)}
                    >
                      <T>Add</T>
                    </Button>
                  </div>
                )
              ) : null}
              {mountableProjects.length === 0 && stagedLocalMounts.length === 0 ? (
                <p className="rounded-lg bg-silan-mist px-3 py-2 text-xs text-muted-foreground">
                  <T>Leave empty for research, writing, or planning spaces.</T>
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {mountableProjects.map((project) => {
                    const checked = selectedMounts.has(project.projectId);
                    const shared = mountSharingMap.get(project.projectId) ?? [];
                    return (
                      <button
                        key={project.projectId}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleMount(project.projectId)}
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors",
                          checked
                            ? "border-primary/50 bg-silan-accent-surface font-medium text-primary"
                            : "border-border/75 bg-background text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span>{project.title}</span>
                        {shared.length > 0 ? (
                          <span className="text-2xs opacity-75">· {shared.length}</span>
                        ) : null}
                      </button>
                    );
                  })}
                  {stagedLocalMounts.map((mount) => (
                    <Tooltip key={mount.workspaceRoot}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={() => removeStagedLocalMount(mount.workspaceRoot)}
                            aria-label={gt("Remove folder {name}", {
                              name: mount.title || mount.workspaceRoot,
                            })}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-primary/50 bg-silan-accent-surface px-2.5 text-xs font-medium text-primary transition-colors hover:opacity-85"
                          />
                        }
                      >
                        <FolderOpenIcon aria-hidden="true" className="size-3 shrink-0" />
                        <span>{mount.title || shortenSilanDisplayPath(mount.workspaceRoot)}</span>
                        <XIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                      </TooltipTrigger>
                      <TooltipPopup side="bottom">{mount.workspaceRoot}</TooltipPopup>
                    </Tooltip>
                  ))}
                </div>
              )}
            </div>

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={!title.trim() || submitting}
            onClick={() => void handleSave()}
          >
            {isEdit ? <T>Save</T> : <T>Create space</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
