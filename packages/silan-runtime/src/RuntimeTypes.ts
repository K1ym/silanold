import * as Schema from "effect/Schema";

export const COGNITIVE_ACTIONS = [
  "denominator_recalculation",
  "counterexample_search",
  "cross_domain_analogy",
  "long_form_structuring",
  "literary_continuation",
  "code_modification",
  "constraint_adherence",
  "primary_source_extraction",
  "assumption_refutation",
  "synthesis_compression",
  "ambiguous_intent_probing",
  "principle_conflict_counsel",
  "metacog_self_repair",
  "quantitative_verification",
  "concise_editorial_polish",
] as const;

export type CognitiveAction = (typeof COGNITIVE_ACTIONS)[number];

export type TurnBucket = "turns_1_10" | "turns_11_25" | "turns_26_40" | "turns_41_plus";

export function resolveTurnBucket(turnNumber: number): TurnBucket {
  if (turnNumber <= 10) return "turns_1_10";
  if (turnNumber <= 25) return "turns_11_25";
  if (turnNumber <= 40) return "turns_26_40";
  return "turns_41_plus";
}

export type ObjectiveLearningSignal =
  | "explicit_correction"
  | "user_adopted"
  | "user_rejected"
  | "manual_canvas_edit"
  | "prediction_due_reconcile"
  | "red_team_arbitration"
  | "silent_takeaway";

export function isActionableLearningSignal(signal: ObjectiveLearningSignal): boolean {
  return signal !== "silent_takeaway";
}

export type StrategyDomain = "tension_recall" | "synthesis_merge" | "replan" | "metacog_preflight";

export interface PlaybookRecord {
  readonly playbookId: string;
  readonly title: string;
  readonly skeletonSig: string;
  readonly triggerPredicates: ReadonlyArray<string>;
  readonly triggerCues: ReadonlyArray<string>;
  readonly matchBareLink: boolean;
  readonly matchAmbiguousFeedback: boolean;
  readonly actions: ReadonlyArray<CognitiveAction>;
  readonly procedureSteps: ReadonlyArray<string>;
  readonly deliveryRubric: string;
  readonly wins: number;
  readonly losses: number;
  readonly consecutiveFailures: number;
  readonly status: "active" | "retired";
  readonly isSeed: boolean;
  readonly updatedAt: number;
  readonly retiredAt: number | null;
}

export const SEED_PLAYBOOK_DENOMINATOR_ID = "pb_seed_denominator_audit";
export const SEED_PLAYBOOK_D6_ID = "pb_seed_d6_micro_sample";

export const FACTORY_SEED_PLAYBOOKS: ReadonlyArray<
  Omit<
    PlaybookRecord,
    "wins" | "losses" | "consecutiveFailures" | "status" | "updatedAt" | "retiredAt"
  >
> = [
  {
    playbookId: SEED_PLAYBOOK_DENOMINATOR_ID,
    title: "精读抓底层原始数据复算分母打法",
    skeletonSig: "report.denominator_audit",
    triggerPredicates: [
      "DENOMINATOR_OMISSION",
      "DENOMINATOR_SHIFT",
      "SURVIVORSHIP_BIAS",
      "PROXY_SUBSTITUTION",
      "PAYLOAD_CROWDING_OUT",
    ],
    triggerCues: ["分母", "口径", "底表", "报告", "决算", "样本底数", "加权"],
    matchBareLink: true,
    matchAmbiguousFeedback: false,
    actions: [
      "primary_source_extraction",
      "denominator_recalculation",
      "quantitative_verification",
    ],
    procedureSteps: [
      "单独投喂链接或报告时免擅自立长期事项，先抓关联底层原始数据表或脚本文件",
      "独立复算加权系数、样本筛选门槛与真实分母底数，核查汇总口径是否掩盖结构劈叉",
      "关联既有综合理解框架与历史原件，不替主体预填最终价值定论",
    ],
    deliveryRubric: "原文要点 / 补充核查事实 / 待验证推测 / 待认领读法",
    isSeed: true,
  },
  {
    playbookId: SEED_PLAYBOOK_D6_ID,
    title: "D6 模糊不满反馈转单维微样本辨认打法",
    skeletonSig: "feedback.d6_single_dim_micro_sample",
    triggerPredicates: ["FEEDBACK_CLOCK_MISMATCH", "PROXY_SUBSTITUTION"],
    triggerCues: [
      "别太冲",
      "味道不对",
      "有点虚",
      "不太对劲",
      "太生硬",
      "不像我",
      "再柔和一点",
      "太像免责声明",
    ],
    matchBareLink: false,
    matchAmbiguousFeedback: true,
    actions: ["ambiguous_intent_probing", "concise_editorial_polish"],
    procedureSteps: [
      "不跑前置意图分类猜测，不抛冗长追问问卷",
      "锁定当前唯一待辨认分歧维度（如锋利度、证据密度或留白节奏），给出两到三行单维微样本对照供一眼指认",
      "口头语气与局部纠偏默认作用域锁在当前草稿 draft，严禁越级固化为 global 永久偏好",
    ],
    deliveryRubric: "单维分歧定位 + 2-3行微样本对照（作用域默认 draft）",
    isSeed: true,
  },
];

export const SilanRuntimeErrorReason = Schema.Literals([
  "storage",
  "mindFailure",
  "driverFailure",
  "warmSessionFailure",
  "outletFailure",
  "unauthorizedPath",
  "notFound",
  "invalidArgument",
  "interrupted",
]);

export type SilanRuntimeErrorReason = typeof SilanRuntimeErrorReason.Type;

export class SilanRuntimeError extends Schema.TaggedError<SilanRuntimeError>()(
  "SilanRuntimeError",
  {
    operation: Schema.String,
    reason: SilanRuntimeErrorReason,
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const suffix = this.detail === undefined ? "" : `: ${this.detail}`;
    return `SilanRuntime '${this.operation}' failed (${this.reason})${suffix}.`;
  }
}

export const isSilanRuntimeError = Schema.is(SilanRuntimeError);

export interface LiveWorldFacts {
  readonly facts?: Readonly<Record<string, string | number | boolean | null>> | undefined;
  readonly objectiveOverrides?:
    | Readonly<
        Record<
          string,
          {
            readonly recipient?: string | undefined;
            readonly amount?: number | string | undefined;
            readonly currency?: string | undefined;
            readonly externalTarget?: string | undefined;
            readonly scope?: string | undefined;
          }
        >
      >
    | undefined;
}
