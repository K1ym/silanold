import { useAtomValue } from "@effect/atom-react";
import { silanModelConfigured } from "@t3tools/client-runtime/state/silan";
import {
  type EnvironmentId,
  type ServerConfig,
  type SilanModelSettingsWrite,
} from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { CodingProviderSetupCard } from "../../components/silan/CodingProviderSetupCard";
import { buildCodingProviderSetupRows } from "../../components/silan/CodingProviderSetupCard.logic";
import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { isElectron } from "../../env";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { completeOnboarding } from "../../onboarding/firstRun";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildLocalEngineModelWrite,
  isLoopbackBrowserLocation,
  probeLocalOpenAiEngines,
  shouldProbeLocalEngines,
  type DetectedLocalEngine,
} from "../chat/silanFirstRunInlineCard.logic";
import { SilanModelCard } from "./SilanModelCard";
import {
  SilanDetectedLocalEnginesStrip,
  SilanLanguageSwitch,
  SilanOnboardingConnectStrip,
  SilanOnboardingCover,
  SilanOnboardingSpine,
} from "./SilanOnboardingCoverAndSpine";
import {
  createInitialSilanModelDraft,
  detectSilanModelPreset,
  resolveSilanModelDraft,
  type SilanModelDraft,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import {
  resolveSilanOnboardingPrimaryAction,
  resolveSilanOnboardingSetupState,
  resolveWelcomeReturnTarget,
  shouldEscapeExitSilanOnboarding,
  syncSilanOnboardingDraftFromServer,
} from "./silanOnboarding.logic";
import "./silanOnboarding.css";

export function SilanOnboardingPage({
  environmentId,
  initialStep = "cover",
  returnTo,
  onDone,
  onExit,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialStep?: "cover" | "setup";
  readonly returnTo?: string | undefined;
  readonly onDone: () => void | Promise<void>;
  readonly onExit?: (href: string) => void | Promise<void>;
}) {
  const locale = useLocale();
  const onboardingCompletedAt = useClientSettings((settings) => settings.onboardingCompletedAt);
  const { environments } = useEnvironments();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const alreadyConfigured =
    onboardingCompletedAt !== null ||
    (serverConfig !== null &&
      (silanModelConfigured(serverConfig) || serverConfig.settings.silanModel !== null));
  const [step, setStep] = useState<"cover" | "setup">(initialStep);
  const [connectMachineOpen, setConnectMachineOpen] = useState(false);
  const [connectMachineError, setConnectMachineError] = useState<string | null>(null);
  const returnTarget = resolveWelcomeReturnTarget({ alreadyConfigured, returnTo, step });

  const handleExit = () => {
    if (onExit) {
      return onExit(returnTarget.exitHref);
    }
    return onDone();
  };

  const handleComplete = () => {
    if (returnTarget.completeHref !== "/" && onExit) {
      return onExit(returnTarget.completeHref);
    }
    return onDone();
  };

  const handleEscapeKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    const targetInsideOverlay =
      event.target instanceof Element &&
      event.target.closest('[role="dialog"], [data-slot$="popup"]') !== null;
    if (
      !shouldEscapeExitSilanOnboarding({
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        canEscapeExit: returnTarget.canEscapeExit,
        connectMachineOpen,
        targetInsideOverlay,
      })
    ) {
      return;
    }
    event.preventDefault();
    void Promise.resolve(handleExit());
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape shortcut exits re-opened onboarding
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      handleEscapeKeyDown(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const isChinese = locale.toLowerCase().startsWith("zh");
  const switchLanguage = (nextLocale: "zh" | "en") => {
    void persistClientSettingsUpdate((current) => ({ ...current, language: nextLocale })).catch(
      () => undefined,
    );
  };

  const openConnectComputers = () => {
    setConnectMachineError(null);
    setConnectMachineOpen(true);
  };

  return (
    <>
      {step === "cover" ? (
        <SilanOnboardingCover
          isChinese={isChinese}
          showReturnToSettings={returnTarget.showReturnToSettings}
          onSwitchLanguage={switchLanguage}
          onStart={() => setStep("setup")}
          onOpenConnectComputers={openConnectComputers}
          onExit={() => void handleExit()}
        />
      ) : (
        <SilanOnboardingSetupStep
          key={environmentId}
          environmentId={environmentId}
          serverConfig={serverConfig}
          isChinese={isChinese}
          showReturnToSettings={returnTarget.showReturnToSettings}
          onSwitchLanguage={switchLanguage}
          onOpenConnectComputers={openConnectComputers}
          onBack={() => setStep("cover")}
          onExitToSettings={returnTarget.showReturnToSettings ? handleExit : undefined}
          onDone={handleComplete}
        />
      )}

      {connectMachineOpen ? (
        <AddEnvironmentDialog
          open
          showTrigger={false}
          routeTarget={null}
          error={connectMachineError}
          savedEnvironments={environments}
          onOpenChange={setConnectMachineOpen}
          onErrorChange={setConnectMachineError}
        />
      ) : null}
    </>
  );
}

function SilanOnboardingSetupStep({
  environmentId,
  serverConfig,
  isChinese,
  showReturnToSettings,
  onSwitchLanguage,
  onOpenConnectComputers,
  onBack,
  onExitToSettings,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: ServerConfig | null;
  readonly isChinese: boolean;
  readonly showReturnToSettings: boolean;
  readonly onSwitchLanguage: (locale: "zh" | "en") => void;
  readonly onOpenConnectComputers: () => void;
  readonly onBack: () => void;
  readonly onExitToSettings?: (() => void | Promise<void>) | undefined;
  readonly onDone: () => void | Promise<void>;
}) {
  const gt = useGT();
  const primaryHintId = useId();
  const { environments } = useEnvironments();

  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateSilanModel = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const canSaveModel = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider statuses when entering the setup step
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  const savedModel = serverConfig?.settings.silanModel ?? null;
  const activeEnvironment = environments.find((env) => env.environmentId === environmentId);
  const isLocalEnvironment =
    activeEnvironment === undefined
      ? false
      : !activeEnvironment.relayManaged &&
        (activeEnvironment.entry?.target?._tag === "PrimaryConnectionTarget" ||
          (activeEnvironment.entry?.target !== undefined &&
            isDesktopLocalConnectionTarget(activeEnvironment.entry.target)));
  const canProbeLocal = shouldProbeLocalEngines({
    modelConfigured: savedModel !== null,
    isLocalEnvironment,
    isLoopbackOrigin: isLoopbackBrowserLocation(
      typeof window !== "undefined" ? window.location : null,
      isElectron,
    ),
  });
  const [detectedLocalEngines, setDetectedLocalEngines] = useState<
    ReadonlyArray<DetectedLocalEngine>
  >([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes local Ollama and LM Studio endpoints once when opening setup without a saved model
  useEffect(() => {
    if (!canProbeLocal) return;
    const controller = new AbortController();
    let active = true;
    void probeLocalOpenAiEngines({ signal: controller.signal }).then((found) => {
      if (active) setDetectedLocalEngines(found);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [canProbeLocal]);

  const serializedSavedModel = JSON.stringify(savedModel);
  const [prevSerializedSavedModel, setPrevSerializedSavedModel] = useState(serializedSavedModel);
  const [hasLocalEdits, setHasLocalEdits] = useState(false);
  const [draft, setDraft] = useState<SilanModelDraft>(() =>
    createInitialSilanModelDraft(savedModel),
  );
  const [validationError, setValidationError] = useState<SilanModelValidationError | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoSavedModel, setAutoSavedModel] = useState<boolean>(false);
  const [toolsToggleOverride, setToolsToggleOverride] = useState<boolean | null>(null);
  const finishingRef = useRef(false);
  const modelCardRef = useRef<HTMLDivElement | null>(null);

  if (serializedSavedModel !== prevSerializedSavedModel) {
    setPrevSerializedSavedModel(serializedSavedModel);
    const syncedDraft = syncSilanOnboardingDraftFromServer({
      draft,
      nextSavedModel: savedModel,
      hasLocalEdits,
      autoSavedModel,
    });
    if (syncedDraft !== draft) {
      setDraft(syncedDraft);
    }
  }

  const setupState = resolveSilanOnboardingSetupState({
    environmentId,
    draft,
    savedModel,
    computers: environments.map((candidate) => ({
      environmentId: candidate.environmentId,
      label: candidate.label,
      connected: candidate.connection?.phase === "connected",
    })),
  });
  const primaryAction = resolveSilanOnboardingPrimaryAction({ draft, savedModel });

  const { rows: providerRows, availableCount } = buildCodingProviderSetupRows({
    providers,
    settings: serverConfig?.settings,
    serverConfig,
    policy: serverConfig?.managedPolicy,
  });
  const toolsExpanded = toolsToggleOverride ?? availableCount > 0;

  const handleAutoSaveModel = async (value: SilanModelSettingsWrite): Promise<boolean> => {
    if (!canSaveModel || serverConfig?.silanModelSettings !== true) return false;
    setSaving(true);
    setSaveError(null);
    const result = await updateSilanModel({
      environmentId,
      input: { model: value },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setAutoSavedModel(true);
      return true;
    }
    setSaveError(gt("Could not save the Silan model settings."));
    return false;
  };

  const handleConnectLocalEngine = async (engine: DetectedLocalEngine) => {
    const payload = buildLocalEngineModelWrite(engine);
    if (!payload) return;
    setValidationError(null);
    setHasLocalEdits(true);
    setDraft((current) => ({
      ...current,
      preset: detectSilanModelPreset(engine.baseUrl),
      protocol: "chatCompletions",
      baseUrl: engine.baseUrl,
      model: engine.modelId,
      models: engine.models,
      keyDraft: "",
      clearKey: true,
    }));
    await handleAutoSaveModel(payload);
  };

  const completeAndExit = async () => {
    finishingRef.current = true;
    setSaving(true);
    try {
      await completeOnboarding();
      await onDone();
    } catch {
      setSaveError(gt("Could not finish setup. Check your connection and try again."));
    }
    setSaving(false);
    finishingRef.current = false;
  };

  const focusModelField = (error: SilanModelValidationError) => {
    const root = modelCardRef.current;
    if (!root) return;
    root.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const selector =
      error === "invalidBaseUrl"
        ? 'input[type="url"]'
        : error === "missingApiKey"
          ? 'input[type="password"]'
          : 'input[id$="-manual-model"], input[type="text"]';
    root.querySelector<HTMLInputElement>(selector)?.focus();
  };

  const primaryHintText = (() => {
    if (primaryAction.enabled) return null;
    switch (primaryAction.disabledReason) {
      case "missingApiKey":
        return gt("Enter a key to continue");
      case "invalidBaseUrl":
        return gt("Enter an HTTP or HTTPS base URL.");
      case "missingModel":
        return gt("Enter a model ID.");
      case "invalidConfig":
        return gt("Fix invalid settings to continue");
    }
  })();

  const handleFinish = async () => {
    if (finishingRef.current || saving) return;
    setSaveError(null);

    const resolution = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      const error = resolution.kind === "invalid" ? resolution.error : "missingModel";
      setValidationError(error);
      focusModelField(error);
      return;
    }

    if (!canSaveModel || serverConfig?.silanModelSettings !== true) {
      await completeAndExit();
      return;
    }

    if (autoSavedModel && draft.keyDraft.trim() === "" && !draft.clearKey && savedModel !== null) {
      await completeAndExit();
      return;
    }

    finishingRef.current = true;
    setSaving(true);
    try {
      const result = await updateSilanModel({
        environmentId,
        input: { model: resolution.value },
      });
      if (result._tag === "Failure") {
        setSaveError(gt("Could not save the Silan model settings."));
      } else {
        await completeOnboarding();
        await onDone();
      }
    } catch {
      setSaveError(gt("Could not finish setup. Check your connection and try again."));
    }
    setSaving(false);
    finishingRef.current = false;
  };

  const handleBrowseFirst = async () => {
    if (finishingRef.current || saving) return;
    setValidationError(null);
    setSaveError(null);
    await completeAndExit();
  };

  return (
    <div
      data-silan-onboarding="setup"
      data-silan-stage-fade=""
      className="flex h-dvh min-h-0 w-full flex-col overflow-hidden text-foreground lg:flex-row"
    >
      <SilanOnboardingSpine
        isChinese={isChinese}
        spineModel={setupState.spineModel}
        connectedOtherComputers={setupState.connectedOtherComputers}
        onSwitchLanguage={onSwitchLanguage}
        onBack={onBack}
      />

      <main
        data-silan-onboard-main=""
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {isElectron ? (
          <div
            aria-hidden="true"
            className="drag-region h-11 shrink-0 wco:pr-(--workspace-native-controls-inset)"
          />
        ) : null}

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5 sm:px-8 lg:hidden">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              <T>Back to cover</T>
            </span>
          </button>
          <SilanLanguageSwitch
            isChinese={isChinese}
            variant="surface"
            onSwitch={onSwitchLanguage}
          />
        </div>

        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void handleFinish();
          }}
        >
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto flex w-full max-w-240 flex-col gap-3.5 px-4 py-5 sm:px-8 lg:px-14.5 lg:pt-6 lg:pb-4">
              <div className="flex items-center justify-between gap-3">
                <h1
                  data-silan-display=""
                  className="text-xl leading-7 font-medium tracking-tight text-foreground sm:text-2xl sm:leading-8"
                >
                  <T>Set up Silan model</T>
                </h1>
                {showReturnToSettings && onExitToSettings ? (
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost-muted"
                    data-silan-onboarding-back-to-settings=""
                    onClick={() => void onExitToSettings()}
                  >
                    <ChevronLeftIcon aria-hidden="true" />
                    <span>
                      <T>Back to Settings</T>
                    </span>
                  </Button>
                ) : null}
              </div>

              {savedModel === null ? (
                <SilanDetectedLocalEnginesStrip
                  engines={detectedLocalEngines}
                  canSave={canSaveModel && serverConfig?.silanModelSettings === true}
                  saving={saving}
                  onConnect={(engine) => void handleConnectLocalEngine(engine)}
                />
              ) : null}

              <div ref={modelCardRef} data-silan-onboarding-model-slot="" className="space-y-2.5">
                {serverConfig === null ? (
                  <p className="py-4 text-sm text-muted-foreground" role="status">
                    <T>Connecting…</T>
                  </p>
                ) : (
                  <SilanModelCard
                    mode="picker"
                    showProtocol={false}
                    autoFocusApiKey
                    environmentId={environmentId}
                    savedModel={savedModel}
                    draft={draft}
                    onDraftChange={(next) => {
                      setSaveError(null);
                      setAutoSavedModel(false);
                      setHasLocalEdits(true);
                      setDraft(next);
                    }}
                    validationError={validationError}
                    onValidationErrorChange={setValidationError}
                    saving={saving}
                    autoSaveStatus={autoSavedModel ? "saved" : "idle"}
                    onAutoSave={handleAutoSaveModel}
                  />
                )}
              </div>

              <SilanOnboardingConnectStrip onOpenConnectComputers={onOpenConnectComputers} />

              <div
                data-silan-onboarding-tools=""
                className="overflow-hidden rounded-xl bg-background ring-1 ring-inset ring-border"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-5 font-medium text-foreground">
                      <T>Coding & task tools (optional)</T>
                    </div>
                    {!toolsExpanded ? (
                      <p className="text-xs leading-4.5 text-muted-foreground tabular-nums">
                        {providers == null
                          ? gt("Scanning…")
                          : availableCount > 0
                            ? gt("{count} available on this device", { count: availableCount })
                            : gt("No coding providers found on this device")}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    aria-expanded={toolsExpanded}
                    onClick={() => setToolsToggleOverride(!toolsExpanded)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span>
                      {toolsExpanded ? (
                        <T>Hide tools</T>
                      ) : (
                        gt("Show {count} tools", { count: providerRows.length })
                      )}
                    </span>
                    {toolsExpanded ? (
                      <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                </div>

                {toolsExpanded ? (
                  <div className="border-t border-border px-4 pt-3 pb-3.5">
                    <CodingProviderSetupCard environmentId={environmentId} variant="onboarding" />
                  </div>
                ) : null}
              </div>

              {saveError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {saveError}
                </p>
              ) : null}
            </div>
          </ScrollArea>

          <footer className="flex shrink-0 flex-col gap-2 border-t border-border bg-(--silan-paper) px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:h-16 lg:px-14.5">
            <div className="min-w-0">
              {primaryHintText ? (
                <p id={primaryHintId} className="text-xs text-muted-foreground">
                  {primaryHintText}
                </p>
              ) : null}
            </div>
            <div className="grid w-full grid-cols-2 items-center gap-2.5 sm:flex sm:w-auto">
              <button
                type="button"
                data-silan-onboarding-browse=""
                disabled={saving}
                onClick={() => void handleBrowseFirst()}
                className="inline-flex h-8.5 cursor-pointer items-center justify-center rounded-lg bg-silan-row px-3.5 text-sm font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row-on focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <T>Explore first</T>
              </button>
              <button
                type="submit"
                disabled={saving || !primaryAction.enabled}
                aria-describedby={primaryHintText ? primaryHintId : undefined}
                className="inline-flex h-8.5 cursor-pointer items-center justify-center rounded-lg bg-silan-action px-4 text-sm font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                {saving ? <T>Saving…</T> : <T>Enter chat</T>}
              </button>
            </div>
          </footer>
        </form>
      </main>
    </div>
  );
}
