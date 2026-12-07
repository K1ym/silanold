import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  SilanBotDecisionId,
  SilanBotId,
  type SilanBotDecision,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";

const TEST_ENV_ID = EnvironmentId.make("env-local");
export const TEST_OWNER_SCOPE = SilanScopeId.make("01".repeat(16));
const TEST_PRINCIPAL_ID = SilanPrincipalId.make("02".repeat(16));

export function makeInboxTestSpace(
  id: SilanSpaceId,
  title: string,
  projectId?: ProjectId,
  environmentId: EnvironmentId = TEST_ENV_ID,
): SilanSpaceEntry {
  const ts = "2026-11-20T00:00:00.000Z";
  return {
    id,
    environmentId,
    ownerScope: TEST_OWNER_SCOPE,
    authorPrincipalId: TEST_PRINCIPAL_ID,
    revision: SilanRevision.make(1),
    title,
    goal: "",
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: ts,
    updatedAt: ts,
    mounts: projectId
      ? [
          {
            id: SilanSpaceMountId.make(`mount-${id}`),
            environmentId,
            ownerScope: TEST_OWNER_SCOPE,
            revision: SilanRevision.make(1),
            spaceId: id,
            projectId,
            kind: "gitRepo",
            label: title,
            repoTitle: title,
            workspaceRoot: "/tmp/repo",
            status: "ready",
            missing: false,
            isDefault: true,
            sortOrder: 0,
            createdAt: ts,
            updatedAt: ts,
          } as never,
        ]
      : [],
  };
}

export function makeInboxTestBot(
  overrides: Partial<SilanBotRosterEntry> & {
    readonly id: SilanBotId;
    readonly name: string;
  },
): SilanBotRosterEntry {
  return {
    environmentId: TEST_ENV_ID,
    ownerScope: TEST_OWNER_SCOPE,
    revision: SilanRevision.make(1),
    avatar: { seed: "eng" },
    summary: "Handles migrations",
    instructions: "",
    source: "ownerCreated",
    tenancy: "permanent",
    spaceId: null,
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: {
      kind: "codingCli",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5",
    },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-25T13:45:00.000Z",
    activity: { state: "idle" },
    memberships: [],
    spaceMemberships: [],
    ...overrides,
  };
}

export function makeInboxTestDecision(
  overrides: Partial<SilanBotDecision> & {
    readonly id: SilanBotDecisionId;
    readonly botId: SilanBotId;
    readonly prompt: string;
  },
): SilanBotDecision {
  return {
    environmentId: TEST_ENV_ID,
    ownerScope: TEST_OWNER_SCOPE,
    projectId: null,
    threadId: ThreadId.make("th-dec"),
    workId: null,
    runtimeRequestId: null,
    kind: "fileChange",
    verdict: "pendingUser",
    reason: null,
    canUndo: false,
    createdAt: IsoDateTime.make("2026-11-25T14:06:00.000Z"),
    decidedAt: null,
    ...overrides,
  };
}

export function makeInboxTestWork(
  id: string,
  conversationId: SilanConversationId,
  overrides: Partial<SilanWork> = {},
): SilanWork {
  return {
    id: SilanWorkId.make(id),
    conversationId,
    environmentId: TEST_ENV_ID,
    principalId: TEST_PRINCIPAL_ID,
    ownerScope: TEST_OWNER_SCOPE,
    title: "Work title",
    goal: "Work goal",
    categories: ["write"],
    budget: 5,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/sb" },
    expiresAt: "2026-11-26T00:00:00.000Z",
    status: "approved",
    revision: SilanRevision.make(2),
    ...overrides,
  };
}

