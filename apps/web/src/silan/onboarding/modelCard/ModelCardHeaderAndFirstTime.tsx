import type { ServerSettings } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, KeyRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SilanPresetIcon } from "../../../components/silan/ModelVendorIcon";
import { Button, InlineButton } from "../../../components/ui/button";
import { Spinner } from "../../../components/ui/spinner";
import { cn } from "../../../lib/utils";
import { silanIconSmallUrl } from "../SilanBrandMarks";
import type { SilanModelPingState } from "../SilanModelCard";
import {
  SILAN_MODEL_PRESETS,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "../silanModelCard.logic";

export function ModelPresetChips({
  activePresetId,
  canEdit,
  saving,
  onSelectPreset,
}: {
  readonly activePresetId: SilanModelPresetId;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly onSelectPreset: (presetId: SilanModelPresetId) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  return (
    <div
      role="group"
      aria-label={gt("Model presets")}
      className="flex flex-wrap items-center gap-1.5"
    >
      {SILAN_MODEL_PRESETS.map((preset) => {
        const active = activePresetId === preset.id;
        const label = preset.translatedLabel ? m(preset.label) : preset.label;
        return (
          <button
            key={preset.id}
            type="button"
            aria-pressed={active}
            disabled={!canEdit || saving}
            onClick={() => onSelectPreset(preset.id)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-(--silan-protagonist-field-bg) px-2.5 text-xs leading-4 font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
              active
                ? "bg-(--silan-paper) text-primary ring-1 ring-inset ring-primary"
                : "text-muted-foreground ring-1 ring-inset ring-(--silan-protagonist-chip-border) hover:text-foreground",
            )}
          >
            <SilanPresetIcon presetId={preset.id} className="size-3.5" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ModelFetchErrorFallbackBox({
  id,
  fetchError,
  canEdit,
  saving,
  verifyingManual,
  modelPlaceholder,
  manualModelDraft,
  onManualModelDraftChange,
  onVerifyAndUseManualModel,
}: {
  readonly id: string;
  readonly fetchError: string | null;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly verifyingManual: boolean;
  readonly modelPlaceholder: string;
  readonly manualModelDraft: string;
  readonly onManualModelDraftChange: (value: string) => void;
  readonly onVerifyAndUseManualModel: () => void;
}) {
  if (!fetchError) return null;

  return (
    <div
      role="alert"
      data-silan-fetch-error=""
      className="flex flex-col gap-2.5 rounded-xl bg-error-surface/85 p-3 ring-1 ring-inset ring-destructive/25"
    >
      <div className="flex items-start gap-2 text-xs leading-5 font-medium text-destructive-foreground">
        <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{fetchError}</span>
      </div>
      <p className="text-xs leading-4.5 text-muted-foreground">
        <T>Enter a model ID to verify:</T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-fallback-model`} className="sr-only">
          <T>Model</T>
        </label>
        <input
          id={`${id}-fallback-model`}
          data-silan-mono=""
          type="text"
          spellCheck={false}
          autoComplete="off"
          disabled={!canEdit || saving || verifyingManual}
          placeholder={modelPlaceholder}
          value={manualModelDraft}
          onChange={(event) => onManualModelDraftChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onVerifyAndUseManualModel();
            }
          }}
          className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-primary/50 outline-none placeholder:text-muted-foreground/65 focus:ring-primary disabled:opacity-50"
        />
        <Button
          type="button"
          size="sm"
          disabled={!canEdit || saving || verifyingManual || manualModelDraft.trim() === ""}
          onClick={onVerifyAndUseManualModel}
        >
          {verifyingManual ? <Spinner className="size-3" /> : null}
          {verifyingManual ? <T>Verifying…</T> : <T>Verify & use</T>}
        </Button>
      </div>
    </div>
  );
}

export function ModelCardHeader({
  title,
  subtitle,
  isFirstTimeView,
  endpointLabel,
  endpointHost,
  saving,
  autoSaveStatus,
  effectiveImportedCount,
  effortLabel,
  ping,
  savedModel,
  canTest,
  onRunConnectivityTest,
}: {
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly isFirstTimeView: boolean;
  readonly endpointLabel: string;
  readonly endpointHost: string | null;
  readonly saving: boolean;
  readonly autoSaveStatus: "idle" | "saving" | "saved" | "error";
  readonly effectiveImportedCount: number;
  readonly effortLabel: string;
  readonly ping: SilanModelPingState;
  readonly savedModel: ServerSettings["silanModel"];
  readonly canTest: boolean;
  readonly onRunConnectivityTest: () => void;
}) {
  const gt = useGT();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <img src={silanIconSmallUrl} alt="" className="size-8 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm leading-5 font-medium tracking-tight text-foreground">
            {title ??
              (isFirstTimeView ? (
                <T>Connect Silan's chat model</T>
              ) : (
                <>
                  <T>Primary chat endpoint</T> · {endpointLabel}
                </>
              ))}
          </div>
          {subtitle !== undefined ? (
            <div className="mt-0.5 truncate text-xs leading-4.5 text-muted-foreground">
              {subtitle}
            </div>
          ) : !isFirstTimeView ? (
            <div className="mt-0.5 truncate text-xs leading-4.5 text-muted-foreground">
              {endpointHost ? (
                <>
                  <span data-silan-mono="">{endpointHost}</span> ·{" "}
                </>
              ) : null}
              {saving || autoSaveStatus === "saving" ? gt("Saving…") : gt("Saved automatically")} ·{" "}
              {gt(
                "{count, plural, one {{count} model ready in composer} other {{count} models ready in composer}}",
                { count: effectiveImportedCount },
              )}{" "}
              · {gt("Thinking: {level}", { level: effortLabel })}
            </div>
          ) : null}
        </div>
      </div>

      {!isFirstTimeView || ping.status !== "idle" ? (
        <div className="ms-auto flex shrink-0 items-center gap-2.5 text-xs">
          {ping.status === "testing" ? (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground" role="status">
              <Spinner className="size-3" />
              <T>Testing…</T>
            </span>
          ) : ping.status === "connected" ? (
            <span
              className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground tabular-nums"
              role="status"
            >
              <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
              {gt("Connected · {t}s", { t: ping.seconds })}
            </span>
          ) : ping.status === "failed" ? (
            <span className="font-medium text-destructive-foreground" role="status">
              <T>Couldn't connect</T>
            </span>
          ) : savedModel !== null ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground">
              <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
              <T>Connected</T>
            </span>
          ) : null}

          {!isFirstTimeView ? (
            <button
              type="button"
              disabled={!canTest || ping.status === "testing" || saving}
              onClick={onRunConnectivityTest}
              className="inline-flex h-7 cursor-pointer items-center rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <T context="silan model">Test connection</T>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ModelFirstTimeSetupSection({
  id,
  draft,
  canEdit,
  canTest,
  saving,
  fetchingModels,
  verifyingManual,
  autoFocusApiKey,
  keyOptional,
  showUrlFieldInFirstTime,
  presetUrlDisplay,
  validationError,
  fetchError,
  modelPlaceholder,
  manualInputOpen,
  manualModelDraft,
  onSelectPreset,
  onOpenUrlEditor,
  onUpdateDraft,
  onRunConnectAndFetch,
  onManualModelDraftChange,
  onOpenManualInput,
  onVerifyAndUseManualModel,
}: {
  readonly id: string;
  readonly draft: SilanModelDraft;
  readonly canEdit: boolean;
  readonly canTest: boolean;
  readonly saving: boolean;
  readonly fetchingModels: boolean;
  readonly verifyingManual: boolean;
  readonly autoFocusApiKey: boolean;
  readonly keyOptional: boolean;
  readonly showUrlFieldInFirstTime: boolean;
  readonly presetUrlDisplay: string;
  readonly validationError: SilanModelValidationError | null;
  readonly fetchError: string | null;
  readonly modelPlaceholder: string;
  readonly manualInputOpen: boolean;
  readonly manualModelDraft: string;
  readonly onSelectPreset: (presetId: SilanModelPresetId) => void;
  readonly onOpenUrlEditor: () => void;
  readonly onUpdateDraft: (patch: Partial<SilanModelDraft>) => void;
  readonly onRunConnectAndFetch: () => void;
  readonly onManualModelDraftChange: (value: string) => void;
  readonly onOpenManualInput: () => void;
  readonly onVerifyAndUseManualModel: () => void;
}) {
  const gt = useGT();

  return (
    <div className="flex flex-col gap-3">
      <ModelPresetChips
        activePresetId={draft.preset}
        canEdit={canEdit}
        saving={saving}
        onSelectPreset={onSelectPreset}
      />

      {showUrlFieldInFirstTime ? (
        <div className="min-w-0">
          <label
            htmlFor={`${id}-base-url`}
            className="mb-1 block text-xs leading-4.5 text-muted-foreground"
          >
            <T context="silan model">Base URL</T>
          </label>
          <input
            id={`${id}-base-url`}
            data-silan-mono=""
            type="url"
            spellCheck={false}
            autoComplete="off"
            disabled={!canEdit || saving}
            aria-invalid={validationError === "invalidBaseUrl" ? true : undefined}
            placeholder="https://api.openai.com/v1"
            value={draft.baseUrl}
            onChange={(event) => onUpdateDraft({ baseUrl: event.currentTarget.value })}
            className="h-9 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
          />
        </div>
      ) : null}

      <div className="min-w-0">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
          <label htmlFor={`${id}-api-key`}>
            <T context="silan model">API key</T>
          </label>
          {!showUrlFieldInFirstTime && presetUrlDisplay ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>
                <T>Default</T>{" "}
                <span data-silan-mono="" className="text-foreground/80">
                  {presetUrlDisplay}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <InlineButton tone="default" disabled={!canEdit || saving} onClick={onOpenUrlEditor}>
                <T>Change URL ▸</T>
              </InlineButton>
            </span>
          ) : null}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            id={`${id}-api-key`}
            data-silan-mono=""
            type="password"
            autoFocus={autoFocusApiKey}
            spellCheck={false}
            autoComplete="off"
            disabled={!canEdit || saving}
            aria-invalid={validationError === "missingApiKey" ? true : undefined}
            placeholder={keyOptional ? gt("Optional for local server") : "sk-..."}
            value={draft.keyDraft}
            onChange={(event) =>
              onUpdateDraft({ keyDraft: event.currentTarget.value, clearKey: false })
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onRunConnectAndFetch();
              }
            }}
            className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
          />
          <button
            type="button"
            disabled={!canTest || fetchingModels || saving}
            onClick={onRunConnectAndFetch}
            className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-silan-action px-3.5 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
          >
            {fetchingModels ? (
              <Spinner className="size-3.5" />
            ) : (
              <KeyRoundIcon className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{fetchingModels ? <T>Connecting…</T> : <T>Connect & fetch models</T>}</span>
          </button>
        </div>
      </div>

      <ModelFetchErrorFallbackBox
        id={id}
        fetchError={fetchError}
        canEdit={canEdit}
        saving={saving}
        verifyingManual={verifyingManual}
        modelPlaceholder={modelPlaceholder}
        manualModelDraft={manualModelDraft}
        onManualModelDraftChange={onManualModelDraftChange}
        onVerifyAndUseManualModel={onVerifyAndUseManualModel}
      />

      {manualInputOpen && !fetchError ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-(--silan-protagonist-field-bg) p-2.5 ring-1 ring-inset ring-border">
          <label htmlFor={`${id}-direct-model`} className="sr-only">
            <T>Model</T>
          </label>
          <input
            id={`${id}-direct-model`}
            data-silan-mono=""
            type="text"
            spellCheck={false}
            autoComplete="off"
            disabled={!canEdit || saving || verifyingManual}
            placeholder={modelPlaceholder}
            value={manualModelDraft || draft.model}
            onChange={(event) => {
              onManualModelDraftChange(event.currentTarget.value);
              onUpdateDraft({ model: event.currentTarget.value });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onVerifyAndUseManualModel();
              }
            }}
            className="h-8 min-w-0 flex-1 rounded-md bg-background px-2.5 text-xs text-foreground ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground/65 focus:ring-primary disabled:opacity-50"
          />
          <Button
            type="button"
            size="xs"
            disabled={
              !canEdit ||
              saving ||
              verifyingManual ||
              (manualModelDraft.trim() || draft.model.trim()) === ""
            }
            onClick={onVerifyAndUseManualModel}
          >
            {verifyingManual ? <Spinner className="size-3" /> : null}
            {verifyingManual ? <T>Verifying…</T> : <T>Verify & use</T>}
          </Button>
        </div>
      ) : null}

      {!manualInputOpen ? (
        <div className="flex items-center justify-end text-xs leading-4.5">
          <InlineButton tone="default" disabled={!canEdit || saving} onClick={onOpenManualInput}>
            <T>+ Enter model ID directly</T>
          </InlineButton>
        </div>
      ) : null}
    </div>
  );
}
