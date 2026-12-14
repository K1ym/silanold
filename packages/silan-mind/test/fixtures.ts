// @effect-diagnostics nodeBuiltinImport:off -- Native temporary directory fixture for SQLite and binary snapshot tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  isSilanMindForbiddenTierError,
  type PlanStepInput,
  type RecordTensionCardInput,
  type TensionNominationQuery,
} from "../src/index.ts";

export const T0 = 1_765_700_000_000;

export const withTempDir = Effect.acquireRelease(
  Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "silan-mind-test-"))),
  (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
);

export const expectForbiddenViolation = (
  exit: Exit.Exit<unknown, unknown>,
  expectedViolation:
    | "MODEL_FORBIDDEN_TIER"
    | "INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE"
    | "MATTER_GOAL_FORBIDDEN_ACTOR",
): void => {
  expect(Exit.isFailure(exit)).toBe(true);
  const err = Exit.findErrorOption(exit);
  expect(err._tag).toBe("Some");
  if (err._tag === "Some") {
    expect(isSilanMindForbiddenTierError(err.value)).toBe(true);
    if (isSilanMindForbiddenTierError(err.value)) {
      expect(err.value.violation).toBe(expectedViolation);
    }
  }
};

export const LEXICAL_DISTRACTOR_CARD: RecordTensionCardInput = {
  cardId: "tc_lexical_distractor",
  matterId: "m_distractor",
  claim: "地方财政城投专项债付息周期拉长引发预算执行滞后超调",
  sourceRefs: ["src_fiscal_note"],
  predicates: ["DELAYED_FEEDBACK_OVERSHOOT"],
  roles: [
    { id: "a", role: "controller" },
    { id: "b", role: "lagged_metric" },
  ],
  edges: [{ from: "a", to: "b", relation: "overshoots" }],
  abstract: "信号反馈延迟导致调节动作越过稳态目标",
  embedding: [0.1, 0.9, 0.0, 0.1],
  premises: [{ text: "拨付反馈无时滞", fragility: 0.35 }],
  domainSig: "municipal_finance",
  atMs: T0 + 40,
};

export const CROSS_DOMAIN_ISOMORPH_CARD: RecordTensionCardInput = {
  cardId: "tc_cross_domain_isomorph",
  matterId: "m_oncology",
  claim: "肿瘤二期临床试验仅按完成随访患者汇报缓解率而剔除中途耐药退出人数",
  predicates: ["DENOMINATOR_OMISSION", "SURVIVORSHIP_BIAS"],
  roles: [
    { id: "x", role: "attrition_filter" },
    { id: "y", role: "shrunk_denominator" },
    { id: "z", role: "inflated_ratio" },
  ],
  edges: [
    { from: "x", to: "y", relation: "truncates" },
    { from: "y", to: "z", relation: "inflates" },
  ],
  abstract: "筛选机制静默剔除失败个体缩减分母基数，制造存续子集比率虚高",
  embedding: [0.92, 0.12, 0.31, 0.05],
  premises: [{ text: "退出个体与留存个体结局同分布", fragility: 0.95 }],
  domainSig: "clinical_oncology",
  atMs: T0 + 50,
};

export const FISCAL_DENOMINATOR_QUERY: TensionNominationQuery = {
  text: "地方财政城投专项债偿债率报告只统计存续园区而未把退库违约园区计入分母",
  abstract: "筛选机制静默剔除失败个体缩减分母基数，制造存续子集比率虚高",
  predicates: ["DENOMINATOR_OMISSION", "SURVIVORSHIP_BIAS"],
  roles: [
    { id: "n1", role: "attrition_filter" },
    { id: "n2", role: "shrunk_denominator" },
    { id: "n3", role: "inflated_ratio" },
  ],
  edges: [
    { from: "n1", to: "n2", relation: "truncates" },
    { from: "n2", to: "n3", relation: "inflates" },
  ],
  embedding: [0.9, 0.15, 0.28, 0.04],
  domainSig: "municipal_finance",
  excludeMatterId: "m_current_fiscal",
};

export const THREE_ACT_PLAN_STEPS: ReadonlyArray<PlanStepInput> = [
  {
    stepId: "s1",
    seq: 1,
    title: "抓年报资本开支附注",
    assumption: "披露折旧年限区间",
    checkCondition: "附注表存在",
    rootId: "work",
    artifactRelPath: "artifacts/s1-capex.json",
  },
  {
    stepId: "s2",
    seq: 2,
    title: "对齐租赁负债现金流出",
    assumption: "融资租赁单独列示",
    checkCondition: "现金流附注匹配",
    dependsOn: ["s1"],
    rootId: "work",
    artifactRelPath: "artifacts/s2-leases.json",
  },
  {
    stepId: "s3",
    seq: 3,
    title: "按统一 5 年折旧横向对比",
    assumption: "三家厂商均在 Q1 同步采用 5 年折旧",
    checkCondition: "生效日一致",
    dependsOn: ["s2"],
  },
  {
    stepId: "s4",
    seq: 4,
    title: "汇总同口径 ROIC 排名",
    assumption: "第三步直接可比",
    checkCondition: "无跨期错位",
    dependsOn: ["s3"],
  },
  {
    stepId: "s5",
    seq: 5,
    title: "生成终版备忘录",
    assumption: "第四步排名稳健",
    checkCondition: "交叉复算通过",
    dependsOn: ["s4"],
  },
];
