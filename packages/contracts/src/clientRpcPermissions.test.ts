import { describe, expect, it } from "@effect/vitest";

import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { SILAN_OWNER_CLIENT_SCOPES } from "./silan/protocol.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";
import { isBotExecutionProviderReady, type ServerProvider } from "./server.ts";

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    availability: "available",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-26T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
    ...overrides,
  };
}

describe("isBotExecutionProviderReady", () => {
  it("rejects auth.status unknown when setup.canAuthenticate is true", () => {
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          status: "ready",
          auth: { status: "unknown" },
          setup: { canAuthenticate: true, canInstall: false },
        }),
      ),
    ).toBe(false);
  });

  it("allows auth.status unknown when provider does not require auth setup", () => {
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          status: "ready",
          auth: { status: "unknown" },
        }),
      ),
    ).toBe(true);
  });

  it("requires authenticated and non-empty models for warning status", () => {
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          status: "warning",
          auth: { status: "authenticated" },
        }),
      ),
    ).toBe(true);
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          status: "warning",
          auth: { status: "unknown" },
        }),
      ),
    ).toBe(false);
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          status: "warning",
          auth: { status: "authenticated" },
          models: [],
        }),
      ),
    ).toBe(false);
  });

  it("rejects devReplay and unauthenticated providers", () => {
    expect(
      isBotExecutionProviderReady(
        makeProvider({
          instanceId: ProviderInstanceId.make("devReplay"),
          driver: ProviderDriverKind.make("devReplay"),
        }),
      ),
    ).toBe(false);
    expect(isBotExecutionProviderReady(makeProvider({ auth: { status: "unauthenticated" } }))).toBe(
      false,
    );
  });
});

it.each([
  WS_METHODS.silanCreateConversation,
  WS_METHODS.silanForkConversation,
  WS_METHODS.silanConfigureMcp,
  WS_METHODS.silanListCredentials,
  WS_METHODS.silanListCredentialAudit,
  WS_METHODS.silanCreateCredential,
  WS_METHODS.silanRotateCredential,
  WS_METHODS.silanUpdateCredentialScope,
  WS_METHODS.silanRevokeCredential,
  WS_METHODS.silanListCredentialRequests,
  WS_METHODS.silanAnswerCredentialRequest,
  WS_METHODS.silanReissueCredentialRequest,
  WS_METHODS.silanAbsorbAndScrubMessage,
  WS_METHODS.silanAppendUserMessage,
  WS_METHODS.silanEditAndResendLastMessage,
  WS_METHODS.silanListQueue,
  WS_METHODS.silanMutateQueue,
  WS_METHODS.silanStopRun,
  WS_METHODS.silanSetConversationTitle,
  WS_METHODS.silanListWork,
  WS_METHODS.silanApproveWork,
  WS_METHODS.silanRevokeWork,
  WS_METHODS.silanStartWork,
  WS_METHODS.silanCancelWork,
  WS_METHODS.silanAcceptWork,
  WS_METHODS.silanRejectWork,
  WS_METHODS.silanListWorkFileSnapshots,
  WS_METHODS.silanRestoreWorkFiles,
  WS_METHODS.silanReadWorkDiff,
  WS_METHODS.silanRebaseWork,
  WS_METHODS.silanMergeWorkFastForward,
  WS_METHODS.silanRunWorkGate,
  WS_METHODS.silanSteerWork,
  WS_METHODS.silanRequestWorkRework,
  WS_METHODS.silanReleaseWorktree,
  WS_METHODS.silanCleanupWorktree,
  WS_METHODS.silanRunWorkEval,
  WS_METHODS.silanGetWorkValidationStatus,
  WS_METHODS.silanCancelWorkValidation,
  WS_METHODS.silanStartWorkBlindReview,
  WS_METHODS.silanDecideWorkBlindReview,
  WS_METHODS.silanListMemoryEntries,
  WS_METHODS.silanSearchMemoryEntries,
  WS_METHODS.silanMutateMemoryEntry,
  WS_METHODS.silanListAgenda,
  WS_METHODS.silanSetMemoryTemporal,
  WS_METHODS.silanMutateMemoryTemporal,
  WS_METHODS.silanExportAgendaIcs,
  WS_METHODS.silanListMemoryAccessLog,
  WS_METHODS.silanListMemoryTransitions,
  WS_METHODS.silanListMemoryGrants,
  WS_METHODS.silanRevokeMemoryGrant,
  WS_METHODS.silanListConsolidationRuns,
  WS_METHODS.silanRunMemoryConsolidation,
  WS_METHODS.silanUndoConsolidationBatch,
  WS_METHODS.silanAcknowledgeMemoryRestoration,
  WS_METHODS.silanFindNotePages,
  WS_METHODS.silanSearchWorkspace,
  WS_METHODS.silanExportDataPackage,
  WS_METHODS.silanImportDataPackage,
  WS_METHODS.silanListNoteBacklinks,
  WS_METHODS.silanMutateNotes,
  WS_METHODS.silanRewriteNoteSelection,
  WS_METHODS.silanRememberNoteSelection,
  WS_METHODS.silanApplyNoteRewrite,
  WS_METHODS.silanGetBotRoster,
  WS_METHODS.silanListBotTemplates,
  WS_METHODS.silanCreateBotFromTemplate,
  WS_METHODS.silanMutateBot,
  WS_METHODS.silanMutateBotCategory,
  WS_METHODS.silanSetProjectGovernance,
  WS_METHODS.silanMutateBotGroup,
  WS_METHODS.silanLaunchBotThread,
  WS_METHODS.silanSetBotRunnerOverride,
  WS_METHODS.silanStopBot,
  WS_METHODS.silanDecideBotRequest,
  WS_METHODS.silanAppendBotSkillNote,
  WS_METHODS.silanSubscribeRuns,
])("guards Silan RPC %s with owner client scopes", (method) => {
  expect(clientRpcRequiredScopes(method, undefined)).toEqual(SILAN_OWNER_CLIENT_SCOPES);
});
