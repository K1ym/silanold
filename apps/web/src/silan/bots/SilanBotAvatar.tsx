import "./silanBots.css";

import { isBotExecutionProviderReady } from "@t3tools/contracts";
import {
  silanBotRunnerEqual,
  type SilanBotGroupMember,
  type SilanBotId,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
import { memo } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { getDisplayModelName } from "../../components/chat/providerIconUtils";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { cn } from "../../lib/utils";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { SilanModelEffortLinearGauges } from "../onboarding/modelCard/SilanModelEffortLinearGauges";
import { findReasoningOptionDescriptor } from "../onboarding/modelCard/silanModelEffortGauges.logic";
import { resolveBotAvatarRenderSpec } from "./botAssets";
import { deriveBotAvatarRingState, type BotAvatarRingState } from "./botState.logic";
import { groupRunnerOptionsByProvider } from "./botTemplates.logic";

export const SilanBotAvatar = memo(function SilanBotAvatar(props: {
  readonly seed: string | null | undefined;
  readonly state?: BotAvatarRingState;
  readonly size?: number;
  readonly alt?: string;
  readonly className?: string;
}) {
  const size = props.size ?? 32;
  const state = props.state ?? "idle";
  const spec = resolveBotAvatarRenderSpec(props.seed, size);

  return (
    <span
      data-silan-bot-avatar={state}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full",
        props.className,
      )}
      style={{ width: `${size}px`, height: `${size}px` }}
      role={props.alt ? "img" : undefined}
      aria-label={props.alt}
      aria-hidden={props.alt ? undefined : true}
    >
      {spec.kind === "preset" ? (
        <img
          src={spec.url}
          alt=""
          draggable={false}
          className="size-full object-cover select-none"
        />
      ) : (
        <span className="pointer-events-none relative block size-full overflow-hidden">
          {spec.layerUrls.map((layerUrl) => (
            <img
              key={layerUrl}
              src={layerUrl}
              alt=""
              draggable={false}
              className="pointer-events-none absolute max-w-none select-none"
              style={{
                width: `${spec.crop.widthPercent}%`,
                height: `${spec.crop.heightPercent}%`,
                left: `${spec.crop.leftPercent}%`,
                top: `${spec.crop.topPercent}%`,
              }}
            />
          ))}
        </span>
      )}
    </span>
  );
});

export const SilanMonogramAvatar = memo(function SilanMonogramAvatar(props: {
  readonly size?: number;
  readonly label?: string;
  readonly className?: string;
}) {
  const size = props.size ?? 28;
  const fontSize = Math.max(11, Math.round(size * 0.48));
  return (
    <span
      data-silan-monogram=""
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none",
        props.className,
      )}
      style={{ width: `${size}px`, height: `${size}px`, fontSize: `${fontSize}px` }}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
    >
      S
    </span>
  );
});

export const SilanGroupAvatar = memo(function SilanGroupAvatar(props: {
  readonly lead: SilanProjectLead;
  readonly members: ReadonlyArray<SilanBotGroupMember>;
  readonly botsById: ReadonlyMap<
    SilanBotId,
    Pick<SilanBotRosterEntry, "avatar" | "lifecycle" | "holds" | "activity" | "name">
  >;
  readonly size?: number;
  readonly className?: string;
}) {
  const size = props.size ?? 32;
  const subSize = Math.round(size * 0.72);
  const leadBot = props.lead.kind === "bot" ? props.botsById.get(props.lead.botId) : undefined;
  const backMember =
    props.members.find(
      (member) => props.lead.kind !== "bot" || member.botId !== props.lead.botId,
    ) ?? props.members[0];
  const backBot = backMember ? props.botsById.get(backMember.botId) : undefined;

  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center justify-center", props.className)}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      <span className="absolute top-0 right-0 opacity-85">
        {backBot ? (
          <SilanBotAvatar
            seed={backBot.avatar.seed}
            state={deriveBotAvatarRingState(backBot)}
            size={subSize}
          />
        ) : (
          <SilanMonogramAvatar size={subSize} />
        )}
      </span>
      <span className="absolute bottom-0 left-0 rounded-full ring-2 ring-background">
        {props.lead.kind === "silan" ? (
          <SilanMonogramAvatar size={subSize} />
        ) : leadBot ? (
          <SilanBotAvatar
            seed={leadBot.avatar.seed}
            state={deriveBotAvatarRingState(leadBot)}
            size={subSize}
          />
        ) : (
          <SilanMonogramAvatar size={subSize} />
        )}
      </span>
    </span>
  );
});

