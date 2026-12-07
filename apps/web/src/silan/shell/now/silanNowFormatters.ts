import {
  formatSilanRunnerName,
  type SilanNowDecisionAction,
  type SilanNowDoneFact,
  type SilanNowErrorFact,
  type SilanNowWaitFact,
  type SilanNowWorkFact,
} from "@t3tools/client-runtime/state/silan";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type { useGT } from "gt-react";

export function formatSyncTime(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function formatAskRuleLabel(rule: SilanDelegationAskRule, gt: ReturnType<typeof useGT>): string {
  switch (rule.kind) {
    case "action":
      return {
        send: gt("sending outside"),
        pay: gt("spending money"),
        deleteOutsideWorkdir: gt("deleting files outside the workspace"),
      }[rule.action];
    case "executor":
      return formatSilanRunnerName(rule.instanceId);
    case "path":
      return rule.glob;
    case "mcp":
      return rule.tool ? `${rule.server}/${rule.tool}` : rule.server;
    case "unknown":
      return rule.rawKind;
  }
}

export function formatWaitFact(fact: SilanNowWaitFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "reasonText":
      return fact.text;
    case "pendingReason":
      switch (fact.reason) {
        case "approvalMode":
          return gt("You set “Ask me every time”");
        case "userRequested":
          return gt("You asked to check with you first");
        case "askBefore":
          return fact.askRule
            ? gt("Matched an “Ask me first” rule: {rule}", {
                rule: formatAskRuleLabel(fact.askRule, gt),
              })
            : gt("Matched an “Ask me first” rule");
        case "attemptsExceeded":
          return gt("Exceeds the {count}-attempt limit", { count: fact.count ?? 1 });
        case "minutesExceeded":
          return gt("Exceeds the {count}-minute limit", { count: fact.count ?? 60 });
        case "concurrencyLimit":
          return gt("{count} tasks already running", { count: fact.count ?? 1 });
        case "noEnabledExecutors":
          return gt("No runners enabled. Enable one in Settings.");
        case "mcpWrite":
          return gt("Uses a tool to write");
        case "credentialUse":
          return gt("Uses saved credentials");
      }
      break;
    case "boundary":
      return fact.paths.length > 0
        ? gt("It may have touched files outside the workspace: {paths}", {
            paths: fact.paths.join(", "),
          })
        : (fact.summary ?? gt("It may have touched files outside the workspace."));
    case "review":
      return fact.allPassed
        ? gt("All acceptance checks passed")
        : gt("Some acceptance checks did not pass");
    case "clarification":
      return fact.text ?? gt("Needs your input before continuing", { $context: "silan now" });
    case "botDecisionKind":
      return {
        command: gt("Wants to run an external command", { $context: "silan now" }),
        fileChange: gt("Wants to change files outside usual bounds", { $context: "silan now" }),
        clarification: gt("Needs your decision to continue", { $context: "silan now" }),
        boundary: gt("Touched files outside the workspace", { $context: "silan now" }),
        delegation: gt("Wants to involve another companion", { $context: "silan now" }),
      }[fact.decisionKind];
    case "threadPending":
      return {
        approval: gt("Waiting for approval in thread", { $context: "silan now" }),
        input: gt("Waiting for your reply in thread", { $context: "silan now" }),
        plan: gt("Plan ready for your approval", { $context: "silan now" }),
      }[fact.pendingKind];
    case "category":
      return fact.writes ? gt("Writes files") : gt("Reads files");
  }
}

export function formatErrorFact(fact: SilanNowErrorFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "detail":
      return fact.text;
    case "verificationFailed":
      return fact.criterion
        ? gt("Verification check did not pass: {criterion}", { criterion: fact.criterion })
        : gt("Acceptance checks did not pass.");
    case "needsVerification":
      return gt("The outcome could not be confirmed. Silan stopped here without retrying.");
    case "boundaryViolation":
      return gt("It may have touched files outside the workspace.");
    case "executionFailed":
      return gt("Stopped after an execution error.");
  }
}

export function formatWorkFact(fact: SilanNowWorkFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "step":
      return fact.testsTotal && fact.testsTotal > 0
        ? `${fact.text} · ${fact.testsPassed ?? 0}/${fact.testsTotal}`
        : fact.text;
    case "tests":
      return gt("Tests {passed}/{total} passed", { passed: fact.passed, total: fact.total });
    case "files":
      return gt("{count, plural, one {# file} other {# files}}", { count: fact.count });
    case "runner":
      return fact.name;
    case "queued":
      return gt("Queued to start", { $context: "silan now working fact" });
    case "active":
      return gt("In progress", { $context: "silan now working fact" });
  }
}

export function formatDoneFact(fact: SilanNowDoneFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "tests":
      return gt("Tests {passed}/{total} passed", { passed: fact.passed, total: fact.total });
    case "checks":
      return gt("{passed}/{total} checks passed", { passed: fact.passed, total: fact.total });
    case "files":
      return gt("{count, plural, one {# file} other {# files}}", { count: fact.count });
    case "completed":
      return gt("Finished today", { $context: "silan now done fact" });
  }
}

export function decisionButtonLabel(
  labelKind: SilanNowDecisionAction["labelKind"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (labelKind) {
    case "allow":
      return gt("Allow");
    case "no":
      return gt("No");
    case "accept":
      return gt("Accept");
    case "reject":
      return gt("Reject");
  }
}
