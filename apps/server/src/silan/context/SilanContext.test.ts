import { SILAN_TOOLS } from "../runtime/SilanTools.ts";
import { defaultSilanPrompts } from "./SilanPrompts.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanExperienceId,
  SilanMessageId,
  SilanRevision,
  SilanSpaceId,
  SilanUnderstandingId,
  SilanWorkObjectId,
  silanWorkingRuleKeys,
  silanWorkingRuleValues,
  workingRuleParts,
  type SilanWorkingDefault,
} from "@t3tools/contracts/silan/domain";
import { expect, it } from "vite-plus/test";

import {
  silanAnchorBudget,
  silanBaseBudget,
  silanContextOutputReserve,
  silanExchangeBudget,
  silanMemoryL0Budget,
  silanMemoryL1Budget,
  silanOutputBudget,
  SILAN_DEFAULT_OUTPUT_TOKENS,
  compileSilanContext,
  estimateSilanExchange,
  estimateSilanInput,
  formatMemoryCatalogLine,
  formatSilanLocalDateContext,
  formatSilanLocalTimeOfDay,
  planSilanSummary,
  shouldInjectVagueIntentGuidance,
  UNCOMPACTED_TURN_LIMIT,
} from "./SilanContext.ts";

it("keeps a stable prefix, compacts at 75% toward 50%, and protects the current exchange", () => {
  const turn = (ordinal: number, length: number) => ({
    messageId: SilanMessageId.make(String(ordinal)),
    revision: 1,
    ordinal,
    input: "x".repeat(length),
    text: "reply",
  });
  const prefix = Math.ceil(estimateSilanInput([defaultSilanPrompts.system], SILAN_TOOLS));
  const window = 4 * prefix + 1_000;
  const base = silanBaseBudget(window);
  // Size the older turn relative to base budget so compaction stays above 75% as tool schemas grow.
  const older = turn(1, Math.max(6_000, Math.ceil((base * 0.85 - prefix) * 4)));
  const recent = turn(2, 240);
  const first = compileSilanContext({
    input: "What did we decide?",
    materials: [],
    tools: SILAN_TOOLS,
    checkpoint: undefined,
    recent: [recent, older],
    exchange: [],
    window,
  });
  expect(first?.compact).toBe(true);
  expect(first?.messages[0]).toBe(defaultSilanPrompts.system);
  expect(first?.messages[1]?.content).not.toContain("continuingPartialReply");
  expect(first?.estimatedInput).toBeGreaterThan(silanBaseBudget(window) * 0.75);
  const summary = planSilanSummary(undefined, [older]);
  const policyEvidence = planSilanSummary(
    undefined,
    [older],
    window,
    undefined,
    undefined,
    new Set([older.messageId]),
  );
  expect(
    policyEvidence?.anchors(
      '{"anchors":[{"kind":"decision","text":"Use bullets","messageIds":["1"]}]}',
    ),
  ).toEqual({ anchors: [] });

  const decoded = summary?.anchors(
    '{"anchors":[{"kind":"decision","text":"Use the main hall","messageIds":["1"]}]}',
  );
  expect(decoded).toEqual({
    anchors: [
      {
        kind: "decision",
        text: "Use the main hall",
        sources: [{ messageId: older.messageId, revision: 1 }],
      },
    ],
  });
  const anchors = decoded && "anchors" in decoded ? decoded.anchors : undefined;
  const exchange = [
    {
      role: "assistant",
      content: null,
      toolCalls: [{ index: 0, toolName: "inspectMaterial", toolCallId: "a", arguments: {} }],
    },
    { role: "tool", toolCallId: "a", content: "material result" },
  ] as const;
  const work = {
    conversationId: "fixture-conversation",
    workId: "work-live",
    title: "Repair in progress",
    status: "approved",
    attempt: 3,
    attemptStatus: "running",
    mountId: "mount-target",
    branch: "silan/work/chinese-ledger",
    baseCommit: "a".repeat(40),
    headCommit: "b".repeat(40),
    gateStatus: "pending",
    evalStatus: "pending",
    blindReviewStatus: "pending",
    mergeStatus: "pending",
  };
  const next = compileSilanContext({
    input: "What about the material?",
    materials: [{ name: "plan.md", materialId: "123", revision: 1, digest: "abc", sizeBytes: 1 }],
    tools: SILAN_TOOLS,
    checkpoint: { through: 1, anchors: anchors ?? [] },
    recent: [recent, older],
    exchange,
    workLedger: { entries: [work], active: 1, merged: 3, closed: 2 },
    window,
  });
  const ledger = next?.messages.find(({ content }) => content?.includes("workEngineeringLedger"));
  expect(JSON.parse(ledger?.content ?? "{}")).toMatchObject({
    workEngineeringLedger: { entries: [work], merged: 3, closed: 2 },
  });
  expect(next?.messages.some(({ content }) => content?.includes(older.input))).toBe(false);
  expect(next?.messages[0]).toBe(first?.messages[0]);
  expect(next?.messages.at(1)).not.toEqual(first?.messages.at(1));
  expect(next?.messages.slice(-2)).toEqual(exchange);
  const preferred = {
    id: SilanUnderstandingId.make("memory"),
    revision: SilanRevision.make(1),
    scope: "owner",
    origin: "userStated",
    confirmed: false,
    source: {
      experienceId: SilanExperienceId.make("source"),
      experienceRevision: SilanRevision.make(1),
    },
    text: "Prefer the east hall",
  } as const;
  const keywordHit = {
    ...preferred,
    id: SilanUnderstandingId.make("hit"),
    text: "Keep a copy of the material",
  };
  const withRecall = compileSilanContext({
    input: "What about the material?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    partialReply: "I checked",
    ownerUnderstanding: [
      preferred,
      { ...preferred, id: SilanUnderstandingId.make("overflow"), text: "中".repeat(1_600) },
      keywordHit,
    ],
    recalled: [preferred, keywordHit],
  });
  expect(withRecall?.messages[0]).toBe(first?.messages[0]);
  const { source: _preferredSource, ...preferredForModel } = preferred;
  const { source: _keywordSource, ...keywordHitForModel } = keywordHit;
  const withRecallDynamic = JSON.parse(withRecall?.messages[1]?.content ?? "{}");
  expect(withRecallDynamic).toMatchObject({
    recalledUnderstanding: [preferredForModel, keywordHitForModel],
    continuingPartialReply: true,
    ownerContextTruncated: true,
  });
  expect(withRecall?.messages[1]?.content).not.toContain("experienceId");
  expect(withRecall?.messages[1]?.content).not.toContain("attachedTextSnapshots");
  expect(withRecall?.messages.slice(-2)).toEqual([
    { role: "user", content: "What about the material?" },
    { role: "assistant", content: "I checked" },
  ]);
  expect(
    estimateSilanInput(next?.messages ?? [], SILAN_TOOLS) - estimateSilanExchange(exchange),
  ).toBeLessThanOrEqual(silanBaseBudget(window) * 0.5);
  expect(
    compileSilanContext({
      input: "中".repeat(silanBaseBudget()),
      materials: [],
      tools: [],
      checkpoint: undefined,
      recent: [],
      exchange,
    }),
  ).toBeUndefined();
});

