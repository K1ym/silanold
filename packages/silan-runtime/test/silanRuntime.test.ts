// @effect-diagnostics nodeBuiltinImport:off -- Integration tests create temp SQLite files inside isolated directories.
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { ControlledOutlet, SessionBackends, WarmSessionPool } from "@silan/drivers";
import { SilanMind, layer as silanMindLayer } from "@silan/mind";
import { parseOpenUILangSafely } from "@silan/stream/headless";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import {
  COGNITIVE_ACTIONS,
  SEED_PLAYBOOK_D6_ID,
  SEED_PLAYBOOK_DENOMINATOR_ID,
  SilanRuntimeError,
  canonicalJson,
  createSilanRuntime,
} from "../src/index.ts";
import {
  OBJECTIVE_DENOMINATOR_BLOCK,
  PRIMARY_REASONING_SENTINEL,
  PRIVATE_UNFINISHED_SENTENCE,
  SAMPLE_EXTRACTED_TENSION_JSON,
  T0,
  makeGatedDriver,
  makeScriptedS2ToolDriver,
  makeStaticTextDriver,
  prepareS2AuthorizedWorkspace,
  runEvolutionLifecycleScenario,
  seedCrossDomainRedTeamScenario,
  seedFiscalControlScenario,
  seedHalfStepScenario,
  seedS2DeskScenario,
  withTempDir,
} from "./fixtures.ts";

