import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  type EnvironmentId,
  type ServerSettings,
  type SilanModelProtocol,
  type SilanModelSettingsWrite,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ModelAdvancedSection, ModelLayer2Toggle } from "./modelCard/ModelAdvancedSection";
import {
  ModelCardHeader,
  ModelFirstTimeSetupSection,
} from "./modelCard/ModelCardHeaderAndFirstTime";
import { ModelLayer2Section, ModelSummaryList } from "./modelCard/ModelPickerSection";
import { SilanModelEffortLinearGauges } from "./modelCard/SilanModelEffortLinearGauges";
import {
  applySilanModelPreset,
  buildSilanModelPickerList,
  canReuseSavedSilanApiKey,
  formatEndpointDisplay,
  formatModelTestSeconds,
  formatSilanModelSummary,
  formatSilanProtocolLabel,
  pickAutoDefaultSilanModel,
  recommendSilanChatModels,
  requiresSilanApiKey,
  resolveSilanModelDraft,
  sanitizeModelTestError,
  selectAllSilanModels,
  setDefaultSilanModel,
  SILAN_MODEL_PRESETS,
  silanRunBudgetMinutes,
  toggleSelectedSilanModel,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import { describeSilanModelProbeFailure } from "./silanModelProbeError.logic";
import "./silanOnboarding.css";

export type SilanModelPingState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "connected"; readonly seconds: string }
  | { readonly status: "failed"; readonly detail: string };

export interface SilanModelCardProps {
  /** `"settings"` renders the 3-layer progressive disclosure card; `"picker"` renders the streamlined onboarding Layer 1 + on-demand Layer 2 card. */
  readonly mode: "onboarding" | "settings" | "picker";
  readonly environmentId: EnvironmentId;
  readonly savedModel: ServerSettings["silanModel"];
  readonly draft: SilanModelDraft;
  readonly onDraftChange: (
    next: SilanModelDraft,
    options?: { readonly immediateSave?: boolean },
  ) => void;
  readonly validationError: SilanModelValidationError | null;
  readonly onValidationErrorChange: (error: SilanModelValidationError | null) => void;
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly showProtocol?: boolean;
  readonly showAdvanced?: boolean;
  readonly autoFocusApiKey?: boolean;
  readonly onPingChange?: (ping: SilanModelPingState) => void;
  readonly saving?: boolean;
  readonly autoSaveStatus?: "idle" | "saving" | "saved" | "error";
  readonly onAutoSave?: (value: SilanModelSettingsWrite) => Promise<boolean> | void;
  readonly onSaveSettings?: () => void;
  readonly onResetToFallback?: () => void;
  readonly className?: string;
}

