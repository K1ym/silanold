import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { SilanBotId, type SilanBlindReview } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  buildBlindReviewMatrixRows,
  buildBlindReviewPipelineSteps,
  selectBlindReviewCandidateWorks,
} from "./blindReview.logic";

const COPY = {
  sealedFacetTitle: "Sealed subject",
  sealedR1Hint: "Sealed hash locked",
  sealedR2Hint: "Unseals after all seats submit",
  sealedVerdict: "Sealed",
  stanceAligned: "Aligned",
  stanceConcern: "Concern",
  stanceBlocking: "Must fix",
  stanceAbstained: "Abstained",
  stancePending: "Reviewing",
  r2ConsensusNote: "Cross-checked across seats",
  r2ResolvedNote: "Resolved in Round 2",
  r2CritiquePending: "Critiquing",
  verdictConsensus: "Consensus",
  verdictResolved: "Resolved",
  verdictNeedsDecision: "Your call",
  verdictDecided: "Decided",
  verdictCritiqued: "Critiqued",
  verdictInProgress: "In progress",
} as const;

function makeWork(
  overrides: Omit<Partial<SilanWork>, "id"> & { id: string; title: string },
): SilanWork {
  const { id, title, ...rest } = overrides;
  return {
    id: SilanWorkId.make(id),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("owner"),
    ownerScope: SilanScopeId.make("owner"),
    conversationId: SilanConversationId.make("conv-1"),
    spaceId: SilanSpaceId.make("space-1"),
    revision: SilanRevision.make(1),
    title,
    goal: "Harden crash recovery watermark checks",
    categories: ["write"],
    budget: 1,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: {
      kind: "projectWorktree",
      projectId: ProjectId.make("proj-1"),
      directory: "/workspace/silan",
      branch: null,
      baseCommit: "c23f95d",
    },
    expiresAt: "2026-12-07T18:00:00.000Z",
    status: "completed",
    ...rest,
  };
}

describe("blindReview.logic", () => {
  it("filters active and completed space Works, excludes revoked items, and extracts git headCommit", () => {
    const workRevokedId = "00000000000000000000000000000001";
    const workOlderId = "00000000000000000000000000000002";
    const workHandoffId = "00000000000000000000000000000003";
    const works: ReadonlyArray<SilanWork> = [
      makeWork({
        id: workRevokedId,
        title: "Revoked spike",
        status: "revoked",
        expiresAt: "2026-12-07T14:00:00.000Z",
      }),
      makeWork({
        id: workOlderId,
        title: "Older task",
        status: "approved",
        expiresAt: "2026-12-07T11:00:00.000Z",
      }),
      makeWork({
        id: workHandoffId,
        title: "Coordinator crash recovery",
        status: "completed",
        expiresAt: "2026-12-07T13:00:00.000Z",
        delegation: {
          attempt: 1,
          threadId: ThreadId.make("thread-1"),
          sourceRunId: SilanRunId.make("run-1"),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-codex",
          status: "executed",
          requestedAt: "2026-12-07T12:50:00.000Z",
          finishedAt: "2026-12-07T13:00:00.000Z",
          events: [],
          result: {
            status: "verified",
            files: [],
            filesTruncated: false,
            finalMessage: "Completed",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("exp-1"),
              experienceRevision: SilanRevision.make(1),
            },
            gitHandoff: {
              branch: "silan/work/w1-kernel",
              baseCommit: "c23f95d",
              headCommit: "9d4e0b7",
              collectionStatus: "complete",
              dirtyWorktree: false,
              uncommittedCount: 0,
              aheadCount: 2,
              diffStat: { filesChanged: 1, insertions: 10, deletions: 2 },
              changedEntries: [{ path: "Recovery.ts", status: "modified" }],
              highRiskPaths: [],
            },
          },
        },
      }),
    ];

    const candidates = selectBlindReviewCandidateWorks(works);
    expect(candidates.map((item) => item.workId)).toEqual([workHandoffId, workOlderId]);
    expect(candidates[0]).toMatchObject({
      headCommit: "9d4e0b7",
      branchName: "silan/work/w1-kernel",
      suggestedSummary: "Coordinator crash recovery: Harden crash recovery watermark checks",
    });
  });

  it("keeps Round 1 matrix rows strictly sealed and derives convergence rows after unsealing", () => {
    const botA = SilanBotId.make("astra");
    const botB = SilanBotId.make("vega");
    const sealedReview: SilanBlindReview = {
      id: "brv-1" as never,
      status: "round1_sealed",
      subject: {
        summary: "Audit recovery watermark",
        workId: SilanWorkId.make("00000000000000000000000000000003"),
        headCommit: "9d4e0b7",
      },
      moderator: { kind: "silan" },
      seatBotIds: [botA, botB],
      round1: [
        {
          botId: botA,
          status: "submitted",
          sealed: true,
          content: "SECRET_SEALED_OPINION",
        },
        {
          botId: botB,
          status: "pending",
          sealed: true,
        },
      ],
      round2: [],
      createdAt: "2026-12-07T12:00:00.000Z",
      updatedAt: "2026-12-07T12:01:00.000Z",
    };

    const sealedSteps = buildBlindReviewPipelineSteps(sealedReview);
    expect(sealedSteps[0].active).toBe(true);
    expect(sealedSteps[0].round1Submitted).toBe(1);

    const sealedMatrix = buildBlindReviewMatrixRows({
      review: sealedReview,
      isZh: false,
      resolveBotName: (id) => String(id),
      copy: COPY,
    });
    expect(sealedMatrix).toHaveLength(1);
    expect(sealedMatrix[0]?.isSealed).toBe(true);
    expect(JSON.stringify(sealedMatrix)).not.toContain("SECRET_SEALED_OPINION");

    const concludedReview: SilanBlindReview = {
      ...sealedReview,
      status: "concluded",
      round1: [
        { botId: botA, status: "submitted", sealed: false, content: "Must check attempt id" },
        { botId: botB, status: "submitted", sealed: false, content: "Must check attempt id" },
      ],
      round2: [
        { botId: botA, status: "submitted", critique: "Confirmed" },
        { botId: botB, status: "submitted", critique: "Confirmed" },
      ],
      synthesis: {
        summary: "Filter by active attempt and choose wakeup batching.",
        consensusItems: ["Must filter pending events by attempt id"],
        resolvedItems: ["Idempotent lock verified"],
        needsOwnerDecision: {
          summary: "Wakeup coalescing window",
          options: [
            { id: "tiered", label: "Tiered 0ms/180ms" },
            { id: "uniform", label: "Uniform 250ms" },
          ],
        },
        synthesizedAt: "2026-12-07T12:05:00.000Z",
      },
    };

    const matrix = buildBlindReviewMatrixRows({
      review: concludedReview,
      isZh: true,
      resolveBotName: (id) => String(id),
      copy: COPY,
    });
    expect(matrix).toHaveLength(3);
    expect(matrix.map((row) => row.verdictTone)).toEqual(["brick", "moss", "amber"]);
  });
});