describe("@silan/runtime cognitive dual-track kernel", () => {
  it.effect(
    "1) compiles foreground turns to valid OpenUI Lang with post-turn extraction and executes 停/算了/别用/删掉 controls with warm session eviction",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "mind-1.sqlite");

        yield* Effect.gen(function* () {
          const mind = yield* SilanMind;
          yield* seedFiscalControlScenario;

          const warmDriver = makeStaticTextDriver(
            () =>
              "Thought for 3.6s\n✨ 经复算，表 4 中 83.6% 属锁定专项用途，县级可统筹净结余实为 -4.2%。",
          );
          const coldExtractor = makeStaticTextDriver(() => SAMPLE_EXTRACTED_TENSION_JSON);
          const warmPool = WarmSessionPool.createWarmSessionPool({
            backends: [
              SessionBackends.makeModelDriverSessionBackend({
                kind: "warm-local",
                model: "opus-5.5",
                stream: warmDriver.client.stream,
              }),
            ],
          });
          const runtime = createSilanRuntime({
            mind,
            warmPool,
            defaultBackendKind: "warm-local",
            defaultAccountKey: "acct-1",
            coldTensionDriver: coldExtractor.client,
          });

          const streamedFrames: string[] = [];
          const linkTurn = yield* runtime.runForegroundTurn({
            userText: "https://fiscal.example.org/annual/2025-table-4",
            matterId: "m_fiscal",
            citedSourceIds: ["src_table4"],
            forbiddenTensionNouns: ["县级", "转移支付"],
            candidateCards: [
              {
                kind: "ManuscriptFolioCard",
                title: "地方财政稿",
                kicker: "第三节修订",
                excerpt: "可统筹净结余 -4.2%",
              },
              {
                kind: "EditorialShift",
                currentValue: "-4.2%",
                previousValue: "+11.4%",
                badge: "分母重算",
                segments: [83.6, 12.2, 4.2],
              },
            ],
            onStreamFrame: (frame) => {
              streamedFrames.push(frame);
            },
            atMs: T0 + 10,
          });

          expect(linkTurn.situationPrefixBytes).toBeLessThanOrEqual(1536);
          expect(linkTurn.matchedPlaybooks[0]?.playbookId).toBe(SEED_PLAYBOOK_DENOMINATOR_ID);
          expect(linkTurn.compiled.strippedMachineHeader).toBe(true);
          expect(linkTurn.compiled.selectedCardKind).toBe("ManuscriptFolioCard");
          expect(linkTurn.compiled.downgradedCardKinds).toEqual(["EditorialShift"]);
          expect(linkTurn.openuiLang).not.toContain("Thought for");
          expect(linkTurn.openuiLang).toContain("SourcePills(");
          expect(streamedFrames.length).toBe(linkTurn.streamFrames.length);
          expect(parseOpenUILangSafely(linkTurn.openuiLang).canRenderOpenUI).toBe(true);

          const postTurn = yield* runtime.drainPostTurn();
          expect(postTurn).toHaveLength(1);
          expect(postTurn[0]?.tensionCard.predicates).toContain("SILENCE_AS_EVIDENCE");
          expect(postTurn[0]?.updatedSynthesis.version).toBe(2);

          const d6Turn = yield* runtime.runForegroundTurn({
            userText: "这封回函别太冲，味道不对",
            ambiguousDissatisfaction: true,
            atMs: T0 + 20,
          });
          expect(d6Turn.matchedPlaybooks[0]?.playbookId).toBe(SEED_PLAYBOOK_D6_ID);
          expect((yield* warmPool.inspectAccount("acct-1"))?.touchedSources).toContain(
            "src_table4",
          );

          const retractRes = yield* runtime.runForegroundTurn({
            userText: "别用《2025财政年鉴表4》",
            matterId: "m_fiscal",
            atMs: T0 + 30,
          });
          expect(retractRes.controlReceipt?.retractedSourceId).toBe("src_table4");
          expect(retractRes.controlReceipt?.invalidationImpact?.invalidatedBeliefIds).toEqual(
            expect.arrayContaining(["b_root", "b_leaf"]),
          );
          expect(retractRes.controlReceipt?.warmEviction?.evictedAccounts).toEqual(["acct-1"]);
          expect(yield* warmPool.inspectAccount("acct-1")).toBeUndefined();
          expect((yield* mind.getSynthesis("m_fiscal"))?.needsReview).toBe(true);
          expect(parseOpenUILangSafely(retractRes.openuiLang).canRenderOpenUI).toBe(true);

          const delRes = yield* runtime.runForegroundTurn({
            userText: "删掉 王经理那边的文案",
            atMs: T0 + 40,
          });
          expect(delRes.controlReceipt?.deletedBeliefId).toBe("b_tone_wang");
          expect((yield* mind.listPlainMemories()).some((m) => m.id === "b_tone_wang")).toBe(false);

          yield* mind.addPlanSteps({
            matterId: "m_fiscal",
            steps: [
              { stepId: "st_1", seq: 1, title: "抓总表", assumption: "A1", checkCondition: "C1" },
              { stepId: "st_2", seq: 2, title: "写终稿", assumption: "A2", checkCondition: "C2" },
            ],
            atMs: T0 + 45,
          });
          yield* mind.verifyPlanStep({ stepId: "st_1", atMs: T0 + 46 });

          const abandonRes = yield* runtime.runForegroundTurn({
            userText: "算了",
            matterId: "m_fiscal",
            atMs: T0 + 50,
          });
          expect(abandonRes.controlReceipt?.abandonedStepIds).toEqual(["st_2"]);
          expect((yield* mind.getMatter("m_fiscal")).status).toBe("parked");

          const entered = yield* Deferred.make<true>();
          const holdRelease = yield* Deferred.make<string>();
          const slowPool = WarmSessionPool.createWarmSessionPool({
            backends: [
              SessionBackends.makeModelDriverSessionBackend({
                kind: "slow-backend",
                model: "opus-5.5",
                stream: makeGatedDriver({ entered, release: holdRelease }).stream,
              }),
            ],
          });
          const stoppableRuntime = createSilanRuntime({
            mind,
            warmPool: slowPool,
            defaultBackendKind: "slow-backend",
            defaultAccountKey: "acct-stop",
          });

          const blockedFiber = yield* stoppableRuntime
            .runForegroundTurn({ userText: "开始长程全库推演", atMs: T0 + 60 })
            .pipe(Effect.exit, Effect.forkChild);

          yield* Deferred.await(entered);
          expect(stoppableRuntime.inspectActiveRuns()).toBe(1);

          const stopRes = yield* stoppableRuntime.runForegroundTurn({
            userText: "停",
            atMs: T0 + 61,
          });
          expect(stopRes.controlReceipt?.interruptedRunIds).toHaveLength(1);
          expect(stopRes.controlReceipt?.recoveredAccountLocks).toEqual(["acct-stop"]);
          expect(stoppableRuntime.inspectActiveRuns()).toBe(0);
          expect(Exit.isFailure(yield* Fiber.join(blockedFiber))).toBe(true);

          yield* runtime.shutdown;
          yield* stoppableRuntime.shutdown;
          yield* warmPool.shutdown;
          yield* slowPool.shutdown;
        }).pipe(Effect.provide(silanMindLayer({ dbPath })));
      }),
  );

  it.effect(
    "2) filters cross-domain nominations by role-mapped probes, isolates unanchored red-team inputs from primary reasoning, and self-repairs uncited numbers in 200ms preflight",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "mind-2.sqlite");

        yield* Effect.gen(function* () {
          const mind = yield* SilanMind;
          const rawSource = yield* seedCrossDomainRedTeamScenario;

          const primaryDriver = makeStaticTextDriver(
            () =>
              `<think>${PRIMARY_REASONING_SENTINEL}</think>虽然总科目预算增长 14.5%，但违约破产率高达 47.9%。`,
          );
          const redTeamDriver = makeStaticTextDriver(
            () => "注意决算表中 81.0% 为代收代付电费过路补贴，研发池实为 -3.1%。",
          );
          const repairDriver = makeStaticTextDriver(
            () =>
              "总科目预算虽增长 14.5%，但其中 81.0% 为代收代付电费过路补贴，研发池实际变动为 -3.1%。",
          );

          const runtime = createSilanRuntime({
            mind,
            nativeModelDriver: primaryDriver.client,
            defaultModel: "opus-5.5",
            modelCatalog: [
              { model: "opus-5.5", harness: "native" },
              { model: "gemini-4-audit", harness: "native" },
            ],
            redTeamDriver: redTeamDriver.client,
            repairDraftDriver: repairDriver.client,
          });

          const res = yield* runtime.runForegroundTurn({
            userText: "顶层科目总额涨了，是不是说明园区研发资金很宽裕？",
            matterId: "matter_compute_budget",
            executionMode: "s2_native",
            citedSourceIds: [rawSource.sourceId, "src_ai_prior_memo"],
            highStakesDecision: true,
            tensionQueryHints: {
              predicates: ["DENOMINATOR_OMISSION", "PROXY_SUBSTITUTION"],
              abstract:
                "When Passthrough_Flow is booked under Aggregate_Metric without entering Operating_Pool, headline growth masks contraction.",
              domainSig: "compute.subsidy_pool",
            },
            atMs: T0 + 20,
          });

          expect(
            res.adoptedAnalogies.some(
              (a) => a.nomination.card.cardId === "tc_hospital_passthrough",
            ),
          ).toBe(true);
          expect(res.droppedNominationIds).toContain("tc_empty_roles");

          expect(res.redTeam?.model).toBe("gemini-4-audit");
          const serializedRedTeamWire = canonicalJson(redTeamDriver.requests[0]);
          expect(serializedRedTeamWire).toContain("src_compute_ledger");
          expect(serializedRedTeamWire).toContain("81.0%");
          expect(serializedRedTeamWire).not.toContain(PRIMARY_REASONING_SENTINEL);
          expect(serializedRedTeamWire).not.toContain("47.9%");
          expect(serializedRedTeamWire).not.toContain("src_ai_prior_memo");

          expect(res.initialPreflight?.passed).toBe(false);
          expect(res.initialPreflight?.violations.some((v) => v.kind === "uncited_number")).toBe(
            true,
          );
          expect(res.selfRepaired).toBe(true);
          expect(res.finalPreflight?.passed).toBe(true);
          expect(res.openuiLang).not.toContain("47.9%");
          expect(res.openuiLang).toContain("-3.1%");
          expect(parseOpenUILangSafely(res.openuiLang).canRenderOpenUI).toBe(true);

          yield* runtime.shutdown;
        }).pipe(Effect.provide(silanMindLayer({ dbPath })));
      }),
  );

  it.effect(
    "3) enforces HalfStep CD-07 private narrative whitespace retreat and CD-08 <=5% quota cap, payload ratio gate, 2-glance archive, and foreground preemption",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "mind-3.sqlite");

        yield* Effect.gen(function* () {
          const mind = yield* SilanMind;
          yield* seedHalfStepScenario;

          const microDriver = makeStaticTextDriver(
            () => "页边核查：卫健增量 7.8% 中含直达家庭育儿过路补贴，并未进入公立医院营收分母。",
          );
          const fgDriver = makeStaticTextDriver(() => "收到前台指令，立即响应。");

          const runtime = createSilanRuntime({
            mind,
            nativeModelDriver: fgDriver.client,
            microHalfStepDriver: microDriver.client,
            halfStepWindowBudgetTokens: 20_000,
            halfStepMaxQuotaRatio: 0.05,
            halfStepMinPayloadRatio: 0.35,
          });

          const cd07Outcome = yield* runtime.halfStep.handleWorkEvent({
            kind: "draft_closed",
            docId: "doc_halfstep",
            blockId: "blk_private",
            matterId: "m_essay",
            atMs: T0 + 10,
          });
          expect(cd07Outcome.status).toBe("retreated_private_whitespace");
          expect(microDriver.requests).toHaveLength(0);
          expect(yield* mind.listMarginProposals("doc_halfstep")).toHaveLength(0);
          expect(
            (yield* mind.getCanvasDoc("doc_halfstep")).blocks.find(
              (b) => b.blockId === "blk_private",
            )?.content,
          ).toBe(PRIVATE_UNFINISHED_SENTENCE);

          const bloatedOutcome = yield* runtime.halfStep.handleWorkEvent({
            kind: "major_block_saved",
            docId: "doc_halfstep",
            blockId: "blk_objective",
            matterId: "m_essay",
            toolSchemaBytes: 12_000,
            atMs: T0 + 15,
          });
          expect(bloatedOutcome.status).toBe("blocked_low_payload_ratio");
          expect(microDriver.requests).toHaveLength(0);

          const validMargin = yield* runtime.halfStep.handleWorkEvent({
            kind: "draft_closed",
            docId: "doc_halfstep",
            blockId: "blk_objective",
            matterId: "m_essay",
            ingestedExcerpt: "附表：新增育儿补贴挂在卫健科目下直达家庭。",
            atMs: T0 + 20,
          });
          expect(validMargin.status).toBe("proposed_margin_note");
          if (validMargin.status !== "proposed_margin_note") {
            return yield* new SilanRuntimeError({ operation: "test", reason: "invalidArgument" });
          }
          expect(validMargin.proposal.indicatorStyle).toBe("2px_amber_line");
          expect(validMargin.quotaRatioAfter).toBeLessThanOrEqual(0.05);
          expect(validMargin.effectivePayloadRatio).toBeGreaterThanOrEqual(0.35);
          expect(
            (yield* mind.getCanvasDoc("doc_halfstep")).blocks.find(
              (b) => b.blockId === "blk_objective",
            )?.content,
          ).toBe(OBJECTIVE_DENOMINATOR_BLOCK);

          expect(
            (yield* runtime.halfStep.glancePassProposal(validMargin.proposal.proposalId, T0 + 21))
              .status,
          ).toBe("pending");
          expect(
            (yield* runtime.halfStep.glancePassProposal(validMargin.proposal.proposalId, T0 + 22))
              .status,
          ).toBe("archived");

          expect(
            (yield* runtime.halfStep.handleWorkEvent({
              kind: "draft_closed",
              docId: "doc_halfstep",
              blockId: "blk_objective",
              matterId: "m_essay",
              ingestedExcerpt: "附表：新增育儿补贴挂在卫健科目下直达家庭。",
              atMs: T0 + 23,
            })).status,
          ).toBe("skipped_duplicate_gap");

          const tightQuotaRuntime = createSilanRuntime({
            mind,
            nativeModelDriver: fgDriver.client,
            microHalfStepDriver: microDriver.client,
            halfStepWindowBudgetTokens: 1_000,
            halfStepMaxQuotaRatio: 0.05,
          });
          expect(
            (yield* tightQuotaRuntime.halfStep.handleWorkEvent({
              kind: "anchor_due",
              docId: "doc_halfstep",
              blockId: "blk_preempt",
              estimatedOutputTokens: 80,
              atMs: T0 + 25,
            })).status,
          ).toBe("blocked_quota_cap");

          const hsEntered = yield* Deferred.make<true>();
          const hsHold = yield* Deferred.make<string>();
          const preemptRuntime = createSilanRuntime({
            mind,
            nativeModelDriver: fgDriver.client,
            microHalfStepDriver: makeGatedDriver({ entered: hsEntered, release: hsHold }),
          });
          const hsFiber = yield* preemptRuntime.halfStep
            .handleWorkEvent({
              kind: "new_file_ingested",
              docId: "doc_halfstep",
              blockId: "blk_preempt",
              atMs: T0 + 30,
            })
            .pipe(Effect.forkChild);

          yield* Deferred.await(hsEntered);
          yield* preemptRuntime.runForegroundTurn({
            userText: "我回来了，先看第三段。",
            executionMode: "s2_native",
            atMs: T0 + 31,
          });
          expect((yield* Fiber.join(hsFiber)).status).toBe("preempted_by_foreground");
          expect(
            (yield* mind.listMarginProposals("doc_halfstep", { status: "pending" })).filter(
              (p) => p.blockId === "blk_preempt",
            ),
          ).toHaveLength(0);

          yield* runtime.shutdown;
          yield* tightQuotaRuntime.shutdown;
          yield* preemptRuntime.shutdown;
        }).pipe(Effect.provide(silanMindLayer({ dbPath })));
      }),
  );

  it.effect(
    "4) runs zero-CLI S2 native tool loop, halts stale snapshots via CD-12 Mark-to-Current-World, retires playbooks on 3 consecutive failures, and blocks regressed strategies in ShadowReplayGate",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "mind-4.sqlite");
        const workspaceDir = prepareS2AuthorizedWorkspace(tempDir);

        yield* Effect.gen(function* () {
          const mind = yield* SilanMind;
          yield* seedS2DeskScenario(workspaceDir);

          const outlet = ControlledOutlet.createControlledOutlet(
            ControlledOutlet.makeInMemoryOutletStore(),
          );
          const s2Scripted = makeScriptedS2ToolDriver("doc_s2");
          const runtime = createSilanRuntime({
            mind,
            outlet,
            authorizedRoots: { workspace: workspaceDir },
            nativeModelDriver: s2Scripted.client,
            defaultModel: "local-qwen-s2",
          });

          const s2Turn = yield* runtime.runForegroundTurn({
            userText: "请读取 data/table4.json 核实分母、更新文稿并备好四季度尾款催付函。",
            matterId: "m_s2_desk",
            executionMode: "s2_native",
            atMs: T0 + 10,
          });

          expect(s2Scripted.callLog).toHaveLength(3);
          expect(s2Turn.sideEffects.ingestedSources).toHaveLength(1);
          expect(s2Turn.sideEffects.nominatedTensions.length).toBeGreaterThanOrEqual(1);
          expect(s2Turn.sideEffects.canvasPatches).toHaveLength(1);
          expect(s2Turn.sideEffects.stagedOutlets).toHaveLength(1);
          expect((yield* mind.getCanvasDoc("doc_s2")).blocks[0]?.content).toContain("-4.2%");
          expect(s2Turn.compiled.selectedCardKind).toBe("ProjectPulseSlip");
          expect(s2Turn.compiled.downgradedCardKinds).toEqual(["ManuscriptFolioCard"]);
          expect(parseOpenUILangSafely(s2Turn.openuiLang).canRenderOpenUI).toBe(true);

          const stagedAction = s2Turn.sideEffects.stagedOutlets[0]!;
          let outboundSendCount = 0;

          yield* mind.recordSource({
            sourceId: "src_bank_receipt_paid",
            kind: "receipt",
            title: "银行收款回单",
            content: "四季度合同尾款 120,000 元已全额到账。",
            author: "external",
            matterId: "m_s2_desk",
            atMs: T0 + 50,
          });

          const staleRelease = yield* runtime.evolutionGate.releaseOutletAction({
            stagedId: stagedAction.stagedId,
            send: () =>
              Effect.sync(() => {
                outboundSendCount += 1;
                return { messageId: "msg_should_not_send" };
              }),
          });
          expect(staleRelease.status).toBe("halted_stale_world");
          expect(outboundSendCount).toBe(0);

          const stagedCanvas = yield* runtime.evolutionGate.stageCanvasPatch({
            matterId: "m_s2_desk",
            docId: "doc_s2",
            blockId: "blk_main",
            nextContent: "休眠前预置的旧段落修订",
            atMs: T0 + 55,
          });
          yield* mind.applyCanvasPatch({
            docId: "doc_s2",
            blockId: "blk_main",
            baseRevision: (yield* mind.getCanvasDoc("doc_s2")).docRevision,
            nextContent: "用户在休眠期间亲手改写的新正文：款项已结清。",
            actor: "user",
            atMs: T0 + 56,
          });
          expect(
            (yield* runtime.evolutionGate.releaseCanvasPatch({
              stagedId: stagedCanvas.stagedId,
              atMs: T0 + 57,
            })).status,
          ).toBe("halted_stale_world");

          const freshStage = yield* runtime.evolutionGate.stageOutletAction({
            matterId: "m_s2_desk",
            channel: "email",
            target: "settlement@partner.org",
            calmDraft: "已收到四季度尾款 120,000 元，特此致谢。",
            payload: { body: "收款确认函" },
            authorizedSnapshot: {
              recipient: "settlement@partner.org",
              amount: 120000,
              currency: "CNY",
            },
            atMs: T0 + 60,
          });
          const freshRelease = yield* runtime.evolutionGate.releaseOutletAction({
            stagedId: freshStage.stagedId,
            send: () =>
              Effect.sync(() => {
                outboundSendCount += 1;
                return { receiptId: "rcpt_ok_1" };
              }),
          });
          expect(freshRelease.status).toBe("forwarded_to_outlet");
          expect(outboundSendCount).toBe(1);

          expect(COGNITIVE_ACTIONS).toHaveLength(15);
          const evo = yield* runEvolutionLifecycleScenario(runtime.evolutionGate);
          expect(evo.silentSampleCount).toBe(0);
          expect(evo.calibratedDegradeTurn).toBe(18);
          expect(evo.statuses).toEqual(["active", "active", "retired"]);
          expect(evo.stillMatchesRetired).toBe(false);
          expect(evo.regressed.promoted).toBe(false);
          expect(evo.regressed.regressedTraceIds).toEqual(["trc_denom_fix_1"]);
          expect(evo.overBudget.promoted).toBe(false);
          expect(evo.overBudget.budgetExceededTraceIds).toEqual(["trc_denom_fix_1"]);
          expect(evo.promoted.promoted).toBe(true);
          expect(evo.finalVersion).toBe("v2-clean");

          yield* runtime.shutdown;
        }).pipe(Effect.provide(silanMindLayer({ dbPath })));
      }),
  );
});
