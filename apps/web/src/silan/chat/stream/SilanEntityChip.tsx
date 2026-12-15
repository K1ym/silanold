import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanMemoryId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, BookOpenIcon, FileSpreadsheetIcon, GlobeIcon } from "lucide-react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { InlineButton } from "../../../components/ui/button";
import {
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "../../../components/ui/preview-card";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { cn } from "../../../lib/utils";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import {
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
} from "../thinking/WorkApproval.logic";
import { resolveSilanNoteIconEntry } from "./citations.logic";

export function SilanNoteVisualGlyph({
  label,
  theme,
  className = "size-3.5",
}: {
  readonly label: string;
  readonly theme: "light" | "dark";
  readonly className?: string | undefined;
}) {
  const entry = resolveSilanNoteIconEntry(label);
  if (entry.kind === "noteTable") {
    return (
      <FileSpreadsheetIcon
        aria-hidden="true"
        data-silan-note-table-icon=""
        className={cn("shrink-0", className)}
      />
    );
  }
  return (
    <PierreEntryIcon
      pathValue={entry.pathValue}
      kind="file"
      theme={theme}
      className={cn("shrink-0", className)}
    />
  );
}

export type SilanCitationSpaceScope =
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly spaceId?: string | undefined; readonly title: string };

export type SilanCitationEntity =
  | {
      readonly kind: "memory";
      readonly key: string;
      readonly memoryId: SilanMemoryId;
      readonly revision: SilanRevision;
      readonly label: string;
      readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
      readonly dateLabel: string;
      readonly quote: string;
      readonly fromTopicTitle?: string;
      readonly spaceScope?: SilanCitationSpaceScope | undefined;
      readonly canPause: boolean;
    }
  | {
      readonly kind: "note";
      readonly key: string;
      readonly objectId: SilanWorkObjectId;
      readonly label: string;
      readonly excerpt?: string | undefined;
      readonly noteReason?:
        | "pinnedBlocks"
        | "pinnedNote"
        | "createdNote"
        | "updatedNote"
        | "referencedNote"
        | undefined;
      readonly dateLabel?: string | undefined;
      readonly canClearFromTurn: boolean;
    }
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly botId: SilanBotId;
      readonly label: string;
      readonly summary?: string | undefined;
      readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
      readonly avatar: SilanCompanionAvatarInput;
    };

export interface SilanEntityPauseState {
  readonly paused: boolean;
  readonly pending: boolean;
  readonly failed?: boolean | undefined;
}