export function SilanModelCard({
  mode,
  environmentId,
  savedModel,
  draft,
  onDraftChange,
  validationError,
  onValidationErrorChange,
  title,
  subtitle,
  showProtocol,
  showAdvanced,
  autoFocusApiKey = false,
  onPingChange,
  saving = false,
  autoSaveStatus = "idle",
  onAutoSave,
  onSaveSettings,
  onResetToFallback,
  className,
}: SilanModelCardProps) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const canEdit = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const canTest = useAtomValue(serverEnvironment.listSilanModels.permissionAtom(environmentId));
  const keyConfigured = savedModel !== null && savedModel.apiKey !== "";
  const isConfigured =
    savedModel !== null || (draft.model.trim() !== "" && draft.models.length > 0);

  const [ping, setPing] = useState<SilanModelPingState>({ status: "idle" });
  const [fetchingModels, setFetchingModels] = useState(false);
  const [verifyingManual, setVerifyingManual] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<ReadonlyArray<string>>([]);
  const [pickerQuery, setPickerQuery] = useState("");
  const [layer2Open, setLayer2Open] = useState(false);
  const [layer3Open, setLayer3Open] = useState(false);
  const [urlEditorOpen, setUrlEditorOpen] = useState(() => draft.preset === "custom");
  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState("");
  const testingRef = useRef(false);
  const fetchingRef = useRef(false);

  const selectedModels = draft.models;
  const isSettingsMode = mode === "settings";
  const resolvedShowAdvanced = showAdvanced ?? isSettingsMode;
  const resolvedShowProtocol = showProtocol ?? isSettingsMode;

  const updatePing = (next: SilanModelPingState) => {
    setPing(next);
    onPingChange?.(next);
  };

  const commitDraft = (next: SilanModelDraft, options?: { readonly immediateSave?: boolean }) => {
    onValidationErrorChange(null);
    setFetchError(null);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    onDraftChange(next, options);
  };

  const updateDraft = (
    patch: Partial<SilanModelDraft>,
    options?: { readonly immediateSave?: boolean },
  ) => {
    commitDraft({ ...draft, ...patch }, options);
  };

  const tryAutoSaveDraft = async (nextDraft: SilanModelDraft): Promise<boolean> => {
    if (!onAutoSave) return false;
    const resolution = resolveSilanModelDraft(nextDraft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") return false;
    const ok = await onAutoSave(resolution.value);
    return ok !== false;
  };

  const handlePresetClick = (presetId: SilanModelPresetId) => {
    onValidationErrorChange(null);
    setFetchError(null);
    setDiscoveredModels([]);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    if (presetId === "custom") {
      setUrlEditorOpen(true);
    } else {
      setUrlEditorOpen(false);
    }
    const nextDraft = applySilanModelPreset(draft, presetId);
    onDraftChange(nextDraft, { immediateSave: false });
  };

  const handleProtocolClick = (protocol: SilanModelProtocol) => {
    if (draft.protocol === protocol) return;
    updateDraft({ protocol }, { immediateSave: true });
  };

  const resolveListModelsApiKey = (
    baseUrl: string,
  ):
    | { readonly ok: true; readonly apiKey?: string | null; readonly rawKey: string }
    | { readonly ok: false } => {
    const typedKey = draft.keyDraft.trim();
    if (draft.clearKey) {
      return { ok: true, apiKey: null, rawKey: "" };
    }
    if (typedKey !== "") {
      return { ok: true, apiKey: typedKey, rawKey: typedKey };
    }
    if (canReuseSavedSilanApiKey(savedModel, baseUrl, draft.clearKey)) {
      return { ok: true, rawKey: "" };
    }
    if (requiresSilanApiKey(baseUrl)) {
      return { ok: false };
    }
    return { ok: true, apiKey: null, rawKey: "" };
  };

  const runConnectAndFetch = async (options?: { readonly expandPickerOnSuccess?: boolean }) => {
    if (fetchingRef.current || !canTest) return;
    const baseUrl = draft.baseUrl.trim();
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        onValidationErrorChange("invalidBaseUrl");
        setUrlEditorOpen(true);
        return;
      }
    } catch {
      onValidationErrorChange("invalidBaseUrl");
      setUrlEditorOpen(true);
      return;
    }

    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    fetchingRef.current = true;
    setFetchingModels(true);
    setFetchError(null);
    const startedAt = Date.now();
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.listSilanModels,
      {
        environmentId,
        input: {
          protocol: draft.protocol,
          baseUrl,
          ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
        },
      },
      { reportFailure: false },
    );
    fetchingRef.current = false;
    setFetchingModels(false);

    if (result._tag === "Success") {
      const ids = result.value.models.map((entry) => entry.id);
      setDiscoveredModels(ids);
      setPickerQuery("");
      updatePing({
        status: "connected",
        seconds: formatModelTestSeconds(Date.now() - startedAt),
      });
      if (ids.length === 0) {
        setFetchError(gt("Endpoint returned no models. Enter a model ID below to verify and use."));
        setManualInputOpen(true);
        return;
      }

      const chosenDefault = pickAutoDefaultSilanModel(ids, draft.preset, draft.model);
      if (!chosenDefault) {
        // Long lists with no recognizable chat model: let the user choose instead of guessing.
        setLayer2Open(true);
        return;
      }
      const nextSelected =
        selectedModels.length > 0
          ? setDefaultSilanModel(selectedModels, chosenDefault)
          : setDefaultSilanModel([], chosenDefault);
      const nextDraft: SilanModelDraft = {
        ...draft,
        model: nextSelected.defaultModel,
        models: nextSelected.selectedModels,
      };
      onDraftChange(nextDraft, { immediateSave: false });
      await tryAutoSaveDraft(nextDraft);
      if (options?.expandPickerOnSuccess) {
        setLayer2Open(true);
      }
      return;
    }

    const detail = describeSilanModelProbeFailure(
      sanitizeModelTestError(formatEnvironmentQueryError(result.cause), keyResolution.rawKey),
      {},
      m,
    );
    setFetchError(detail);
    setManualInputOpen(true);
    if (!manualModelDraft.trim() && draft.model.trim()) {
      setManualModelDraft(draft.model.trim());
    }
  };

  const runVerifyAndUseManualModel = async (candidateOverride?: string) => {
    const candidate = (candidateOverride ?? (manualModelDraft.trim() || draft.model.trim())).trim();
    if (!candidate) {
      onValidationErrorChange("missingModel");
      return;
    }
    const baseUrl = draft.baseUrl.trim();
    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    const nextSelection = setDefaultSilanModel(selectedModels, candidate);
    const nextDraft: SilanModelDraft = {
      ...draft,
      model: nextSelection.defaultModel,
      models: nextSelection.selectedModels,
    };

    if (canTest) {
      setVerifyingManual(true);
      const startedAt = Date.now();
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.listSilanModels,
        {
          environmentId,
          input: {
            protocol: draft.protocol,
            baseUrl,
            ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
            testModel: candidate,
          },
        },
        { reportFailure: false },
      );
      setVerifyingManual(false);

      if (result._tag === "Success") {
        if (result.value.models.length > 0) {
          setDiscoveredModels(result.value.models.map((entry) => entry.id));
        }
        setFetchError(null);
        setManualModelDraft("");
        setManualInputOpen(false);
        updatePing({
          status: "connected",
          seconds: formatModelTestSeconds(Date.now() - startedAt),
        });
        onDraftChange(nextDraft, { immediateSave: false });
        await tryAutoSaveDraft(nextDraft);
        return;
      }

      const detail = describeSilanModelProbeFailure(
        sanitizeModelTestError(formatEnvironmentQueryError(result.cause), keyResolution.rawKey),
        { modelId: candidate },
        m,
      );
      updatePing({ status: "failed", detail });
      setFetchError(detail);
      return;
    }

    setFetchError(null);
    setManualModelDraft("");
    setManualInputOpen(false);
    onDraftChange(nextDraft, { immediateSave: true });
  };

  const runConnectivityTest = async () => {
    if (testingRef.current || !canTest) return;
    const resolution = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      onValidationErrorChange(resolution.kind === "invalid" ? resolution.error : "missingModel");
      return;
    }

    const baseUrl = draft.baseUrl.trim();
    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    testingRef.current = true;
    updatePing({ status: "testing" });
    const startedAt = Date.now();
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.listSilanModels,
      {
        environmentId,
        input: {
          protocol: draft.protocol,
          baseUrl,
          ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
          testModel: draft.model.trim(),
        },
      },
      { reportFailure: false },
    );
    testingRef.current = false;

    if (result._tag === "Success") {
      if (result.value.models.length > 0) {
        setDiscoveredModels(result.value.models.map((entry) => entry.id));
      }
      setFetchError(null);
      updatePing({
        status: "connected",
        seconds: formatModelTestSeconds(Date.now() - startedAt),
      });
      return;
    }

    const detail = describeSilanModelProbeFailure(
      sanitizeModelTestError(formatEnvironmentQueryError(result.cause), keyResolution.rawKey),
      { modelId: draft.model.trim() },
      m,
    );
    updatePing({ status: "failed", detail });
  };

  const activePreset = SILAN_MODEL_PRESETS.find((preset) => preset.id === draft.preset);
  const modelPlaceholder = activePreset?.suggestedModel || "gpt-6.2-sol";
  const keyOptional = !requiresSilanApiKey(draft.baseUrl);
  const efforts: Record<SilanReasoningEffort | "default", string> = {
    default: gt("Model default"),
    none: gt("None"),
    minimal: gt("Minimal"),
    low: gt("Low"),
    medium: gt("Medium"),
    high: gt("High"),
    xhigh: gt("Extra high"),
  };

  const validationMessage = (() => {
    switch (validationError) {
      case "invalidBaseUrl":
        return gt("Enter an HTTP or HTTPS base URL.");
      case "missingModel":
        return gt("Enter a model ID.");
      case "missingApiKey":
        return gt("Enter an API key.");
      case "invalidTokenLimits":
        return gt("Context window and max output must be positive integers.");
      case "invalidTimeout":
        return gt("Response timeout must be between {min} and {max} seconds.", {
          min: SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
          max: SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
        });
      case null:
        return null;
    }
  })();

  const budgetMinutes = silanRunBudgetMinutes(draft.firstOutputTimeoutSeconds);

  const recommendedModels = recommendSilanChatModels(discoveredModels, draft.preset);
  const pickerModels = buildSilanModelPickerList({
    recommendedModels,
    fetchedModels: discoveredModels,
    selectedModels,
    defaultModel: draft.model,
  });
  const normalizedPickerQuery = pickerQuery.trim().toLowerCase();
  const filteredPickerModels = normalizedPickerQuery
    ? pickerModels.filter((modelId) => modelId.toLowerCase().includes(normalizedPickerQuery))
    : pickerModels;

  const importedLayer1Models = buildSilanModelPickerList({
    fetchedModels: [],
    selectedModels,
    defaultModel: draft.model,
  });

  const summaryInfo = formatSilanModelSummary(
    {
      preset: draft.preset,
      baseUrl: draft.baseUrl,
      model: draft.model.trim() || modelPlaceholder,
    },
    m,
  );
  const hostDisplay =
    formatEndpointDisplay(draft.baseUrl, false) ||
    summaryInfo?.providerLabel ||
    gt("OpenAI-compatible");
  const presetUrlDisplay = formatEndpointDisplay(draft.baseUrl, true);

  const handleToggleModel = (modelId: string) => {
    const next = toggleSelectedSilanModel(selectedModels, modelId, draft.model);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
  };

  const handleImportAll = () => {
    const next = selectAllSilanModels(
      filteredPickerModels.length > 0 ? filteredPickerModels : pickerModels,
      draft.model,
    );
    updateDraft(
      {
        models: next.selectedModels,
        ...(next.defaultModel ? { model: next.defaultModel } : {}),
      },
      { immediateSave: true },
    );
  };

  const handleClearSelection = () => {
    updateDraft({ models: [] }, { immediateSave: false });
  };

  const handleSetDefault = (modelId: string) => {
    const next = setDefaultSilanModel(selectedModels, modelId);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
  };

  const handleAddManualModel = () => {
    const trimmed = manualModelDraft.trim();
    if (!trimmed) return;
    if (canTest) {
      void runVerifyAndUseManualModel(trimmed);
      return;
    }
    const next = setDefaultSilanModel(selectedModels, trimmed);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
    setManualModelDraft("");
    setManualInputOpen(false);
  };

  const effectiveImportedCount =
    selectedModels.length > 0 ? selectedModels.length : draft.model.trim() ? 1 : 0;

  const isFirstTimeView = !isConfigured;
  const showUrlFieldInFirstTime =
    urlEditorOpen || draft.preset === "custom" || validationError === "invalidBaseUrl";
  const showLayer2 = isSettingsMode
    ? layer2Open || (draft.preset === "custom" && isFirstTimeView)
    : layer2Open;

  const protocolSummaryLabel = formatSilanProtocolLabel(draft.protocol);
  const contextWindowSummary = draft.contextWindow.trim()
    ? `${Math.round(Number(draft.contextWindow) / 1000) || draft.contextWindow}K`
    : "128K";

  return (
    <div
      data-silan-model-card={mode}
      className={cn(
        "flex flex-col gap-3.5 rounded-xl bg-(--silan-protagonist-bg) px-4.5 py-4 ring-1 ring-inset ring-(--silan-protagonist-border) sm:px-5 sm:py-4.5",
        className,
      )}
    >
      <ModelCardHeader
        title={title}
        subtitle={subtitle}
        isFirstTimeView={isFirstTimeView}
        hostDisplay={hostDisplay}
        saving={saving}
        autoSaveStatus={autoSaveStatus}
        effectiveImportedCount={effectiveImportedCount}
        effortLabel={efforts[draft.effort]}
        ping={ping}
        savedModel={savedModel}
        canTest={canTest}
        onRunConnectivityTest={() => void runConnectivityTest()}
      />

      {isFirstTimeView ? (
        <ModelFirstTimeSetupSection
          id={id}
          draft={draft}
          canEdit={canEdit}
          canTest={canTest}
          saving={saving}
          fetchingModels={fetchingModels}
          verifyingManual={verifyingManual}
          autoFocusApiKey={autoFocusApiKey}
          keyOptional={keyOptional}
          showUrlFieldInFirstTime={showUrlFieldInFirstTime}
          presetUrlDisplay={presetUrlDisplay}
          validationError={validationError}
          fetchError={fetchError}
          modelPlaceholder={modelPlaceholder}
          manualInputOpen={manualInputOpen}
          manualModelDraft={manualModelDraft}
          onSelectPreset={handlePresetClick}
          onOpenUrlEditor={() => setUrlEditorOpen(true)}
          onUpdateDraft={updateDraft}
          onRunConnectAndFetch={() => void runConnectAndFetch()}
          onManualModelDraftChange={setManualModelDraft}
          onOpenManualInput={() => {
            setManualInputOpen(true);
            setManualModelDraft(draft.model);
          }}
          onVerifyAndUseManualModel={() => void runVerifyAndUseManualModel()}
        />
      ) : (
        <>
          {!showLayer2 ? (
            <>
              <ModelSummaryList
                importedLayer1Models={importedLayer1Models}
                defaultModel={draft.model.trim()}
                canEdit={canEdit}
                saving={saving}
                onSetDefault={handleSetDefault}
              />
              {isSettingsMode ? (
                <SilanModelEffortLinearGauges
                  mode="silan"
                  modelId={draft.model.trim() || modelPlaceholder}
                  modelTitle={draft.model.trim() || undefined}
                  effort={draft.effort}
                  disabled={!canEdit || saving}
                  onEffortChange={(effort) => updateDraft({ effort }, { immediateSave: true })}
                />
              ) : null}
            </>
          ) : (
            <ModelLayer2Section
              id={id}
              draft={draft}
              isSettingsMode={isSettingsMode}
              canEdit={canEdit}
              canTest={canTest}
              saving={saving}
              fetchingModels={fetchingModels}
              verifyingManual={verifyingManual}
              keyConfigured={keyConfigured}
              keyOptional={keyOptional}
              validationError={validationError}
              fetchError={fetchError}
              modelPlaceholder={modelPlaceholder}
              pickerQuery={pickerQuery}
              pickerModels={pickerModels}
              recommendedModels={recommendedModels}
              filteredPickerModels={filteredPickerModels}
              selectedModels={selectedModels}
              manualInputOpen={manualInputOpen}
              manualModelDraft={manualModelDraft}
              showManualSaveButton={Boolean(onSaveSettings && !onAutoSave)}
              onSelectPreset={handlePresetClick}
              onUpdateDraft={updateDraft}
              onTryAutoSave={() => void tryAutoSaveDraft(draft)}
              onRefreshList={() => void runConnectAndFetch({ expandPickerOnSuccess: true })}
              onPickerQueryChange={setPickerQuery}
              onImportAll={handleImportAll}
              onClearSelection={handleClearSelection}
              onToggleModel={handleToggleModel}
              onSetDefault={handleSetDefault}
              onManualModelDraftChange={setManualModelDraft}
              onToggleManualInput={() => setManualInputOpen((open) => !open)}
              onAddManualModel={handleAddManualModel}
              onVerifyAndUseManualModel={() => void runVerifyAndUseManualModel()}
              onSaveSettings={onSaveSettings}
            />
          )}

          <ModelLayer2Toggle
            showLayer2={showLayer2}
            isSettingsMode={isSettingsMode}
            onToggle={() => setLayer2Open((open) => !open)}
          />

          {resolvedShowAdvanced ? (
            <ModelAdvancedSection
              id={id}
              draft={draft}
              savedModel={savedModel}
              layer3Open={layer3Open}
              resolvedShowProtocol={resolvedShowProtocol}
              protocolSummaryLabel={protocolSummaryLabel}
              contextWindowSummary={contextWindowSummary}
              budgetMinutes={budgetMinutes}
              canEdit={canEdit}
              saving={saving}
              onToggleLayer3={() => setLayer3Open((open) => !open)}
              onSelectProtocol={handleProtocolClick}
              onUpdateDraft={updateDraft}
              onTryAutoSave={() => void tryAutoSaveDraft(draft)}
              onResetToFallback={onResetToFallback}
            />
          ) : null}
        </>
      )}

      {ping.status === "failed" && !fetchError && ping.detail ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {ping.detail}
        </p>
      ) : null}

      {validationMessage ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {validationMessage}
        </p>
      ) : null}
    </div>
  );
}