it("admits larger configured inputs and scales the compaction threshold", () => {
  const options = {
    input: "x".repeat(20_000),
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [
      {
        messageId: SilanMessageId.make("long-prompt"),
        revision: 1,
        ordinal: 1,
        input: "中".repeat(90_000),
        text: "reply",
      },
    ],
    exchange: [],
  };
  expect(compileSilanContext({ ...options, window: 8_192 })).toBeUndefined();
  expect(compileSilanContext(options)?.compact).toBe(true);
  expect(compileSilanContext({ ...options, window: 200_000 })?.compact).toBe(false);
  expect(silanBaseBudget(200_000) - silanBaseBudget(128_000)).toBe(
    72_000 - (silanExchangeBudget(200_000) - silanExchangeBudget(128_000)),
  );
  const inputCost = (content: string) => estimateSilanInput([{ role: "user", content }]);
  expect(inputCost("中".repeat(2_000)) - inputCost("")).toBe(2_000);
  expect(inputCost("wave".repeat(2_000)) - inputCost("")).toBe(2_000);
});

it("summarizes complete corrections, preserves sourced anchors, and leaves oversized sources raw", () => {
  const priorId = SilanMessageId.make("prior");
  const currentId = SilanMessageId.make("correction");
  const checkpoint = {
    through: 1,
    anchors: [
      {
        kind: "decision" as const,
        text: "Meet in the west hall",
        sources: [{ messageId: priorId, revision: 1 }],
      },
    ],
  };
  const correction = {
    messageId: currentId,
    revision: 3,
    ordinal: 2,
    input: `${"background ".repeat(60)}Correction: meet in the east hall.`,
    text: "Understood.",
  };
  const plan = planSilanSummary(checkpoint, [correction]);
  expect(plan?.messages[1]?.content).toContain(correction.input);
  const decoded = plan?.anchors(
    '{"anchors":[{"kind":"correction","text":"Meet in the east hall","messageIds":["correction"]}]}',
  );
  expect(decoded).toMatchObject({
    anchors: [
      {
        kind: "correction",
        text: "Meet in the east hall",
        sources: [{ messageId: currentId, revision: 3 }],
      },
      { kind: "decision", text: "Meet in the west hall" },
    ],
  });
  expect(plan?.anchors("malformed")).toEqual({ reason: "invalidOutput" });
  expect(plan?.anchors('{"anchors":[]}')).toEqual({ reason: "noAnchors" });
  const oversized = { ...correction, input: "中".repeat(4_000) + correction.input };
  expect(planSilanSummary(checkpoint, [oversized], 2_200)).toBeUndefined();
  const context = compileSilanContext({
    input: "Where are we meeting?",
    materials: [],
    tools: [],
    checkpoint,
    recent: [oversized],
    exchange: [],
    window: 8_000,
  });
  expect(context?.messages.at(-2)?.content).toContain("Correction: meet in the east hall.");
  expect(context?.estimatedInput).toBeLessThanOrEqual(silanBaseBudget());

  const admittedLargeTurn = {
    messageId: SilanMessageId.make("admitted-large"),
    revision: 1,
    ordinal: 2,
    input: `${"a".repeat(2_500)} Initial decision: hall A.`,
    text: "r".repeat(12_288),
  };
  const interrupted = compileSilanContext({
    input: "Please continue.",
    materials: [],
    tools: [],
    checkpoint,
    recent: [
      {
        ...admittedLargeTurn,
        interrupted: true,
        text: "中".repeat(4000) + " Last saved sentence.",
      },
    ],
    exchange: [],
    window: 8_000,
  });
  const partial = interrupted?.messages.at(-2);
  expect(partial?.role).toBe("assistant");
  expect(partial?.content).toMatch(/^\[Interrupted response\][\s\S]*Last saved sentence\.$/u);
  expect(interrupted?.estimatedInput).toBeLessThanOrEqual(silanBaseBudget());
  const followUpCorrection = {
    messageId: SilanMessageId.make("followup-correction"),
    revision: 1,
    ordinal: 3,
    input: "Correction: switch to hall B.",
    text: "Switched to hall B.",
  };
  const firstStep = planSilanSummary(checkpoint, [admittedLargeTurn, followUpCorrection]);
  expect(firstStep?.through).toBeGreaterThanOrEqual(2);
  expect(firstStep?.messages[1]?.content).toContain("Initial decision: hall A.");
  const afterOversized = planSilanSummary(checkpoint, [oversized, followUpCorrection], 2_200);
  expect(afterOversized?.through).toBe(2);
  expect(afterOversized?.messages[1]?.content).toContain("Correction: meet in the east hall.");
});

