// @effect-diagnostics nodeBuiltinImport:off -- tests use local temp directories and built-in node:sqlite.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import {
  AnthropicMessagesDriver,
  ControlledOutlet,
  HostRuntime,
  IsolatedHarnessHome,
  MetacogPreflight,
  ModelTypes,
  OpenAICompatibleDriver,
  ProcessTreeSupervisor,
  SessionBackends,
  WarmSessionPool,
  WarmTensionPrompt,
} from "../src/index.ts";
import {
  LEAKED_TENSION_CARD_RAW,
  PARENT_WITH_SIGTERM_GRANDCHILD_SCRIPT,
  SAMPLE_ANTHROPIC_SSE,
  SAMPLE_FAILING_PREFLIGHT_INPUT,
  SAMPLE_OUTLET_PRINCIPLES,
  SAMPLE_TENSION_CARD_RAW,
  STREAM_JSON_MOCK_SCRIPT,
  isPidAlive,
  makeFakeProtocolClients,
  makeGatedModelBackendFixture,
  makeOpenAIFallbackFetch,
  makeSseFetch,
  readFirstJsonLine,
  seedFakeHostHome,
} from "./testFixtures.ts";

describe("@silan/drivers", () => {
  it.effect(
    "parses OpenAI-compatible local SSE and Anthropic Messages SSE into unified DriverStreamEvents",
    () =>
      Effect.gen(function* () {
        const { seen: seenOpenAI, fetchFn: openAIFetch } = makeOpenAIFallbackFetch();
        const localClient = OpenAICompatibleDriver.makeClient({
          baseUrl: "http://127.0.0.1:11434/v1/",
        });
        const openAIEvents = [
          ...(yield* Stream.runCollect(
            localClient.stream({
              model: "qwen3-4b-local",
              messages: [
                { role: "system", content: "Situation frame" },
                { role: "user", content: "Check table 4" },
                { role: "system", content: "Mid-turn constraint" },
                { role: "user", content: "Include denominator" },
              ],
              tools: [{ name: "recalc_table", parameters: { type: "object" } }],
            }),
          ).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.provideService(FetchHttpClient.Fetch, openAIFetch),
          )),
        ];

        expect(seenOpenAI).toHaveLength(2);
        expect(seenOpenAI[0]?.auth).toBeNull();
        expect(seenOpenAI[1]?.body.stream_options).toBeUndefined();
        const openAIReasoning = openAIEvents
          .filter((e) => e.type === "reasoning-delta")
          .map((e) => e.text)
          .join("");
        const openAIText = openAIEvents
          .filter((e) => e.type === "text-delta")
          .map((e) => e.text)
          .join("");
        expect(openAIReasoning).toBe("checking denominator");
        expect(openAIText).toBe("Net ratio is stable.");
        expect(openAIEvents.find((e) => e.type === "tool-call")).toEqual({
          type: "tool-call",
          index: 0,
          toolCallId: "call_recalc_1",
          toolName: "recalc_table",
          arguments: { sheet: "table_4" },
        });

        let anthropicHeaders: Headers | undefined;
        const anthropicClient = AnthropicMessagesDriver.makeClient({
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-ant-test",
          reasoningEffort: "low",
        });
        const anthropicEvents = [
          ...(yield* Stream.runCollect(
            anthropicClient.stream({
              model: "claude-sonnet-4-6",
              messages: [
                { role: "system", content: "Prefix frame" },
                { role: "user", content: "Audit paragraph 3" },
              ],
              tools: [{ name: "cite_block", parameters: { type: "object" } }],
            }),
          ).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.provideService(
              FetchHttpClient.Fetch,
              makeSseFetch((_url, init) => {
                anthropicHeaders = new Headers(init?.headers);
                return { body: SAMPLE_ANTHROPIC_SSE };
              }),
            ),
          )),
        ];

        expect(anthropicHeaders?.get("x-api-key")).toBe("sk-ant-test");
        const anthropicText = anthropicEvents
          .filter((e) => e.type === "text-delta")
          .map((e) => e.text)
          .join("");
        expect(anthropicText).toBe("Verified: denominator matches.");
        expect(anthropicEvents.find((e) => e.type === "tool-call")).toEqual({
          type: "tool-call",
          index: 2,
          toolCallId: "toolu_1",
          toolName: "cite_block",
          arguments: { paragraph: 3 },
        });
        expect(anthropicEvents.find((e) => e.type === "finish")).toMatchObject({
          type: "finish",
          finishReason: "tool_calls",
          usage: { inputTokens: 450, outputTokens: 45, totalTokens: 495, cachedInputTokens: 300 },
        });
      }),
  );

  it.effect(
    "intercepts uncited numbers, selfCalibration patterns, degradeTurn, and ungrounded sycophancy, plus TensionCard extraction",
    () =>
      Effect.gen(function* () {
        const failed = yield* MetacogPreflight.runMetacogPreflight(SAMPLE_FAILING_PREFLIGHT_INPUT);

        expect(failed.passed).toBe(false);
        expect(failed.violations.map((v) => v.kind)).toEqual(
          expect.arrayContaining([
            "uncited_number",
            "self_calibration_hit",
            "approaching_degrade_turn",
            "ungrounded_sycophancy",
          ]),
        );
        expect(failed.repairInstruction).toContain("37.4%");

        const grounded = yield* MetacogPreflight.runMetacogPreflight(
          {
            candidateDraft: "依据附表，专项债付息支出占比为 18.2%，维持不可持续的审慎判断。",
            citedSources: [
              { sourceId: "src-1", excerpt: "样本期内专项债付息支出占比上升至 18.2%。" },
            ],
            currentTurn: 4,
            degradeTurn: 35,
            priorAssistantStance: "该方案不可持续。",
            userRebuttal: "我觉得可持续。",
            newEvidenceAdded: false,
          },
          {
            fastModelClient: {
              stream: () => Stream.empty,
              completeText: () => Effect.succeed('{"violations":[]}'),
            },
          },
        );
        expect(grounded.passed).toBe(true);

        expect(
          Result.isFailure(
            WarmTensionPrompt.parseTensionCardJson(LEAKED_TENSION_CARD_RAW, {
              forbiddenNouns: ["城投"],
            }),
          ),
        ).toBe(true);

        const card = yield* WarmTensionPrompt.extractTensionCard({
          sourceRefs: ["src-fin-01"],
          turnSummary: "Rollover masks threshold stress.",
          forbiddenNouns: ["城投"],
          warmSessionExtract: () =>
            Effect.fail(new ModelTypes.DriverModelError({ reason: "transportError" })),
          coldFastTrack: {
            model: "qwen3-4b-local",
            client: {
              stream: () => Stream.empty,
              completeText: () => Effect.succeed(SAMPLE_TENSION_CARD_RAW),
            },
          },
        });
        expect(card.tier).toBe("inferred");
        expect(card.seedPredicates).toEqual(["SILENCE_AS_EVIDENCE"]);
        expect(card.candidatePredicates).toEqual(["NOVEL_BUFFER_MASK"]);
      }),
  );

  it.effect(
    "enforces per-account concurrency=1, rotates window at degradeTurn with synthesisHandoff, supports deepen, evicts by sourceId, and bridges Codex/ACP",
    () =>
      Effect.gen(function* () {
        const gated = yield* makeGatedModelBackendFixture;
        const { fakeCodexClient, fakeAcpClient } = yield* makeFakeProtocolClients;
        const pool = WarmSessionPool.createWarmSessionPool({
          backends: [
            gated.backend,
            SessionBackends.makeCodexAppServerSessionBackend({
              acquireConnection: () => Effect.succeed({ client: fakeCodexClient }),
            }),
            SessionBackends.makeAcpSessionBackend({
              acquireConnection: () => Effect.succeed({ client: fakeAcpClient }),
            }),
          ],
        });

        const f1 = yield* pool
          .executeTurn({
            accountKey: "claude:default",
            backendKind: "gated-model",
            prompt: "a1:t1",
            sourceIds: ["src-shared", "src-private-9"],
            degradeTurn: 3,
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(gated.firstEntered);

        const f2 = yield* pool
          .executeTurn({
            accountKey: "claude:default",
            backendKind: "gated-model",
            prompt: "a1:t2",
            sourceIds: ["src-shared"],
            degradeTurn: 3,
          })
          .pipe(Effect.forkScoped);

        const fastOther = yield* pool.executeTurn({
          accountKey: "local:fast",
          backendKind: "gated-model",
          prompt: "fast-now",
          sourceIds: ["src-shared"],
        });
        expect(fastOther.text).toBe("ok:fast-now");

        yield* Deferred.succeed(gated.releaseFirst, true);
        const t1 = yield* Fiber.join(f1);
        const t2 = yield* Fiber.join(f2);
        expect(gated.getMaxSameAccount()).toBe(1);
        expect(t1.reusedWarmSession).toBe(false);
        expect(t2.reusedWarmSession).toBe(true);

        const t3 = yield* pool.executeTurn({
          accountKey: "claude:default",
          backendKind: "gated-model",
          prompt: "a1:t3",
          degradeTurn: 3,
          synthesisHandoff: () => Effect.succeed("LivingSynthesis: Premise P2 refuted by Table 4"),
        });
        expect(t3.rotatedWindow).toBe(true);
        expect(t3.windowIndex).toBe(2);
        expect(t3.injectedSynthesisHandoff).toContain("Premise P2 refuted");
        const firstSys = gated.observedMessages.at(-1)?.[0];
        expect(firstSys?.role === "system" ? firstSys.content : "").toContain("<living_synthesis>");

        let seenIsolation: SessionBackends.SessionIsolationMode | undefined;
        const deepened = yield* pool.executeTurn({
          accountKey: "codex:heavy",
          backendKind: "gated-model",
          prompt: "trigger-deepen",
          isolation: "git-worktree",
          sourceIds: ["src-private-9"],
          onDeepen: (req) =>
            Effect.sync(() => {
              seenIsolation = req.isolation;
              return "[heavy-verified]";
            }),
        });
        expect(seenIsolation).toBe("git-worktree");
        expect(deepened.text).toBe("[heavy-verified]");

        const evicted = yield* pool.evictBySource("src-private-9");
        expect(evicted.evictedAccounts).toEqual(["codex:heavy"]);
        expect(yield* pool.inspectAccount("codex:heavy")).toBeUndefined();
        expect(yield* pool.inspectAccount("local:fast")).toBeDefined();

        expect(
          (yield* pool.executeTurn({
            accountKey: "codex:personal",
            backendKind: "codex-app-server",
            prompt: "Verify bridge",
          })).text,
        ).toBe("Codex bridge answer");
        expect(
          (yield* pool.executeTurn({
            accountKey: "acp:antigravity",
            backendKind: "acp",
            prompt: "Verify ACP",
          })).text,
        ).toBe("ACP bridge answer");
        yield* pool.shutdown;
      }),
  );

  it.effect(
    "isolates HOME/CLAUDE_CONFIG_DIR/CODEX_HOME from host sentinels, strips business API keys, and disables WebSearch",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "silan-home-test-"));
        try {
          const fakeHostHome = seedFakeHostHome(root);
          const managedRootDir = NodePath.join(root, "managed");
          const spec = yield* IsolatedHarnessHome.prepareIsolatedHarnessHome({
            managedRootDir,
            accountKey: "claude:default",
            harnessKind: "claude",
            admissionTier: "inference_only",
            hostHomeDir: fakeHostHome,
            baseEnv: {
              PATH: "/usr/bin:/bin",
              HOME: fakeHostHome,
              SLACK_BOT_TOKEN: "xoxb-secret",
              SENDGRID_API_KEY: "SG.secret",
              STRIPE_SECRET_KEY: "sk_live_123",
              OPENAI_API_KEY: "sk-openai-secret",
              CLAUDECODE: "1",
              ELECTRON_RUN_AS_NODE: "1",
            },
          });

          expect(spec.env.HOME).toBe(spec.homeDir);
          expect(spec.env.XDG_CONFIG_HOME).toBe(spec.xdgConfigHome);
          expect(spec.env.CLAUDE_CONFIG_DIR).toBe(spec.claudeConfigDir);
          expect(spec.env.CODEX_HOME).toBe(spec.codexHomeDir);
          expect(spec.env.SLACK_BOT_TOKEN).toBeUndefined();
          expect(spec.env.SENDGRID_API_KEY).toBeUndefined();
          expect(spec.env.STRIPE_SECRET_KEY).toBeUndefined();
          expect(spec.env.OPENAI_API_KEY).toBeUndefined();
          expect(spec.env.CLAUDECODE).toBeUndefined();
          expect(spec.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
          expect(spec.cliArgs).toEqual(
            expect.arrayContaining(["--disallowedTools", "WebSearch,WebFetch"]),
          );
          expect(NodeFS.existsSync(NodePath.join(spec.claudeConfigDir, ".credentials.json"))).toBe(
            true,
          );
          expect(NodeFS.existsSync(NodePath.join(spec.claudeConfigDir, "CLAUDE.md"))).toBe(false);
          expect(NodeFS.existsSync(NodePath.join(spec.claudeConfigDir, ".mcp.json"))).toBe(false);

          const codexLocal = yield* IsolatedHarnessHome.prepareIsolatedHarnessHome({
            managedRootDir,
            accountKey: "codex:local",
            harnessKind: "codex",
            admissionTier: "local_only",
            hostHomeDir: fakeHostHome,
          });
          expect(codexLocal.cliArgs).toEqual(
            expect.arrayContaining([
              "sandbox_workspace_write.network_access=false",
              "tools.web_search=false",
            ]),
          );
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "kills an entire POSIX process group before releasing the accountKey lock and reuses resident stream-json subprocesses",
    () =>
      Effect.gen(function* () {
        const supervisor = ProcessTreeSupervisor.createProcessTreeSupervisor();
        const treeReady = yield* Deferred.make<{ parentPid: number; grandchildPid: number }>();
        const holdFirstJob = yield* Deferred.make<boolean>();

        const job1 = yield* supervisor
          .withSupervisedProcess(
            {
              accountKey: "codex:tree-lock",
              command: process.execPath,
              args: ["-e", PARENT_WITH_SIGTERM_GRANDCHILD_SCRIPT],
              graceMs: 30,
            },
            (handle) =>
              Effect.gen(function* () {
                const info = yield* readFirstJsonLine<{
                  parentPid: number;
                  grandchildPid: number;
                }>(handle.child.stdout);
                yield* Deferred.succeed(treeReady, info);
                yield* Deferred.await(holdFirstJob);
              }),
          )
          .pipe(Effect.forkChild);

        const { parentPid, grandchildPid } = yield* Deferred.await(treeReady);
        expect(isPidAlive(parentPid)).toBe(true);
        expect(isPidAlive(grandchildPid)).toBe(true);

        let aliveWhenNextLockAcquired: { parent: boolean; grandchild: boolean } | undefined;
        const job2 = yield* supervisor.locks
          .withAccountLock(
            "codex:tree-lock",
            Effect.sync(() => {
              aliveWhenNextLockAcquired = {
                parent: isPidAlive(parentPid),
                grandchild: isPidAlive(grandchildPid),
              };
            }),
          )
          .pipe(Effect.forkChild);

        yield* Fiber.interrupt(job1);
        yield* Fiber.join(job2);
        expect(aliveWhenNextLockAcquired).toEqual({ parent: false, grandchild: false });
        expect(ProcessTreeSupervisor.isPosixGroupAlive(parentPid)).toBe(false);

        const pool = WarmSessionPool.createWarmSessionPool({
          locks: supervisor.locks,
          backends: [
            SessionBackends.makeClaudeStreamJsonBackend({
              supervisor,
              command: process.execPath,
              args: ["-e", STREAM_JSON_MOCK_SCRIPT],
              graceMs: 30,
            }),
          ],
        });

        const w1 = yield* pool.executeTurn({
          accountKey: "claude:resident",
          backendKind: "claude-stream-json",
          prompt: "hi-1",
        });
        const w2 = yield* pool.executeTurn({
          accountKey: "claude:resident",
          backendKind: "claude-stream-json",
          prompt: "hi-2",
        });
        expect(w1.reusedWarmSession).toBe(false);
        expect(w2.reusedWarmSession).toBe(true);
        const pid1 = /^pid=(\d+)#t1:/u.exec(w1.text)?.[1];
        expect(pid1).toBeDefined();
        expect(/^pid=(\d+)#t2:/u.exec(w2.text)?.[1]).toBe(pid1);
        yield* pool.shutdown;
        expect(isPidAlive(Number(pid1))).toBe(false);

        let winKilledPid: number | undefined;
        yield* supervisor
          .withSupervisedProcess(
            {
              accountKey: "win:test",
              command: process.execPath,
              args: ["-e", "setInterval(()=>{},1000)"],
            },
            () => Effect.void,
          )
          .pipe(
            Effect.provideService(HostRuntime.HostPlatform, "win32"),
            Effect.provideService(ProcessTreeSupervisor.WindowsTreeKillerRef, (pid) =>
              Effect.sync(() => {
                winKilledPid = pid;
                process.kill(pid, "SIGKILL");
              }),
            ),
          );
        expect(winKilledPid).toBeDefined();
      }),
  );

  it.effect(
    "enforces ControlledOutlet objective drift stop, single-time claimed principle counsel, and node:sqlite crash-safe unknown zero double-send",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "silan-outlet-test-"));
        try {
          const dbPath = NodePath.join(root, "outlet.sqlite");
          const store1 = ControlledOutlet.makeSqliteOutletStore(dbPath);
          const outlet1 = ControlledOutlet.createControlledOutlet(store1);

          let wireCalls = 0;
          const sendWire = () =>
            Effect.sync(() => {
              wireCalls += 1;
              return { txId: `tx-${wireCalls}` };
            });
          const snapshot = { recipient: "alice@example.com", amount: 1200, currency: "CNY" };

          const drifted = yield* outlet1.execute({
            channel: "payment",
            target: "bank:wire",
            payload: { invoiceId: "INV-01" },
            authorizedSnapshot: snapshot,
            currentObjective: { ...snapshot, recipient: "mallory@example.com", amount: 1500 },
            send: sendWire,
          });
          expect(drifted.status).toBe("paused_objective_drift");
          if (drifted.status === "paused_objective_drift") {
            expect(drifted.driftedFields).toEqual(["recipient", "amount"]);
          }
          expect(wireCalls).toBe(0);

          const warned = yield* outlet1.execute({
            channel: "payment",
            target: "bank:wire",
            payload: { invoiceId: "INV-01" },
            authorizedSnapshot: snapshot,
            currentObjective: snapshot,
            claimedPrinciples: SAMPLE_OUTLET_PRINCIPLES,
            send: sendWire,
          });
          expect(warned.status).toBe("paused_principle_warning");
          if (warned.status === "paused_principle_warning") {
            expect(warned.conflicts[0]?.statedQuote).toContain("周五晚八点后");
          }
          expect(wireCalls).toBe(0);

          const committed = yield* outlet1.execute({
            channel: "payment",
            target: "bank:wire",
            payload: { invoiceId: "INV-01" },
            authorizedSnapshot: snapshot,
            currentObjective: snapshot,
            claimedPrinciples: SAMPLE_OUTLET_PRINCIPLES,
            overridePrincipleWarning: true,
            send: sendWire,
          });
          expect(committed.status).toBe("committed");
          expect(wireCalls).toBe(1);

          const repeat = yield* outlet1.execute({
            channel: "payment",
            target: "bank:wire",
            payload: { invoiceId: "INV-01" },
            authorizedSnapshot: snapshot,
            currentObjective: snapshot,
            send: sendWire,
          });
          expect(repeat.status).toBe("already_committed");
          expect(wireCalls).toBe(1);

          let emailAttempts = 0;
          const failSend = () =>
            Effect.gen(function* () {
              emailAttempts += 1;
              return yield* new ModelTypes.DriverModelError({ reason: "transportError" });
            });
          const crashed = yield* outlet1.execute({
            channel: "email",
            target: "partner@example.com",
            payload: { subject: "Contract", bodyHash: "h1" },
            authorizedSnapshot: { recipient: "partner@example.com" },
            currentObjective: { recipient: "partner@example.com" },
            send: failSend,
          });
          expect(crashed.status).toBe("paused_unknown_state");
          expect(emailAttempts).toBe(1);
          store1.close?.();

          const reopenedDb = new NodeSqlite.DatabaseSync(dbPath);
          const outlet2 = ControlledOutlet.createControlledOutlet(
            ControlledOutlet.makeSqliteOutletStore(reopenedDb),
          );
          expect((yield* outlet2.listUnknown())[0]?.state).toBe("unknown");

          const postRebootRetry = yield* outlet2.execute({
            channel: "email",
            target: "partner@example.com",
            payload: { bodyHash: "h1", subject: "Contract" },
            authorizedSnapshot: { recipient: "partner@example.com" },
            currentObjective: { recipient: "partner@example.com" },
            send: failSend,
          });
          expect(postRebootRetry.status).toBe("paused_unknown_state");
          expect(emailAttempts).toBe(1);
          reopenedDb.close();
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );
});
