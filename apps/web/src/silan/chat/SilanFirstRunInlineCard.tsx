import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, SilanModelSettingsWrite } from "@t3tools/contracts";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { FolderOpenIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { SilanPresetIcon } from "../../components/silan/ModelVendorIcon";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  applySilanModelPreset,
  createInitialSilanModelDraft,
  requiresSilanApiKey,
  resolveSilanModelDraft,
  sanitizeModelTestError,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "../onboarding/silanModelCard.logic";
import { describeSilanModelProbeFailure } from "../onboarding/silanModelProbeError.logic";
import { listSilanReadyProviders } from "../onboarding/silanOnboarding.logic";
import { SilanCreateSpaceDialog, useSilanSpacesState } from "../spaces";
import {
  buildLocalEngineModelWrite,
  INLINE_FIRST_RUN_PRESETS,
  isLoopbackBrowserLocation,
  probeLocalOpenAiEngines,
  resolveFirstRunCardMode,
  shouldProbeLocalEngines,
  type DetectedLocalEngine,
} from "./silanFirstRunInlineCard.logic";

export function SilanFirstRunInlineCard({
  environmentId,
  explicitEnvironmentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environments } = useEnvironments();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const updateSilanModel = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const listSilanModels = useAtomCommand(serverEnvironment.listSilanModels, {
    reportFailure: false,
  });
  const canSaveModel = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const canTestModel = useAtomValue(
    serverEnvironment.listSilanModels.permissionAtom(environmentId),
  );

  const activeEnvironment = environments.find((env) => env.environmentId === environmentId);
  const isLocalEnvironment =
    activeEnvironment === undefined
      ? false
      : !activeEnvironment.relayManaged &&
        (activeEnvironment.entry.target._tag === "PrimaryConnectionTarget" ||
          isDesktopLocalConnectionTarget(activeEnvironment.entry.target));
  const isLoopbackOrigin = isLoopbackBrowserLocation(
    typeof window !== "undefined" ? window.location : null,
    isElectron,
  );
  const canProbeLocal = shouldProbeLocalEngines({
    modelConfigured: false,
    isLocalEnvironment,
    isLoopbackOrigin,
  });

  const [detectedEngines, setDetectedEngines] = useState<ReadonlyArray<DetectedLocalEngine>>([]);
  const [keyFormForcedOpen, setKeyFormForcedOpen] = useState(false);
  const [draft, setDraft] = useState<SilanModelDraft>(() => createInitialSilanModelDraft(null));
  const [validationError, setValidationError] = useState<SilanModelValidationError | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingEngineUrl, setSavingEngineUrl] = useState<string | null>(null);
  const [savingKeyForm, setSavingKeyForm] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes local Ollama and LM Studio endpoints once when no chat model is configured
  useEffect(() => {
    if (!canProbeLocal) return;
    const controller = new AbortController();
    let active = true;
    void probeLocalOpenAiEngines({ signal: controller.signal }).then((found) => {
      if (active) setDetectedEngines(found);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [canProbeLocal]);

  const readyProviders = listSilanReadyProviders({
    providers,
    settings,
    policy: serverConfig?.managedPolicy,
  });

  const cardMode = resolveFirstRunCardMode({
    detectedEngines,
    keyFormForcedOpen,
  });
  const busy = savingKeyForm || savingEngineUrl !== null;
  const keyOptional = !requiresSilanApiKey(draft.baseUrl);
  const showBaseUrlField =
    draft.preset === "custom" || draft.preset === "ollama" || validationError === "invalidBaseUrl";
  const notesSearch = explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {};

  const persistModel = async (
    value: SilanModelSettingsWrite,
    source: { readonly kind: "engine"; readonly baseUrl: string } | { readonly kind: "form" },
  ) => {
    if (!canSaveModel || busy) return;
    setSaveError(null);
    setValidationError(null);
    if (source.kind === "engine") {
      setSavingEngineUrl(source.baseUrl);
    } else {
      setSavingKeyForm(true);
    }
    const result = await updateSilanModel({
      environmentId,
      input: { model: value },
    });
    if (source.kind === "engine") {
      setSavingEngineUrl(null);
    } else {
      setSavingKeyForm(false);
    }
    if (result._tag === "Failure") {
      setSaveError(gt("Could not save the Silan model settings."));
    }
  };

  const handleConnectLocalEngine = async (engine: DetectedLocalEngine) => {
    const payload = buildLocalEngineModelWrite(engine);
    if (!payload) {
      setSaveError(gt("Could not save the Silan model settings."));
      return;
    }
    await persistModel(payload, { kind: "engine", baseUrl: engine.baseUrl });
  };

  const handleSelectPreset = (presetId: SilanModelPresetId) => {
    setValidationError(null);
    setSaveError(null);
    setDraft((current) => applySilanModelPreset(current, presetId));
  };

  const handleConnectForm = async () => {
    if (!canSaveModel || busy) return;
    const resolution = resolveSilanModelDraft(draft, {
      savedModel: null,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      setValidationError(resolution.kind === "invalid" ? resolution.error : "missingModel");
      return;
    }
    setSaveError(null);
    setValidationError(null);
    if (canTestModel) {
      setSavingKeyForm(true);
      const probe = await listSilanModels({
        environmentId,
        input: {
          protocol: resolution.value.protocol,
          baseUrl: resolution.value.baseUrl,
          ...(resolution.value.apiKey !== undefined ? { apiKey: resolution.value.apiKey } : {}),
          testModel: resolution.value.model,
        },
      });
      setSavingKeyForm(false);
      if (probe._tag === "Failure") {
        setSaveError(
          describeSilanModelProbeFailure(
            sanitizeModelTestError(formatEnvironmentQueryError(probe.cause), draft.keyDraft.trim()),
            { modelId: resolution.value.model },
            m,
          ),
        );
        return;
      }
    }
    await persistModel(resolution.value, { kind: "form" });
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
      case "invalidTimeout":
        return gt("Check the model settings and try again.");
      case null:
        return null;
    }
  })();

  const leadCopy =
    detectedEngines.length > 0
      ? gt("Local model engine detected. Connect in one click to begin chatting.")
      : readyProviders.length > 0
        ? gt("Connect a chat model key to start talking. Your coding CLIs below are already ready.")
        : gt("Connect a model key or start a local Ollama instance to begin chatting.");

  return (
    <section
      role="region"
      aria-label={gt("Connect a model")}
      data-silan-first-run-card=""
      data-silan-unconfigured-banner=""
      className="mb-3.5 flex w-full flex-col gap-3 rounded-xl border border-border bg-background p-4 text-foreground"
    >
      <p className="text-sm leading-5 font-normal text-foreground">{leadCopy}</p>

      {detectedEngines.length > 0 ? (
        <div className="flex flex-col gap-2" data-silan-local-engines="">
          {detectedEngines.map((engine) => {
            const extraCount = Math.max(0, engine.models.length - 1);
            const connectingThis = savingEngineUrl === engine.baseUrl;
            return (
              <div
                key={engine.baseUrl}
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-silan-mist px-3 py-2"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="size-1.5 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
                  <span className="shrink-0 text-xs font-medium text-foreground">
                    {engine.engineLabel}
                  </span>
                  <span
                    data-silan-mono=""
                    className="min-w-0 truncate text-xs text-muted-foreground"
                  >
                    {engine.modelId}
                  </span>
                  {extraCount > 0 ? (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      +{extraCount}
                    </span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={!canSaveModel || busy}
                  onClick={() => void handleConnectLocalEngine(engine)}
                >
                  {connectingThis
                    ? gt("Connecting…")
                    : gt("Connect {engine} · {model}", {
                        engine: engine.engineLabel,
                        model: engine.modelId,
                      })}
                </Button>
              </div>
            );
          })}
        </div>
      ) : null}

      {readyProviders.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-silan-ready-cli-badges="">
          <span className="text-xs text-muted-foreground">
            <T>Ready on this device</T>
          </span>
          {readyProviders.map((provider) => (
            <span
              key={provider.instanceId}
              className="inline-flex items-center gap-1.5 rounded-md bg-silan-mist px-2 py-0.5 text-xs font-normal text-foreground"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
              <ProviderInstanceIcon
                driverKind={provider.driver}
                displayName={provider.displayName}
                badgeContent="none"
                iconClassName="size-3.5"
              />
              <span>{provider.displayName}</span>
            </span>
          ))}
        </div>
      ) : null}

      {cardMode === "key-form" ? (
        <form
          noValidate
          className="flex flex-col gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleConnectForm();
          }}
        >
          <div
            role="group"
            aria-label={gt("Model presets")}
            className="flex flex-wrap items-center gap-1.5"
          >
            {INLINE_FIRST_RUN_PRESETS.map((preset) => {
              const active = draft.preset === preset.id;
              const label = preset.translatedLabel ? m(preset.label) : preset.label;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  disabled={!canSaveModel || busy}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs leading-4 font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                    active
                      ? "bg-silan-action text-silan-action-foreground"
                      : "bg-silan-mist text-muted-foreground hover:bg-silan-row hover:text-foreground",
                  )}
                >
                  <SilanPresetIcon presetId={preset.id} className="size-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {showBaseUrlField ? (
            <div className="w-full min-w-0">
              <label htmlFor={`${id}-base-url`} className="sr-only">
                <T>Base URL</T>
              </label>
              <Input
                id={`${id}-base-url`}
                type="url"
                size="compact"
                font="mono"
                spellCheck={false}
                autoComplete="off"
                disabled={!canSaveModel || busy}
                aria-invalid={validationError === "invalidBaseUrl" || undefined}
                placeholder="https://api.example.com/v1"
                value={draft.baseUrl}
                onChange={(event) => {
                  const nextBaseUrl = event.currentTarget.value;
                  setValidationError(null);
                  setSaveError(null);
                  setDraft((current) => ({ ...current, baseUrl: nextBaseUrl }));
                }}
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-api-key`} className="sr-only">
                <T>API key</T>
              </label>
              <Input
                id={`${id}-api-key`}
                type="password"
                size="compact"
                spellCheck={false}
                autoComplete="off"
                disabled={!canSaveModel || busy}
                aria-invalid={validationError === "missingApiKey" || undefined}
                placeholder={keyOptional ? gt("API key (optional)") : gt("Paste API key")}
                value={draft.keyDraft}
                onChange={(event) => {
                  const nextKey = event.currentTarget.value;
                  setValidationError(null);
                  setSaveError(null);
                  setDraft((current) => ({ ...current, keyDraft: nextKey }));
                }}
              />
            </div>

            <div className="min-w-0 sm:w-44">
              <label htmlFor={`${id}-model`} className="sr-only">
                <T>Model</T>
              </label>
              <Input
                id={`${id}-model`}
                type="text"
                size="compact"
                font="mono"
                spellCheck={false}
                autoComplete="off"
                disabled={!canSaveModel || busy}
                aria-invalid={validationError === "missingModel" || undefined}
                placeholder={gt("Model ID")}
                value={draft.model}
                onChange={(event) => {
                  const nextModel = event.currentTarget.value;
                  setValidationError(null);
                  setSaveError(null);
                  setDraft((current) => ({ ...current, model: nextModel }));
                }}
              />
            </div>

            <div className="shrink-0">
              <Button type="submit" variant="default" size="sm" disabled={!canSaveModel || busy}>
                {savingKeyForm ? <T>Connecting…</T> : <T>Connect</T>}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {validationMessage ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {validationMessage}
        </p>
      ) : null}

      {saveError ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {saveError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
        {cardMode === "local-engine" ? (
          <button
            type="button"
            onClick={() => setKeyFormForcedOpen(true)}
            className="cursor-pointer rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Use an API key instead</T>
          </button>
        ) : (
          <span>
            <T>Stored on the connected device.</T>
          </span>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/notes"
            search={notesSearch}
            className="rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Open Notes</T>
          </Link>
          {readyProviders.length === 0 ? (
            <Link
              to="/settings/providers"
              search={{ environmentId }}
              className="rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <T>Settings → Coding providers</T>
            </Link>
          ) : null}
          <Link
            to="/settings/silan-model"
            search={{ machine: environmentId }}
            className="rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Full model settings</T>
          </Link>
        </div>
      </div>
    </section>
  );
}

export function SilanFolderStarterRow({
  environmentId,
  explicitEnvironmentId,
  draftSpaceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly draftSpaceId: SilanSpaceId | null;
}) {
  const navigate = useNavigate();
  const spacesSupported = useAtomValue(silan.spacesCapability(environmentId));
  const canMutateSpace = useAtomValue(silan.mutateSpace.permissionAtom(environmentId));
  const { spaces, mountableProjects, mountSharingMap, createSpace } = useSilanSpacesState(
    spacesSupported ? environmentId : null,
  );
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);

  if (!spacesSupported) return null;
  const fallbackSpace = spaces[0] ?? null;
  if (draftSpaceId === null && !canMutateSpace && fallbackSpace === null) {
    return null;
  }

  const baseSearch = explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {};

  return (
    <>
      <div
        data-silan-folder-starter=""
        className="mt-3 flex w-full items-center justify-between gap-3 text-xs leading-5 text-muted-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <FolderOpenIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">
            <T>Point Silan at a local folder to organize files and track progress.</T>
          </span>
        </span>
        {draftSpaceId !== null ? (
          <Link
            to="/spaces/$spaceId"
            params={{ spaceId: draftSpaceId }}
            search={{ ...baseSearch, dialog: "mount" }}
            className="shrink-0 rounded-md px-2 py-0.5 font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Attach a local folder</T>
          </Link>
        ) : canMutateSpace ? (
          <div className="shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setCreateSpaceOpen(true)}
            >
              <T>Attach a local folder</T>
            </Button>
          </div>
        ) : fallbackSpace !== null ? (
          <Link
            to="/spaces/$spaceId"
            params={{ spaceId: fallbackSpace.id }}
            search={baseSearch}
            className="shrink-0 rounded-md px-2 py-0.5 font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Open Space</T>
          </Link>
        ) : null}
      </div>

      {createSpaceOpen ? (
        <SilanCreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={setCreateSpaceOpen}
          environmentId={environmentId}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={async (values) => {
            const result = await createSpace({
              title: values.title,
              goal: values.goal,
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
            });
            if (!result.ok) return result;
            void navigate({
              to: "/spaces/$spaceId",
              params: { spaceId: result.spaceId },
              search: baseSearch,
            });
            return { ok: true };
          }}
        />
      ) : null}
    </>
  );
}
