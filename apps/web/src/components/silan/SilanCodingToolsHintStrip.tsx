import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { listSilanReadyProviders } from "../../silan/onboarding/silanOnboarding.logic";
import { serverEnvironment } from "../../state/server";

const CODING_TOOLS_HINT_DISMISSED_KEY = "silan:dismissed-coding-tools-hint:v1";

/**
 * Quiet, dismissible hint strip shown below the empty-home composer ONLY when her chat model
 * is configured and zero coding providers are ready on this environment.
 */
export function SilanCodingToolsHintStrip({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [dismissed, setDismissed] = useLocalStorage(
    CODING_TOOLS_HINT_DISMISSED_KEY,
    false,
    Schema.Boolean,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);

  if (dismissed || !providers) return null;
  const readyProviders = listSilanReadyProviders({ providers, settings });
  if (readyProviders.length > 0) return null;

  return (
    <div
      role="status"
      data-silan-coding-tools-hint=""
      className="mt-3 flex w-full items-center gap-2 text-xs leading-5 text-muted-foreground"
    >
      <p className="min-w-0 flex-1 truncate">
        <T>No coding CLI configured</T>
        {" · "}
        <T>Configure Claude Code or Codex to edit code and run commands.</T>
      </p>
      <Link
        to="/settings/providers"
        search={{ environmentId }}
        className="shrink-0 rounded-md px-1.5 py-0.5 font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
      >
        <T context="coding tools light hint">Set up</T>
      </Link>
      <button
        type="button"
        aria-label={gt("Dismiss coding tools hint")}
        onClick={() => setDismissed(true)}
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <XIcon className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
