import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useContext, useState } from "react";

import { Button } from "../../components/ui/button";
import { silan, silanDrafts } from "../../state/silan";
import { focusSilanComposer } from "../shell/silanShellState";
import { useSilanSpacesState } from "../spaces";
import { shouldOfferSilanSampleSpace } from "./silanStarterShowcase.logic";

/** Cold-start examples under the empty composer: one click fills the composer, nothing is sent. */
export function SilanStarterShowcase({
  environmentId,
  explicitEnvironmentId,
  conversationId,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const spacesSupported = useAtomValue(silan.spacesCapability(environmentId));
  const canMutateSpace = useAtomValue(silan.mutateSpace.permissionAtom(environmentId));
  const { spaces, isPending, createSpace } = useSilanSpacesState(
    spacesSupported ? environmentId : null,
  );
  const [creating, setCreating] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);

  const prompts = [
    gt("Help me plan this week. List what matters most and what can wait.", {
      $context: "silan starter example prompt",
    }),
    gt("Remember that I prefer short answers with bullet points.", {
      $context: "silan starter example prompt",
    }),
    gt("Draft a checklist for moving to a new apartment and save it as a note.", {
      $context: "silan starter example prompt",
    }),
  ];

  const offerSampleSpace =
    !isPending &&
    shouldOfferSilanSampleSpace({
      canMutateSpace,
      spacesSupported,
      spaceCount: spaces.length,
    });

  const handleCreateSample = async () => {
    if (creating) return;
    setCreating(true);
    setCreateFailed(false);
    const result = await createSpace({
      title: gt("Sample: weekend trip", { $context: "silan sample space title" }),
      goal: gt("Plan a two-day weekend trip: route, budget, and a packing list.", {
        $context: "silan sample space goal",
      }),
    });
    setCreating(false);
    if (!result.ok) {
      setCreateFailed(true);
      return;
    }
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId: result.spaceId },
      search: explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {},
    });
  };

  return (
    <div data-silan-starter-showcase="" className="mt-5 flex w-full flex-col gap-1">
      <p className="px-3 pb-1 text-xs text-muted-foreground">
        <T>Try one of these</T>
      </p>
      {prompts.map((prompt) => (
        <button
          key={prompt}
          type="button"
          data-silan-starter-prompt=""
          onClick={() => {
            silanDrafts.setText(registry, environmentId, conversationId, prompt);
            focusSilanComposer();
          }}
          className="w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-silan-nav text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {prompt}
        </button>
      ))}
      {offerSampleSpace ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-3 text-xs text-muted-foreground">
          <span>
            <T>A space keeps the topics, notes, and files of one project together.</T>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={creating}
            onClick={() => void handleCreateSample()}
          >
            {creating ? <T>Creating…</T> : <T>Create a sample space</T>}
          </Button>
        </div>
      ) : null}
      {createFailed ? (
        <p role="alert" className="px-3 text-xs text-destructive-foreground">
          <T>Could not create the sample space. Try again.</T>
        </p>
      ) : null}
    </div>
  );
}
