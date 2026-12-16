import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationMessage } from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanRunFailureAction } from "../../../components/silan/SilanConversation.logic";
import { silanSettingsSearch } from "../../shell/silanSearch";

type SilanFailureLinkAction = Extract<
  SilanRunFailureAction,
  "settings" | "changeModel" | "raiseLimit"
>;

type SilanFailureActionTarget =
  | {
      readonly kind: "navigate";
      readonly to: "/settings/silan-model";
      readonly search: ReturnType<typeof silanSettingsSearch>;
      readonly hash: string;
    }
  | {
      readonly kind: "openModelPicker";
    };

export function resolveSilanFailureActionTarget(input: {
  readonly action: SilanFailureLinkAction;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly hasInPlaceModelPicker: boolean;
}): SilanFailureActionTarget {
  if (input.action === "changeModel" && input.hasInPlaceModelPicker) {
    return { kind: "openModelPicker" };
  }
  return {
    kind: "navigate",
    to: "/settings/silan-model",
    search: silanSettingsSearch(input.explicitEnvironmentId),
    hash: "silan-model",
  };
}

export function shouldRetryAsResendWithModelOverride(input: {
  readonly runModel?: string | undefined;
  readonly overrideModel?: string | undefined;
}): boolean {
  const override = input.overrideModel?.trim();
  if (!override) return false;
  return override !== input.runModel?.trim();
}

/**
 * Regenerate resends the turn's user message as a new turn (the same path as the failure
 * card's "resend"), so it is offered only on the latest settled reply the user can act on.
 */
export function canRegenerateSilanReply(input: {
  readonly runStatus: SilanRunSummary["status"];
  readonly runOrigin: SilanRunSummary["origin"];
  readonly messageLifecycle: SilanConversationMessage["lifecycle"];
  readonly isLatest: boolean;
  readonly busy: boolean;
  readonly modelConfigured: boolean;
  readonly canSubmit: boolean;
}): boolean {
  return (
    input.isLatest &&
    !input.busy &&
    input.modelConfigured &&
    input.canSubmit &&
    input.runStatus === "completed" &&
    input.runOrigin !== "coordinator_continuation" &&
    input.messageLifecycle === "active"
  );
}
