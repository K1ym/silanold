import {
  EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ProviderOptionSelections,
  type ThreadId,
} from "@t3tools/contracts";
import type {
  SilanBotAccessLevel,
  SilanBotDecisionId,
  SilanBotGroupId,
  SilanBotId,
  SilanBotProjectRole,
} from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanConversationId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);

export interface SilanInboxSearch {
  readonly environmentId?: EnvironmentId;
  readonly space?: string;
}

export function validateSilanInboxSearch(search: Record<string, unknown>): SilanInboxSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const space =
    typeof search.space === "string" && search.space.trim().length > 0
      ? search.space.trim()
      : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(space === undefined ? {} : { space }),
  };
}

export type SilanInboxSpaceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "other" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId };

export function parseSilanInboxSpaceFilter(raw: string | undefined): SilanInboxSpaceFilter {
  if (!raw || raw === "all") return { kind: "all" };
  if (raw === "other") return { kind: "other" };
  return { kind: "space", spaceId: raw as SilanSpaceId };
}

export type SilanInboxCategory = "credential" | "approve" | "propose" | "ask" | "accept";

export const CATEGORY_URGENCY_RANK: Readonly<Record<SilanInboxCategory, number>> = {
  credential: 0,
  approve: 0,
  propose: 1,
  ask: 2,
  accept: 3,
};

export type SilanInboxSourceLink =
  | {
      readonly kind: "conversation";
      readonly conversationId: SilanConversationId;
      readonly title: string;
      readonly relation: "inTopic" | "fromTopic";
    }
  | {
      readonly kind: "note";
      readonly pageId: SilanWorkObjectId;
      readonly title: string;
      readonly style: "compareNote" | "openInNotes";
    }
  | {
      readonly kind: "group";
      readonly groupId: SilanBotGroupId;
      readonly title: string;
    }
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
      readonly title: string;
    }
  | {
      readonly kind: "space";
      readonly spaceId: SilanSpaceId;
      readonly title: string;
    }
  | {
      readonly kind: "workDiff";
      readonly workId: SilanWorkId;
      readonly conversationId: SilanConversationId;
      readonly threadId?: ThreadId | undefined;
      readonly botId?: SilanBotId | undefined;
      readonly avatarSeed?: string | undefined;
      readonly title: string;
      readonly projectId?: ProjectId | undefined;
    };

export type SilanInboxActionMutation =
  | {
      readonly kind: "botDecision";
      readonly decisionId: SilanBotDecisionId;
      readonly decision: "approve" | "deny";
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "botProposal";
      readonly botId: SilanBotId;
      readonly expectedRevision: SilanRevision;
      readonly accept: boolean;
    }
  | {
      readonly kind: "openProposalEditor";
      readonly botId: SilanBotId;
    }
  | {
      readonly kind: "workDecision";
      readonly action: "approve" | "revoke" | "accept" | "reject";
      readonly conversationId: SilanConversationId;
      readonly workId: SilanWorkId;
      readonly expectedRevision: SilanRevision;
      readonly attempt?: number | undefined;
      readonly instanceId?: ProviderInstanceId | undefined;
      readonly model?: string | undefined;
      readonly options?: ProviderOptionSelections | undefined;
    }
  | {
      readonly kind: "workRetry";
      readonly conversationId: SilanConversationId;
      readonly workId: SilanWorkId;
      readonly expectedRevision: SilanRevision;
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ProviderOptionSelections | undefined;
    }
  | {
      readonly kind: "openConversation";
      readonly conversationId: SilanConversationId;
    }
  | {
      readonly kind: "openGroup";
      readonly groupId: SilanBotGroupId;
    }
  | {
      readonly kind: "openBot";
      readonly botId: SilanBotId;
    }
  | {
      readonly kind: "openSpace";
      readonly spaceId: SilanSpaceId;
    };

