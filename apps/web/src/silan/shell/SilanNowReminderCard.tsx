import { useAtomValue } from "@effect/atom-react";
import type { SilanNowReminderItem } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { SILAN_TEMPORAL_UNDO_WINDOW_MS } from "@t3tools/contracts/silan/temporal";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { cn, randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  computeSnoozePresets,
  resolveLocalTimeZone,
  type SnoozePreset,
} from "../her/inProgress/silanInProgress.logic";
import {
  formatShortTimestamp,
  formatSnoozePresetLabel,
  formatSnoozePresetSub,
  formatTemporalWhenLabel,
} from "../her/inProgress/silanInProgressFormat";
import { mutateMemoryTemporalRpcCommand } from "../her/inProgress/silanTemporalQueries";
import { NowPaginationDots } from "./SilanNowParts";

const noPermissionAtom = Atom.make(false);

export function SilanNowReminderCard({
  environmentId,
  explicitEnvironmentId,
  surface,
  items,
  now,
  onAfterNavigate,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly surface: "sidebar" | "popover";
  readonly items: ReadonlyArray<SilanNowReminderItem>;
  readonly now: Date;
  readonly onAfterNavigate: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();

  const canMutate = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : mutateMemoryTemporalRpcCommand.permissionAtom(environmentId),
  );
  const mutateTemporalCmd = useAtomCommand(mutateMemoryTemporalRpcCommand, {
    reportFailure: false,
  });

  const [rawIndex, setRawIndex] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const itemCount = items.length;
  const activeIndex = itemCount > 0 ? Math.min(rawIndex, itemCount - 1) : 0;
  const item = items[activeIndex];
  if (!item) return null;

  const busy = busyKey === item.key;
  const headline = item.nextStep ?? item.summary;
  const whenLabel = formatTemporalWhenLabel(
    {
      startAt: item.startAt,
      endAt: null,
      dueAt: item.upcoming && item.remindAt !== null ? item.remindAt : item.dueAt,
      allDay: item.allDay,
      timezone: resolveLocalTimeZone(),
      fuzzyWhen: null,
    },
    now,
    locale,
    gt,
  );
  const subtitleParts: string[] = [];
  if (item.nextStep !== null) {
    subtitleParts.push(item.summary);
  }
  if (item.spaceTitle) {
    subtitleParts.push(item.spaceTitle);
  }
  if (whenLabel) {
    subtitleParts.push(
      item.overdue
        ? gt("Overdue · {when}", { when: whenLabel, $context: "silan temporal overdue label" })
        : item.upcoming
          ? gt("Coming up · {when}", { when: whenLabel, $context: "silan temporal upcoming label" })
          : whenLabel,
    );
  }

  const snoozePresets = computeSnoozePresets(now);

  const openInProgress = () => {
    onAfterNavigate();
    void navigate({
      to: "/her",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        tab: "inProgress",
        focus: `memory:${item.memoryId}`,
      },
    });
  };

  const handleComplete = async () => {
    if (environmentId === null || !canMutate || busyKey !== null) return;
    setBusyKey(item.key);
    setFailedKey(null);
    const res = await mutateTemporalCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        memoryId: item.memoryId,
        change: { action: "complete" },
      },
    });
    setBusyKey(null);
    if (res._tag === "Failure") {
      setFailedKey(item.key);
      return;
    }
    const undo = res.value?.undo;
    showSilanUndoToast({
      message: gt("Completed “{summary}”. Kept in About you.", {
        summary: item.summary.length > 20 ? `${item.summary.slice(0, 19)}…` : item.summary,
        $context: "silan temporal complete toast",
      }),
      durationMs: SILAN_TEMPORAL_UNDO_WINDOW_MS,
      ...(undo
        ? {
            onUndo: async () => {
              const undoRes = await mutateTemporalCmd({
                environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  memoryId: item.memoryId,
                  change: { action: "undo", undoId: undo.undoId },
                },
              });
              if (undoRes._tag === "Failure") {
                throw new Error(gt("The 5-second undo window has expired."));
              }
            },
          }
        : {}),
    });
  };

  const handleSnooze = async (preset: SnoozePreset) => {
    if (environmentId === null || !canMutate || busyKey !== null) return;
    setBusyKey(item.key);
    setFailedKey(null);
    const res = await mutateTemporalCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        memoryId: item.memoryId,
        change: { action: "snooze", until: preset.untilIso },
      },
    });
    setBusyKey(null);
    if (res._tag === "Failure") {
      setFailedKey(item.key);
      return;
    }
    const undo = res.value?.undo;
    showSilanUndoToast({
      message: gt("Snoozed until {target}", {
        target: `${formatSnoozePresetLabel(preset, gt)} (${formatShortTimestamp(preset.untilIso, now, locale, gt)})`,
        $context: "silan temporal snooze toast",
      }),
      durationMs: SILAN_TEMPORAL_UNDO_WINDOW_MS,
      ...(undo
        ? {
            onUndo: async () => {
              const undoRes = await mutateTemporalCmd({
                environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  memoryId: item.memoryId,
                  change: { action: "undo", undoId: undo.undoId },
                },
              });
              if (undoRes._tag === "Failure") {
                throw new Error(gt("The 5-second undo window has expired."));
              }
            },
          }
        : {}),
    });
  };

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="reminder"
      className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
    >
      <div
        data-silan-now-card="strip"
        className="flex flex-col gap-1 rounded-lg border border-silan-ochre/35 bg-silan-ochre-surface/35 px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
          <span className="font-medium text-silan-ochre-foreground">
            {gt("Now · Reminder", { $context: "silan now reminder eyebrow" })}
          </span>
          {itemCount > 1 ? (
            <span data-silan-mono="" className="ms-auto tabular-nums">
              {`${activeIndex + 1}/${itemCount}`}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={openInProgress}
          className="min-w-0 cursor-pointer rounded-sm text-start text-xs leading-4.5 font-medium text-foreground wrap-anywhere outline-none hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {headline}
        </button>

        {subtitleParts.length > 0 ? (
          <div className="text-2xs leading-3.75 text-muted-foreground wrap-anywhere tabular-nums">
            {subtitleParts.join(" · ")}
          </div>
        ) : null}

        {item.upcoming && item.remindAt !== null ? (
          <div className="text-2xs leading-3.75 text-muted-foreground">
            {gt("Alerts only while Silan is open. Use a phone alarm for anything critical.", {
              $context: "silan now reminder delivery note",
            })}
          </div>
        ) : null}

        {failedKey === item.key ? (
          <div role="alert" className="text-2xs leading-3.75 text-destructive">
            {gt("Could not update this reminder. Try again.", {
              $context: "silan now reminder error",
            })}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs">
          <InlineButton
            tone="default"
            disabled={!canMutate || busy}
            onClick={() => void handleComplete()}
          >
            {gt("Done", { $context: "silan now reminder action" })}
          </InlineButton>

          <Menu>
            <MenuTrigger
              render={
                <InlineButton tone="muted" disabled={!canMutate || busy}>
                  {gt("Snooze", { $context: "silan now reminder action" })}
                </InlineButton>
              }
            />
            <MenuPopup align="start">
              {snoozePresets.map((preset) => (
                <MenuItem key={preset.kind} onClick={() => void handleSnooze(preset)}>
                  <span className="flex w-full items-center justify-between gap-3">
                    <span>{formatSnoozePresetLabel(preset, gt)}</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {formatSnoozePresetSub(preset, locale)}
                    </span>
                  </span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>

        <NowPaginationDots
          count={itemCount}
          activeIndex={activeIndex}
          onSelect={(next) => setRawIndex(((next % itemCount) + itemCount) % itemCount)}
        />
      </div>
    </section>
  );
}
