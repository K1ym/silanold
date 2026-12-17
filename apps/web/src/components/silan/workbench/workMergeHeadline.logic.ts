import type {
  SilanWork,
  SilanWorkGitHandoff,
  SilanWorkMergeReceipt,
} from "@t3tools/contracts/silan/work";

import { shortGitSha } from "../SilanWorkGitHandoffPanel.logic";

export type WorkMergePrerequisite =
  | "running"
  | "noCommit"
  | "awaitingAcceptance"
  | "behindTarget"
  | "checks";

/** The one conclusion the merge panel leads with: merged, waiting to merge, or not ready yet. */
export type WorkMergeHeadline =
  | {
      readonly kind: "merged";
      readonly targetBranch: string;
      readonly shortSha: string | null;
      /** True when a fresh read shows the main branch already contains this branch's head. */
      readonly detectedFromGit: boolean;
    }
  | {
      readonly kind: "pendingMerge";
      readonly accepted: boolean;
      readonly canMergeInApp: boolean;
      readonly manualCommand: string | null;
    }
  | {
      readonly kind: "prerequisites";
      readonly reason: WorkMergePrerequisite;
    };

/** Copy-paste steps for merging by hand; branch names stay here, out of headings. */
export function buildManualMergeCommand(input: {
  readonly branch: string | null | undefined;
  readonly targetBranch: string;
}): string | null {
  const branch = input.branch?.trim();
  if (!branch) return null;
  return `git switch ${input.targetBranch} && git merge --ff-only ${branch}`;
}

export function resolveWorkMergeHeadline(input: {
  readonly work: Pick<SilanWork, "status" | "delegation"> | null;
  readonly gitHandoff: SilanWorkGitHandoff | undefined;
  readonly mergeReceipt: SilanWorkMergeReceipt | undefined;
  readonly targetBranch: string;
  readonly targetHeadCommit?: string | undefined;
  readonly running: boolean;
  readonly mergeAllowed: boolean;
  readonly behindTarget: boolean;
  readonly canAccept: boolean;
}): WorkMergeHeadline {
  if (input.mergeReceipt) {
    return {
      kind: "merged",
      targetBranch: input.mergeReceipt.targetBranch,
      shortSha: shortGitSha(input.mergeReceipt.mergedCommit),
      detectedFromGit: false,
    };
  }
  const gitHandoff = input.gitHandoff;
  if (gitHandoff && input.targetHeadCommit && input.targetHeadCommit === gitHandoff.headCommit) {
    return {
      kind: "merged",
      targetBranch: input.targetBranch,
      shortSha: shortGitSha(gitHandoff.headCommit),
      detectedFromGit: true,
    };
  }
  if (input.running) return { kind: "prerequisites", reason: "running" };
  if (!gitHandoff) return { kind: "prerequisites", reason: "noCommit" };

  const accepted =
    input.work?.status === "completed" || input.work?.delegation?.result?.status === "userAccepted";
  const manualCommand = buildManualMergeCommand({
    branch: gitHandoff.branch,
    targetBranch: input.targetBranch,
  });
  if (input.mergeAllowed) {
    return { kind: "pendingMerge", accepted, canMergeInApp: true, manualCommand };
  }
  if (input.canAccept && !accepted) return { kind: "prerequisites", reason: "awaitingAcceptance" };
  if (input.behindTarget) return { kind: "prerequisites", reason: "behindTarget" };
  if (accepted) return { kind: "pendingMerge", accepted, canMergeInApp: false, manualCommand };
  return { kind: "prerequisites", reason: "checks" };
}
