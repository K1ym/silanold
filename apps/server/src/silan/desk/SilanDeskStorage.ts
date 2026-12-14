import type { SilanMind } from "@silan/mind";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  SilanDeskPersistenceError,
  type SilanDeskOfflineReturnSummary,
  type SilanDeskTurnSseEvent,
} from "./SilanDeskTypes.ts";
import {
  DEFAULT_SILAN_BASELINE_TURNS,
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  DEFAULT_SILAN_MEMORIES,
  DEFAULT_SILAN_MODELS,
  DEFAULT_SILAN_TOPICS,
  compileTurnToOpenUILang,
  sliceOpenUILangByLines,
  type SilanCanvasDocument,
  type SilanMemoryEntry,
  type SilanStreamTurnItem,
  type SilanTopicItem,
} from "./silanStreamBridge.ts";

const UnknownJsonString = Schema.fromJsonString(Schema.Unknown);
const encodeJsonString = Schema.encodeSync(UnknownJsonString);
const decodeJsonOption = Schema.decodeUnknownOption(UnknownJsonString);

const DESK_PROJECTION_DOC_ID = "desk:projection";
const DESK_PROJECTION_BLOCK_ID = "state";
export const DESK_ROOT_ID = "desk-root";
const OFFLINE_RETURN_THRESHOLD_MS = 7 * 86_400_000;

export interface PersistedPulseSlipEntry {
  readonly slipId: string;
  readonly topicId: string;
  readonly target: string;
  readonly draftTitle: string;
  readonly calmDraft: string;
  readonly softDraft: string;
  readonly tone: "calm" | "soft";
  readonly baselineWorldDigest: string | null;
  readonly watchedSourceIds: readonly string[];
  readonly authorizedAmount: number;
  readonly authorizedScope: string;
  readonly status: "staged" | "committed" | "undone" | "stale_world";
  readonly committedAtMs: number | null;
}

export interface PersistedDeskWorldFacts {
  readonly secondInstallmentPaid: boolean;
  readonly latestReceiptNote: string | null;
  readonly updatedAtMs: number | null;
}

export const DEFAULT_DESK_WORLD_FACTS: PersistedDeskWorldFacts = {
  secondInstallmentPaid: false,
  latestReceiptNote: null,
  updatedAtMs: null,
};

export interface PersistedDeskProjection {
  readonly activeTopicId: string;
  readonly selectedModel: string;
  readonly models: readonly string[];
  readonly topics: readonly SilanTopicItem[];
  readonly turnsByTopic: Readonly<Record<string, readonly SilanStreamTurnItem[]>>;
  readonly memoryFromById: Readonly<Record<string, string>>;
  readonly trackedSourceIds: readonly string[];
  readonly marginProposalId: string | null;
  readonly turnCounter: number;
  readonly lastActiveAtMs: number;
  readonly pulseSlipsById: Readonly<Record<string, PersistedPulseSlipEntry>>;
  readonly worldFacts: PersistedDeskWorldFacts;
}

function buildSeedPulseSlips(): Record<string, PersistedPulseSlipEntry> {
  const out: Record<string, PersistedPulseSlipEntry> = {};
  for (const turn of DEFAULT_SILAN_BASELINE_TURNS) {
    const slip = turn.turnInput?.pulseSlip;
    if (!slip) continue;
    const slipId = slip.slipId ?? `slip-${turn.id}`;
    out[slipId] = {
      slipId,
      topicId: "brand-reading",
      target: "王经理",
      draftTitle: slip.draftTitle,
      calmDraft: slip.calmDraft,
      softDraft: slip.softDraft,
      tone: slip.defaultTone ?? "calm",
      baselineWorldDigest: null,
      watchedSourceIds: ["seed-src-annual-contract"],
      authorizedAmount: 18_000,
      authorizedScope: "second_installment_and_addon",
      status: "staged",
      committedAtMs: null,
    };
  }
  return out;
}

export const mapMindErr =
  (operation: string) =>
  <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, SilanDeskPersistenceError> =>
    eff.pipe(Effect.mapError((cause) => new SilanDeskPersistenceError({ operation, cause })));

function renderCanvasRevisionParagraph(doc: SilanCanvasDocument): string {
  const rev = doc.revision;
  const body = rev.status === "reverted" ? rev.deletedText : rev.insertedText;
  return `${rev.leadText}${body}${rev.tailText}`;
}