it("accepts a single Markdown fence around the summary JSON and rejects other wrappers", () => {
  const turn = {
    messageId: SilanMessageId.make("fenced"),
    revision: 1,
    ordinal: 1,
    input: "decision input",
    text: "reply",
  };
  const plan = planSilanSummary(undefined, [turn]);
  const body = '{"anchors":[{"kind":"decision","text":"Meet in Birch","messageIds":["fenced"]}]}';
  for (const fenced of [
    `\`\`\`json\n${body}\n\`\`\``,
    `  \`\`\`\n${body}\n\`\`\`  `,
    `\`\`\`json\n\n${body}\n\n\`\`\``,
  ]) {
    expect(plan?.anchors(fenced)).toEqual({
      anchors: [
        {
          kind: "decision",
          text: "Meet in Birch",
          sources: [{ messageId: turn.messageId, revision: 1 }],
        },
      ],
    });
  }
  expect(plan?.anchors(`\`\`\`json\n${body}\n\`\`\`\nextra`)).toEqual({
    reason: "invalidOutput",
  });
  expect(plan?.anchors(`\`\`\`\`\`\`json\n${body}\n\`\`\`\`\`\``)).toEqual({
    reason: "invalidOutput",
  });
  expect(plan?.anchors(`\`\`\`json\n${body}`)).toEqual({ reason: "invalidOutput" });
});

it("fills the raw recent window up to the context budget when there is no checkpoint", () => {
  const window = 18_000;
  // Newest turn first, as returned by SilanStore.recentContextTurns.
  const recent = Array.from({ length: 60 }, (_, index) => {
    const ordinal = 60 - index;
    return {
      messageId: SilanMessageId.make(`turn-${ordinal}`),
      revision: 1,
      ordinal,
      input: `question ${ordinal} ${"x".repeat(300)}`,
      text: `answer ${ordinal} ${"y".repeat(300)}`,
    };
  });
  const context = compileSilanContext({
    input: "What did we settle on?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent,
    recentLimit: UNCOMPACTED_TURN_LIMIT,
    exchange: [],
    window,
  });
  const kept = context?.messages.filter(
    (message) => message.role === "user" && message.content?.startsWith("question "),
  );
  // More than the compacted-tail limit of 32 turns stays raw, the newest turn
  // survives, the oldest falls off, and the whole history stays under B.
  expect(kept?.length).toBeGreaterThan(32);
  expect(kept?.at(-1)?.content).toContain("question 60");
  expect(kept?.some((message) => message.content?.startsWith("question 1 "))).toBe(false);
  expect(context?.estimatedInput).toBeLessThanOrEqual(window - silanContextOutputReserve(window));
});

it("decouples input context output reserve from per-round maxTokens and honors configured maxOutputTokens above 8192", () => {
  expect(SILAN_DEFAULT_OUTPUT_TOKENS).toBe(32_768);
  expect(silanOutputBudget(128_000)).toBe(32_768);
  expect(silanOutputBudget(128_000, 16_384)).toBe(16_384);
  expect(silanOutputBudget(128_000, 32_768)).toBe(32_768);
  expect(silanOutputBudget(128_000, 65_536)).toBe(65_536);
  expect(silanOutputBudget(128_000, 4_096)).toBe(4_096);

  expect(silanContextOutputReserve(128_000)).toBe(16_384);
  expect(silanContextOutputReserve(128_000, 65_536)).toBe(16_384);
  expect(silanContextOutputReserve(128_000, 4_096)).toBe(4_096);
  expect(silanContextOutputReserve(32_000)).toBe(8_000);
  expect(silanBaseBudget(128_000, 65_536)).toBe(silanBaseBudget(128_000, 32_768));
});

it("formats local time of day safely, emits nowSurface only when present, and appends cross-turn actionSummary", () => {
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), "Asia/Shanghai")).toBe(
    "上午 09:30",
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T15:15:00.000Z"), "Asia/Shanghai")).toBe(
    "深夜 23:15",
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), "Invalid/Zone")).toBe(
    undefined,
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), undefined)).toBe(
    undefined,
  );
  expect(
    formatSilanLocalDateContext(Date.parse("2026-12-03T18:30:00.000Z"), "Asia/Shanghai"),
  ).toEqual({
    localDate: "2026-12-04",
    weekday: "Fri",
    timeZone: "Asia/Shanghai",
  });
  expect(formatSilanLocalDateContext(Date.parse("2023-11-14T22:13:20.000Z"), undefined)).toEqual({
    localDate: "2023-11-14",
    weekday: "Tue",
    timeZone: "UTC",
  });
  expect(
    formatSilanLocalDateContext(Date.parse("2023-11-14T22:13:20.000Z"), "Invalid/Zone"),
  ).toEqual({
    localDate: "2023-11-14",
    weekday: "Tue",
    timeZone: "UTC",
  });

  const withoutSurface = compileSilanContext({
    input: "继续刚才的",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [
      {
        messageId: SilanMessageId.make("m2"),
        revision: 1,
        ordinal: 2,
        input: "帮我建个笔记",
        text: "已经建好了。",
        actionSummary: "创建了笔记《周报》",
      },
      {
        messageId: SilanMessageId.make("m1"),
        revision: 1,
        ordinal: 1,
        input: "你好",
        text: "你好呀。",
      },
    ],
    exchange: [],
  });
  expect(withoutSurface?.messages[1]?.content).not.toContain("nowSurface");
  expect(
    withoutSurface?.messages.filter((m) => m.role === "assistant").map((m) => m.content),
  ).toEqual(["你好呀。", "已经建好了。\n（本轮动作：创建了笔记《周报》）"]);

  const withSurface = compileSilanContext({
    input: "现在还有什么待处理？",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    nowSurface: {
      selfState: {
        localTimeOfDay: "上午 09:30",
        bots: { permanent: 2, temporary: 1, proposed: 1, paused: 0 },
      },
    },
  });
  expect(JSON.parse(withSurface?.messages[1]?.content ?? "{}")).toMatchObject({
    nowSurface: {
      selfState: {
        localTimeOfDay: "上午 09:30",
        bots: { permanent: 2, temporary: 1, proposed: 1, paused: 0 },
      },
    },
  });

  // Owner-stable context stays in the leading prefix message; turn-volatile fields sit in a separate message right before the current turn.
  const ordered = compileSilanContext({
    input: "你好",
    inputMessageId: SilanMessageId.make("msg-1"),
    conversation: {
      conversationId: SilanConversationId.make("conv-1"),
      title: null,
      revision: SilanRevision.make(1),
    },
    workingDefaults: [
      {
        artifact: "reply",
        dimension: "length",
        value: "brief",
        basis: "stated",
      },
    ],
    nowSurface: {
      selfState: { localTimeOfDay: "上午 09:30" },
    },
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
  });
  const stableKeys = Object.keys(JSON.parse(ordered?.messages[1]?.content ?? "{}"));
  const turnKeys = Object.keys(JSON.parse(ordered?.messages[2]?.content ?? "{}"));
  expect(stableKeys).toEqual(["workingDefaults"]);
  expect(turnKeys.indexOf("conversation")).toBeLessThan(turnKeys.indexOf("nowSurface"));
  expect(turnKeys.indexOf("nowSurface")).toBeLessThan(turnKeys.indexOf("userEvidence"));
});

