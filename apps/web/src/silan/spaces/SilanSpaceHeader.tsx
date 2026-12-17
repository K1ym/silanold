import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { SilanSpaceSeal } from "./SilanSpaceSeal";
import type { SilanSpaceRecord, SilanSpaceStatus } from "./silanSpaces.logic";

const STATUS_DOT_CLASS: Readonly<Record<SilanSpaceStatus, string>> = {
  active: "bg-silan-ok",
  paused: "bg-silan-ochre",
  completed: "bg-primary",
  abandoned: "bg-muted-foreground",
};

export function SilanSpaceHeaderAndProgress({
  hideProgress = false,
  space,
  spaceRingState,
  onUpdateGoal,
  onSetStatus,
  onSaveProgress,
}: {
  /** A brand-new space shows its starter card instead of an empty progress block. */
  readonly hideProgress?: boolean;
  readonly space: SilanSpaceRecord;
  readonly spaceRingState: "idle" | "work" | "wait";
  readonly onUpdateGoal: (spaceId: SilanSpaceId, goal: string) => Promise<void>;
  readonly onSetStatus: (spaceId: SilanSpaceId, status: SilanSpaceStatus) => Promise<void>;
  readonly onSaveProgress: (
    spaceId: SilanSpaceId,
    draft: { readonly whereWeAre: string; readonly blockedOn: string; readonly nextStep: string },
  ) => Promise<void>;
}) {
  const gt = useGT();
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [editingProgress, setEditingProgress] = useState(false);
  const [whereDraft, setWhereDraft] = useState("");
  const [blockedDraft, setBlockedDraft] = useState("");
  const [nextStepDraft, setNextStepDraft] = useState("");

  const statusLabels: Record<SilanSpaceStatus, string> = {
    active: gt("Active", { $context: "silan space status" }),
    paused: gt("Paused", { $context: "silan space status" }),
    completed: gt("Done", { $context: "silan space status" }),
    abandoned: gt("Set aside", { $context: "silan space status" }),
  };

  // New spaces seed their status with the goal; the header already shows the goal.
  const progressRepeatsGoal =
    space.progress.whereWeAre.trim() === "" ||
    space.progress.whereWeAre.trim() === space.goal.trim();

  const beginEditProgress = () => {
    setWhereDraft(space.progress.whereWeAre);
    setBlockedDraft(space.progress.blockedOn ?? "");
    setNextStepDraft(space.progress.nextStep ?? "");
    setEditingProgress(true);
  };

  const handleSaveProgress = async () => {
    await onSaveProgress(space.id, {
      whereWeAre: whereDraft,
      blockedOn: blockedDraft,
      nextStep: nextStepDraft,
    });
    setEditingProgress(false);
  };

  return (
    <div className="space-y-3.5 border-b border-border/60 pb-4">
      <header className="flex flex-col items-start gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="flex w-full min-w-0 flex-1 items-start gap-2.5">
          <SilanSpaceSeal space={space} state={spaceRingState} size="md" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                data-silan-display=""
                className="text-xl leading-7 font-medium tracking-tight text-foreground"
              >
                {space.title}
              </h1>
            </div>

            {editingGoal ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void onUpdateGoal(space.id, goalDraft);
                  setEditingGoal(false);
                }}
                className="flex items-center gap-2 pt-0.5"
              >
                <Input
                  autoFocus
                  size="sm"
                  maxLength={240}
                  value={goalDraft}
                  onChange={(event) => setGoalDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setEditingGoal(false);
                  }}
                  placeholder={gt("Write a goal")}
                />
                <Button type="submit" size="xs">
                  <T>Save</T>
                </Button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setGoalDraft(space.goal);
                  setEditingGoal(true);
                }}
                className="block cursor-pointer text-start text-sm leading-6 font-normal text-muted-foreground hover:text-foreground"
              >
                {space.goal || gt("Add a goal")}
              </button>
            )}
          </div>
        </div>

        <Menu>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant="secondary"
                aria-label={gt("Space status")}
                data-silan-space-status-trigger=""
              />
            }
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 rounded-full", STATUS_DOT_CLASS[space.status])}
            />
            <span>{statusLabels[space.status]}</span>
            <ChevronDownIcon aria-hidden="true" className="size-3 text-muted-foreground" />
          </MenuTrigger>
          <MenuPopup align="end">
            {(["active", "paused", "completed", "abandoned"] as const).map((st) => (
              <MenuItem key={st} onClick={() => void onSetStatus(space.id, st)}>
                <span
                  aria-hidden="true"
                  className={cn("me-2 inline-block size-1.5 rounded-full", STATUS_DOT_CLASS[st])}
                />
                <span>{statusLabels[st]}</span>
                {space.status === st ? <CheckIcon className="ms-auto size-3.5" /> : null}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </header>

      {hideProgress ? null : (
        <section
          aria-label={gt("Progress")}
          data-silan-space-progress=""
          className="space-y-2 border-t border-border/50 pt-3"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <span>
                <T>Progress</T>
              </span>
              <span className="font-normal text-muted-foreground tabular-nums">
                · {formatDayAwareTimestamp(space.progress.updatedAt, "locale")}
              </span>
            </div>
            {!editingProgress ? (
              <InlineButton tone="muted" onClick={beginEditProgress}>
                <T context="silan space progress">Revise</T>
              </InlineButton>
            ) : null}
          </div>

          {editingProgress ? (
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="mb-1 block text-muted-foreground">
                  <T context="silan space progress status">Status</T>
                </label>
                <Textarea
                  rows={2}
                  value={whereDraft}
                  onChange={(event) => setWhereDraft(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-muted-foreground">
                    <T context="silan space progress blockers">Blockers</T>
                  </label>
                  <Input
                    size="sm"
                    value={blockedDraft}
                    onChange={(event) => setBlockedDraft(event.target.value)}
                    placeholder={gt("No blockers noted")}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted-foreground">
                    <T context="silan space progress next">Next</T>
                  </label>
                  <Input
                    size="sm"
                    value={nextStepDraft}
                    onChange={(event) => setNextStepDraft(event.target.value)}
                    placeholder={gt("Next", { $context: "silan space progress next" })}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setEditingProgress(false)}
                >
                  <T>Cancel</T>
                </Button>
                <Button type="button" size="xs" onClick={() => void handleSaveProgress()}>
                  <T>Save progress</T>
                </Button>
              </div>
            </div>
          ) : (
            <dl className="space-y-1.5 text-xs leading-relaxed">
              <div className="flex items-baseline gap-2.5">
                <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                  <T context="silan space progress status">Status</T>
                </dt>
                <dd
                  className={cn(
                    "min-w-0 flex-1 font-normal",
                    progressRepeatsGoal ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {progressRepeatsGoal
                    ? gt("No progress noted yet", { $context: "silan space progress status" })
                    : space.progress.whereWeAre}
                </dd>
              </div>
              <div className="flex items-baseline gap-2.5">
                <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 rounded-full",
                      space.progress.blockedOn ? "bg-silan-ochre" : "bg-border",
                    )}
                  />
                  <T context="silan space progress blockers">Blockers</T>
                </dt>
                <dd
                  className={cn(
                    "min-w-0 flex-1 font-normal",
                    space.progress.blockedOn
                      ? "text-silan-ochre-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {space.progress.blockedOn || gt("No blockers noted")}
                </dd>
              </div>
              {space.progress.nextStep ? (
                <div className="flex items-baseline gap-2.5">
                  <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-muted-foreground/70"
                    />
                    <T context="silan space progress next">Next</T>
                  </dt>
                  <dd className="min-w-0 flex-1 font-normal text-foreground">
                    {space.progress.nextStep}
                  </dd>
                </div>
              ) : null}
            </dl>
          )}
        </section>
      )}
    </div>
  );
}
