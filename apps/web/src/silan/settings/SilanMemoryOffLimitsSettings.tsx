import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES,
  type SilanMemoryOffLimitsCategory,
} from "@t3tools/contracts/silan/memory";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Switch } from "../../components/ui/switch";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { mutateMemoryEntryRpcCommand, silanMemoryEntriesQueryAtom } from "../her/silanHerQueries";
import { toggleSilanOffLimitsCategory } from "./silanMemoryOffLimits.logic";

/** Whole categories Silan must never turn into memories, stored on the connected device. */
export function SilanMemoryOffLimitsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const canMutate = useAtomValue(mutateMemoryEntryRpcCommand.permissionAtom(environmentId));
  const mutate = useAtomCommand(mutateMemoryEntryRpcCommand, { reportFailure: false });
  const query = useEnvironmentQuery(
    memorySupported
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: { environmentId, filterKey: "settings:off-limits", params: { limit: 1 } },
        })
      : null,
  );
  const [optimistic, setOptimistic] = useState<{
    readonly basis: string;
    readonly next: ReadonlyArray<SilanMemoryOffLimitsCategory>;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  if (!memorySupported) return null;

  const serverCategories = query.data?.offLimitsCategories ?? [];
  const serverKey = serverCategories.join(",");
  const blocked =
    optimistic !== null && optimistic.basis === serverKey ? optimistic.next : serverCategories;
  const meta = setting("silan-memory-off-limits");
  const loading = query.data === null;

  const handleToggle = async (category: SilanMemoryOffLimitsCategory, off: boolean) => {
    const next = toggleSilanOffLimitsCategory(blocked, category, off);
    setFailed(false);
    setOptimistic({ basis: serverKey, next });
    const result = await mutate({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: { action: "setOffLimitsCategories", categories: next },
      },
    });
    if (!AsyncResult.isSuccess(result)) {
      setOptimistic(null);
      setFailed(true);
      return;
    }
    query.refresh();
  };

  const categoryCopy = (
    category: SilanMemoryOffLimitsCategory,
  ): { readonly title: string; readonly description: string } => {
    switch (category) {
      case "health":
        return {
          title: gt("Health & wellbeing", { $context: "silan memory off-limits category" }),
          description: gt("Conditions, symptoms, medication, and mental health."),
        };
      case "finance":
        return {
          title: gt("Finances", { $context: "silan memory off-limits category" }),
          description: gt("Income, debts, balances, and spending."),
        };
      case "credentials":
        return {
          title: gt("Passwords & account details", {
            $context: "silan memory off-limits category",
          }),
          description: gt("Passwords, codes, card numbers, and sign-in details."),
        };
      case "intimate":
        return {
          title: gt("Intimate & private life", { $context: "silan memory off-limits category" }),
          description: gt("Relationships, sexuality, and other private matters."),
        };
    }
  };

  return (
    <SettingsSection id="silan-memory-off-limits-section" title={meta.title}>
      <SettingsRow
        id={meta.id}
        title={gt("Never remember these")}
        description={gt(
          "Silan still answers when you mention them, but does not save them as memories. Turning one on also stops new memories in that category from now on.",
        )}
      >
        {failed ? (
          <p role="alert" className="mt-1 text-xs text-destructive-foreground">
            <T>Could not save this change. Check the connection, then try again.</T>
          </p>
        ) : null}
      </SettingsRow>
      {SILAN_MEMORY_OFF_LIMITS_CATEGORIES.map((category) => {
        const copy = categoryCopy(category);
        return (
          <SettingsRow
            key={category}
            title={copy.title}
            description={copy.description}
            control={
              <Switch
                checked={blocked.includes(category)}
                disabled={!canMutate || loading}
                aria-label={copy.title}
                onCheckedChange={(checked) => void handleToggle(category, Boolean(checked))}
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}