it("scales L0, L1, anchor, and exchange budgets across model windows with hard bounds", () => {
  expect(silanMemoryL0Budget(32_000)).toBe(320);
  expect(silanMemoryL0Budget(128_000)).toBe(1_200);
  expect(silanMemoryL0Budget(400_000)).toBe(1_200);
  expect(silanMemoryL0Budget(8_000)).toBe(300);

  expect(silanMemoryL1Budget(32_000)).toBe(480);
  expect(silanMemoryL1Budget(128_000)).toBe(1_920);
  expect(silanMemoryL1Budget(200_000)).toBe(2_400);
  expect(silanMemoryL1Budget(1_000_000)).toBe(2_400);
  expect(silanMemoryL1Budget(8_000)).toBe(400);

  expect(silanAnchorBudget(32_000)).toBe(800);
  expect(silanAnchorBudget(128_000)).toBe(1_920);
  expect(silanAnchorBudget(200_000)).toBe(2_400);

  expect(silanExchangeBudget(32_000)).toBe(4_096);
  expect(silanExchangeBudget(128_000)).toBe(15_360);
  expect(silanExchangeBudget(200_000)).toBe(24_000);
  expect(silanExchangeBudget(1_000_000)).toBe(24_000);
});

it("packs L0 pinned/rules/spaceCard and L1 compact catalog with note sections and truncatedCount", () => {
  const spaceId = SilanSpaceId.make("space-pay");
  const botId = SilanBotId.make("bot-qa");
  const rules: ReadonlyArray<SilanWorkingDefault> = Array.from({ length: 15 }, (_, index) => {
    const key = silanWorkingRuleKeys[index % silanWorkingRuleKeys.length]!;
    const { artifact, dimension } = workingRuleParts(key);
    return {
      artifact,
      dimension,
      value: silanWorkingRuleValues[index % silanWorkingRuleValues.length]!,
      basis: "stated" as const,
    };
  });
  const pinned = Array.from({ length: 10 }, (_, index) => ({
    id: `pin-${index}`,
    scope: index % 2 === 0 ? "global" : `space:${spaceId}`,
    kind: "preference" as const,
    text: `Core invariant ${index}`,
  }));
  const catalog = Array.from({ length: 30 }, (_, index) => ({
    id: `m-${index}`,
    scope: index % 3 === 0 ? `space:${spaceId}` : "global",
    kind: "fact" as const,
    updatedAt: "2026-11-24T10:00:00.000Z",
    summary: `Deployment rule number ${index}: verify checksum and rolling batch size before rollout`,
  }));
  expect(formatMemoryCatalogLine(catalog[0]!)).toBe(
    `[m-0 | space:${spaceId} | fact | 11-24] ${catalog[0]!.summary}`,
  );
  expect(
    formatMemoryCatalogLine({
      ...catalog[0]!,
      changedAt: "2026-11-24T10:00:00.000Z",
    }),
  ).toBe(`[m-0 | space:${spaceId} | fact | 11-24 | changed] ${catalog[0]!.summary}`);

  const disclosure = {
    pinned,
    spaceCard: {
      spaceId,
      title: "Payments",
      goal: "Zero-downtime settlement migration",
      blocker: "Waiting on dry-run audit",
      nextStep: "Run shadow traffic replay",
    },
    catalog,
    totalCatalogCount: 45,
    noteSections: [
      {
        role: "spaceRules" as const,
        objectId: SilanWorkObjectId.make("note-rules-1"),
        spaceId,
        noteRevision: 3,
        sectionId: "sec-1",
        heading: "Pre-release Checklist",
        blockIds: ["b1", "b2"],
        byteLength: 1_420,
      },
      {
        role: "botSkill" as const,
        objectId: SilanWorkObjectId.make("note-skill-1"),
        botId,
        noteRevision: 2,
        sectionId: "sec-2",
        heading: "Port Isolation",
        blockIds: ["b3"],
        byteLength: 640,
      },
    ],
    botMemoryCounts: [{ botId, count: 4 }],
  };

  const small = compileSilanContext({
    input: "Prepare release notes",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    workingDefaults: rules,
    memoryDisclosure: disclosure,
    window: 32_000,
  });
  const large = compileSilanContext({
    input: "Prepare release notes",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    workingDefaults: rules,
    memoryDisclosure: disclosure,
    window: 200_000,
  });

  const smallStable = JSON.parse(small?.messages[1]?.content ?? "{}") as {
    workingDefaults?: ReadonlyArray<unknown>;
    memoryL0?: { pinned?: ReadonlyArray<unknown>; spaceCard?: { title: string } };
  };
  const smallTurn = JSON.parse(small?.messages[2]?.content ?? "{}") as {
    memoryL1?: {
      entries?: ReadonlyArray<string>;
      notesCatalog?: ReadonlyArray<{ role: string; sections: ReadonlyArray<{ heading: string }> }>;
      botMemoryCounts?: ReadonlyArray<{ botId: string; count: number }>;
      truncatedCount?: number;
      hint?: string;
    };
  };
  const largeStable = JSON.parse(large?.messages[1]?.content ?? "{}") as typeof smallStable;
  const largeTurn = JSON.parse(large?.messages[2]?.content ?? "{}") as typeof smallTurn;

  expect((smallStable.workingDefaults ?? []).length).toBeLessThanOrEqual(12);
  expect((largeStable.workingDefaults ?? []).length).toBe(12);
  expect((largeStable.memoryL0?.pinned ?? []).length).toBe(8);
  expect(largeStable.memoryL0?.spaceCard?.title).toBe("Payments");
  expect((largeTurn.memoryL1?.entries ?? []).length).toBeGreaterThan(
    (smallTurn.memoryL1?.entries ?? []).length,
  );
  expect(largeTurn.memoryL1?.entries?.[0]).toMatch(
    /^\[m-0 \| space:space-pay \| fact \| 11-24\] /u,
  );
  expect(largeTurn.memoryL1?.notesCatalog?.map((group) => group.role)).toEqual([
    "spaceRules",
    "botSkill",
  ]);
  expect(largeTurn.memoryL1?.botMemoryCounts).toEqual([{ botId, count: 4 }]);
  expect(largeTurn.memoryL1?.truncatedCount).toBe(45 - (largeTurn.memoryL1?.entries?.length ?? 0));
  expect(largeTurn.memoryL1?.hint).toContain("openMemory");
  expect(largeTurn.memoryL1?.hint).toContain("searchMemory");
});