const SILAN_MODEL_RUNNER_KEY = "silanModel::default";
const SILAN_MODEL_RUNNER_GROUP_ID = "__silanModel__";

export interface SilanModelRunnerOptionConfig {
  readonly ready: boolean;
  readonly modelLabel?: string | undefined;
  readonly providerLabel?: string | undefined;
}

export interface RunnerOptionItem {
  readonly key: string;
  readonly kind: "silanModel" | "codingCli";
  readonly runner: SilanBotRunner;
  readonly instanceId: string;
  readonly model: string;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly entry: ProviderInstanceEntry | null;
}

function runnerKey(runner: SilanBotRunner): string {
  return runner.kind === "silanModel"
    ? SILAN_MODEL_RUNNER_KEY
    : `${runner.instanceId}::${runner.model}`;
}

function isSilanRunnerProviderReady(entry: ProviderInstanceEntry): boolean {
  if (entry.snapshot) {
    return isBotExecutionProviderReady(entry.snapshot);
  }
  if (entry.instanceId === "devReplay" || entry.driverKind === "devReplay") return false;
  if (!entry.installed) return false;
  return isProviderInstancePickerReady(entry);
}

export function buildRunnerOptions(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  silanModel?: SilanModelRunnerOptionConfig,
): ReadonlyArray<RunnerOptionItem> {
  const options: Array<RunnerOptionItem> = [];
  const seenKeys = new Set<string>();

  if (silanModel?.ready) {
    const modelLabel = silanModel.modelLabel?.trim() || "Default";
    options.push({
      key: SILAN_MODEL_RUNNER_KEY,
      kind: "silanModel",
      runner: { kind: "silanModel" },
      instanceId: SILAN_MODEL_RUNNER_GROUP_ID,
      model: modelLabel,
      providerLabel: silanModel.providerLabel ?? "Silan",
      modelLabel,
      entry: null,
    });
    seenKeys.add(SILAN_MODEL_RUNNER_KEY);
  }

  for (const entry of entries) {
    if (!isSilanRunnerProviderReady(entry)) continue;
    for (const modelInfo of entry.models) {
      if (entry.driverKind === "antigravity" && modelInfo.slug === "default") continue;
      const key = `${entry.instanceId}::${modelInfo.slug}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      options.push({
        key,
        kind: "codingCli",
        runner: { kind: "codingCli", instanceId: entry.instanceId, model: modelInfo.slug },
        instanceId: String(entry.instanceId),
        model: modelInfo.slug,
        providerLabel: entry.displayName,
        modelLabel: getDisplayModelName(modelInfo),
        entry,
      });
    }
  }

  return options;
}

export interface FormattedBotRunnerLabel {
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly fullLabel: string;
  readonly matchedEntry: ProviderInstanceEntry | null;
}

export function formatBotRunnerLabel(
  runner: SilanBotRunner,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  silanModelLabel?: string,
): FormattedBotRunnerLabel {
  if (runner.kind === "silanModel") {
    const providerLabel = "Silan";
    const modelLabel = runner.model?.trim() || silanModelLabel?.trim() || "Silan";
    return {
      providerLabel,
      modelLabel,
      fullLabel: modelLabel === providerLabel ? providerLabel : `${providerLabel} · ${modelLabel}`,
      matchedEntry: null,
    };
  }
  const matchedEntry = entries.find((item) => item.instanceId === runner.instanceId) ?? null;
  const providerLabel = matchedEntry?.displayName ?? String(runner.instanceId);
  const modelLabel =
    matchedEntry?.models.find((m) => m.slug === runner.model)?.name ??
    getDisplayModelName({ slug: runner.model, name: runner.model });
  return {
    providerLabel,
    modelLabel,
    fullLabel: `${providerLabel} · ${modelLabel}`,
    matchedEntry,
  };
}

export interface BotRunnerUnavailableNotice {
  readonly kind: "unauthenticated" | "notInstalled" | "disabled" | "unavailable";
  readonly providerLabel: string;
  readonly message: string;
  readonly actionLabel: string;
  readonly settingsTo?: "/settings/providers" | "/settings/silan-model";
}

export function describeBotRunnerUnavailable(
  runner: SilanBotRunner,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  gt: ReturnType<typeof useGT>,
): BotRunnerUnavailableNotice {
  if (runner.kind === "silanModel") {
    return {
      kind: "unavailable",
      providerLabel: "Silan",
      message: gt("Silan model is not configured yet"),
      actionLabel: gt("Configure model in Settings"),
      settingsTo: "/settings/silan-model",
    };
  }
  const matchedEntry = entries.find((item) => item.instanceId === runner.instanceId) ?? null;
  const providerLabel = matchedEntry?.displayName ?? String(runner.instanceId);

  if (!matchedEntry) {
    return {
      kind: "unavailable",
      providerLabel,
      message: gt("{provider} is currently unavailable", { provider: providerLabel }),
      actionLabel: gt("Open provider settings"),
    };
  }
  if (!matchedEntry.enabled) {
    return {
      kind: "disabled",
      providerLabel,
      message: gt("{provider} is turned off in Settings", { provider: providerLabel }),
      actionLabel: gt("Open provider settings"),
    };
  }
  if (!matchedEntry.installed) {
    return {
      kind: "notInstalled",
      providerLabel,
      message: gt("{provider} is not installed yet", { provider: providerLabel }),
      actionLabel: gt("Open provider settings"),
    };
  }
  if (
    matchedEntry.snapshot?.auth?.status === "unauthenticated" ||
    (matchedEntry.snapshot?.setup?.canAuthenticate &&
      matchedEntry.snapshot?.auth?.status !== "authenticated")
  ) {
    return {
      kind: "unauthenticated",
      providerLabel,
      message: gt("Not signed in to {provider}", { provider: providerLabel }),
      actionLabel: gt("Sign in in Settings"),
    };
  }
  return {
    kind: "unavailable",
    providerLabel,
    message: gt("{provider} is currently unavailable", { provider: providerLabel }),
    actionLabel: gt("Open provider settings"),
  };
}

export function BotProviderUnavailableAlert({
  notice,
  className,
}: {
  readonly notice: Pick<BotRunnerUnavailableNotice, "message" | "actionLabel" | "settingsTo">;
  readonly className?: string;
}) {
  return (
    <p
      role="alert"
      data-testid="bot-provider-unavailable-alert"
      className={cn(
        "flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-destructive",
        className,
      )}
    >
      <span>{notice.message}</span>
      <span aria-hidden="true">·</span>
      <Link
        to={notice.settingsTo ?? "/settings/providers"}
        className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
      >
        <span>{notice.actionLabel}</span>
        <ArrowUpRightIcon className="size-3" />
      </Link>
    </p>
  );
}

export function BotRunnerBadge({
  runner,
  entries,
  silanModelLabel,
  className,
}: {
  readonly runner: SilanBotRunner;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModelLabel?: string;
  readonly className?: string;
}) {
  const { providerLabel, modelLabel, matchedEntry } = formatBotRunnerLabel(
    runner,
    entries,
    silanModelLabel,
  );

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-secondary/50 px-2 py-0.5 text-xs text-foreground",
        className,
      )}
    >
      {runner.kind === "silanModel" ? (
        <SilanMonogramAvatar size={14} />
      ) : matchedEntry ? (
        <ProviderInstanceIcon
          driverKind={matchedEntry.driverKind}
          displayName={matchedEntry.displayName}
          accentColor={matchedEntry.accentColor}
          acpRegistryIconUrl={matchedEntry.acpRegistryIconUrl}
          size="compact"
          showBadge={false}
          className="size-3.5"
          iconClassName="size-3.5"
        />
      ) : null}
      <span className="truncate font-normal">
        {providerLabel}
        {modelLabel !== providerLabel ? (
          <>
            {" "}
            · <span data-silan-mono="">{modelLabel}</span>
          </>
        ) : null}
      </span>
    </span>
  );
}

export function BotRunnerEffortGauges({
  value,
  entries,
  silanModel,
  disabled,
  compact,
  className,
  onChange,
}: {
  readonly value: SilanBotRunner | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
  readonly onChange: (next: SilanBotRunner) => void;
}) {
  if (!value) return null;

  if (value.kind === "silanModel") {
    const modelLabel = value.model?.trim() || silanModel?.modelLabel?.trim() || undefined;
    return (
      <SilanModelEffortLinearGauges
        mode="silan"
        compact={compact}
        modelId={modelLabel}
        modelTitle={modelLabel}
        effort={value.reasoningEffort ?? "default"}
        disabled={disabled}
        className={className}
        onEffortChange={(effort) => {
          onChange({ ...value, reasoningEffort: effort });
        }}
      />
    );
  }

  const matchedEntry = entries.find((entry) => entry.instanceId === value.instanceId) ?? null;
  const matchedModel = matchedEntry?.models.find((entry) => entry.slug === value.model) ?? null;
  const descriptors = matchedModel?.capabilities?.optionDescriptors;
  if (!descriptors || findReasoningOptionDescriptor(descriptors) === null) {
    return null;
  }

  return (
    <SilanModelEffortLinearGauges
      mode="descriptors"
      compact={compact}
      modelId={value.model}
      modelTitle={matchedModel?.name || value.model}
      descriptors={descriptors}
      options={value.options}
      disabled={disabled}
      className={className}
      onOptionsChange={(nextOptions) => {
        const { options: _previousOptions, ...base } = value;
        onChange(nextOptions.length > 0 ? { ...base, options: [...nextOptions] } : base);
      }}
    />
  );
}

export function BotRunnerSelect({
  value,
  entries,
  silanModel,
  disabled,
  ariaLabel,
  showEffortGauges = true,
  onChange,
  wrapperClassName,
}: {
  readonly value: SilanBotRunner | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly showEffortGauges?: boolean;
  readonly onChange: (next: SilanBotRunner) => void;
  readonly wrapperClassName?: string;
}) {
  const gt = useGT();
  const options = buildRunnerOptions(entries, silanModel);
  const selectedKey = value ? runnerKey(value) : "";
  const activeOption = selectedKey ? options.find((opt) => opt.key === selectedKey) : undefined;

  const hasNonEmptyValue = Boolean(
    value && (value.kind === "silanModel" || value.model.trim().length > 0),
  );
  const formattedFallback =
    hasNonEmptyValue && value ? formatBotRunnerLabel(value, entries, silanModel?.modelLabel) : null;
  const fallbackLabel = formattedFallback?.fullLabel ?? gt("Select provider & model");
  const hasReadyOptionForValue = Boolean(
    value &&
    options.some((opt) =>
      value.kind === "silanModel"
        ? opt.kind === "silanModel"
        : opt.kind === "codingCli" && opt.instanceId === String(value.instanceId),
    ),
  );
  const unavailableNotice =
    hasNonEmptyValue && value && !activeOption && !hasReadyOptionForValue
      ? describeBotRunnerUnavailable(value, entries, gt)
      : null;

  if (options.length === 0) {
    return (
      <div
        data-testid="bot-runner-empty"
        className={cn(
          "flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground",
          wrapperClassName,
        )}
      >
        <span>
          {unavailableNotice ? unavailableNotice.message : gt("No signed-in providers ready.")}
        </span>
        <span aria-hidden="true">·</span>
        <Link
          to={unavailableNotice?.settingsTo ?? "/settings/providers"}
          className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
        >
          {unavailableNotice ? unavailableNotice.actionLabel : gt("Sign in in Settings")}
          <ArrowUpRightIcon className="size-3" />
        </Link>
      </div>
    );
  }

  return (
    <div className={wrapperClassName}>
      <Select
        value={activeOption?.key ?? ""}
        disabled={disabled}
        onValueChange={(nextKey) => {
          if (!nextKey) return;
          const chosen = options.find((opt) => opt.key === nextKey);
          if (chosen) {
            onChange(chosen.runner);
          }
        }}
      >
        <SelectTrigger size="sm" aria-label={ariaLabel} className="w-full">
          <SelectValue>
            {activeOption ? (
              <span className="inline-flex items-center gap-1.5 truncate">
                {activeOption.kind === "silanModel" ? (
                  <SilanMonogramAvatar size={14} />
                ) : activeOption.entry ? (
                  <ProviderInstanceIcon
                    driverKind={activeOption.entry.driverKind}
                    displayName={activeOption.entry.displayName}
                    accentColor={activeOption.entry.accentColor}
                    acpRegistryIconUrl={activeOption.entry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span className="truncate">
                  {activeOption.providerLabel} ·{" "}
                  <span data-silan-mono="">{activeOption.modelLabel}</span>
                </span>
              </span>
            ) : formattedFallback && !unavailableNotice ? (
              <span className="inline-flex items-center gap-1.5 truncate">
                {value?.kind === "silanModel" ? (
                  <SilanMonogramAvatar size={14} />
                ) : formattedFallback.matchedEntry ? (
                  <ProviderInstanceIcon
                    driverKind={formattedFallback.matchedEntry.driverKind}
                    displayName={formattedFallback.matchedEntry.displayName}
                    accentColor={formattedFallback.matchedEntry.accentColor}
                    acpRegistryIconUrl={formattedFallback.matchedEntry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span className="truncate">
                  {formattedFallback.providerLabel} ·{" "}
                  <span data-silan-mono="">{formattedFallback.modelLabel}</span>
                </span>
              </span>
            ) : (
              <span className="truncate text-muted-foreground">
                {fallbackLabel}
                {unavailableNotice ? ` · ${unavailableNotice.message}` : ""}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {groupRunnerOptionsByProvider(options).map((group) => {
            const firstEntry = group.options[0]?.entry ?? null;
            const isSilanGroup = group.instanceId === SILAN_MODEL_RUNNER_GROUP_ID;
            return (
              <SelectGroup key={group.instanceId}>
                <SelectGroupLabel>
                  <span className="inline-flex items-center gap-1.5">
                    {isSilanGroup ? (
                      <SilanMonogramAvatar size={14} />
                    ) : firstEntry ? (
                      <ProviderInstanceIcon
                        driverKind={firstEntry.driverKind}
                        displayName={firstEntry.displayName}
                        accentColor={firstEntry.accentColor}
                        acpRegistryIconUrl={firstEntry.acpRegistryIconUrl}
                        size="compact"
                        showBadge={false}
                        className="size-3.5"
                        iconClassName="size-3.5"
                      />
                    ) : null}
                    <span>{group.providerLabel}</span>
                  </span>
                </SelectGroupLabel>
                {group.options.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key}>
                    <span data-silan-mono="" className="truncate">
                      {opt.modelLabel}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            );
          })}
        </SelectPopup>
      </Select>
      {showEffortGauges ? (
        <BotRunnerEffortGauges
          value={value}
          entries={entries}
          {...(silanModel ? { silanModel } : {})}
          {...(disabled !== undefined ? { disabled } : {})}
          compact
          className="mt-2.5"
          onChange={onChange}
        />
      ) : null}
    </div>
  );
}

export function BotRunnerOverrideControl({
  bot,
  effectiveRunner,
  isOverride,
  entries,
  silanModel,
  disabled,
  scopeLabel,
  subtitleSuffix,
  onSelectRunner,
  onResetDefault,
}: {
  readonly bot: Pick<SilanBotRosterEntry, "id" | "name" | "defaultRunner">;
  readonly effectiveRunner: SilanBotRunner;
  readonly isOverride: boolean;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly disabled?: boolean;
  readonly scopeLabel: string;
  readonly subtitleSuffix?: string;
  readonly onSelectRunner: (runner: SilanBotRunner) => void;
  readonly onResetDefault: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const options = buildRunnerOptions(entries, silanModel);
  const effectiveLabel = formatBotRunnerLabel(effectiveRunner, entries, silanModel?.modelLabel);
  const defaultLabel = formatBotRunnerLabel(bot.defaultRunner, entries, silanModel?.modelLabel);

  const menuContent = (
    <MenuPopup align="end" data-testid={`bot-runner-override-menu-${bot.id}`}>
      <MenuGroup>
        <MenuGroupLabel>{scopeLabel}</MenuGroupLabel>
        {options.length === 0 ? (
          <MenuItem onClick={() => void navigate({ to: "/settings/providers" })}>
            <span className="flex-1 text-muted-foreground">
              {gt("No signed-in providers ready.")}
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary">
              {gt("Sign in in Settings")}
              <ArrowUpRightIcon className="size-3" />
            </span>
          </MenuItem>
        ) : (
          options.map((opt) => {
            const isCurrent = silanBotRunnerEqual(opt.runner, effectiveRunner);
            return (
              <MenuItem key={opt.key} onClick={() => onSelectRunner(opt.runner)}>
                {opt.kind === "silanModel" ? (
                  <SilanMonogramAvatar size={14} className="shrink-0" />
                ) : opt.entry ? (
                  <ProviderInstanceIcon
                    driverKind={opt.entry.driverKind}
                    displayName={opt.entry.displayName}
                    accentColor={opt.entry.accentColor}
                    acpRegistryIconUrl={opt.entry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5 shrink-0"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span className="min-w-0 flex-1 truncate">
                  {opt.providerLabel} · <span data-silan-mono="">{opt.modelLabel}</span>
                </span>
                {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
              </MenuItem>
            );
          })
        )}
      </MenuGroup>
      {isOverride ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={onResetDefault}>
            <span className="truncate">
              {gt("Reset to default ({runner})", { runner: defaultLabel.fullLabel })}
            </span>
          </MenuItem>
        </>
      ) : null}
    </MenuPopup>
  );

  if (isOverride) {
    return (
      <div className="mt-0.5 flex flex-col gap-1">
        {subtitleSuffix ? (
          <div className="truncate text-2xs text-muted-foreground">{subtitleSuffix}</div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  disabled={disabled}
                  data-testid={`bot-runner-override-badge-${bot.id}`}
                  aria-label={gt("Temporary runner for {name}: {runner}", {
                    name: bot.name,
                    runner: effectiveLabel.fullLabel,
                  })}
                  className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md bg-silan-accent-surface px-1.5 py-0.5 text-2xs font-medium text-primary hover:opacity-90 disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                />
              }
            >
              <span className="truncate">
                {gt("Temp: {runner}", { runner: effectiveLabel.fullLabel })}
              </span>
              <ChevronDownIcon className="size-2.5 shrink-0 opacity-75" strokeWidth={1.7} />
            </MenuTrigger>
            {menuContent}
          </Menu>
          <button
            type="button"
            disabled={disabled}
            data-silan-txt-act=""
            data-testid={`bot-runner-override-reset-${bot.id}`}
            onClick={onResetDefault}
            className="shrink-0 text-2xs disabled:opacity-50"
          >
            {gt("Reset default")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-muted-foreground">
      <span className="min-w-0 truncate">
        {subtitleSuffix
          ? `${effectiveLabel.providerLabel} · ${subtitleSuffix}`
          : effectiveLabel.fullLabel}
      </span>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              data-silan-txt-act=""
              data-testid={`bot-runner-override-trigger-${bot.id}`}
              aria-label={gt("Switch runner for {name}", { name: bot.name })}
              className="inline-flex shrink-0 items-center gap-0.5 text-2xs disabled:opacity-50"
            />
          }
        >
          <span>{gt("Switch for now…")}</span>
        </MenuTrigger>
        {menuContent}
      </Menu>
    </div>
  );
}
