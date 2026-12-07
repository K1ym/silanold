import { SilanReasoningEffort } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, RefreshCwIcon, SearchIcon, StarIcon } from "lucide-react";

import { ModelVendorIcon } from "../../../components/silan/ModelVendorIcon";
import { Button, InlineButton } from "../../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { Spinner } from "../../../components/ui/spinner";
import { cn } from "../../../lib/utils";
import {
  inferSilanModelCapabilities,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "../silanModelCard.logic";
import { ModelFetchErrorFallbackBox, ModelPresetChips } from "./ModelCardHeaderAndFirstTime";

export function ModelSummaryList({
  importedLayer1Models,
  defaultModel,
  canEdit,
  saving,
  onSetDefault,
}: {
  readonly importedLayer1Models: ReadonlyArray<string>;
  readonly defaultModel: string;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly onSetDefault: (modelId: string) => void;
}) {
  if (importedLayer1Models.length === 0) return null;

  return (
    <div
      data-silan-model-summary-list=""
      className="overflow-hidden rounded-xl bg-(--silan-protagonist-field-bg) ring-1 ring-inset ring-border"
    >
      <div className="divide-y divide-border/60">
        {importedLayer1Models.map((modelId) => {
          const isDefault = defaultModel === modelId;
          const caps = inferSilanModelCapabilities(modelId);
          return (
            <div
              key={modelId}
              className={cn(
                "flex min-h-9 items-center gap-2.5 px-3 py-1 text-xs",
                isDefault && "bg-accent/45",
              )}
            >
              <ModelVendorIcon modelId={modelId} className="size-3.5" />
              <span
                data-silan-mono=""
                className={cn(
                  "min-w-0 flex-1 truncate",
                  isDefault ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {modelId}
              </span>
              {caps.vision ? (
                <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                  <T context="model capability tag">Vision</T>
                </span>
              ) : null}
              {caps.thinking ? (
                <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                  <T context="model capability tag">Thinking</T>
                </span>
              ) : null}
              {isDefault ? (
                <span className="ms-1 inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                  <StarIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span>
                    <T>Default model</T>
                  </span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={!canEdit || saving}
                  onClick={() => onSetDefault(modelId)}
                  className="ms-1 shrink-0 cursor-pointer text-xs text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
                >
                  <T>Set as default</T>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ModelLayer2Section({
  id,
  draft,
  isSettingsMode,
  canEdit,
  canTest,
  saving,
  fetchingModels,
  verifyingManual,
  keyConfigured,
  keyOptional,
  validationError,
  fetchError,
  modelPlaceholder,
  pickerQuery,
  pickerModels,
  filteredPickerModels,
  selectedModels,
  manualInputOpen,
  manualModelDraft,
  efforts,
  showManualSaveButton,
  onSelectPreset,
  onUpdateDraft,
  onTryAutoSave,
  onRefreshList,
  onPickerQueryChange,
  onImportAll,
  onClearSelection,
  onToggleModel,
  onSetDefault,
  onManualModelDraftChange,
  onToggleManualInput,
  onAddManualModel,
  onVerifyAndUseManualModel,
  onSaveSettings,
}: {
  readonly id: string;
  readonly draft: SilanModelDraft;
  readonly isSettingsMode: boolean;
  readonly canEdit: boolean;
  readonly canTest: boolean;
  readonly saving: boolean;
  readonly fetchingModels: boolean;
  readonly verifyingManual: boolean;
  readonly keyConfigured: boolean;
  readonly keyOptional: boolean;
  readonly validationError: SilanModelValidationError | null;
  readonly fetchError: string | null;
  readonly modelPlaceholder: string;
  readonly pickerQuery: string;
  readonly pickerModels: ReadonlyArray<string>;
  readonly filteredPickerModels: ReadonlyArray<string>;
  readonly selectedModels: ReadonlyArray<string>;
  readonly manualInputOpen: boolean;
  readonly manualModelDraft: string;
  readonly efforts: Record<SilanReasoningEffort | "default", string>;
  readonly showManualSaveButton: boolean;
  readonly onSelectPreset: (presetId: SilanModelPresetId) => void;
  readonly onUpdateDraft: (
    patch: Partial<SilanModelDraft>,
    options?: { readonly immediateSave?: boolean },
  ) => void;
  readonly onTryAutoSave: () => void;
  readonly onRefreshList: () => void;
  readonly onPickerQueryChange: (value: string) => void;
  readonly onImportAll: () => void;
  readonly onClearSelection: () => void;
  readonly onToggleModel: (modelId: string) => void;
  readonly onSetDefault: (modelId: string) => void;
  readonly onManualModelDraftChange: (value: string) => void;
  readonly onToggleManualInput: () => void;
  readonly onAddManualModel: () => void;
  readonly onVerifyAndUseManualModel: () => void;
  readonly onSaveSettings?: (() => void) | undefined;
}) {
  const gt = useGT();

  return (
    <div data-silan-model-layer2="" className="flex flex-col gap-3">
      <ModelPresetChips
        activePresetId={draft.preset}
        canEdit={canEdit}
        saving={saving}
        onSelectPreset={onSelectPreset}
      />

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1.15fr_1fr]">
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
            onBlur={onTryAutoSave}
            className="h-9 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
          />
        </div>

        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
            <label htmlFor={`${id}-api-key`}>
              <T context="silan model">API key</T>
            </label>
            {keyConfigured ? (
              <InlineButton
                tone="muted"
                disabled={!canEdit || saving}
                onClick={() =>
                  onUpdateDraft(
                    { clearKey: !draft.clearKey, keyDraft: "" },
                    { immediateSave: true },
                  )
                }
              >
                {draft.clearKey ? <T>Keep key</T> : <T>Saved · Clear</T>}
              </InlineButton>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              id={`${id}-api-key`}
              data-silan-mono=""
              type="password"
              spellCheck={false}
              autoComplete="off"
              disabled={!canEdit || saving}
              aria-invalid={validationError === "missingApiKey" ? true : undefined}
              placeholder={
                draft.clearKey
                  ? gt("Will be cleared on save")
                  : keyConfigured
                    ? gt("Key is set")
                    : keyOptional
                      ? gt("Optional for local server")
                      : "sk-..."
              }
              value={draft.keyDraft}
              onChange={(event) =>
                onUpdateDraft({ keyDraft: event.currentTarget.value, clearKey: false })
              }
              onBlur={() => {
                if (draft.keyDraft.trim()) onTryAutoSave();
              }}
              className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
            />
            <button
              type="button"
              disabled={!canTest || fetchingModels || saving}
              onClick={onRefreshList}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-(--silan-protagonist-field-bg) px-3 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {fetchingModels ? (
                <Spinner className="size-3" />
              ) : (
                <RefreshCwIcon className="size-3.25 shrink-0" aria-hidden="true" />
              )}
              <span>{fetchingModels ? <T>Fetching…</T> : <T>Refresh list</T>}</span>
            </button>
          </div>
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

      <div
        data-silan-model-picker=""
        className="overflow-hidden rounded-xl bg-(--silan-protagonist-field-bg) ring-1 ring-inset ring-border"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
            <SearchIcon className="size-3.25 shrink-0" aria-hidden="true" />
            <input
              type="text"
              value={pickerQuery}
              onChange={(event) => onPickerQueryChange(event.currentTarget.value)}
              placeholder={gt("Filter models")}
              aria-label={gt("Search fetched models")}
              disabled={pickerModels.length === 0}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/80 disabled:opacity-60"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2.5 text-xs">
            <span data-silan-mono="" className="text-2xs text-muted-foreground tabular-nums">
              {selectedModels.length} / {pickerModels.length}
            </span>
            <InlineButton
              tone="default"
              disabled={!canEdit || saving || pickerModels.length === 0}
              onClick={onImportAll}
            >
              <T>Import all</T>
            </InlineButton>
            <InlineButton
              tone="muted"
              disabled={!canEdit || saving || selectedModels.length === 0}
              onClick={onClearSelection}
            >
              <T>Clear</T>
            </InlineButton>
          </div>
        </div>

        {pickerModels.length > 0 ? (
          <div className="max-h-48 overflow-y-auto divide-y divide-border/55">
            {filteredPickerModels.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                <T>No models match this filter.</T>
              </div>
            ) : (
              filteredPickerModels.map((modelId) => {
                const checked = selectedModels.includes(modelId);
                const isDefault = draft.model.trim() === modelId;
                const caps = inferSilanModelCapabilities(modelId);
                return (
                  <div
                    key={modelId}
                    data-checked={checked ? "true" : undefined}
                    className={cn(
                      "flex min-h-9 items-center gap-2 px-3 py-1 text-xs transition-colors",
                      checked ? "bg-accent/55" : "hover:bg-silan-row/55",
                    )}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      aria-label={modelId}
                      disabled={!canEdit || saving}
                      onClick={() => onToggleModel(modelId)}
                      className={cn(
                        "grid size-4 shrink-0 cursor-pointer place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                        checked
                          ? "bg-silan-action text-silan-action-foreground"
                          : "ring-1 ring-inset ring-input hover:ring-foreground/40",
                      )}
                    >
                      {checked ? <CheckIcon className="size-3" strokeWidth={2.25} /> : null}
                    </button>
                    <ModelVendorIcon modelId={modelId} className="size-3.5" />
                    <button
                      type="button"
                      disabled={!canEdit || saving}
                      onClick={() => onToggleModel(modelId)}
                      className="min-w-0 flex-1 cursor-pointer truncate text-left focus-visible:outline-none disabled:pointer-events-none"
                    >
                      <span
                        data-silan-mono=""
                        className={cn(
                          "truncate text-xs",
                          checked ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {modelId}
                      </span>
                    </button>
                    {caps.vision ? (
                      <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                        <T context="model capability tag">Vision</T>
                      </span>
                    ) : null}
                    {caps.thinking ? (
                      <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                        <T context="model capability tag">Thinking</T>
                      </span>
                    ) : null}
                    {isDefault ? (
                      <span className="ms-1 inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-primary">
                        <StarIcon className="size-3 shrink-0" aria-hidden="true" />
                        <span>
                          <T>Default model</T>
                        </span>
                      </span>
                    ) : checked ? (
                      <button
                        type="button"
                        disabled={!canEdit || saving}
                        onClick={() => onSetDefault(modelId)}
                        className="ms-1 shrink-0 cursor-pointer text-2xs text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
                      >
                        <T>Set as default</T>
                      </button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        ) : null}

        {manualInputOpen ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3 py-2">
            <label htmlFor={`${id}-manual-model`} className="sr-only">
              <T>Model</T>
            </label>
            <input
              id={`${id}-manual-model`}
              data-silan-mono=""
              type="text"
              spellCheck={false}
              autoComplete="off"
              disabled={!canEdit || saving}
              aria-invalid={validationError === "missingModel" ? true : undefined}
              placeholder={modelPlaceholder}
              value={manualModelDraft}
              onChange={(event) => onManualModelDraftChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onAddManualModel();
                }
              }}
              className="h-7.5 min-w-0 flex-1 rounded-md bg-background px-2.5 text-xs text-foreground ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground/65 aria-invalid:ring-destructive disabled:opacity-50"
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canEdit || saving || manualModelDraft.trim() === ""}
              onClick={onAddManualModel}
            >
              <T>Add model</T>
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-silan-mist px-3 py-2 text-xs text-muted-foreground">
          <InlineButton tone="default" disabled={!canEdit || saving} onClick={onToggleManualInput}>
            <T>+ Enter model ID</T>
          </InlineButton>
          {showManualSaveButton && onSaveSettings ? (
            <Button type="button" size="sm" disabled={!canEdit || saving} onClick={onSaveSettings}>
              {saving ? <T>Saving…</T> : <T>Save</T>}
            </Button>
          ) : null}
        </div>
      </div>

      {isSettingsMode ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
          <div className="min-w-0 flex-1 text-sm leading-5 font-medium text-foreground">
            <T>Default thinking effort</T>
          </div>
          <Select
            items={efforts}
            value={draft.effort}
            disabled={!canEdit || saving}
            onValueChange={(value) =>
              value && onUpdateDraft({ effort: value }, { immediateSave: true })
            }
          >
            <SelectTrigger size="sm" className="w-auto min-w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {(["default", ...SilanReasoningEffort.literals] as const).map((value) => (
                <SelectItem key={value} value={value}>
                  {efforts[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