export function makeStandardInboxBots(params: {
  readonly botEngId: SilanBotId;
  readonly botDraftId: SilanBotId;
  readonly conversationId: SilanConversationId;
  readonly proposalSpaceId: SilanSpaceId;
}): SilanBotRosterEntry[] {
  return [
    makeInboxTestBot({
      id: params.botEngId,
      name: "Engineer",
      summary: "Migration specialist",
      activity: { state: "needsYou" },
    }),
    makeInboxTestBot({
      id: params.botDraftId,
      name: "Perf Inspector",
      revision: SilanRevision.make(2),
      avatar: { seed: "qa" },
      summary: "Monitors frame sizes",
      source: "silanRecruited",
      lifecycle: "proposed",
      sortOrder: 1,
      proposal: {
        rationale: "Read-only bot to watch WebSocket payload regressions",
        sourceConversationId: params.conversationId,
        suggestedMemberships: [],
        suggestedSpaceMemberships: [
          {
            spaceId: params.proposalSpaceId,
            role: "reviewer",
            access: "readOnly",
            maxHelpers: 0,
          },
        ],
      },
    }),
  ];
}

export function makeFourCategoryInboxScenario(params: {
  readonly projectId: ProjectId;
  readonly conversationId: SilanConversationId;
  readonly releaseSpaceId: SilanSpaceId;
  readonly espSpaceId: SilanSpaceId;
  readonly vpsEnvironmentId: EnvironmentId;
}) {
  const botEngId = SilanBotId.make("bot-eng");
  const botDraftId = SilanBotId.make("bot-draft");
  const decId = SilanBotDecisionId.make("dec-1");
  const workId = SilanWorkId.make("55".repeat(16));

  return {
    botEngId,
    botDraftId,
    decId,
    workId,
    data: {
      bots: makeStandardInboxBots({
        botEngId,
        botDraftId,
        conversationId: params.conversationId,
        proposalSpaceId: params.espSpaceId,
      }),
      pendingDecisions: [
        makeInboxTestDecision({
          id: decId,
          botId: botEngId,
          projectId: params.projectId,
          threadId: ThreadId.make("th-1"),
          prompt: "Delete 2 unused draft migration files?\n[files: 115_seed.ts, 116_tmp.ts]",
          reason: "Matched rule: deleting tracked files.",
        }),
      ],
      threadAssignments: [
        {
          threadId: ThreadId.make("th-1"),
          botId: botEngId,
          spaceId: params.releaseSpaceId,
          projectId: params.projectId,
          roleInTask: "helper",
          parentThreadId: null,
          delegationDepth: 1,
          effectiveAccess: "workspaceWrite",
          workId: null,
          groupId: null,
          conversationId: params.conversationId,
          headline: "Clean migrations",
          createdAt: "2026-11-25T14:00:00.000Z",
          updatedAt: "2026-11-25T14:06:00.000Z",
        } satisfies SilanBotThreadAssignment,
      ],
      works: [
        makeInboxTestWork("55".repeat(16), params.conversationId, {
          title: "118/119 schema order & 120 rollback verified",
          goal: "Fix schema migration order",
          botId: botEngId,
          spaceId: params.releaseSpaceId,
          revision: SilanRevision.make(3),
          acceptance: [{ description: "Migrations pass" }],
          resource: {
            kind: "projectWorktree",
            projectId: params.projectId,
            spaceId: params.releaseSpaceId,
            directory: "/tmp/wt",
            branch: "silan/mig-118",
            baseCommit: "abc1234",
          },
          delegation: {
            attempt: 1,
            threadId: ThreadId.make("th-work-1"),
            sourceRunId: SilanRunId.make("a9".repeat(16)),
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.5",
            status: "executed",
            requestedAt: "2026-11-25T13:00:00.000Z",
            finishedAt: "2026-11-25T13:30:00.000Z",
            events: [],
            progress: {
              revision: SilanRevision.make(1),
              steps: [],
              files: ["118_silan.ts"],
              tests: { passed: 42, failed: 0, total: 42 },
            },
            result: {
              status: "verified",
              files: [],
              filesTruncated: false,
              finalMessage: "[diff: +84 -19] Read-only review complete.",
              checkpoint: null,
              experience: {
                experienceId: SilanExperienceId.make("e9".repeat(16)),
                experienceRevision: SilanRevision.make(1),
              },
            },
          },
        }),
      ],
      memoryEntries: [{ status: "candidate" as const }],
      remoteCredentialRequests: [
        {
          id: SilanCredentialRequestId.make("req_vps_pending"),
          environmentId: params.vpsEnvironmentId,
          ownerScope: TEST_OWNER_SCOPE,
          conversationId: params.conversationId,
          runId: SilanRunId.make("a9".repeat(16)),
          spaceId: null,
          label: "VPS Deploy Key",
          reason: "Need deploy key on VPS",
          serviceKind: "generic",
          suggestedName: "vps_deploy_key",
          suggestedEnvVar: "VPS_DEPLOY_KEY",
          suggestedScope: "global",
          url: null,
          saveMode: "vault",
          status: "pending",
          credentialId: null,
          autoContinue: true,
          origin: { kind: "silan" },
          createdAt: IsoDateTime.make("2026-11-25T14:00:00.000Z"),
          resolvedAt: null,
          expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
        } satisfies SilanCredentialRequestRecord,
      ],
    },
  };
}

