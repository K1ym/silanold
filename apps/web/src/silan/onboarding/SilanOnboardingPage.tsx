import { useAtomValue } from "@effect/atom-react";
import { silanModelConfigured } from "@t3tools/client-runtime/state/silan";
import {
  type EnvironmentId,
  type ServerConfig,
  type SilanModelSettingsWrite,
} from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LaptopIcon,
  ShieldIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { CodingProviderSetupCard } from "../../components/silan/CodingProviderSetupCard";
import { buildCodingProviderSetupRows } from "../../components/silan/CodingProviderSetupCard.logic";
import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { isElectron } from "../../env";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { cn, isMacPlatform } from "../../lib/utils";
import { completeOnboarding } from "../../onboarding/firstRun";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanCoverFlower, SilanSpineFlower, SilanWordmark } from "./SilanBrandMarks";
import { SilanModelCard } from "./SilanModelCard";
import {
  createInitialSilanModelDraft,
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

function SilanLanguageSwitch({
  isChinese,
  variant,
  onSwitch,
}: {
  readonly isChinese: boolean;
  readonly variant: "cover" | "surface";
  readonly onSwitch: (locale: "zh" | "en") => void;
}) {
  const gt = useGT();
  if (variant === "cover") {
    return (
      <div
        role="group"
        aria-label={gt("Language")}
        className="inline-flex items-center gap-3.5 text-sm"
      >
        <button
          type="button"
          data-silan-cover-lang=""
          aria-pressed={isChinese}
          onClick={() => onSwitch("zh")}
          className={cn(
            "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
            isChinese
              ? "font-medium text-(--silan-cover-fg)"
              : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
          )}
        >
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
          中文
        </button>
        <button
          type="button"
          data-silan-cover-lang=""
          aria-pressed={!isChinese}
          onClick={() => onSwitch("en")}
          className={cn(
            "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
            !isChinese
              ? "font-medium text-(--silan-cover-fg)"
              : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
          )}
        >
          EN
        </button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={gt("Language")}
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <button
        type="button"
        aria-pressed={isChinese}
        onClick={() => onSwitch("zh")}
        className={cn(
          "cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-ring",
          isChinese ? "font-medium text-foreground" : "hover:text-foreground",
        )}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
        中文
      </button>
      <span aria-hidden="true" className="text-muted-foreground/55">
        /
      </span>
      <button
        type="button"
        aria-pressed={!isChinese}
        onClick={() => onSwitch("en")}
        className={cn(
          "cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-ring",
          !isChinese ? "font-medium text-foreground" : "hover:text-foreground",
        )}
      >
        EN
      </button>
    </div>
  );
}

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

  // Allow Escape to return to the originating Settings page (or chat) when already configured.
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
        <main
          data-silan-onboarding="cover"
          data-silan-stage-fade=""
          className={cn(
            "relative flex h-dvh min-h-0 w-full flex-col justify-between overflow-hidden bg-(--silan-cover-bg) px-6 pt-8 pb-11 text-(--silan-cover-fg) ring-1 ring-inset ring-(--silan-cover-border) sm:px-14 sm:pt-12 sm:pb-16 lg:px-24 lg:pt-13.5 lg:pb-21.5",
            isElectron && isMacPlatform(navigator.platform) && "pt-14 sm:pt-14 lg:pt-14",
          )}
        >
          {isElectron ? (
            <div aria-hidden="true" className="drag-region absolute inset-x-0 top-0 h-10" />
          ) : null}

          <div
            className={cn(
              "relative z-10 flex items-center justify-between gap-3",
              isElectron && "wco:pr-(--workspace-native-controls-inset)",
            )}
          >
            <SilanLanguageSwitch isChinese={isChinese} variant="cover" onSwitch={switchLanguage} />
            {returnTarget.showReturnToSettings ? (
              <button
                type="button"
                data-silan-onboarding-back-to-settings=""
                onClick={() => void handleExit()}
                className="inline-flex h-7 cursor-pointer items-center gap-1.25 rounded-lg bg-(--silan-cover-back-bg) px-2.5 text-xs font-medium text-(--silan-cover-muted) transition-[background-color,color,transform] duration-(--silan-dur-press,120ms) ease-out hover:bg-(--silan-cover-back-hover-bg) hover:text-(--silan-cover-fg) focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg) active:scale-[0.97]"
              >
                <ChevronLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <T>Back to Settings</T>
                </span>
              </button>
            ) : null}
          </div>

          <div className="relative z-10 max-w-140">
            <div className="sm:hidden">
              <SilanWordmark height={40} className="text-(--silan-cover-fg)" />
            </div>
            <div className="hidden sm:block">
              <SilanWordmark height={68} className="text-(--silan-cover-fg)" />
            </div>
            <p className="mt-2.5 text-base leading-6 font-normal tracking-wide text-(--silan-cover-muted) sm:mt-4.5 sm:text-xl sm:leading-7.5">
              <T>For now, that's your name</T>
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:mt-10.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-6">
              <button
                type="button"
                data-silan-onboarding-start=""
                onClick={() => setStep("setup")}
                className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-lg bg-(--silan-cover-fg) px-7 text-sm font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border) sm:w-auto"
              >
                <T>Get started</T>
              </button>
              <button
                type="button"
                onClick={openConnectComputers}
                className="cursor-pointer text-center text-sm text-(--silan-cover-subtle) underline-offset-4 hover:text-(--silan-cover-fg) hover:underline focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg) sm:text-left"
              >
                <T>Sign in or connect a device</T>
              </button>
            </div>
          </div>

          <SilanCoverFlower className="absolute -top-22 -right-22 size-56 text-(--silan-cover-fg) opacity-92 sm:-top-65 sm:-right-65 sm:size-155 sm:opacity-96" />
        </main>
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
  const [toolsExpanded, setToolsExpanded] = useState(false);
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

    // If auto-save already persisted this exact config and the user hasn't typed a new key, exit immediately.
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
      {/* Left 320px Nested Rounded Spine (Desktop >= 1024px) */}
      <aside
        data-silan-onboard-spine=""
        className={cn(
          "relative hidden h-full w-80 shrink-0 flex-col justify-between overflow-hidden px-7 pt-8.5 pb-6.5 lg:flex",
          isElectron && isMacPlatform(navigator.platform) && "lg:pt-11",
        )}
      >
        {isElectron ? (
          <div aria-hidden="true" className="drag-region absolute inset-x-0 top-0 z-20 h-11" />
        ) : null}
        <SilanSpineFlower className="absolute -top-17.5 -right-17.5 size-37.5 text-(--silan-onboard-idle-flower)" />

        <div className="relative z-10">
          <div className="flex items-center justify-between gap-3">
            <SilanWordmark height={24} className="text-foreground" />
            <SilanLanguageSwitch
              isChinese={isChinese}
              variant="surface"
              onSwitch={onSwitchLanguage}
            />
          </div>

          <div className="mt-8.5 flex flex-col gap-5">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Silan model</T>
              </div>
              {setupState.spineModel.ready ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ok"
                    aria-hidden="true"
                  />
                  <span data-silan-mono="" className="min-w-0 truncate text-xs text-foreground">
                    {setupState.spineModel.model}
                  </span>
                  {setupState.spineModel.importedCount > 1 ? (
                    <span className="text-2xs font-normal text-muted-foreground">
                      {gt("({count} imported)", { count: setupState.spineModel.importedCount })}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1.5 flex items-center gap-1.5 text-sm text-muted-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ochre"
                    aria-hidden="true"
                  />
                  <span>
                    <T>Not configured yet</T>
                  </span>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Other computers (optional)</T>
              </div>
              {setupState.connectedOtherComputers > 0 ? (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ok"
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {gt(
                      "{count, plural, one {Connected {count} other computer} other {Connected {count} other computers}}",
                      { count: setupState.connectedOtherComputers },
                    )}
                  </span>
                </div>
              ) : (
                <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  <T>Current device connected</T>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Language</T>
              </div>
              <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language display name */}
                {isChinese ? "简体中文" : "English"}
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex flex-col gap-3.5">
          <div className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
            <ShieldIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p>
              <T>
                API keys are stored on the connected device. Anonymous usage and error reports never
                include message contents and can be turned off in Settings.
              </T>
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              <T>Back to cover</T>
            </span>
          </button>
        </div>
      </aside>

      {/* Right Nested Rounded Paper Panel (Full-bleed on narrow < 1024px) */}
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

        {/* Narrow (< 1024px) top bar replacing the 320px spine */}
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

              {/* Protagonist Card: Her Model (reuses W-19 SilanModelCard picker mode) */}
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

              {/* Middle Optional Strip: Connect Your Other Computers (No Login Wall) */}
              <div
                data-silan-onboarding-connect=""
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-3.5 py-3 ring-1 ring-inset ring-border"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-background text-primary ring-1 ring-inset ring-border">
                    <LaptopIcon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm leading-5 font-medium text-foreground">
                      <T>Connect your other computers (optional)</T>
                    </div>
                    <p className="text-xs leading-4.5 text-muted-foreground">
                      <T>Sign in with the same account to find other devices.</T>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenConnectComputers}
                  className="inline-flex h-7.5 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-silan-row px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row-on focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Sign in or pair…</T>
                </button>
              </div>

              {/* Bottom Optional Collapsible Strip: Coding Providers (Prototype 06) */}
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
                      <p className="text-xs leading-4.5 text-muted-foreground">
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
                    onClick={() => setToolsExpanded((open) => !open)}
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

          {/* Sticky Unblocked Dual-Path Footer */}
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
