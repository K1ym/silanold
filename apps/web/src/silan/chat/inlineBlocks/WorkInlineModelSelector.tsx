import type { ProviderInstanceId } from "@t3tools/contracts";
import type { SilanWorkExecutorOption } from "@t3tools/contracts/silan/work";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { Popover, PopoverPopup, PopoverTrigger } from "../../../components/ui/popover";
import { cn } from "../../../lib/utils";
import { resolveWorkProviderDriverKind } from "../thinking/WorkApproval.logic";
import {
  normalizeWorkExecutorCatalog,
  type ResolvedWorkModelSelection,
  type WorkDraftModelSelection,
  type WorkExecutorCatalogEntry,
} from "./workWaveModelOptions.logic";

function formatWorkReasoningChoiceLabel(
  choiceId: string,
  fallbackLabel: string,
  gt: ReturnType<typeof useGT>,
): string {
  switch (choiceId.trim().toLowerCase()) {
    case "off":
    case "none":
      return gt("Off", { $context: "silan work reasoning effort" });
    case "minimal":
      return gt("Minimal", { $context: "silan work reasoning effort" });
    case "low":
      return gt("Low", { $context: "silan work reasoning effort" });
    case "medium":
    case "standard":
    case "default":
      return gt("Medium", { $context: "silan work reasoning effort" });
    case "high":
      return gt("High", { $context: "silan work reasoning effort" });
    case "xhigh":
    case "max":
    case "extra_high":
    case "extra-high":
      return gt("Extra high", { $context: "silan work reasoning effort" });
    default:
      return fallbackLabel;
  }
}