export function makeHighRiskGitHandoffWork(params: {
  readonly workHexId: string;
  readonly conversationId: SilanConversationId;
  readonly botId: SilanBotId;
  readonly spaceId: SilanSpaceId;
  readonly projectId: ProjectId;
  readonly baseCommit: string;
  readonly headCommit: string;
}): SilanWork {
  return makeInboxTestWork(params.workHexId, params.conversationId, {
    title: "Relay auth hardening",
    goal: "Harden tunnel relay handshake",
    botId: params.botId,
    spaceId: params.spaceId,
    revision: SilanRevision.make(4),
    acceptance: [{ description: "Host gate passes" }],
    resource: {
      kind: "projectWorktree",
      projectId: params.projectId,
      spaceId: params.spaceId,
      directory: "/tmp/wt-relay",
      branch: "silan/relay-auth",
      baseCommit: params.baseCommit,
    },
    delegation: {
      attempt: 1,
      threadId: ThreadId.make("th-work-handoff"),
      sourceRunId: SilanRunId.make("a9".repeat(16)),
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5",
      status: "executed",
      requestedAt: "2026-11-25T13:00:00.000Z",
      finishedAt: "2026-11-25T13:30:00.000Z",
      events: [],
      result: {
        status: "verified",
        files: [
          {
            path: "infra/relay/src/index.ts",
            sizeBytes: 1024,
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        ],
        filesTruncated: false,
        finalMessage: "Hardened relay auth.",
        checkpoint: null,
        experience: {
          experienceId: SilanExperienceId.make("e8".repeat(16)),
          experienceRevision: SilanRevision.make(1),
        },
        gitHandoff: {
          branch: "silan/relay-auth",
          baseCommit: params.baseCommit,
          headCommit: params.headCommit,
          collectionStatus: "complete",
          dirtyWorktree: false,
          uncommittedCount: 0,
          aheadCount: 1,
          diffStat: { filesChanged: 1, insertions: 24, deletions: 6 },
          changedEntries: [{ path: "infra/relay/src/index.ts", status: "modified" }],
          highRiskPaths: ["infra/relay/src/index.ts"],
        } as never,
        verification: {
          status: "verified",
          criteria: [],
          at: IsoDateTime.make("2026-11-25T13:29:00.000Z"),
          experience: {
            experienceId: SilanExperienceId.make("e8".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
          gateReceipts: [
            {
              headCommit: params.headCommit,
              kind: "hostGate",
              targetPaths: ["infra/relay/src/index.test.ts"],
              exitCode: 0,
              allPassed: true,
              summary: "[gate] ALL PASSED",
              at: IsoDateTime.make("2026-11-25T13:29:00.000Z"),
            } as never,
          ],
        },
      },
    },
  });
}