it("includes enabled proposable MCP write tools in dynamic context even when no read tools are active", () => {
  const compiled = compileSilanContext({
    input: "Send the venue decision via Mail.",
    materials: [],
    tools: [],
    externalMcpTools: [],
    proposableMcpWrites: [
      {
        server: "Mail",
        tool: "send",
      },
    ],
    checkpoint: undefined,
    recent: [],
    exchange: [],
  });
  const dynamic = JSON.parse(compiled?.messages[1]?.content ?? "{}") as {
    externalMcp?: {
      guidance?: string;
      proposableWrites?: ReadonlyArray<{ server: string; tool: string }>;
    };
  };
  expect(dynamic.externalMcp?.proposableWrites).toEqual([
    {
      server: "Mail",
      tool: "send",
    },
  ]);
  expect(dynamic.externalMcp?.guidance).toContain("proposeMcpWrite");
});

it("keeps prefix through history byte-identical across turns and places turn-volatile fields after history", () => {
  const spaceId = SilanSpaceId.make("space-cache");
  const conversationId = SilanConversationId.make("conv-cache");
  const workingDefaults: ReadonlyArray<SilanWorkingDefault> = [
    { artifact: "reply", dimension: "length", value: "brief", basis: "stated" },
  ];
  const pinned = [
    { id: "pin-1", scope: "global", kind: "preference" as const, text: "Prefer concise summaries" },
  ];
  const spaceCard = {
    spaceId,
    title: "Release Ops",
    goal: "Ship v1.1.1 cleanly",
  };
  const currentSpace = {
    spaceId,
    revision: SilanRevision.make(1),
    title: "Release Ops",
    goal: "Ship v1.1.1 cleanly",
    status: "active" as const,
    progressSummary: null,
    blocker: null,
    nextStep: null,
    mounts: [],
  };
  const checkpoint = {
    through: 1,
    anchors: [
      {
        kind: "decision" as const,
        text: "Ship on Thursday",
        sources: [{ messageId: SilanMessageId.make("m-1"), revision: 1 }],
      },
    ],
  };
  const historyTurn = {
    messageId: SilanMessageId.make("m-2"),
    revision: 1,
    ordinal: 2,
    input: "First question after checkpoint",
    text: "First answer after checkpoint",
  };

  const turnA = compileSilanContext({
    input: "Turn A input",
    inputMessageId: SilanMessageId.make("m-3"),
    conversation: {
      conversationId,
      title: null,
      revision: SilanRevision.make(3),
      spaceId,
    },
    currentSpace,
    workingDefaults,
    memoryDisclosure: {
      pinned,
      spaceCard,
      catalog: [
        {
          id: "mem-a",
          scope: "global",
          kind: "fact",
          updatedAt: "2026-12-01T10:00:00.000Z",
          summary: "Alpha recall entry",
        },
      ],
      totalCatalogCount: 1,
    },
    clock: { localDate: "2026-12-03", weekday: "Thu", timeZone: "Asia/Shanghai" },
    upcoming: [
      {
        id: "up-a",
        summary: "Dentist follow-up",
        start: "2026-12-03T14:00:00.000Z",
        timeStatus: "todo",
        overdue: false,
      },
    ],
    nowSurface: {
      selfState: { localTimeOfDay: "上午 09:30", uiLocale: "zh-CN" },
    },
    materials: [],
    tools: [],
    checkpoint,
    recent: [historyTurn],
    exchange: [],
  });

  const turnB = compileSilanContext({
    input: "Turn B input",
    inputMessageId: SilanMessageId.make("m-4"),
    conversation: {
      conversationId,
      title: "Release planning",
      revision: SilanRevision.make(4),
      spaceId,
    },
    currentSpace,
    workingDefaults,
    memoryDisclosure: {
      pinned,
      spaceCard,
      catalog: [
        {
          id: "mem-b",
          scope: "global",
          kind: "fact",
          updatedAt: "2026-12-02T10:00:00.000Z",
          summary: "Beta recall entry",
        },
      ],
      totalCatalogCount: 1,
    },
    clock: { localDate: "2026-12-04", weekday: "Fri", timeZone: "Asia/Shanghai" },
    upcoming: [
      {
        id: "up-b1",
        summary: "Submit expense report",
        due: "2026-12-03T18:00:00.000Z",
        timeStatus: "in_progress",
        overdue: true,
        nextStep: "Upload hotel receipt",
      },
      {
        id: "up-b2",
        summary: "Move apartment",
        fuzzyWhen: "月底前",
        timeStatus: "in_progress",
        overdue: false,
        nextStep: "Call movers",
      },
    ],
    nowSurface: {
      selfState: { localTimeOfDay: "上午 09:35", uiLocale: "zh-CN" },
    },
    materials: [
      { name: "spec.md", materialId: "mat-1", revision: 1, digest: "d1", sizeBytes: 120 },
    ],
    noteReference: {
      kind: "note",
      objectId: SilanWorkObjectId.make("note-1"),
      revision: SilanRevision.make(2),
      title: "Checklist",
      excerpt: "Verify cache",
    },
    steeringNotes: [
      {
        inputMessageId: SilanMessageId.make("m-4-steer"),
        kind: "note",
        objectId: SilanWorkObjectId.make("note-2"),
        revision: SilanRevision.make(1),
        title: "Steer",
      },
    ],
    partialReply: "Already started",
    recovered: {
      committed: 1,
      retried: 0,
      unknown: 0,
    },
    tools: [],
    checkpoint,
    recent: [
      {
        messageId: SilanMessageId.make("m-3"),
        revision: 1,
        ordinal: 3,
        input: "Turn A input",
        text: "Turn A reply",
      },
      historyTurn,
    ],
    exchange: [],
  });

  expect(turnA).toBeDefined();
  expect(turnB).toBeDefined();
  const messagesA = turnA!.messages;
  const messagesB = turnB!.messages;

  const historyEndA = messagesA.findIndex(
    (m) => m.role === "assistant" && m.content === historyTurn.text,
  );
  const historyEndB = messagesB.findIndex(
    (m) => m.role === "assistant" && m.content === historyTurn.text,
  );
  expect(historyEndA).toBeGreaterThan(0);
  expect(historyEndB).toBe(historyEndA);

  // Every message from index 0 through the shared history tail must be byte-identical.
  expect(JSON.stringify(messagesB.slice(0, historyEndB + 1))).toBe(
    JSON.stringify(messagesA.slice(0, historyEndA + 1)),
  );

  // Stable prefix (excluding static system.md at index 0) contains owner/space context, never turn-volatile keys.
  const preHistoryTextB = messagesB
    .slice(1, historyEndB + 1)
    .map((m) => m.content ?? "")
    .join("\n");
  expect(preHistoryTextB).toContain('"workingDefaults"');
  expect(preHistoryTextB).toContain('"memoryL0"');
  expect(preHistoryTextB).toContain('"currentSpace"');
  expect(preHistoryTextB).toContain('"conversationAnchors"');
  for (const volatileKey of [
    '"conversation"',
    '"clock"',
    '"localDate"',
    '"weekday"',
    '"timeZone"',
    '"upcoming"',
    '"upcomingGuidance"',
    '"vagueIntentGuidance"',
    '"inlineUiGuidance"',
    '"memoryL1"',
    '"attachedTextSnapshots"',
    '"noteReference"',
    '"steeringNotes"',
    '"nowSurface"',
    '"userEvidence"',
    '"continuingPartialReply"',
    '"recoveredActions"',
  ]) {
    expect(preHistoryTextB).not.toContain(volatileKey);
  }

  // Turn-volatile fields sit after the latest history turn and immediately before the current user input.
  const lastHistoryIdxB = messagesB.findIndex(
    (m) => m.role === "assistant" && m.content === "Turn A reply",
  );
  const currentUserIdxB = messagesB.findIndex(
    (m) => m.role === "user" && m.content === "Turn B input",
  );
  expect(lastHistoryIdxB).toBeGreaterThan(historyEndB);
  expect(currentUserIdxB).toBe(lastHistoryIdxB + 2);
  const turnContextMsgB = messagesB[lastHistoryIdxB + 1];
  expect(turnContextMsgB?.role).toBe("system");
  const parsedTurnB = JSON.parse(turnContextMsgB?.content ?? "{}") as Record<string, unknown>;
  expect(parsedTurnB).toMatchObject({
    conversation: { conversationId, title: "Release planning", revision: 4, spaceId },
    clock: { localDate: "2026-12-04", weekday: "Fri", timeZone: "Asia/Shanghai" },
    upcoming: [
      {
        id: "up-b1",
        summary: "Submit expense report",
        due: "2026-12-03T18:00:00.000Z",
        timeStatus: "in_progress",
        overdue: true,
        nextStep: "Upload hotel receipt",
      },
      {
        id: "up-b2",
        summary: "Move apartment",
        fuzzyWhen: "月底前",
        timeStatus: "in_progress",
        overdue: false,
        nextStep: "Call movers",
      },
    ],
    attachedTextSnapshots: [{ name: "spec.md", materialId: "mat-1" }],
    noteReference: { title: "Checklist" },
    steeringNotes: [{ title: "Steer" }],
    nowSurface: { selfState: { localTimeOfDay: "上午 09:35" } },
    continuingPartialReply: true,
  });
  expect(parsedTurnB.upcomingGuidance).toEqual(expect.stringContaining("overlaps"));
  expect(parsedTurnB.memoryL1).toBeDefined();
  expect(parsedTurnB.userEvidence).toBeDefined();
  expect(parsedTurnB.recoveredActions).toBeDefined();
});

