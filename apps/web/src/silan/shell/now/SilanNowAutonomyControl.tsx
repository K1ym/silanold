import {
  AuthSettingsWriteScope,
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "../../../components/ui/popover";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import { useEnvironmentScope } from "../../../state/session";
import {
  buildSilanAutonomySettingsPatch,
  resolveSilanAutonomyLevel,
  type SilanAutonomyLevel,
} from "../../settings/silanDelegation.logic";

export function SilanNowAutonomyTrigger({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  if (environmentId === null) {
    return (
      <span className="inline-flex items-center gap-0.5 text-2xs leading-3.75 text-muted-foreground">
        {gt("Autonomy: {level}", {
          level: gt("Usual", { $context: "silan autonomy tier" }),
          $context: "silan now autonomy label",
        })}
      </span>
    );
  }
  return <SilanNowAutonomyPopover environmentId={environmentId} />;
}

function SilanNowAutonomyPopover({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const delegation = settings.silanDelegation ?? DEFAULT_SILAN_DELEGATION_SETTINGS;
  const activeLevel = resolveSilanAutonomyLevel(delegation);

  const tiers: ReadonlyArray<{
    readonly level: SilanAutonomyLevel;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      level: "askAll",
      label: gt("Ask me more", { $context: "silan autonomy tier" }),
      description: gt("Always confirm before changes or delegation", {
        $context: "silan autonomy tier description",
      }),
    },
    {
      level: "normal",
      label: gt("Usual", { $context: "silan autonomy tier" }),
      description: gt("Auto-approve routine steps, ask before external or out-of-bounds actions", {
        $context: "silan autonomy tier description",
      }),
    },
    {
      level: "autonomous",
      label: gt("Ask me less", { $context: "silan autonomy tier" }),
      description: gt("Act within boundaries and log decisions in Decided for you", {
        $context: "silan autonomy tier description",
      }),
    },
  ];

  const activeTier = tiers.find((tier) => tier.level === activeLevel) ?? tiers[1]!;

  const selectLevel = (nextLevel: SilanAutonomyLevel) => {
    setOpen(false);
    if (!canWrite || nextLevel === activeLevel) return;
    updateSettings({
      silanDelegation: buildSilanAutonomySettingsPatch(delegation, nextLevel),
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-silan-now-autonomy-trigger=""
            aria-label={gt("Autonomy: {level}", {
              level: activeTier.label,
              $context: "silan now autonomy label",
            })}
            onClick={(event) => event.stopPropagation()}
            className="inline-flex min-w-0 cursor-pointer items-center gap-0.5 rounded -ms-0.5 px-1 py-px text-2xs leading-4 whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <span>
          {gt("Autonomy: {level}", {
            level: activeTier.label,
            $context: "silan now autonomy label",
          })}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 shrink-0 opacity-75"
          strokeWidth={1.6}
        />
      </PopoverTrigger>
      <PopoverPopup align="start" side="bottom" sideOffset={6} padding="none">
        <div
          role="radiogroup"
          aria-label={gt("Autonomy level", { $context: "silan autonomy menu" })}
          className="flex w-56 flex-col gap-0.5 p-1.5"
        >
          {tiers.map((tier) => {
            const selected = tier.level === activeLevel;
            return (
              <button
                key={tier.level}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!canWrite}
                onClick={() => selectLevel(tier.level)}
                className={cn(
                  "flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-start outline-none transition-colors disabled:pointer-events-none disabled:opacity-50",
                  selected
                    ? "bg-silan-accent-surface"
                    : "hover:bg-silan-row focus-visible:bg-silan-row",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-xs leading-4 font-medium",
                      selected ? "text-primary" : "text-foreground",
                    )}
                  >
                    {tier.label}
                  </span>
                  <span className="mt-0.5 block text-2xs leading-3.75 text-muted-foreground">
                    {tier.description}
                  </span>
                </span>
                {selected ? (
                  <CheckIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-primary"
                    strokeWidth={1.8}
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
