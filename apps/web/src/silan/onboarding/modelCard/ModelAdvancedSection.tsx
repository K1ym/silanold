import {
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  type ServerSettings,
  type SilanModelProtocol,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { ScrubField } from "../ScrubField";
import { SILAN_PROTOCOL_OPTIONS, type SilanModelDraft } from "../silanModelCard.logic";

export function ModelLayer2Toggle({
  showLayer2,
  isSettingsMode,
  onToggle,
}: {
  readonly showLayer2: boolean;
  readonly isSettingsMode: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="border-t border-(--silan-protagonist-divider) pt-3">
      <button
        type="button"
        aria-expanded={showLayer2}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="font-medium text-foreground">
          {showLayer2 ? (
            isSettingsMode ? (
              <T>Hide connection, models & thinking effort</T>
            ) : (
              <T>Hide connection & model list</T>
            )
          ) : isSettingsMode ? (
            <T>Edit connection, models & thinking effort</T>
          ) : (
            <T>Edit connection or import more models</T>
          )}
        </span>
        {showLayer2 ? (
          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export function ModelAdvancedSection({
  id,
  draft,
  savedModel,
  layer3Open,
  resolvedShowProtocol,
  protocolSummaryLabel,
  contextWindowSummary,
  budgetMinutes,
  canEdit,
  saving,
  onToggleLayer3,
  onSelectProtocol,
  onUpdateDraft,
  onTryAutoSave,
  onResetToFallback,
}: {
  readonly id: string;
  readonly draft: SilanModelDraft;
  readonly savedModel: ServerSettings["silanModel"];
  readonly layer3Open: boolean;
  readonly resolvedShowProtocol: boolean;
  readonly protocolSummaryLabel: string;
  readonly contextWindowSummary: string;
  readonly budgetMinutes: number;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly onToggleLayer3: () => void;
  readonly onSelectProtocol: (protocol: SilanModelProtocol) => void;
  readonly onUpdateDraft: (
    patch: Partial<SilanModelDraft>,
    options?: { readonly immediateSave?: boolean },
  ) => void;
  readonly onTryAutoSave: () => void;
  readonly onResetToFallback?: (() => void) | undefined;
}) {
  const gt = useGT();

  return (
    <div className="border-t border-(--silan-protagonist-divider) pt-3">
      <button
        type="button"
        aria-expanded={layer3Open}
        onClick={onToggleLayer3}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
          <SlidersHorizontalIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span>
            <T>Advanced settings</T>
          </span>
          <span data-silan-mono="" className="text-2xs text-muted-foreground/85">
            {protocolSummaryLabel} · {draft.firstOutputTimeoutSeconds}s · {contextWindowSummary}
          </span>
        </span>
        {layer3Open ? (
          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
        )}
      </button>

      {layer3Open ? (
        <div
          data-silan-model-layer3=""
          className="mt-3 flex flex-col gap-3 rounded-xl bg-(--silan-paper) p-3.5 ring-1 ring-inset ring-border"
        >
          {resolvedShowProtocol ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 text-sm leading-5 font-medium text-foreground">
                <T>Protocol</T>
              </div>
              <div
                role="group"
                aria-label={gt("Protocol")}
                className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-silan-mist p-0.5 ring-1 ring-inset ring-border"
              >
                {SILAN_PROTOCOL_OPTIONS.map((option) => {
                  const active = draft.protocol === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-silan-mono=""
                      aria-pressed={active}
                      disabled={!canEdit || saving}
                      onClick={() => onSelectProtocol(option.value)}
                      className={cn(
                        "h-6.5 cursor-pointer rounded-md px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                        active
                          ? "bg-(--silan-paper) font-medium text-foreground ring-1 ring-inset ring-border"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`${id}-timeout`}
                className="block text-sm leading-5 font-medium text-foreground"
              >
                <T>Response timeout</T>
              </label>
              <p className="text-xs leading-4.5 text-muted-foreground">
                {gt("Up to ~{minutes} min per turn before timing out.", {
                  minutes: budgetMinutes,
                })}
              </p>
            </div>
            <ScrubField
              id={`${id}-timeout`}
              value={draft.firstOutputTimeoutSeconds}
              min={SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS}
              max={SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS}
              step={10}
              unitLabel={gt("s", { $context: "seconds unit suffix" })}
              ariaLabel={gt("Response timeout (seconds)")}
              disabled={!canEdit || saving}
              onChange={(seconds) =>
                onUpdateDraft({ firstOutputTimeoutSeconds: seconds }, { immediateSave: true })
              }
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`${id}-context-window`}
                className="block text-sm leading-5 font-medium text-foreground"
              >
                <T>Context window</T>
              </label>
              <p className="text-xs leading-4.5 text-muted-foreground">
                <T>In tokens; blank uses model default.</T>
              </p>
            </div>
            <input
              id={`${id}-context-window`}
              data-silan-mono=""
              type="number"
              min={4}
              disabled={!canEdit || saving}
              placeholder="128000"
              aria-label={gt("Context window (tokens)")}
              value={draft.contextWindow}
              onChange={(event) => onUpdateDraft({ contextWindow: event.currentTarget.value })}
              onBlur={onTryAutoSave}
              className="h-7.5 w-28 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground tabular-nums ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none focus:ring-primary disabled:opacity-50"
            />
          </div>

          {savedModel !== null && onResetToFallback ? (
            <div className="flex justify-end border-t border-border pt-2.5">
              <button
                type="button"
                disabled={!canEdit || saving}
                onClick={onResetToFallback}
                className="cursor-pointer text-xs font-medium text-destructive-foreground transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <T>Reset to fallback</T>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
