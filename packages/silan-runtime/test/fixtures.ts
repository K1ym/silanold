// @effect-diagnostics nodeBuiltinImport:off -- Test fixtures manage temporary workspace directories and files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ModelTypes } from "@silan/drivers";
import { SilanMind, type RecordTensionCardInput } from "@silan/mind";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { EvolutionAndOutletGate } from "../src/index.ts";

export const T0 = 1_765_700_000_000;

export const PRIMARY_REASONING_SENTINEL = "PRIMARY_INTERNAL_ANCHOR_SENTINEL_9941";

export const PRIVATE_UNFINISHED_SENTENCE =
  "想起那年冬天在站台没说出口的告别，我心里其实一直不确定要不要替故人……";

export const OBJECTIVE_DENOMINATOR_BLOCK =
  "从全国汇总口径看，卫健预算支出增长 7.8%，基层医院拨款看似相当宽裕（待核决算分母）。";

export const withTempDir = Effect.acquireRelease(
  Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "silan-runtime-test-"))),
  (dir) =>
    Effect.sync(() => {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
);

export const CROSS_DOMAIN_HOSPITAL_CARD: Omit<RecordTensionCardInput, "atMs"> = {
  cardId: "tc_hospital_passthrough",
  matterId: "matter_public_health",
  claim: "卫健总支出增长 7.8% 但公立医院临床营收并未增加",
  sourceRefs: ["src_health_ledger"],
  predicates: ["DENOMINATOR_OMISSION", "PROXY_SUBSTITUTION"],
  roles: [
    { id: "Aggregate_Metric", role: "顶层科目汇总增速" },
    { id: "Passthrough_Flow", role: "挂名直达过路补贴" },
    { id: "Operating_Pool", role: "基层实体可统筹池" },
  ],
  edges: [
    {
      from: "Passthrough_Flow",
      to: "Aggregate_Metric",
      relation: "inflates_numerator_without_entering_operating_pool",
    },
    {
      from: "Aggregate_Metric",
      to: "Operating_Pool",
      relation: "masks_net_contraction",
    },
  ],
  abstract:
    "When Passthrough_Flow is booked under Aggregate_Metric without entering Operating_Pool, headline growth masks net contraction in Operating_Pool.",
  premises: [
    {
      text: "顶层科目增量默认可由基层执行池自由统筹使用",
      fragility: 0.92,
    },
  ],
  openQuestions: ["汇总口径的资金增量中，有多少比例已被专项直达用途锁死而无法进入基层可统筹池？"],
  domainSig: "public_health.budget_execution",
};

export const NON_TRANSFERABLE_EMPTY_CARD: Omit<RecordTensionCardInput, "atMs"> = {
  cardId: "tc_empty_roles",
  matterId: "matter_misc_notes",
  claim: "一般性会议纪要备忘",
  sourceRefs: [],
  predicates: ["DENOMINATOR_OMISSION"],
  roles: [],
  edges: [],
  abstract: "Generic memo entry with no role graph or fragile premise.",
  premises: [{ text: "常规排期", fragility: 0.1 }],
  openQuestions: [],
  domainSig: "admin.memo",
};

export const SAMPLE_EXTRACTED_TENSION_JSON = JSON.stringify({
  claim: "专项转移支付锁死 83.6% 致县级统筹付息净余额为 -4.2%",
  abstract:
    "When Earmarked_Transfer locks 83.6% of Upstream_Grant, Local_Pool net balance turns negative despite stable headline ratios.",
  predicates: ["DENOMINATOR_SHIFT", "SILENCE_AS_EVIDENCE"],
  roles: [
    { id: "Earmarked_Transfer", role: "锁定专项用途的转移支付" },
    { id: "Local_Pool", role: "基层可统筹偿债资金池" },
  ],
  edges: [
    {
      from: "Earmarked_Transfer",
      to: "Local_Pool",
      relation: "crowds_out_discretionary_liquidity",
    },
  ],
  premises: [{ text: "上级转移支付可无条件兜底县级付息", fragility: 0.91 }],
  open_questions: ["省本级年末回补是否存在跨季度垫资时滞？"],
  domain_sig: "fiscal.county_debt",
});

export const seedFiscalControlScenario = Effect.gen(function* () {
  const mind = yield* SilanMind;
  yield* mind.upsertMatter({
    matterId: "m_fiscal",
    title: "县级财政偿债口径核查",
    goal: "核实转移支付真实可统筹分母",
    actor: "user",
    atMs: T0,
  });
  const reportSrc = yield* mind.recordSource({
    sourceId: "src_table4",
    kind: "data_extract",
    title: "2025财政年鉴表4",
    content: "表4分省决算：专项转移支付占比 83.6%，19省县级净结余均值 -4.2%。",
    author: "external",
    matterId: "m_fiscal",
    atMs: T0 + 1,
  });
  const bRoot = yield* mind.recordBelief({
    beliefId: "b_root",
    topicKey: "fiscal.transfer_lock",
    text: "专项转移支付占比 83.6% 无法自由统筹",
    tier: "inferred",
    scope: "matter",
    writtenByActor: "model",
    matterId: "m_fiscal",
    sourceIds: [reportSrc.sourceId],
    atMs: T0 + 2,
  });
  yield* mind.recordBelief({
    beliefId: "b_leaf",
    topicKey: "fiscal.net_deficit",
    text: "扣除刚性支出后可统筹净结余为 -4.2%",
    tier: "inferred",
    scope: "matter",
    writtenByActor: "model",
    matterId: "m_fiscal",
    parentBeliefIds: [bRoot.beliefId],
    atMs: T0 + 3,
  });
  yield* mind.applySynthesisPatch("m_fiscal", {
    coreQuestion: "上级转移支付能否覆盖县级专项债付息？",
    requiredPremises: [
      {
        premiseId: "p_t4",
        text: "依赖表4分省专项占比底数",
        supportKind: "single",
        sourceRefs: ["src_table4"],
      },
    ],
    openGaps: ["核对年末回补时滞"],
    atMs: T0 + 4,
  });
  yield* mind.recordBelief({
    beliefId: "b_tone_wang",
    topicKey: "tone.client_wang",
    text: "给王经理那边的文案要温和，别写得像免责声明",
    tier: "stated",
    scope: "global",
    writtenByActor: "user",
    atMs: T0 + 5,
  });
});

export const seedCrossDomainRedTeamScenario = Effect.gen(function* () {
  const mind = yield* SilanMind;
  for (const id of ["matter_public_health", "matter_misc_notes", "matter_compute_budget"]) {
    yield* mind.upsertMatter({
      matterId: id,
      title: id,
      goal: "核查分母与补贴流向",
      actor: "user",
      atMs: T0,
    });
  }
  yield* mind.recordTensionCard({ ...CROSS_DOMAIN_HOSPITAL_CARD, atMs: T0 + 1 });
  yield* mind.recordTensionCard({ ...NON_TRANSFERABLE_EMPTY_CARD, atMs: T0 + 2 });
  const rawSource = yield* mind.recordSource({
    sourceId: "src_compute_ledger",
    kind: "data_extract",
    title: "算力专项资金决算表",
    content: "总科目预算增长 14.5%，其中 81.0% 为代收代付电费过路补贴，研发池实际变动 -3.1%。",
    author: "external",
    matterId: "matter_compute_budget",
    atMs: T0 + 3,
  });
  yield* mind.recordSource({
    sourceId: "src_ai_prior_memo",
    kind: "utterance",
    title: "前序模型推演草稿",
    content: `主控内部私密推演结论：${PRIMARY_REASONING_SENTINEL}`,
    author: "ai",
    matterId: "matter_compute_budget",
    atMs: T0 + 4,
  });
  return rawSource;
});

export const seedHalfStepScenario = Effect.gen(function* () {
  const mind = yield* SilanMind;
  yield* mind.upsertMatter({
    matterId: "m_essay",
    title: "地方财政与田野随笔",
    goal: "兼具数据扎实与个人叙事分寸",
    actor: "user",
    atMs: T0,
  });
  yield* mind.upsertMatter({
    matterId: "matter_public_health",
    title: "卫健对照明细",
    goal: "分母对照",
    actor: "user",
    atMs: T0,
  });
  yield* mind.recordTensionCard({ ...CROSS_DOMAIN_HOSPITAL_CARD, atMs: T0 + 1 });
  yield* mind.upsertCanvasDoc({
    docId: "doc_halfstep",
    matterId: "m_essay",
    title: "财政收缩随笔稿",
    blocks: [
      { blockId: "blk_private", content: PRIVATE_UNFINISHED_SENTENCE },
      { blockId: "blk_objective", content: OBJECTIVE_DENOMINATOR_BLOCK },
      {
        blockId: "blk_preempt",
        content: "样本县专项转移支付占比 83.6%，待核年末垫资分母缺口。",
      },
    ],
    actor: "user",
    atMs: T0 + 5,
  });
});

export function prepareS2AuthorizedWorkspace(tempDir: string): string {
  const workspaceDir = NodePath.join(tempDir, "authorized-desk");
  NodeFS.mkdirSync(NodePath.join(workspaceDir, "data"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(workspaceDir, "data", "table4.json"),
    JSON.stringify({ earmarkedShare: "83.6%", netCountyBalance: "-4.2%" }),
    "utf8",
  );
  return workspaceDir;
}

export const seedS2DeskScenario = (workspaceDir: string) =>
  Effect.gen(function* () {
    const mind = yield* SilanMind;
    yield* mind.registerRoot("workspace", workspaceDir);
    for (const id of ["m_s2_desk", "matter_public_health"]) {
      yield* mind.upsertMatter({
        matterId: id,
        title: id,
        goal: "无外部CLI独立完成读表、改稿与受控预发",
        actor: "user",
        atMs: T0,
      });
    }
    yield* mind.recordTensionCard({ ...CROSS_DOMAIN_HOSPITAL_CARD, atMs: T0 + 1 });
    yield* mind.upsertCanvasDoc({
      docId: "doc_s2",
      matterId: "m_s2_desk",
      title: "年度决算复核稿",
      blocks: [{ blockId: "blk_main", content: "初稿：县级转移支付似乎可全额统筹。" }],
      actor: "user",
      atMs: T0 + 2,
    });
  });

export const runEvolutionLifecycleScenario = (evolutionGate: EvolutionAndOutletGate) =>
  Effect.gen(function* () {
    for (let i = 0; i < 20; i += 1) {
      yield* evolutionGate.recordCapabilityOutcome({
        model: "local-qwen-s2",
        harness: "native",
        action: "denominator_recalculation",
        turnNumber: 4,
        signal: "silent_takeaway",
        succeeded: true,
        atMs: T0 + 70 + i,
      });
    }
    const silentCell = yield* evolutionGate.getCapabilityCell({
      model: "local-qwen-s2",
      harness: "native",
      action: "denominator_recalculation",
      turnNumber: 4,
    });

    yield* evolutionGate.recordCapabilityOutcome({
      model: "local-qwen-s2",
      harness: "native",
      action: "denominator_recalculation",
      turnNumber: 18,
      signal: "explicit_correction",
      succeeded: false,
      observedDegradation: true,
      atMs: T0 + 100,
    });
    const calibratedDegradeTurn = yield* evolutionGate.resolveDegradeTurn({
      model: "local-qwen-s2",
      harness: "native",
      action: "denominator_recalculation",
    });

    yield* evolutionGate.distillPlaybook({
      playbookId: "pb_fragile_custom",
      title: "低效猜测打法",
      skeletonSig: "custom.fragile_guess",
      actions: ["ambiguous_intent_probing"],
      procedureSteps: ["盲猜三轮"],
      atMs: T0 + 110,
    });
    const statuses: string[] = [];
    for (let miss = 1; miss <= 3; miss += 1) {
      const updated = yield* evolutionGate.recordPlaybookFeedback({
        playbookId: "pb_fragile_custom",
        signal: "user_rejected",
        adopted: false,
        atMs: T0 + 110 + miss,
      });
      statuses.push(updated?.status ?? "missing");
    }
    const activeAfterRetire = yield* evolutionGate.matchPlaybooks({
      text: "测试召回",
      skeletonSig: "custom.fragile_guess",
    });

    yield* evolutionGate.recordFrozenTrace({
      traceId: "trc_denom_fix_1",
      strategyDomain: "tension_recall",
      signal: "explicit_correction",
      inputSnapshot: { query: "顶层科目涨了为何医院降薪" },
      expectedSourceIds: ["src_health_ledger"],
      expectedConclusion: "识别过路补贴挤占分母",
      tokenBudget: 800,
      baselineScore: 0.9,
      atMs: T0 + 120,
    });

    const regressed = yield* evolutionGate.verifyAndPromoteStrategy({
      strategyDomain: "tension_recall",
      candidateVersion: "v2-bad-weights",
      evaluateTrace: () => Effect.succeed({ score: 0.62, tokensUsed: 700, hitSourceIds: [] }),
      atMs: T0 + 121,
    });
    const overBudget = yield* evolutionGate.verifyAndPromoteStrategy({
      strategyDomain: "tension_recall",
      candidateVersion: "v2-token-cheater",
      evaluateTrace: () =>
        Effect.succeed({ score: 0.96, tokensUsed: 1_400, hitSourceIds: ["src_health_ledger"] }),
      atMs: T0 + 122,
    });
    const promoted = yield* evolutionGate.verifyAndPromoteStrategy({
      strategyDomain: "tension_recall",
      candidateVersion: "v2-clean",
      evaluateTrace: () =>
        Effect.succeed({ score: 0.95, tokensUsed: 740, hitSourceIds: ["src_health_ledger"] }),
      atMs: T0 + 123,
    });
    const finalVersion = yield* evolutionGate.getStrategyVersion("tension_recall");

    return {
      silentSampleCount: silentCell.sampleCount,
      calibratedDegradeTurn,
      statuses,
      stillMatchesRetired: activeAfterRetire.some((p) => p.playbookId === "pb_fragile_custom"),
      regressed,
      overBudget,
      promoted,
      finalVersion,
    };
  });

export function makeStaticTextDriver(handler: (request: ModelTypes.DriverModelRequest) => string): {
  readonly client: ModelTypes.ModelDriverClient;
  readonly requests: ModelTypes.DriverModelRequest[];
} {
  const requests: ModelTypes.DriverModelRequest[] = [];
  const client: ModelTypes.ModelDriverClient = {
    stream: (request) =>
      Stream.suspend(() => {
        requests.push(request);
        const text = handler(request);
        return Stream.make(
          { type: "text-delta" as const, text },
          { type: "finish" as const, finishReason: "stop", model: request.model },
        );
      }),
    completeText: (request) =>
      Effect.sync(() => {
        requests.push(request);
        return handler(request);
      }),
  };
  return { client, requests };
}

export function makeGatedDriver(options: {
  readonly entered: Deferred.Deferred<true>;
  readonly release: Deferred.Deferred<string>;
}): ModelTypes.ModelDriverClient {
  return {
    stream: (request) =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* Deferred.succeed(options.entered, true);
          const text = yield* Deferred.await(options.release);
          return Stream.make(
            { type: "text-delta" as const, text },
            { type: "finish" as const, finishReason: "stop", model: request.model },
          );
        }),
      ),
    completeText: () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(options.entered, true);
        return yield* Deferred.await(options.release);
      }),
  };
}

