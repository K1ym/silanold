import type { useGT } from "gt-react";

import type { SilanInboxCardButton, SilanInboxCategory } from "./silanInbox.logic";

export function formatInboxKindLabel(
  category: SilanInboxCategory,
  gt: ReturnType<typeof useGT>,
): string {
  switch (category) {
    case "credential":
      return gt("Credential request");
    case "approve":
      return gt("Delegation approval");
    case "propose":
      return gt("Bot proposal");
    case "ask":
      return gt("Bot question");
    case "accept":
      return gt("Acceptance");
  }
}

export function formatInboxActionButtonLabel(
  btn: SilanInboxCardButton,
  gt: ReturnType<typeof useGT>,
): string {
  switch (btn.labelKind) {
    case "allow":
      return gt("Allow");
    case "allowDelete":
      return gt("Allow delete");
    case "deny":
      return gt("Deny", { $context: "silan inbox" });
    case "dismissProposal":
      return gt("Dismiss", { $context: "silan inbox" });
    case "editProposal":
      return gt("Edit details…");
    case "acceptProposal":
      return gt("Create and enable");
    case "customChoice":
      return btn.customLabel ?? gt("Confirm");
    case "confirmContinue":
      return gt("Confirm and continue");
    case "replyInTopic":
      return gt("Reply in topic");
    case "openGroup":
      return gt("Open group");
    case "openBot":
      return gt("Open Bot");
    case "openSpace":
      return gt("Open space");
    case "acceptChanges":
      return gt("Accept changes");
    case "returnForChanges":
      return gt("Return for changes");
    case "acceptKeep":
      return gt("Accept and keep");
    case "retryWork":
      return gt("Retry", { $context: "silan inbox" });
  }
}