export interface SilanInboxCardButton {
  readonly id: string;
  readonly tone: "primary" | "secondary" | "mutedText";
  readonly labelKind:
    | "allow"
    | "allowDelete"
    | "deny"
    | "dismissProposal"
    | "editProposal"
    | "acceptProposal"
    | "customChoice"
    | "confirmContinue"
    | "replyInTopic"
    | "openGroup"
    | "openBot"
    | "openSpace"
    | "acceptChanges"
    | "returnForChanges"
    | "acceptKeep"
    | "retryWork";
  readonly customLabel?: string | undefined;
  readonly shortcutHint?: "enter" | "reject" | undefined;
  readonly mutation: SilanInboxActionMutation;
}

export type SilanInboxVerifyDotState = "pass" | "warn" | "fail" | "neutral";

export interface SilanInboxDiffStats {
  readonly insertions: number;
  readonly deletions: number;
}

export interface SilanInboxSpaceBadge {
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly sealState: "idle" | "work" | "wait";
}

export interface SilanInboxCard {
  readonly key: string;
  readonly category: SilanInboxCategory;
  readonly urgent: boolean;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
  readonly actor:
    | {
        readonly kind: "bot";
        readonly botId: SilanBotId;
        readonly name: string;
        readonly isDraftProposal?: boolean | undefined;
        readonly avatarSeed: string;
        readonly ringState: "idle" | "needsYou" | "working";
      }
    | {
        readonly kind: "silan";
      };
  readonly space: SilanInboxSpaceBadge | null;
  readonly headerRightMeta:
    | { readonly kind: "timestamp"; readonly iso: string }
    | {
        readonly kind: "testSummary";
        readonly passed: number;
        readonly total: number;
        readonly diffSummary?: string | undefined;
      };
  readonly title: string;
  readonly description: string | null;
  readonly branchChip?: string | undefined;
  readonly proposalMeta?:
    | {
        readonly runnerLabel: string;
        readonly model: string;
        readonly targetSpaceTitle: string | null;
        readonly role: SilanBotProjectRole | null;
        readonly access: SilanBotAccessLevel | null;
      }
    | undefined;
  readonly credentialRequest?: SilanCredentialRequestRecord | undefined;
  readonly work?: SilanWork | undefined;
  readonly diffStats?: SilanInboxDiffStats | undefined;
  readonly verificationDots?:
    | readonly [
        SilanInboxVerifyDotState,
        SilanInboxVerifyDotState,
        SilanInboxVerifyDotState,
        SilanInboxVerifyDotState,
      ]
    | undefined;
  readonly verificationSummary?: string | undefined;
  readonly topicConversationId?: SilanConversationId | undefined;
  readonly isFailedWork?: boolean | undefined;
  readonly fileChips: ReadonlyArray<string>;
  readonly sourceLink: SilanInboxSourceLink | null;
  readonly actions: ReadonlyArray<SilanInboxCardButton>;
}

export interface SilanInboxSpaceChip {
  readonly id: string;
  readonly filterValue: string;
  readonly kind: "all" | "space" | "other";
  readonly spaceId: SilanSpaceId | null;
  readonly title: string | null;
  readonly count: number;
}

export interface SilanInboxStats {
  readonly totalCount: number;
  readonly urgentApprovalCount: number;
  readonly proposalAndAskCount: number;
  readonly acceptanceCount: number;
}

export interface SilanInboxProjectedView {
  readonly allCards: ReadonlyArray<SilanInboxCard>;
  readonly visibleCards: ReadonlyArray<SilanInboxCard>;
  readonly stats: SilanInboxStats;
  readonly totalUnfilteredCount: number;
  readonly activeSpaceTitle: string | null;
  readonly topUrgentCard: SilanInboxCard | null;
  readonly spaceChips: ReadonlyArray<SilanInboxSpaceChip>;
  readonly completedTodayCount: number;
  readonly candidateGuessCount: number;
}