export function renderCanvasMarkdown(doc: SilanCanvasDocument): string {
  const lines = [
    `# ${doc.headerTitle}`,
    "",
    `## ${doc.heading}`,
    "",
    doc.introParagraph,
    "",
    renderCanvasRevisionParagraph(doc),
    "",
    doc.closingParagraph,
  ];
  if (doc.halfStepNote?.status === "kept") {
    lines.push("", `> ${doc.halfStepNote.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

export function buildOfflineReturnSummary(
  lastActiveAtMs: number,
  nowMs: number,
): SilanDeskOfflineReturnSummary | null {
  const deltaMs = nowMs - lastActiveAtMs;
  if (deltaMs < OFFLINE_RETURN_THRESHOLD_MS) return null;
  const awayDays = Math.max(7, Math.floor(deltaMs / 86_400_000));
  return {
    awayDays,
    owedLine: `离开这 ${awayDays} 天里，二期款对账与《地方财政收缩》第三节核改还停在案头。`,
    newConditionLine: "期间《2025 财政年鉴表 4》已入库，分省专项转移支付口径已先替你在稿纸标好。",
    waitingDecisionLine: "对外催款信笺未自动发出，等你过目点头后再动。",
  };
}

export const writeProjection = Effect.fn("SilanDeskStorage.writeProjection")(function* (
  mind: SilanMind["Service"],
  projection: PersistedDeskProjection,
  nowMs: number,
) {
  yield* mapMindErr("writeProjection")(
    mind.upsertCanvasDoc({
      docId: DESK_PROJECTION_DOC_ID,
      title: "Silan Desk Projection",
      blocks: [{ blockId: DESK_PROJECTION_BLOCK_ID, content: encodeJsonString(projection) }],
      actor: "user",
      atMs: nowMs,
    }),
  );
});

export const writeCanvasState = Effect.fn("SilanDeskStorage.writeCanvasState")(function* (
  mind: SilanMind["Service"],
  doc: SilanCanvasDocument,
  topicId: string,
  actor: "user" | "model",
  nowMs: number,
) {
  yield* mapMindErr("writeCanvasState")(
    mind.upsertCanvasDoc({
      docId: doc.id,
      matterId: topicId,
      title: doc.headerTitle,
      blocks: [
        { blockId: "heading", content: doc.heading },
        { blockId: "intro", content: doc.introParagraph },
        { blockId: "revision", content: renderCanvasRevisionParagraph(doc) },
        { blockId: "closing", content: doc.closingParagraph },
        { blockId: "canvas_state_json", content: encodeJsonString(doc) },
      ],
      actor,
      atMs: nowMs,
    }),
  );
});

export const readCanvasState = Effect.fn("SilanDeskStorage.readCanvasState")(function* (
  mind: SilanMind["Service"],
) {
  const record = yield* mapMindErr("readCanvasState")(
    mind.getCanvasDoc(DEFAULT_SILAN_CANVAS_DOCUMENT.id),
  );
  const jsonBlock = record.blocks.find((b) => b.blockId === "canvas_state_json");
  if (!jsonBlock) return DEFAULT_SILAN_CANVAS_DOCUMENT;
  return Option.match(decodeJsonOption(jsonBlock.content), {
    onNone: () => DEFAULT_SILAN_CANVAS_DOCUMENT,
    onSome: (parsed) => parsed as SilanCanvasDocument,
  });
});

export const readMemories = Effect.fn("SilanDeskStorage.readMemories")(function* (
  mind: SilanMind["Service"],
  memoryFromById: Readonly<Record<string, string>>,
) {
  const items = yield* mapMindErr("listPlainMemories")(
    mind.listPlainMemories({ includeInferred: true, limit: 200 }),
  );
  return items.map((item): SilanMemoryEntry => ({
    id: item.id,
    text: item.text,
    from: memoryFromById[item.id] ?? "案头记录",
  }));
});

export const ensureSeededAndLoadProjection = Effect.fn("SilanDeskStorage.ensureSeeded")(function* (
  mind: SilanMind["Service"],
  nowMs: number,
): Effect.fn.Return<PersistedDeskProjection, SilanDeskPersistenceError> {
  const existing = yield* mind.getCanvasDoc(DESK_PROJECTION_DOC_ID).pipe(
    Effect.map((doc) => {
      const stateBlock = doc.blocks.find((b) => b.blockId === DESK_PROJECTION_BLOCK_ID);
      if (!stateBlock) return null;
      return Option.match(decodeJsonOption(stateBlock.content), {
        onNone: () => null,
        onSome: (parsed) => {
          const raw = parsed as Partial<PersistedDeskProjection> & PersistedDeskProjection;
          return {
            ...raw,
            pulseSlipsById: raw.pulseSlipsById ?? buildSeedPulseSlips(),
            worldFacts: raw.worldFacts ?? DEFAULT_DESK_WORLD_FACTS,
          } satisfies PersistedDeskProjection;
        },
      });
    }),
    Effect.catchTags({ SilanMindNotFoundError: () => Effect.succeed(null) }),
    mapMindErr("loadProjection"),
  );
  if (existing !== null) return existing;

  const seedBaseMs = Math.max(1_000, nowMs - 60_000);
  for (const topic of DEFAULT_SILAN_TOPICS) {
    yield* mapMindErr("seedMatter")(
      mind.upsertMatter({
        matterId: topic.id,
        title: topic.title,
        goal: topic.title,
        actor: "user",
        status: "active",
        atMs: seedBaseMs,
      }),
    );
  }

  const trackedSourceIds: Array<string> = [];
  const baselineSources = [
    {
      sourceId: "seed-src-appendix-weights",
      kind: "data_extract" as const,
      title: "appendix_weights.csv · 4,210 行",
      content:
        "报告附录 appendix_weights.csv 第 14-19 列：weight=0.382 未分类短对话被设为 excluded，重算全量后日常商量占 61.0%。",
      matterId: "brand-reading",
    },
    {
      sourceId: "seed-src-annual-contract",
      kind: "file" as const,
      title: "年度合同.pdf §4",
      content: "合同第 4 条：范围外增项按 ¥1,600/页计；二期款 ¥18,000 节点已逾期 5 天。",
      matterId: "brand-reading",
    },
    {
      sourceId: "seed-src-fiscal-table4",
      kind: "data_extract" as const,
      title: "2025 财政年鉴表 4",
      content: "表 4 分省决算列：专项转移支付占比 83.6%，扣除刚性三保后 19 省净结余均值 -4.2%。",
      matterId: "fiscal-contraction",
    },
  ];
  for (const srcSeed of baselineSources) {
    const saved = yield* mapMindErr("seedBaselineSource")(
      mind.recordSource({
        ...srcSeed,
        author: "user",
        accessTier: "local_only",
        atMs: seedBaseMs,
      }),
    );
    trackedSourceIds.push(saved.sourceId);
  }

  const memoryFromById: Record<string, string> = {};
  const memCount = DEFAULT_SILAN_MEMORIES.length;
  for (let idx = 0; idx < memCount; idx += 1) {
    const mem = DEFAULT_SILAN_MEMORIES[idx]!;
    const itemAtMs = seedBaseMs + (memCount - idx);
    const memSrc = yield* mapMindErr("seedMemorySource")(
      mind.recordSource({
        sourceId: `seed-mem-src-${mem.id}`,
        kind: "utterance",
        title: mem.from,
        content: mem.text,
        author: "user",
        accessTier: "local_only",
        atMs: itemAtMs,
      }),
    );
    trackedSourceIds.push(memSrc.sourceId);
    yield* mapMindErr("seedMemoryBelief")(
      mind.recordBelief({
        beliefId: mem.id,
        topicKey: mem.id,
        text: mem.text,
        tier: "stated",
        scope: "global",
        writtenByActor: "user",
        sourceIds: [memSrc.sourceId],
        atMs: itemAtMs,
      }),
    );
    memoryFromById[mem.id] = mem.from;
  }

  const revertedBaselineDoc: SilanCanvasDocument = {
    ...DEFAULT_SILAN_CANVAS_DOCUMENT,
    revision: { ...DEFAULT_SILAN_CANVAS_DOCUMENT.revision, status: "reverted" },
  };
  const canvasRelPath = `${DEFAULT_SILAN_CANVAS_DOCUMENT.id}.md`;
  yield* mapMindErr("seedInitialFileSnapshot")(
    mind.snapshotAndWriteFile({
      rootId: DESK_ROOT_ID,
      relPath: canvasRelPath,
      content: renderCanvasMarkdown(revertedBaselineDoc),
      allowExternalOverwrite: true,
      atMs: seedBaseMs + 10,
    }),
  );
  yield* mapMindErr("seedAppliedFileSnapshot")(
    mind.snapshotAndWriteFile({
      rootId: DESK_ROOT_ID,
      relPath: canvasRelPath,
      content: renderCanvasMarkdown(DEFAULT_SILAN_CANVAS_DOCUMENT),
      allowExternalOverwrite: true,
      atMs: seedBaseMs + 11,
    }),
  );

  yield* writeCanvasState(
    mind,
    DEFAULT_SILAN_CANVAS_DOCUMENT,
    "fiscal-contraction",
    "model",
    seedBaseMs + 12,
  );

  let marginProposalId: string | null = null;
  if (DEFAULT_SILAN_CANVAS_DOCUMENT.halfStepNote) {
    const patchOutcome = yield* mapMindErr("seedHalfStepProposal")(
      mind.applyCanvasPatch({
        docId: DEFAULT_SILAN_CANVAS_DOCUMENT.id,
        blockId: "closing",
        baseRevision: 0,
        nextContent: `${DEFAULT_SILAN_CANVAS_DOCUMENT.closingParagraph}\n\n${DEFAULT_SILAN_CANVAS_DOCUMENT.halfStepNote.detail}`,
        actor: "model",
        sourceRefs: ["seed-src-fiscal-table4"],
        atMs: seedBaseMs + 13,
      }),
    );
    if (patchOutcome.status === "margin_proposal") {
      marginProposalId = patchOutcome.proposal.proposalId;
    }
  }

  const compiledBaselineTurns: ReadonlyArray<SilanStreamTurnItem> =
    DEFAULT_SILAN_BASELINE_TURNS.map((turn: SilanStreamTurnItem) => ({
      ...turn,
      openuiLang:
        turn.openuiLang ??
        (turn.turnInput ? compileTurnToOpenUILang(turn.turnInput) : compileTurnToOpenUILang({})),
    }));

  const fiscalTurns = compiledBaselineTurns.filter((t) => t.id === "turn-folio-canvas");
  const defaultTopicId = DEFAULT_SILAN_TOPICS[0]?.id ?? "brand-reading";
  const seededProjection: PersistedDeskProjection = {
    activeTopicId: defaultTopicId,
    selectedModel: DEFAULT_SILAN_MODELS[0] ?? "Opus 5.5",
    models: [...DEFAULT_SILAN_MODELS],
    topics: [...DEFAULT_SILAN_TOPICS],
    turnsByTopic: {
      "brand-reading": compiledBaselineTurns,
      "fiscal-contraction": fiscalTurns.length > 0 ? fiscalTurns : compiledBaselineTurns,
    },
    memoryFromById,
    trackedSourceIds,
    marginProposalId,
    turnCounter: compiledBaselineTurns.length,
    lastActiveAtMs: nowMs,
    pulseSlipsById: buildSeedPulseSlips(),
    worldFacts: DEFAULT_DESK_WORLD_FACTS,
  };

  yield* writeProjection(mind, seededProjection, nowMs);
  return seededProjection;
});

export function buildTurnSseFrames(params: {
  readonly turnId: string;
  readonly completedTurn: SilanStreamTurnItem;
  readonly openuiLang: string;
  readonly updatedCanvas: SilanCanvasDocument | null;
  readonly updatedMemories: readonly SilanMemoryEntry[] | null;
}): Array<SilanDeskTurnSseEvent> {
  const { turnId, completedTurn, openuiLang, updatedCanvas, updatedMemories } = params;
  const sseFrames: Array<SilanDeskTurnSseEvent> = [
    {
      event: "turn-start",
      data: {
        turnId,
        ...(completedTurn.userText !== undefined ? { userText: completedTurn.userText } : {}),
        ...(completedTurn.userBookmark !== undefined
          ? { userBookmark: completedTurn.userBookmark }
          : {}),
        ...(completedTurn.userFiles !== undefined ? { userFiles: completedTurn.userFiles } : {}),
      },
    },
  ];

  const rawLines = openuiLang.split(/\r?\n/gu).filter((line) => line.trim().length > 0);
  const cumulativeSlices = sliceOpenUILangByLines(openuiLang);
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    sseFrames.push({
      event: "openui-line",
      data: {
        turnId,
        line: rawLines[idx]!,
        openuiLang: cumulativeSlices[idx] ?? openuiLang,
      },
    });
  }
  if (updatedCanvas !== null) {
    sseFrames.push({ event: "canvas-update", data: { canvasDocument: updatedCanvas } });
  }
  if (updatedMemories !== null) {
    sseFrames.push({ event: "memory-update", data: { memories: updatedMemories } });
  }
  sseFrames.push({ event: "turn-done", data: { turnId, turn: completedTurn } });
  return sseFrames;
}
