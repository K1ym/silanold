import { useGT } from "gt-react";
import { BookOpenIcon, CornerDownLeftIcon, SlashIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useRenderedAppearance } from "../../../hooks/useTheme";
import { cn } from "../../../lib/utils";
import { detectSilanComposerTrigger } from "../../../components/silan/SilanConversation.logic";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { SilanNoteVisualGlyph } from "../stream/SilanEntityChip";
import type { ComposerMenuOption } from "../types";
import type { ComposerMentionGroup } from "./composerMentions.logic";

type ComposerActiveTrigger = NonNullable<ReturnType<typeof detectSilanComposerTrigger>>;

const ROW_HEIGHT_PX = 32;
const GROUP_HEADER_HEIGHT_PX = 24;
const GROUP_GAP_PX = 4;

interface RenderedMenuSnapshot {
  readonly mode: ComposerActiveTrigger["mode"];
  readonly options: ReadonlyArray<ComposerMenuOption>;
  readonly groups: ReadonlyArray<ComposerMentionGroup>;
}

function computeGlideTopPx(
  groups: ReadonlyArray<ComposerMentionGroup>,
  optionIndex: number,
): number {
  if (groups.length === 0) {
    return optionIndex * ROW_HEIGHT_PX;
  }
  let seen = 0;
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]!;
    if (optionIndex < seen + group.options.length) {
      return (
        (groupIndex + 1) * GROUP_HEADER_HEIGHT_PX +
        groupIndex * GROUP_GAP_PX +
        optionIndex * ROW_HEIGHT_PX
      );
    }
    seen += group.options.length;
  }
  return optionIndex * ROW_HEIGHT_PX;
}

export function ComposerMentionPopover({
  open,
  activeTrigger,
  menuOptions,
  mentionGroups,
  clampedOptionIndex,
  onHighlight,
  onChoose,
}: {
  readonly open: boolean;
  readonly activeTrigger: ComposerActiveTrigger | null;
  readonly menuOptions: ReadonlyArray<ComposerMenuOption>;
  readonly mentionGroups: ReadonlyArray<ComposerMentionGroup>;
  readonly clampedOptionIndex: number;
  readonly onHighlight: (index: number) => void;
  readonly onChoose: (option: ComposerMenuOption) => void;
}) {
  const gt = useGT();
  const resolvedTheme = useRenderedAppearance();
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const [snapshot, setSnapshot] = useState<RenderedMenuSnapshot | null>(() =>
    open && activeTrigger && menuOptions.length > 0
      ? { mode: activeTrigger.mode, options: menuOptions, groups: mentionGroups }
      : null,
  );

  if (open && activeTrigger && menuOptions.length > 0) {
    if (
      snapshot?.mode !== activeTrigger.mode ||
      snapshot.options !== menuOptions ||
      snapshot.groups !== mentionGroups
    ) {
      setSnapshot({
        mode: activeTrigger.mode,
        options: menuOptions,
        groups: mentionGroups,
      });
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep keyboard-highlighted mention row scrolled into view inside the scrollable menu
  useEffect(() => {
    if (!open) return;
    optionRefs.current.get(clampedOptionIndex)?.scrollIntoView?.({ block: "nearest" });
  }, [clampedOptionIndex, open]);

  if (snapshot === null) return null;

  const activeIndex =
    snapshot.options.length > 0 ? Math.min(clampedOptionIndex, snapshot.options.length - 1) : 0;
  const glideTopPx = computeGlideTopPx(snapshot.groups, activeIndex);

  const renderOption = (option: ComposerMenuOption, index: number) => (
    <button
      key={option.id}
      ref={(node) => {
        if (node) {
          optionRefs.current.set(index, node);
        } else {
          optionRefs.current.delete(index);
        }
      }}
      type="button"
      role="option"
      aria-selected={index === activeIndex}
      onMouseEnter={() => onHighlight(index)}
      onMouseDown={(event) => {
        event.preventDefault();
        onChoose(option);
      }}
      className={cn(
        "relative z-10 flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-start text-xs text-foreground outline-none",
        index === activeIndex && "font-medium",
      )}
    >
      {option.kind === "bot" ? (
        <SilanCompanionAvatar avatar={option.avatar} state="idle" diameterPx={16} />
      ) : option.kind === "note" ? (
        <SilanNoteVisualGlyph label={option.label} theme={resolvedTheme} className="size-3.5" />
      ) : option.kind === "memory" ? (
        <BookOpenIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
      ) : (
        <SlashIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
      )}
      <span className="min-w-0 flex-1 truncate">{option.label}</span>
      {snapshot.groups.length === 0 ? (
        <span className="ms-auto shrink-0 text-xs text-muted-foreground">{option.kindLabel}</span>
      ) : null}
    </button>
  );

  return (
    <div
      role="listbox"
      aria-label={snapshot.mode === "mention" ? gt("Mention") : gt("Actions")}
      aria-hidden={!open || undefined}
      inert={!open}
      data-silan-mention-popover=""
      data-open={open ? "true" : "false"}
      className="absolute inset-x-0 bottom-full z-30 mb-2 w-72 rounded-xl bg-popover p-1 text-popover-foreground shadow-silan-overlay"
    >
      <div className="max-h-72 overflow-y-auto overscroll-contain">
        <div className="relative">
          <span
            aria-hidden="true"
            data-silan-glide-highlight=""
            style={{
              top: `${glideTopPx}px`,
              height: `${ROW_HEIGHT_PX}px`,
            }}
            className="pointer-events-none absolute inset-x-0 rounded-lg bg-silan-row"
          />
          {snapshot.groups.length > 0
            ? (() => {
                let flatIndex = 0;
                return snapshot.groups.map((group, groupIndex) => {
                  const startIndex = flatIndex;
                  flatIndex += group.options.length;
                  return (
                    <div
                      key={group.kind}
                      role="group"
                      aria-label={group.heading}
                      className={cn(groupIndex > 0 && "mt-1")}
                    >
                      <div className="relative z-10 flex h-6 items-center px-2 text-2xs font-medium text-muted-foreground select-none">
                        {group.heading}
                      </div>
                      {group.options.map((option, offset) =>
                        renderOption(option, startIndex + offset),
                      )}
                    </div>
                  );
                });
              })()
            : snapshot.options.map((option, index) => renderOption(option, index))}
        </div>
      </div>
      <div
        data-silan-mono=""
        className="mt-1 flex items-center justify-between border-t border-border/70 px-2 pt-1.5 pb-0.5 text-xs text-muted-foreground"
      >
        <span>{gt("↑↓ Navigate")}</span>
        <span className="inline-flex items-center gap-1">
          <CornerDownLeftIcon aria-hidden="true" className="size-3" />
          <span>{gt("Insert")}</span>
        </span>
      </div>
    </div>
  );
}
