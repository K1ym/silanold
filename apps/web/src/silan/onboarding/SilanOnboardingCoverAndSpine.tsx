import { T, useGT } from "gt-react";
import { ChevronLeftIcon, LaptopIcon, ShieldIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import type { DetectedLocalEngine } from "../chat/silanFirstRunInlineCard.logic";
import { SilanCoverFlower, SilanSpineFlower, SilanWordmark } from "./SilanBrandMarks";

export function SilanLanguageSwitch({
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

export function SilanOnboardingCover({
  isChinese,
  showReturnToSettings,
  onSwitchLanguage,
  onStart,
  onOpenConnectComputers,
  onExit,
}: {
  readonly isChinese: boolean;
  readonly showReturnToSettings: boolean;
  readonly onSwitchLanguage: (locale: "zh" | "en") => void;
  readonly onStart: () => void;
  readonly onOpenConnectComputers: () => void;
  readonly onExit: () => void;
}) {
  return (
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
        <SilanLanguageSwitch isChinese={isChinese} variant="cover" onSwitch={onSwitchLanguage} />
        {showReturnToSettings ? (
          <button
            type="button"
            data-silan-onboarding-back-to-settings=""
            onClick={onExit}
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
            onClick={onStart}
            className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-lg bg-(--silan-cover-fg) px-7 text-sm font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border) sm:w-auto"
          >
            <T>Get started</T>
          </button>
          <button
            type="button"
            onClick={onOpenConnectComputers}
            className="cursor-pointer text-center text-sm text-(--silan-cover-subtle) underline-offset-4 hover:text-(--silan-cover-fg) hover:underline focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg) sm:text-left"
          >
            <T>Sign in or connect a device</T>
          </button>
        </div>
      </div>

      <SilanCoverFlower className="absolute -top-22 -right-22 size-56 text-(--silan-cover-fg) opacity-92 sm:-top-65 sm:-right-65 sm:size-155 sm:opacity-96" />
    </main>
  );
}

export function SilanOnboardingSpine({
  isChinese,
  spineModel,
  connectedOtherComputers,
  onSwitchLanguage,
  onBack,
}: {
  readonly isChinese: boolean;
  readonly spineModel:
    | { readonly ready: true; readonly model: string; readonly importedCount: number }
    | { readonly ready: false };
  readonly connectedOtherComputers: number;
  readonly onSwitchLanguage: (locale: "zh" | "en") => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  return (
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
            {spineModel.ready ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                <span className="size-1.75 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
                <span data-silan-mono="" className="min-w-0 truncate text-xs text-foreground">
                  {spineModel.model}
                </span>
                {spineModel.importedCount > 1 ? (
                  <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                    {gt("({count} imported)", { count: spineModel.importedCount })}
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
            {connectedOtherComputers > 0 ? (
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-foreground tabular-nums">
                <span className="size-1.75 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
                <span className="truncate">
                  {gt(
                    "{count, plural, one {Connected {count} other computer} other {Connected {count} other computers}}",
                    { count: connectedOtherComputers },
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
  );
}

export function SilanDetectedLocalEnginesStrip({
  engines,
  canSave,
  saving,
  onConnect,
}: {
  readonly engines: ReadonlyArray<DetectedLocalEngine>;
  readonly canSave: boolean;
  readonly saving: boolean;
  readonly onConnect: (engine: DetectedLocalEngine) => void;
}) {
  const gt = useGT();
  if (engines.length === 0) return null;

  return (
    <div
      data-silan-onboarding-local-engines=""
      className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3.5"
    >
      <div className="text-xs font-medium text-foreground">
        <T>Local model engines detected on this device</T>
      </div>
      <div className="flex flex-col gap-2">
        {engines.map((engine) => {
          const extraCount = Math.max(0, engine.models.length - 1);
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
                <span data-silan-mono="" className="min-w-0 truncate text-xs text-muted-foreground">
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
                disabled={!canSave || saving}
                onClick={() => onConnect(engine)}
              >
                {gt("Connect {engine} · {model}", {
                  engine: engine.engineLabel,
                  model: engine.modelId,
                })}
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SilanOnboardingConnectStrip({
  onOpenConnectComputers,
}: {
  readonly onOpenConnectComputers: () => void;
}) {
  return (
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
  );
}
