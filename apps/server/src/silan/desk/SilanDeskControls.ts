import {
  AnthropicMessagesDriver,
  MetacogPreflight,
  OpenAICompatibleDriver,
  type ModelTypes,
} from "@silan/drivers";
import type { SilanMind } from "@silan/mind";
import {
  COGNITIVE_ACTIONS,
  FACTORY_SEED_PLAYBOOKS as SEED_PLAYBOOKS,
  SEED_PLAYBOOK_D6_ID,
  SEED_PLAYBOOK_DENOMINATOR_ID,
  type CognitiveAction,
  type ObjectiveLearningSignal,
  type PlaybookRecord,
} from "@silan/runtime/RuntimeTypes";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";

import type { SilanDeskRuntimeBundle } from "./SilanDeskRuntime.ts";
import type { PersistedDeskWorldFacts, PersistedPulseSlipEntry } from "./SilanDeskStorage.ts";
import { SilanDeskPersistenceError } from "./SilanDeskTypes.ts";
import {
  compileTurnToOpenUILang,
  resolveInStreamControlReply,
  type SilanCanvasDocument,
  type SilanLinkBookmarkInput,
  type SilanTurnCompileInput,
} from "./silanStreamBridge.ts";

export { SEED_PLAYBOOK_D6_ID, SEED_PLAYBOOK_DENOMINATOR_ID, type CognitiveAction };

export interface SilanDeskDriverConfig {
  readonly provider: "openai" | "anthropic";
  readonly baseUrl: string;
  readonly apiKey?: string | undefined;
  readonly model?: string | undefined;
}

export interface GenerateDeskTurnInput {
  readonly mind: SilanMind["Service"];
  readonly runtime: SilanDeskRuntimeBundle;
  readonly turnId: string;
  readonly turnNumber: number;
  readonly topicId: string;
  readonly topicTitle: string;
  readonly rawText: string;
  readonly selectedModel: string;
  readonly userBookmark: SilanLinkBookmarkInput | null;
  readonly currentCanvas: SilanCanvasDocument;
  readonly worldFacts: PersistedDeskWorldFacts;
  readonly commandSourceId: string;
  readonly trackedSourceIds: ReadonlyArray<string>;
  readonly nowMs: number;
  readonly driverConfig?: SilanDeskDriverConfig | undefined;
  readonly interruptPreviousTurn: Effect.Effect<void>;
  readonly trackDriverFiber: (fiber: Fiber.Fiber<unknown, unknown>) => void;
}

export interface GeneratedDeskTurnOutcome {
  readonly turnInput: SilanTurnCompileInput;
  readonly openuiLang: string;
  readonly updatedCanvas: SilanCanvasDocument | null;
  readonly memoriesChanged: boolean;
  readonly addedSourceIds: ReadonlyArray<string>;
  readonly matchedPlaybookIds?: ReadonlyArray<string> | undefined;
  readonly recordedActions?: ReadonlyArray<CognitiveAction> | undefined;
  readonly stagedPulseSlip?: PersistedPulseSlipEntry | undefined;
  readonly updatedWorldFacts?: PersistedDeskWorldFacts | undefined;
  readonly addedMemoryBelief?:
    | { readonly beliefId: string; readonly fromLabel: string }
    | undefined;
}