it("caps L0 upcoming at 5 items, omits when empty, and truncates strictly by priority within L0 budget", () => {
  const emptyCompiled = compileSilanContext({
    input: "Hello",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    upcoming: [],
  });
  const emptyNonSystem = emptyCompiled?.messages
    .slice(1)
    .map((m) => m.content ?? "")
    .join("\n");
  expect(emptyNonSystem).not.toContain("upcoming");
  expect(emptyNonSystem).not.toContain("upcomingGuidance");

  const sevenItems = Array.from({ length: 7 }, (_, index) => ({
    id: `up-${index}`,
    summary: `Upcoming item ${index}`,
    due: `2026-12-0${index + 1}T10:00:00.000Z`,
    timeStatus: "todo" as const,
    overdue: index === 0,
  }));
  const large = compileSilanContext({
    input: "What is coming up?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    workingDefaults: [{ artifact: "reply", dimension: "length", value: "brief", basis: "stated" }],
    upcoming: sevenItems,
    window: 128_000,
  });
  const largeStable = JSON.parse(large?.messages[1]?.content ?? "{}") as Record<string, unknown>;
  const largeTurn = JSON.parse(large?.messages[2]?.content ?? "{}") as {
    upcoming?: ReadonlyArray<{ id: string }>;
    upcomingGuidance?: string;
  };
  expect(largeStable.upcoming).toBeUndefined();
  expect(largeStable.upcomingGuidance).toBeUndefined();
  expect(largeTurn.upcoming?.map((item) => item.id)).toEqual([
    "up-0",
    "up-1",
    "up-2",
    "up-3",
    "up-4",
  ]);
  expect(largeTurn.upcomingGuidance).toEqual(expect.stringContaining("overlaps"));

  // 32k window has a 320-token L0 budget; prio-4-tiny would fit after prio-2, so dropping it proves strict priority truncation.
  const tight = compileSilanContext({
    input: "Any conflicts?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    memoryDisclosure: {
      pinned: [
        {
          id: "pin-big",
          scope: "global",
          kind: "preference",
          text: "x".repeat(420),
        },
      ],
    },
    upcoming: [
      {
        id: "prio-1",
        summary: "Overdue tax filing",
        due: "2026-12-01T10:00:00.000Z",
        timeStatus: "todo",
        overdue: true,
      },
      {
        id: "prio-2",
        summary: "Thursday dentist",
        start: "2026-12-04T14:00:00.000Z",
        timeStatus: "todo",
        overdue: false,
      },
      {
        id: "prio-3-overflow",
        summary: `Large lower-priority item ${"y".repeat(600)}`,
        fuzzyWhen: "月底前",
        timeStatus: "in_progress",
        overdue: false,
      },
      {
        id: "prio-4-tiny",
        summary: "Tiny",
        fuzzyWhen: "soon",
        timeStatus: "in_progress",
        overdue: false,
      },
    ],
    window: 32_000,
  });
  const tightStable = JSON.parse(tight?.messages[1]?.content ?? "{}") as Record<string, unknown>;
  const tightTurn = JSON.parse(tight?.messages[2]?.content ?? "{}") as {
    upcoming?: ReadonlyArray<{ id: string }>;
    upcomingGuidance?: string;
  };
  expect(tightStable.upcoming).toBeUndefined();
  expect(tightStable.upcomingGuidance).toBeUndefined();
  expect(tightTurn.upcoming?.map((item) => item.id)).toEqual(["prio-1", "prio-2"]);
  expect(tightTurn.upcomingGuidance).toEqual(expect.stringContaining("overlaps"));
});