export function SilanEntityChip({
  entity,
  onOpenEntity,
  onClearNoteReference,
  onPauseEntity,
  pauseState,
}: {
  readonly entity: SilanCitationEntity;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onClearNoteReference?: (entity: Extract<SilanCitationEntity, { kind: "note" }>) => void;
  readonly onPauseEntity?: (entity: SilanCitationEntity, action: "pause" | "resume") => void;
  readonly pauseState?: SilanEntityPauseState | undefined;
}) {
  const gt = useGT();
  const resolvedTheme = useRenderedAppearance();

  const displayLabel =
    entity.kind === "note" && !entity.label.trim() ? gt("Untitled note") : entity.label;
  const botRunnerId = entity.kind === "bot" ? entity.avatar.runnerInstanceId : undefined;
  const botDriverKind = botRunnerId ? resolveWorkProviderDriverKind(botRunnerId) : null;
  const botRunnerName = botRunnerId ? formatWorkRunnerName(botRunnerId) : null;

  const originShortLabel =
    entity.kind === "memory"
      ? entity.origin === "userStated"
        ? gt("You said")
        : gt("Inferred")
      : null;

  const spaceScope = entity.kind === "memory" ? entity.spaceScope : undefined;

  const headerTitle =
    entity.kind === "memory"
      ? spaceScope !== undefined
        ? `${spaceScope.kind === "global" ? gt("Global", { $context: "silan her space scope" }) : spaceScope.title} · ${originShortLabel}`
        : entity.origin === "userStated"
          ? gt("What you said on {date}", {
              date: entity.dateLabel,
              $context: "silan entity hover card header",
            })
          : gt("Inferred on {date}", {
              date: entity.dateLabel,
              $context: "silan entity hover card header",
            })
      : displayLabel;

  const openActionLabel =
    entity.kind === "memory"
      ? gt("Open in Memory")
      : entity.kind === "note"
        ? gt("Open in Notes")
        : gt("Open Bot");

  const quoteText =
    entity.kind === "memory"
      ? entity.quote
      : entity.kind === "note"
        ? (entity.excerpt ??
          (entity.noteReason === "pinnedBlocks"
            ? gt("Referenced selected blocks from this note in this turn.")
            : entity.noteReason === "createdNote"
              ? gt("Silan created this note during this reply.")
              : entity.noteReason === "updatedNote"
                ? gt("Silan updated this note during this reply.")
                : entity.noteReason === "referencedNote"
                  ? gt("Referenced note “{title}”.", { title: displayLabel })
                  : gt("Referenced this note in this turn.")))
        : (entity.summary ??
          (entity.botReason === "delegatedBot"
            ? gt("Handed a task to this Bot in this turn.")
            : entity.botReason === "mentionedBot"
              ? gt("Mentioned in this turn.")
              : gt("Drafted companion for this conversation.")));

  const canClearNote =
    onClearNoteReference !== undefined && entity.kind === "note" && entity.canClearFromTurn;

  const canPauseItem = onPauseEntity !== undefined && entity.kind === "memory" && entity.canPause;
  const isPaused = pauseState?.paused ?? false;
  const isPausePending = pauseState?.pending ?? false;

  return (
    <PreviewCard>
      <PreviewCardTrigger
        delay={120}
        closeDelay={100}
        render={<button type="button" data-silan-echip="" onClick={() => onOpenEntity(entity)} />}
      >
        {entity.kind === "bot" ? (
          <SilanCompanionAvatar avatar={entity.avatar} state="idle" diameterPx={16} />
        ) : entity.kind === "note" ? (
          <span className="inline-grid size-4 shrink-0 place-items-center" aria-hidden="true">
            <SilanNoteVisualGlyph label={displayLabel} theme={resolvedTheme} className="size-3.5" />
          </span>
        ) : (
          <span data-silan-echip-disc="" aria-hidden="true">
            <BookOpenIcon className="size-2.5" />
          </span>
        )}
        <span className="max-w-44 truncate">{displayLabel}</span>
      </PreviewCardTrigger>
      <PreviewCardPopup side="top" align="start" sideOffset={6} className="w-76 overflow-hidden">
        <div className="flex min-h-8 items-center gap-1.5 border-b border-border/70 bg-silan-mist/65 px-3 py-1 text-xs font-medium text-foreground">
          {entity.kind === "note" ? (
            <SilanNoteVisualGlyph label={displayLabel} theme={resolvedTheme} className="size-3.5" />
          ) : entity.kind === "bot" ? (
            <SilanCompanionAvatar avatar={entity.avatar} state="idle" diameterPx={14} />
          ) : spaceScope?.kind === "space" ? (
            <SilanSpaceSeal space={{ id: spaceScope.spaceId, title: spaceScope.title }} size="xs" />
          ) : spaceScope?.kind === "global" ? (
            <GlobeIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <BookOpenIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
          )}
          <span className="min-w-0 truncate">{headerTitle}</span>
          {botDriverKind && botRunnerName ? (
            <ProviderInstanceIcon
              driverKind={botDriverKind}
              displayName={botRunnerName}
              badgeContent="none"
              size="compact"
              iconClassName="size-3"
            />
          ) : null}
          <span className="ms-auto shrink-0 text-xs">
            <InlineButton tone="default" onClick={() => onOpenEntity(entity)}>
              <span>{openActionLabel}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </InlineButton>
          </span>
        </div>
        <div className="px-3 py-2.5 text-xs leading-4.5">
          <blockquote data-silan-quote="" className="ps-2.5 text-muted-foreground wrap-anywhere">
            {quoteText}
          </blockquote>
          {(entity.kind === "memory" && entity.fromTopicTitle) ||
          (entity.kind === "note" && entity.dateLabel) ||
          spaceScope !== undefined ||
          canClearNote ||
          canPauseItem ? (
            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">
                {entity.kind === "memory" && entity.fromTopicTitle
                  ? spaceScope !== undefined
                    ? `${gt("From “{topic}”", {
                        topic: entity.fromTopicTitle,
                        $context: "silan entity hover card source topic",
                      })} · ${entity.dateLabel}`
                    : gt("From “{topic}”", {
                        topic: entity.fromTopicTitle,
                        $context: "silan entity hover card source topic",
                      })
                  : entity.kind === "note" && entity.dateLabel
                    ? entity.dateLabel
                    : entity.kind === "memory" && spaceScope !== undefined
                      ? entity.dateLabel
                      : null}
              </span>
              {canClearNote || canPauseItem ? (
                <span className="inline-flex shrink-0 items-center gap-2.5 text-xs">
                  {canClearNote && entity.kind === "note" ? (
                    <InlineButton tone="muted" onClick={() => onClearNoteReference(entity)}>
                      {gt("Clear note reference")}
                    </InlineButton>
                  ) : null}
                  {canPauseItem ? (
                    <>
                      {isPaused ? <span>{gt("Paused")}</span> : null}
                      <InlineButton
                        tone="default"
                        disabled={isPausePending}
                        onClick={() => onPauseEntity(entity, isPaused ? "resume" : "pause")}
                      >
                        {isPausePending
                          ? isPaused
                            ? gt("Resuming…")
                            : gt("Pausing…")
                          : isPaused
                            ? gt("Resume", { $context: "silan memory resume" })
                            : gt("Pause this")}
                      </InlineButton>
                    </>
                  ) : null}
                </span>
              ) : null}
            </div>
          ) : null}
          {pauseState?.failed ? (
            <p role="alert" className="mt-1.5 text-2xs text-destructive">
              {gt("Could not update. Try again.")}
            </p>
          ) : null}
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}