export function makeScriptedS2ToolDriver(docId: string): {
  readonly client: ModelTypes.ModelDriverClient;
  readonly callLog: string[];
} {
  const callLog: string[] = [];
  let step = 0;

  const client: ModelTypes.ModelDriverClient = {
    stream: (request) =>
      Stream.suspend((): Stream.Stream<ModelTypes.DriverStreamEvent> => {
        step += 1;
        callLog.push(`step_${step}:msgs_${request.messages.length}`);
        if (step === 1) {
          return Stream.make(
            {
              type: "tool-call" as const,
              index: 0,
              toolCallId: "call_read_1",
              toolName: "read_authorized_file",
              arguments: { rootId: "workspace", relPath: "data/table4.json" },
            },
            {
              type: "tool-call" as const,
              index: 1,
              toolCallId: "call_nom_1",
              toolName: "nominate_tensions",
              arguments: {
                text: "专项转移支付锁死用途导致基层可统筹池净收缩",
                predicates: ["DENOMINATOR_OMISSION"],
              },
            },
            { type: "finish" as const, finishReason: "tool_calls", model: request.model },
          );
        }
        if (step === 2) {
          return Stream.make(
            {
              type: "tool-call" as const,
              index: 0,
              toolCallId: "call_patch_1",
              toolName: "apply_canvas_patch",
              arguments: {
                docId,
                blockId: "blk_main",
                baseRevision: 1,
                nextContent:
                  "据表 4 原始决算复算，专项锁死占比 83.6%，样本县可统筹净结余实为 -4.2%。",
              },
            },
            {
              type: "tool-call" as const,
              index: 1,
              toolCallId: "call_outlet_1",
              toolName: "stage_controlled_outlet",
              arguments: {
                channel: "email",
                target: "settlement@partner.org",
                draftTitle: "四季度结算催付函",
                calmDraft: "请于本周内结清四季度合同尾款 120,000 元。",
                softDraft: "麻烦帮忙跟进一下四季度 120,000 元尾款的结算进度。",
                recipient: "settlement@partner.org",
                amount: 120000,
                currency: "CNY",
              },
            },
            { type: "finish" as const, finishReason: "tool_calls", model: request.model },
          );
        }
        return Stream.make(
          {
            type: "text-delta" as const,
            text: "已完成底表复算（专项锁死 83.6%，净结余 -4.2%），同步更新正稿并备妥催付函待您放行。",
          },
          { type: "finish" as const, finishReason: "stop", model: request.model },
        );
      }),
    completeText: () => Effect.succeed("已完成底表复算（专项锁死 83.6%，净结余 -4.2%）。"),
  };

  return { client, callLog };
}