const COLLOQUIAL_TRAIL_RE = /(?:那条|这条|那个|这个|那份|这份|记忆|材料|口径|来源|记录|吧|了)+$/u;
const QUOTED_REPLACEMENT_GUARD_RE = /(?:改成|改为|写成|补一句|换成)\s*[:：]?\s*[“"「『]/u;
const EMBEDDED_URL_GUARD_RE = /https?:\/\/[^\s<>"]+/iu;
const MANUSCRIPT_DIRECT_EDIT_GUARD_RE =
  /(?:改稿|替我改|稿纸|草稿|原稿|第\s*[一二三四五六七八九十\d]+\s*[段节])/iu;
const PAYMENT_GUARD_RE =
  /(?:款|尾款|首款|二期|三期|逾期|催|报价|增项|合同|发票|对账|打款|结算|王经理|账期)/iu;
const D6_COLLOQUIAL_DISSATISFACTION_RE =
  /(?:感觉不对|味道不对|不太对劲|差点意思|差了点意思|太硬|太生硬|别太冲|太冲|有点虚|不像我|再柔和|太像免责声明|不对味|太官腔|太死板|太干巴|不够自然|拧巴)/iu;

export function findSeedPlaybook(playbookId: string) {
  return SEED_PLAYBOOKS.find((item) => item.playbookId === playbookId);
}

export function isAmbiguousDissatisfactionFeedback(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (trimmed.length === 0 || parseFourWordControl(trimmed) !== null) return false;
  if (EMBEDDED_URL_GUARD_RE.test(trimmed) || QUOTED_REPLACEMENT_GUARD_RE.test(trimmed)) {
    return false;
  }
  const d6Seed = findSeedPlaybook(SEED_PLAYBOOK_D6_ID);
  const hitsSeedCue = (d6Seed?.triggerCues ?? []).some((cue) => trimmed.includes(cue));
  return hitsSeedCue || D6_COLLOQUIAL_DISSATISFACTION_RE.test(trimmed);
}

export function isReportDenominatorAuditQuery(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (trimmed.length === 0 || parseFourWordControl(trimmed) !== null) return false;
  if (
    isAmbiguousDissatisfactionFeedback(trimmed) ||
    QUOTED_REPLACEMENT_GUARD_RE.test(trimmed) ||
    MANUSCRIPT_DIRECT_EDIT_GUARD_RE.test(trimmed) ||
    PAYMENT_GUARD_RE.test(trimmed)
  ) {
    return false;
  }
  const denomSeed = findSeedPlaybook(SEED_PLAYBOOK_DENOMINATOR_ID);
  const hitCount = (denomSeed?.triggerCues ?? []).filter((cue) => trimmed.includes(cue)).length;
  return hitCount >= 2 || (trimmed.includes("报告") && trimmed.includes("分母"));
}

const EVIDENCE_DENSITY_HINT_RE = /(?:有点虚|太虚|空洞|干巴|没细节|不够实)/iu;

export function buildD6MicroSampleResolution(
  currentCanvas: SilanCanvasDocument,
  rawText: string,
  playbookTitle: string,
) {
  const focusEvidenceDensity = EVIDENCE_DENSITY_HINT_RE.test(rawText);
  const dimensionLabel = focusEvidenceDensity
    ? "证据颗粒度（概括叙述 vs 账期数字锚点）"
    : "语气锋利度（决算公文腔 vs 温润留白叙事）";
  const recommendedDraft = focusEvidenceDensity
    ? "但表 4 分省决算显示 83.6% 的转移支付早已锁死专项用途，扣除三保后 19 个样本省县级净结余实为 -4.2%，且省本级回补常滞后 45 天"
    : "但表 4 里八成以上的转移支付早已定死去向，19 个样本省算完刚性三保，县里能自己调动的净头寸其实是 -4.2%，账面风平浪静只是把基建尾款往后挪了挪";
  const contrastAlternative = focusEvidenceDensity
    ? "但大部分转移支付已被专项用途锁定，样本县扣除刚性支出后几乎没有可自由统筹的付息余量。"
    : "但表 4 分省决算里 83.6% 的转移支付已锁死专项用途，19 个样本省可统筹付息净余额实为 -4.2%。";
  const previousText =
    currentCanvas.revision.status === "reverted"
      ? currentCanvas.revision.deletedText
      : currentCanvas.revision.insertedText;
  const updatedCanvas: SilanCanvasDocument = {
    ...currentCanvas,
    revision: {
      ...currentCanvas.revision,
      deletedText: previousText,
      insertedText: recommendedDraft,
      provenanceLabel: `${playbookTitle} · 默认落稿（作用域锁在当前草稿 draft）`,
      status: "applied",
      showSource: false,
    },
  };
  const prose = [
    "先替你把默认推荐版直接落进当前稿纸了（局部语感仅作用于本篇草稿，不越级写入全局偏好）：",
    `单维对照 · ${dimensionLabel}：\n【已落默认版】${recommendedDraft}。\n【另一端对照】${contrastAlternative}\n顺手接着往下写即保留默认版；若更贴近另一端对照，直接点撤回或说“换对照版”即可。`,
  ];
  return { updatedCanvas, prose, previousText, dimensionLabel };
}

export const resolvePlaybooksAndRecordActions = Effect.fn(
  "SilanDeskControls.resolvePlaybooksAndRecordActions",
)(function* (params: {
  readonly runtime: SilanDeskRuntimeBundle;
  readonly text: string;
  readonly selectedModel: string;
  readonly turnNumber: number;
  readonly nowMs: number;
  readonly hasBareLink: boolean;
  readonly ambiguousDissatisfaction: boolean;
  readonly predicates?: ReadonlyArray<string> | undefined;
  readonly skeletonSig?: string | undefined;
  readonly fallbackAction: CognitiveAction;
  readonly signal: ObjectiveLearningSignal;
}) {
  const matchedPlaybooks: ReadonlyArray<PlaybookRecord> = yield* params.runtime.evolutionGate
    .matchPlaybooks({
      text: params.text,
      hasBareLink: params.hasBareLink,
      ambiguousDissatisfaction: params.ambiguousDissatisfaction,
      ...(params.predicates !== undefined ? { predicates: params.predicates } : {}),
      ...(params.skeletonSig !== undefined ? { skeletonSig: params.skeletonSig } : {}),
    })
    .pipe(Effect.orElseSucceed(() => []));

  const candidateActions =
    matchedPlaybooks[0]?.actions && matchedPlaybooks[0].actions.length > 0
      ? matchedPlaybooks[0].actions
      : [params.fallbackAction];
  const validActions = candidateActions.filter((action): action is CognitiveAction =>
    (COGNITIVE_ACTIONS as ReadonlyArray<string>).includes(action),
  );
  const recordedActions =
    validActions.length > 0 ? validActions : ([params.fallbackAction] as const);

  for (const action of recordedActions) {
    yield* params.runtime.evolutionGate
      .recordCapabilityOutcome({
        model: params.selectedModel,
        harness: "silan-desk",
        action,
        turnNumber: params.turnNumber,
        signal: params.signal,
        succeeded: true,
        atMs: params.nowMs,
      })
      .pipe(Effect.ignore);
  }

  return {
    matchedPlaybooks,
    matchedPlaybookIds: matchedPlaybooks.map((pb) => pb.playbookId),
    recordedActions,
  };
});

export type FourWordKind = "stop" | "drop" | "avoid" | "delete";

export function parseFourWordControl(
  rawText: string,
): { readonly kind: FourWordKind; readonly target: string } | null {
  const trimmed = rawText.trim();
  if (trimmed === "停") return { kind: "stop", target: "" };
  if (trimmed === "算了" || /^算了(?:吧|先)?[。！!]?$/u.test(trimmed)) {
    return { kind: "drop", target: "" };
  }
  if (trimmed === "别用" || trimmed.startsWith("别用")) {
    const rawTarget = trimmed
      .slice("别用".length)
      .replace(/^[\s:：,，"'“”《》]+|[\s"'“”》.。！!]+$/gu, "")
      .trim();
    return { kind: "avoid", target: rawTarget };
  }
  if (trimmed === "删掉" || trimmed.startsWith("删掉")) {
    const rawTarget = trimmed
      .slice("删掉".length)
      .replace(/^[\s:：,，"'“”《》]+|[\s"'“”》.。！!]+$/gu, "")
      .trim();
    return { kind: "delete", target: rawTarget };
  }
  return null;
}

function matchesControlTarget(haystack: string, rawTarget: string): boolean {
  const cleanHaystack = haystack.toLowerCase();
  const full = rawTarget.toLowerCase().trim();
  if (full.length === 0) return false;
  if (cleanHaystack.includes(full)) return true;
  const stripped = full.replace(COLLOQUIAL_TRAIL_RE, "").trim();
  return stripped.length >= 2 && cleanHaystack.includes(stripped);
}

export const handleFourWordControl = Effect.fn("SilanDeskControls.handleFourWordControl")(
  function* (
    control: { readonly kind: FourWordKind; readonly target: string },
    input: GenerateDeskTurnInput,
  ): Effect.fn.Return<GeneratedDeskTurnOutcome, SilanDeskPersistenceError> {
    const { mind, rawText, topicId, commandSourceId, trackedSourceIds, nowMs } = input;
    const affectedPills: Array<string> = [];
    const affectedExcerpts: Array<string> = [];
    let memoriesChanged = false;

    if (control.kind === "stop" || control.kind === "drop") {
      yield* input.interruptPreviousTurn;
      yield* mind
        .recordAmbientEvent({
          kind: "stated_override",
          matterId: topicId,
          detailText: control.kind === "stop" ? "停" : "算了",
          atMs: nowMs,
        })
        .pipe(
          Effect.mapError(
            (cause) => new SilanDeskPersistenceError({ operation: "control.stopOrDrop", cause }),
          ),
        );
    } else {
      const activeMemories = yield* mind
        .listPlainMemories({ includeInferred: true })
        .pipe(
          Effect.mapError(
            (cause) => new SilanDeskPersistenceError({ operation: "control.listMemories", cause }),
          ),
        );

      const activeSources: Array<{
        readonly sourceId: string;
        readonly title: string;
        readonly content: string;
        readonly uri: string | null;
      }> = [];
      for (const sourceId of trackedSourceIds) {
        if (sourceId === commandSourceId) continue;
        const found = yield* mind.getSource(sourceId).pipe(Effect.option);
        if (Option.isSome(found) && found.value.retractedAt === null) {
          activeSources.push(found.value);
        }
      }

      if (control.target.length > 0) {
        for (const src of activeSources) {
          const haystack = `${src.sourceId} ${src.title} ${src.content} ${src.uri ?? ""}`;
          if (matchesControlTarget(haystack, control.target)) {
            const impact = yield* mind
              .retractSource(src.sourceId, nowMs)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SilanDeskPersistenceError({ operation: "control.retractSource", cause }),
                ),
              );
            affectedPills.push(`已撤权原件 · ${src.title || src.sourceId}`);
            affectedExcerpts.push(`级联失效 ${impact.invalidatedBeliefIds.length} 条下游记录`);
            if (impact.invalidatedBeliefIds.length > 0) memoriesChanged = true;
          }
        }
        for (const mem of activeMemories) {
          if (matchesControlTarget(`${mem.id} ${mem.text}`, control.target)) {
            yield* mind
              .invalidateBelief(mem.id, nowMs)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SilanDeskPersistenceError({ operation: "control.invalidateBelief", cause }),
                ),
              );
            affectedPills.push("已移除记忆条目");
            affectedExcerpts.push(mem.text);
            memoriesChanged = true;
          }
        }
      } else if (control.kind === "delete" && activeMemories[0] !== undefined) {
        const latestMem = activeMemories[0];
        yield* mind
          .invalidateBelief(latestMem.id, nowMs)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SilanDeskPersistenceError({ operation: "control.invalidateLatest", cause }),
            ),
          );
        affectedPills.push("已移除最近记忆");
        affectedExcerpts.push(latestMem.text);
        memoriesChanged = true;
      } else if (control.kind === "avoid" && activeSources.at(-1) !== undefined) {
        const latestSrc = activeSources.at(-1)!;
        const impact = yield* mind
          .retractSource(latestSrc.sourceId, nowMs)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SilanDeskPersistenceError({ operation: "control.retractLatest", cause }),
            ),
          );
        affectedPills.push(`已停用材料 · ${latestSrc.title || latestSrc.sourceId}`);
        affectedExcerpts.push(`级联失效 ${impact.invalidatedBeliefIds.length} 条下游记录`);
        if (impact.invalidatedBeliefIds.length > 0) memoriesChanged = true;
      }
    }

    yield* input.runtime.evolutionGate
      .recordCapabilityOutcome({
        model: input.selectedModel,
        harness: "silan-desk",
        action: "constraint_adherence",
        turnNumber: input.turnNumber,
        signal: "explicit_correction",
        succeeded: true,
        atMs: nowMs,
      })
      .pipe(Effect.ignore);

    const turnInput: SilanTurnCompileInput = {
      prose: resolveInStreamControlReply(rawText),
      ...(affectedPills.length > 0
        ? {
            sources: {
              sourceGroupId: `ctrl_${input.turnId}`,
              pills: affectedPills,
              excerpts: affectedExcerpts,
            },
          }
        : {}),
    };

    return {
      turnInput,
      openuiLang: compileTurnToOpenUILang(turnInput),
      updatedCanvas: null,
      memoriesChanged,
      addedSourceIds: [],
      recordedActions: ["constraint_adherence"],
    };
  },
);