export function WorkInlineModelSelector({
  executors,
  selection,
  disabled = false,
  onChange,
}: {
  readonly executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>;
  readonly selection: ResolvedWorkModelSelection;
  readonly disabled?: boolean | undefined;
  readonly onChange: (patch: WorkDraftModelSelection) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const catalog = normalizeWorkExecutorCatalog(executors);

  if (catalog.length === 0 && !selection.modelLabel && !selection.executorLabel) {
    return null;
  }

  const activeChoice =
    selection.selectedEffortId !== null
      ? selection.reasoningChoices.find((choice) => choice.id === selection.selectedEffortId)
      : undefined;
  const effortLabel =
    selection.selectedEffortId !== null
      ? formatWorkReasoningChoiceLabel(
          selection.selectedEffortId,
          activeChoice?.label ?? selection.selectedEffortId,
          gt,
        )
      : null;

  const summaryParts: string[] = [];
  if (catalog.length > 1 && selection.executorLabel) {
    summaryParts.push(selection.executorLabel);
  }
  if (selection.modelLabel) {
    summaryParts.push(selection.modelLabel);
  } else if (selection.executorLabel && summaryParts.length === 0) {
    summaryParts.push(selection.executorLabel);
  }
  if (effortLabel) {
    summaryParts.push(effortLabel);
  }
  const summaryText = summaryParts.join(" · ");
  const interactive =
    !disabled &&
    (catalog.length > 1 || selection.models.length > 1 || selection.reasoningChoices.length > 0);
  const activeDriverKind = selection.instanceId
    ? resolveWorkProviderDriverKind(selection.instanceId)
    : null;

  if (!interactive) {
    return (
      <span
        data-silan-work-model-pill=""
        className="inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 rounded-md bg-silan-mist px-2 text-xs whitespace-nowrap text-muted-foreground"
      >
        {activeDriverKind && selection.executorLabel ? (
          <ProviderInstanceIcon
            driverKind={activeDriverKind}
            displayName={selection.executorLabel}
            badgeContent="none"
            size="compact"
            iconClassName="size-3"
          />
        ) : null}
        <span className="truncate">{summaryText}</span>
      </span>
    );
  }

  const pickExecutor = (instanceId: ProviderInstanceId) => {
    const nextExec = catalog.find((entry) => entry.instanceId === instanceId);
    onChange({
      instanceId,
      model: nextExec?.model,
      effortId: selection.selectedEffortId ?? undefined,
    });
  };

  const pickModel = (slug: string) => {
    onChange({
      instanceId: selection.instanceId,
      model: slug,
      effortId: selection.selectedEffortId ?? undefined,
    });
    if (selection.reasoningChoices.length === 0) {
      setOpen(false);
    }
  };

  const pickEffort = (effortId: string) => {
    onChange({
      instanceId: selection.instanceId,
      model: selection.model,
      effortId,
    });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            disabled={disabled}
            data-silan-work-model-pill=""
            aria-label={gt("Model and thinking level: {summary}", {
              summary: summaryText,
              $context: "silan work model selector trigger",
            })}
            onClick={(event) => event.stopPropagation()}
            className="inline-flex h-6 max-w-64 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-silan-mist px-2.25 text-xs whitespace-nowrap text-foreground transition-[background-color,transform] duration-(--silan-dur-press,120ms) ease-out outline-none hover:bg-silan-row-on focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 motion-reduce:transform-none"
          />
        }
      >
        {activeDriverKind && selection.executorLabel ? (
          <ProviderInstanceIcon
            driverKind={activeDriverKind}
            displayName={selection.executorLabel}
            badgeContent="none"
            size="compact"
            iconClassName="size-3 shrink-0"
          />
        ) : null}
        <span className="truncate">{summaryText}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup align="end" side="bottom" sideOffset={6} padding="none">
        <div
          data-silan-work-model-menu=""
          onClick={(event) => event.stopPropagation()}
          className="flex min-w-48 max-w-64 flex-col p-1 text-xs"
        >
          {catalog.length > 1 ? (
            <>
              <div className="px-2.5 pt-1.5 pb-1 text-2xs whitespace-nowrap text-muted-foreground">
                {gt("Runner", { $context: "silan work model selector section" })}
              </div>
              {catalog.map((entry) => {
                const checked = entry.instanceId === selection.instanceId;
                const driverKind = resolveWorkProviderDriverKind(entry.instanceId);
                return (
                  <button
                    key={entry.instanceId}
                    type="button"
                    role="menuitemradio"
                    aria-checked={checked}
                    onClick={() => pickExecutor(entry.instanceId)}
                    className={cn(
                      "flex h-7.5 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-start whitespace-nowrap transition-colors outline-none hover:bg-silan-row focus-visible:bg-silan-row",
                      checked ? "font-medium text-foreground" : "font-normal text-foreground",
                    )}
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      {driverKind ? (
                        <ProviderInstanceIcon
                          driverKind={driverKind}
                          displayName={entry.displayName}
                          badgeContent="none"
                          size="compact"
                          iconClassName="size-3 shrink-0"
                        />
                      ) : null}
                      <span className="truncate">{entry.displayName}</span>
                    </span>
                    {checked ? (
                      <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
                    ) : null}
                  </button>
                );
              })}
              <div className="mx-1.5 my-1 h-px bg-border/70" />
            </>
          ) : null}

          {selection.models.length > 0 ? (
            <>
              <div className="px-2.5 pt-1 pb-1 text-2xs whitespace-nowrap text-muted-foreground">
                {gt("Execution model", { $context: "silan work model selector section" })}
              </div>
              <div className="max-h-44 overflow-y-auto">
                {selection.models.map((modelEntry) => {
                  const checked = modelEntry.slug === selection.model;
                  const label = modelEntry.name ?? modelEntry.slug;
                  return (
                    <button
                      key={modelEntry.slug}
                      type="button"
                      role="menuitemradio"
                      aria-checked={checked}
                      onClick={() => pickModel(modelEntry.slug)}
                      className={cn(
                        "flex h-7.5 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-start whitespace-nowrap transition-colors outline-none hover:bg-silan-row focus-visible:bg-silan-row",
                        checked ? "font-medium text-foreground" : "font-normal text-foreground",
                      )}
                    >
                      <span className="truncate">{label}</span>
                      {checked ? (
                        <CheckIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-foreground"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}

          {selection.reasoningChoices.length > 0 ? (
            <>
              <div className="mx-1.5 my-1 h-px bg-border/70" />
              <div className="px-2.5 pt-1 pb-1 text-2xs whitespace-nowrap text-muted-foreground">
                {gt("Thinking level", { $context: "silan work model selector section" })}
              </div>
              {selection.reasoningChoices.map((choice) => {
                const checked = choice.id === selection.selectedEffortId;
                const localized = formatWorkReasoningChoiceLabel(choice.id, choice.label, gt);
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={checked}
                    onClick={() => pickEffort(choice.id)}
                    className={cn(
                      "flex h-7.5 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-start whitespace-nowrap transition-colors outline-none hover:bg-silan-row focus-visible:bg-silan-row",
                      checked ? "font-medium text-foreground" : "font-normal text-foreground",
                    )}
                  >
                    <span className="truncate">{localized}</span>
                    {checked ? (
                      <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
                    ) : null}
                  </button>
                );
              })}
            </>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
