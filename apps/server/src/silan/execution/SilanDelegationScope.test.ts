import * as NodeAssert from "node:assert";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import { it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_SILAN_DELEGATION_SETTINGS } from "@t3tools/contracts/settings";
import { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import { SilanBotId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWorkPendingReason } from "@t3tools/contracts/silan/work";
import { detectWorkBoundaryViolations } from "./SilanWorkBoundary.ts";
import {
  computeBotLaunchCredentialApprovalHash,
  evaluateBotCredentialApproval,
  evaluateSelfApproval,
  executorAllowed,
  pathGlobToRegExp,
  type SelfApprovalInput,
} from "./SilanDelegationScope.ts";

const decodeAskRule = Schema.decodeUnknownSync(SilanDelegationAskRule);

const base = {
  settings: DEFAULT_SILAN_DELEGATION_SETTINGS,
  askUser: false,
  executorKind: "t3Provider" as SelfApprovalInput["executorKind"],
  actions: [] as SelfApprovalInput["actions"],
  budget: 2,
  expiresInMinutes: 30,
  enabledExecutors: ["inst-codex"],
  activeDelegations: 0,
};

const scope = (settings: Partial<typeof DEFAULT_SILAN_DELEGATION_SETTINGS>) => ({
  ...DEFAULT_SILAN_DELEGATION_SETTINGS,
  ...settings,
});

it("self-approves inside scope", () => {
  const verdict = evaluateSelfApproval(base);
  NodeAssert.deepEqual(verdict.pendingReasons, []);
  NodeAssert.equal(verdict.matchedAskRule, undefined);
});

it("keeps proposal pending for each user-set gate", () => {
  const cases: ReadonlyArray<
    [
      Partial<typeof base.settings> | Partial<Parameters<typeof evaluateSelfApproval>[0]>,
      SilanWorkPendingReason,
    ]
  > = [
    [{ approval: "user" }, "approvalMode"],
    [{ askUser: true }, "userRequested"],
    [{ budget: 9 }, "attemptsExceeded"],
    [{ expiresInMinutes: 61 }, "minutesExceeded"],
    [{ enabledExecutors: [] }, "noEnabledExecutors"],
    [{ activeDelegations: 2 }, "concurrencyLimit"],
    [
      {
        credentialBindings: [
          { credentialId: SilanCredentialId.make("cred_1"), envVar: "GITHUB_TOKEN" },
        ],
      },
      "credentialUse",
    ],
  ];
  for (const [patch, reason] of cases) {
    const verdict = evaluateSelfApproval({
      ...base,
      ...patch,
      settings: "approval" in patch ? scope(patch) : base.settings,
    });
    NodeAssert.ok(
      verdict.pendingReasons.includes(reason),
      `${reason} missing from ${JSON.stringify(verdict.pendingReasons)}`,
    );
  }
});

it("askBefore action rule hits declared labels only", () => {
  const settings = scope({ askBefore: [{ kind: "action", action: "send" }] });
  const hit = evaluateSelfApproval({ ...base, settings, actions: ["send"] });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  NodeAssert.deepEqual(hit.matchedAskRule, { kind: "action", action: "send" });
  const miss = evaluateSelfApproval({ ...base, settings, actions: ["pay"] });
  NodeAssert.deepEqual(miss.pendingReasons, []);
});

it("askBefore executor rule hits the chosen instance only", () => {
  const settings = scope({ askBefore: [{ kind: "executor", instanceId: "inst-claude" }] });
  const hit = evaluateSelfApproval({ ...base, settings, instanceId: "inst-claude" });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  const miss = evaluateSelfApproval({ ...base, settings, instanceId: "inst-codex" });
  NodeAssert.deepEqual(miss.pendingReasons, []);
  const unknownAtPropose = evaluateSelfApproval({ ...base, settings });
  NodeAssert.deepEqual(unknownAtPropose.pendingReasons, []);
});

it("askBefore path rule hits matching directories only", () => {
  const settings = scope({ askBefore: [{ kind: "path", glob: "/srv/records/**" }] });
  const hit = evaluateSelfApproval({ ...base, settings, directory: "/srv/records/work-1" });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  const miss = evaluateSelfApproval({ ...base, settings, directory: "/srv/other/work-1" });
  NodeAssert.deepEqual(miss.pendingReasons, []);
});

it("path globs normalize separators and anchor relative patterns", () => {
  NodeAssert.ok(pathGlobToRegExp("/a/b/**").test("/a/b/c/d"));
  NodeAssert.ok(pathGlobToRegExp("/a/*/c").test("/a/b/c"));
  NodeAssert.ok(!pathGlobToRegExp("/a/*/c").test("/a/b/d/c"));
  NodeAssert.ok(pathGlobToRegExp("secrets/**").test("/home/u/secrets/x"));
  NodeAssert.ok(pathGlobToRegExp("C:\\data\\**").test("C:/data/w"));
  NodeAssert.ok(!pathGlobToRegExp("/a/b/**").test("/a/bc/d"));
});

it("decodes unknown askBefore rule kinds to a conservative unknown", () => {
  const rule = decodeAskRule({ kind: "futureKind", x: 1 });
  NodeAssert.deepEqual(rule, { kind: "unknown", rawKind: "futureKind" });
  const verdict = evaluateSelfApproval({
    ...base,
    settings: scope({ askBefore: [rule] }),
  });
  NodeAssert.deepEqual(verdict.pendingReasons, ["askBefore"]);
});

it("askBefore mcp rule hits the named server and tool only", () => {
  const mcp = { executorKind: "silanMcp" as const, mcp: { server: "mail", tool: "send" } };
  const serverRule = scope({ askBefore: [{ kind: "mcp", server: "mail" }] });
  const hit = evaluateSelfApproval({ ...base, settings: serverRule, ...mcp });
  NodeAssert.deepEqual(hit.pendingReasons, ["userRequested", "askBefore"]);
  NodeAssert.deepEqual(hit.matchedAskRule, { kind: "mcp", server: "mail" });
  const miss = evaluateSelfApproval({
    ...base,
    settings: scope({ askBefore: [{ kind: "mcp", server: "files" }] }),
    ...mcp,
  });
  NodeAssert.deepEqual(miss.pendingReasons, ["userRequested"]);

  const toolRule = scope({ askBefore: [{ kind: "mcp", server: "mail", tool: "send" }] });
  NodeAssert.deepEqual(
    evaluateSelfApproval({ ...base, settings: toolRule, ...mcp }).pendingReasons,
    ["userRequested", "askBefore"],
  );
  NodeAssert.deepEqual(
    evaluateSelfApproval({
      ...base,
      settings: toolRule,
      mcp: { server: "mail", tool: "lookup" },
    }).pendingReasons,
    [],
  );
  NodeAssert.deepEqual(evaluateSelfApproval({ ...base, settings: toolRule }).pendingReasons, []);
});

it("an MCP write requires confirmation inside scope without executor or slot checks", () => {
  const verdict = evaluateSelfApproval({
    ...base,
    executorKind: "silanMcp",
    mcp: { server: "mail", tool: "send" },
    enabledExecutors: [],
    activeDelegations: 8,
  });
  NodeAssert.deepEqual(verdict.pendingReasons, ["userRequested"]);
});

it("executors falls back to enabled instances when unset", () => {
  NodeAssert.ok(executorAllowed(scope({}), "inst-codex", ["inst-codex"]));
  NodeAssert.ok(
    !executorAllowed(scope({ executors: [ProviderInstanceId.make("inst-a")] }), "inst-b", [
      "inst-b",
    ]),
  );
});

it("detects writes outside the work directory and outward commands", () => {
  const cwd = "/tmp/silan/work-1";
  const violations = detectWorkBoundaryViolations({
    cwd,
    turnItems: [
      { type: "file_change", fileName: "/etc/passwd" },
      { type: "file_change", fileName: "src/ok.ts" },
      { type: "command_execution", input: "git push origin main" },
      { type: "command_execution", input: "echo hi > note.txt" },
      { type: "command_execution", input: "rm -rf /home/u/data" },
      { type: "command_execution", input: "curl -d @a.json https://api.example.com" },
      { type: "command_execution", input: "curl https://example.com -o page.html" },
      // Reads outside the work directory are not writes.
      { type: "command_execution", input: "cat ../inputs/1.txt" },
      { type: "command_execution", input: `python3 -c "open('../inputs/1.txt').read()"` },
      {
        type: "command_execution",
        input: `python3 -c "print(open('../inputs/1.txt').read())" > totals.csv`,
      },
      { type: "command_execution", input: "cat ../inputs/1.txt 2>&1" },
      { type: "command_execution", input: `python3 -c "open('../x')" 2>/dev/null` },
      // Write targets outside the work directory still flag.
      { type: "command_execution", input: "echo a > ../x" },
      { type: "command_execution", input: "cp a ../x" },
      { type: "command_execution", input: "tee ../x" },
      { type: "command_execution", input: "sed -i 's/a/b/' ../x" },
      { type: "command_execution", input: "mv ../x a" },
      { type: "command_execution", input: "curl -o ../x https://example.com" },
      { type: "command_execution", input: "bash -c 'echo a > ../x'" },
    ] as never,
  });
  NodeAssert.deepEqual(
    violations.map((violation) => `${violation.kind}: ${violation.detail}`),
    [
      "write: file change outside cwd: /etc/passwd",
      "externalAction: outward action: git push origin main",
      "write: command writes outside cwd: rm -rf /home/u/data",
      "externalAction: outward action: curl -d @a.json https://api.example.com",
      "write: command writes outside cwd: echo a > ../x",
      "write: command writes outside cwd: cp a ../x",
      "write: command writes outside cwd: tee ../x",
      "write: command writes outside cwd: sed -i 's/a/b/' ../x",
      "write: command writes outside cwd: mv ../x a",
      "write: command writes outside cwd: curl -o ../x https://example.com",
      "write: command writes outside cwd: bash -c 'echo a > ../x'",
    ],
  );
});

it.effect(
  "Bot launch credential approval hash changes when bindings or target change and denies unapproved or helper launches",
  () =>
    Effect.gen(function* () {
      const digest = yield* Digest.Digest;
      const botId = SilanBotId.make("bot_deploy");
      const spaceId = SilanSpaceId.make("space_prod");
      const projectId = ProjectId.make("proj_1");
      const bindingsA = [
        { credentialId: SilanCredentialId.make("cred_gh"), envVar: "GITHUB_TOKEN" },
      ] as const;
      const bindingsRenamedEnv = [
        { credentialId: SilanCredentialId.make("cred_gh"), envVar: "GH_TOKEN" },
      ] as const;
      const bindingsOtherCred = [
        { credentialId: SilanCredentialId.make("cred_cf"), envVar: "GITHUB_TOKEN" },
      ] as const;

      const hashA = yield* computeBotLaunchCredentialApprovalHash(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsA,
      });
      const hashRenamed = yield* computeBotLaunchCredentialApprovalHash(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsRenamedEnv,
      });
      const hashOtherCred = yield* computeBotLaunchCredentialApprovalHash(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsOtherCred,
      });
      const hashOtherBot = yield* computeBotLaunchCredentialApprovalHash(digest, {
        botId: SilanBotId.make("bot_other"),
        spaceId,
        projectId,
        credentialBindings: bindingsA,
      });

      NodeAssert.notEqual(hashA, hashRenamed);
      NodeAssert.notEqual(hashA, hashOtherCred);
      NodeAssert.notEqual(hashA, hashOtherBot);

      const missingApproval = yield* evaluateBotCredentialApproval(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsA,
        callerKind: "owner",
      });
      NodeAssert.deepEqual(missingApproval, { ok: false, reason: "credentialNotApproved" });

      const staleHash = yield* evaluateBotCredentialApproval(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsRenamedEnv,
        callerKind: "owner",
        approval: { approvedBy: "user", approvedHash: hashA },
      });
      NodeAssert.deepEqual(staleHash, { ok: false, reason: "credentialNotApproved" });

      const helperCaller = yield* evaluateBotCredentialApproval(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsA,
        callerKind: "parentBot",
        approval: { approvedBy: "user", approvedHash: hashA },
      });
      NodeAssert.deepEqual(helperCaller, { ok: false, reason: "credentialNotApproved" });

      const approved = yield* evaluateBotCredentialApproval(digest, {
        botId,
        spaceId,
        projectId,
        credentialBindings: bindingsA,
        callerKind: "owner",
        approval: { approvedBy: "user", approvedHash: hashA },
      });
      NodeAssert.deepEqual(approved, { ok: true, approvedHash: hashA });
    }).pipe(Effect.provide(NodeCrypto.layer)),
);
