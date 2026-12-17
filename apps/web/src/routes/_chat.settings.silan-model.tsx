import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import {
  SettingsPageContainer,
  useSettingsSearchTargetId,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { SettingsEnvironmentScopePill } from "../components/settings/SettingsScopeSentence";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { SilanMemoryConsolidationSettings } from "../components/settings/SilanMemoryConsolidationSettings";
import { SilanModelSettings } from "../components/settings/SilanModelSettings";
import { TextGeneratorsSettings } from "../components/settings/TextGeneratorsSettings";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { SilanMemoryOffLimitsSettings } from "../silan/settings/SilanMemoryOffLimitsSettings";
import { useManagedPolicy } from "../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";

function SettingsSilanModelRoute() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to configure Silan model.", { label: scope.label })
            : gt("Connect a computer to configure Silan model.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <EnvironmentSilanModelRoute
      key={environment.environmentId}
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
    />
  );
}

function EnvironmentSilanModelRoute({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: NonNullable<
    ReturnType<typeof useSettingsScope>["environment"]
  >["environmentId"];
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const managedPolicy = useManagedPolicy(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const searchableSetting = useSearchableSetting();
  const searchTargetId = useSettingsSearchTargetId();
  const textGeneratorsTargetId = searchableSetting("text-generators").id;
  const [textGeneratorsExpanded, setTextGeneratorsExpanded] = useState(
    () => searchTargetId === textGeneratorsTargetId,
  );
  if (searchTargetId === textGeneratorsTargetId && !textGeneratorsExpanded) {
    setTextGeneratorsExpanded(true);
  }
  const textGeneratorCount = Object.keys(settings.textGenerators).length;

  return (
    <SettingsPageContainer
      hideScopeSentence
      className="max-w-[calc(var(--silan-stage-max-w)+4.25rem)] gap-4.5 px-5 pt-4 pb-8 sm:px-8.5 min-[1800px]:max-w-[calc(var(--silan-stage-max-w)+5.5rem)] min-[1800px]:gap-5 min-[1800px]:px-11 min-[1800px]:pt-6 min-[1800px]:pb-10"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-0.5">
        <div className="min-w-0 flex-1">
          <h1
            data-silan-settings-display=""
            className="text-xl leading-7 font-medium tracking-tight text-foreground"
          >
            <T>Silan model</T>
          </h1>
        </div>
        <SettingsEnvironmentScopePill />
      </div>

      <SilanModelSettings environmentId={environmentId} model={settings.silanModel} />

      <SilanMemoryConsolidationSettings
        environmentId={environmentId}
        settings={settings.silanMemoryConsolidation}
        readOnly={!canWrite}
      />

      <SilanMemoryOffLimitsSettings environmentId={environmentId} />

      {/* Title & commit text generation sources stay folded by default below her primary chat model. */}
      {managedPolicy?.limits?.providers?.allowedDrivers === undefined ? (
        <div
          id={textGeneratorsExpanded ? undefined : textGeneratorsTargetId}
          data-silan-text-generators-disclosure=""
          className="rounded-xl bg-(--silan-side-panel) px-4 py-3 ring-1 ring-inset ring-border"
        >
          <button
            type="button"
            aria-expanded={textGeneratorsExpanded}
            onClick={() => setTextGeneratorsExpanded((open) => !open)}
            className="flex w-full cursor-pointer items-center justify-between gap-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm leading-5 font-medium text-foreground">
                <T>Text generators</T>
              </span>
              <span className="text-xs leading-4.5 text-muted-foreground">
                {textGeneratorCount > 0
                  ? gt(
                      "{count, plural, one {{count} generator configured} other {{count} generators configured}}",
                      { count: textGeneratorCount },
                    )
                  : gt("Titles and commit messages")}
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap text-primary">
              {textGeneratorsExpanded ? <T>Collapse</T> : <T>Configure</T>}
              {textGeneratorsExpanded ? (
                <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
              )}
            </span>
          </button>

          {textGeneratorsExpanded ? (
            <div className="mt-3 border-t border-border pt-3">
              <TextGeneratorsSettings
                key={`text-generators:${environmentId}`}
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                providers={serverProviders}
                readOnly={!canWrite}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/silan-model")({
  component: SettingsSilanModelRoute,
});