it("injects vagueIntentGuidance only in turnContextMessage for vague dissatisfaction, client feedback, and contrast picks", () => {
  const contrastReply = [
    "先给你两个只改语气的开头小样对比一下（原稿先不动）：",
    "",
    "**版本 A（偏克制白描）**",
    "林溪茶室在城南巷口，只卖几款山场清晰的茶。",
    "",
    "**版本 B（偏温暖口语）**",
    "周末路过城南，不妨来林溪喝杯刚泡好的热茶。",
  ].join("\n");

  const numberedContrastReply = [
    "先出两个只改语气的开头小样对比一下：",
    "1. 克制白描：林溪茶室在城南巷口，只做几款干净的山场茶。",
    "2. 温暖口语：周末来城南逛逛，进门喝杯刚泡好的热茶吧。",
    "你看哪个更接近你想要的感觉？",
  ].join("\n");

  const positiveInputs = [
    "这篇草稿感觉不对，说不上来。",
    "刚才把这份方案发给青禾那边的负责人，客户回了一句「感觉不对，但说不出为什么」。帮我处理一下。",
    "这篇给林溪茶室写的品牌介绍总觉得差点意思。帮我先出两个只改语气的开头小样对比一下：一个偏克制白描、不堆形容词，一个偏温暖口语、像熟人聊天，先别改原稿。",
    "这段文案读着别扭，味道不对。",
    "先给两个对比小样，别改原稿先对比。",
    "This draft feels off, I can't put my finger on it.",
    "The client said something's off and it doesn't feel right.",
  ];
  for (const input of positiveInputs) {
    expect(shouldInjectVagueIntentGuidance({ input })).toBe(true);
  }

  const pickInputs = [
    "第一个对了！那种克制白描、不堆形容词的感觉就是林溪茶室要的，以后这个空间的文案都按这个路子来。",
    "选 A",
    "第二个顺眼",
    "按第一个方向",
    "就用偏克制那个",
    "go with B",
    "option A works",
  ];
  for (const input of pickInputs) {
    expect(
      shouldInjectVagueIntentGuidance({
        input,
        recent: [{ ordinal: 1, text: contrastReply }],
      }),
    ).toBe(true);
    expect(
      shouldInjectVagueIntentGuidance({
        input,
        recent: [{ ordinal: 1, text: numberedContrastReply }],
      }),
    ).toBe(true);
    // Without contrast samples in the immediately preceding assistant turn, pick phrases stay quiet.
    expect(
      shouldInjectVagueIntentGuidance({
        input,
        recent: [{ ordinal: 1, text: "好的，我已经记下了。" }],
      }),
    ).toBe(false);
    expect(shouldInjectVagueIntentGuidance({ input, recent: [] })).toBe(false);
  }

  // Mid-turn steering user message also triggers vagueIntentGuidance.
  expect(
    shouldInjectVagueIntentGuidance({
      input: "先帮我看一下这篇",
      exchange: [{ role: "user", content: "其实这篇草稿感觉不对，说不上来。" }],
    }),
  ).toBe(true);

  const negativeInputs = [
    "你好，你是谁？",
    "今天降温好厉害，刚喝了杯热美式才缓过来。",
    "周四下午约了客户开会。",
    "把第一段改成 480 元",
    "把第一段收费改成 480 元",
    "把标题改成春季沙龙",
    "翻译成英文",
    "把「每周节奏」里周五那一行改成「上午复盘、下午自由学习」，其他行不要动。",
    "For the deployment status update, use bullets",
    "Only this time, write the status update in paragraphs",
    "Use bullets on the draft about Birch.",
    "Delegate a fresh totals job and use a markdown table.",
  ];
  for (const input of negativeInputs) {
    expect(
      shouldInjectVagueIntentGuidance({
        input,
        recent: [{ ordinal: 1, text: contrastReply }],
      }),
    ).toBe(false);
  }

  const spaceId = SilanSpaceId.make("space-tea");
  const workingDefaults: ReadonlyArray<SilanWorkingDefault> = [
    { artifact: "reply", dimension: "length", value: "brief", basis: "stated" },
  ];
  const historyTurn = {
    messageId: SilanMessageId.make("m-1"),
    revision: 1,
    ordinal: 1,
    input: "帮我先出两个只改语气的开头小样对比一下，先别改原稿。",
    text: contrastReply,
  };

  const compileWithInput = (
    input: string,
    extra: Partial<Parameters<typeof compileSilanContext>[0]> = {},
  ) =>
    compileSilanContext({
      input,
      workingDefaults,
      conversation: {
        conversationId: SilanConversationId.make("conv-d6"),
        title: "林溪茶室",
        revision: SilanRevision.make(2),
        spaceId,
      },
      materials: [],
      tools: [],
      checkpoint: undefined,
      recent: [historyTurn],
      exchange: [],
      ...extra,
    });

  const draftTurn = compileWithInput("这篇草稿感觉不对，说不上来。", {
    noteReference: {
      kind: "note",
      objectId: SilanWorkObjectId.make("note-draft"),
      revision: SilanRevision.make(1),
      title: "春季社群活动邀请函（草稿）",
      excerpt: "本次春季线下沙龙收费标准为每位 680 元人民币",
    },
  });
  const clientTurn = compileWithInput(
    "刚才把这份方案发给青禾那边的负责人，客户回了一句「感觉不对，但说不出为什么」。帮我处理一下。",
    {
      materials: [
        {
          name: "client-proposal.md",
          materialId: "mat-proposal",
          revision: 1,
          digest: "d-proposal",
          sizeBytes: 320,
        },
      ],
    },
  );
  const pickTurn = compileWithInput(
    "第一个对了！那种克制白描、不堆形容词的感觉就是林溪茶室要的，以后这个空间的文案都按这个路子来。",
  );
  const explicitEditTurn = compileWithInput("把第一段改成 480 元");
  const bulletsRuleTurn = compileWithInput("For the deployment status update, use bullets");
  const exceptionRuleTurn = compileWithInput(
    "Only this time, write the status update in paragraphs",
  );

  for (const compiled of [draftTurn, clientTurn, pickTurn]) {
    expect(compiled).toBeDefined();
    const messages = compiled!.messages;
    expect(messages[0]).toBe(defaultSilanPrompts.system);
    expect(messages[0]?.content).not.toContain("vagueIntentGuidance");
    const preHistory = messages
      .slice(0, -2)
      .map((m) => m.content ?? "")
      .join("\n");
    expect(preHistory).not.toContain("vagueIntentGuidance");
    const turnCtx = messages.at(-2);
    expect(turnCtx?.role).toBe("system");
    const parsed = JSON.parse(turnCtx?.content ?? "{}") as { vagueIntentGuidance?: string };
    expect(parsed.vagueIntentGuidance).toEqual(expect.stringContaining("readNote"));
    expect(parsed.vagueIntentGuidance).toEqual(expect.stringContaining("inspectMaterial"));
    expect(parsed.vagueIntentGuidance).toEqual(expect.stringContaining("saveMemory"));
    expect(parsed.vagueIntentGuidance).toEqual(expect.stringContaining('scope: "space"'));
  }

  // D6 turns also carry the card grammar, only in the turn context, so CompareTable is available.
  for (const compiled of [draftTurn, clientTurn]) {
    const messages = compiled!.messages;
    expect(
      messages
        .slice(0, -2)
        .map((m) => m.content ?? "")
        .join("\n"),
    ).not.toContain("inlineUiGuidance");
    const parsed = JSON.parse(messages.at(-2)?.content ?? "{}") as { inlineUiGuidance?: string };
    expect(parsed.inlineUiGuidance).toEqual(expect.stringContaining("CompareTable("));
    expect(parsed.inlineUiGuidance).toEqual(expect.stringContaining("0 cards"));
  }

  // Static prefix through history stays byte-identical between guided and unguided turns.
  expect(JSON.stringify(draftTurn!.messages.slice(0, -2))).toBe(
    JSON.stringify(explicitEditTurn!.messages.slice(0, -2)),
  );

  for (const compiled of [explicitEditTurn, bulletsRuleTurn, exceptionRuleTurn]) {
    expect(compiled).toBeDefined();
    const allContent = compiled!.messages.map((m) => m.content ?? "").join("\n");
    expect(allContent).not.toContain("vagueIntentGuidance");
    expect(allContent).not.toContain("inlineUiGuidance");
  }

  // Mid-run steering to a concrete edit clears earlier vague guidance while tool loops keep it.
  expect(
    shouldInjectVagueIntentGuidance({
      input: "这篇草稿感觉不对，说不上来。",
      exchange: [
        { role: "assistant", content: null, toolCalls: [] },
        { role: "tool", toolCallId: "t1", content: "full note text" },
      ],
    }),
  ).toBe(true);
  expect(
    shouldInjectVagueIntentGuidance({
      input: "这篇草稿感觉不对，说不上来。",
      exchange: [{ role: "user", content: "算了，直接把第一段收费改成 480 元。" }],
    }),
  ).toBe(false);
});