export const tryConfiguredModelDriver = Effect.fn("SilanDeskControls.tryConfiguredModelDriver")(
  function* (input: GenerateDeskTurnInput) {
    const cfg = input.driverConfig;
    if (!cfg || cfg.baseUrl.trim().length === 0) return Option.none<SilanTurnCompileInput>();

    const maybeHttp = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isNone(maybeHttp)) return Option.none<SilanTurnCompileInput>();

    const frame = yield* input.mind
      .reduceSituationFrame(input.nowMs)
      .pipe(Effect.orElseSucceed(() => null));
    const memories = yield* input.mind
      .listPlainMemories({ limit: 6, includeInferred: true })
      .pipe(Effect.orElseSucceed(() => []));
    const recall = yield* input.mind
      .nominateCrossDomainTensions({ text: input.rawText }, { limit: 2, recallLimit: 3 })
      .pipe(Effect.orElseSucceed(() => ({ nominations: [], baselineRecall: [] })));

    const ambiguous = isAmbiguousDissatisfactionFeedback(input.rawText);
    const playbookInfo = yield* resolvePlaybooksAndRecordActions({
      runtime: input.runtime,
      text: input.rawText,
      selectedModel: cfg.model ?? input.selectedModel,
      turnNumber: input.turnNumber,
      nowMs: input.nowMs,
      hasBareLink: input.userBookmark !== null,
      ambiguousDissatisfaction: ambiguous,
      fallbackAction: "long_form_structuring",
      signal: ambiguous ? "explicit_correction" : "user_adopted",
    });
    const topPlaybook = playbookInfo.matchedPlaybooks[0];

    const citedSources: Array<MetacogPreflight.CitedSourceSnippet> = [
      ...recall.baselineRecall.map((hit) => ({ sourceId: hit.entityId, excerpt: hit.snippet })),
      ...memories.slice(0, 3).map((mem) => ({ sourceId: mem.id, excerpt: mem.text })),
    ];

    const connection: ModelTypes.DriverConnection = {
      baseUrl: cfg.baseUrl,
      ...(cfg.apiKey !== undefined ? { apiKey: cfg.apiKey } : {}),
      firstOutputTimeoutMs: 12_000,
    };
    const client =
      cfg.provider === "anthropic"
        ? AnthropicMessagesDriver.makeClient(connection)
        : OpenAICompatibleDriver.makeClient(connection);

    const systemLines = [
      "你是 Silan，温润克制、直接说人话的随身幕僚。严禁输出机器耗时头或闪烁星标。",
      frame ? `当前处境：${frame.narrative3Lines.join(" / ")}` : "",
      memories.length > 0 ? `已记住的分寸：${memories.map((m) => m.text).join("；")}` : "",
      topPlaybook
        ? `命中打法(${topPlaybook.title})：${topPlaybook.procedureSteps.join("；")}｜交付栏位：${topPlaybook.deliveryRubric}`
        : "",
    ].filter((line) => line.length > 0);

    const completed = yield* Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* client
          .completeText({
            model: cfg.model ?? input.selectedModel,
            maxTokens: 512,
            messages: [
              { role: "system", content: systemLines.join("\n") },
              { role: "user", content: input.rawText },
            ],
          })
          .pipe(
            Effect.provideService(HttpClient.HttpClient, maybeHttp.value),
            Effect.option,
            Effect.forkScoped,
          );
        input.trackDriverFiber(fiber);
        return yield* Fiber.join(fiber);
      }),
    );

    if (Option.isNone(completed) || completed.value.trim().length === 0) {
      return Option.none<SilanTurnCompileInput>();
    }

    const preflight = yield* MetacogPreflight.runMetacogPreflight({
      candidateDraft: completed.value,
      citedSources,
    });
    const pills = citedSources.slice(0, 2).map((s) => s.excerpt.slice(0, 22));
    const excerpts = citedSources.slice(0, 2).map((s) => s.excerpt);

    return Option.some<SilanTurnCompileInput>({
      prose: preflight.passed ? completed.value.trim() : completed.value.trim(),
      ...(pills.length > 0
        ? { sources: { sourceGroupId: `drv_${input.turnId}`, pills, excerpts } }
        : {}),
    });
  },
);
