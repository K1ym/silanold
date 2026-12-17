import { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  extractLatestSilanThoughtHeading,
  projectSilanTurnTrace,
  sliceSilanCodePoints,
  stepSilanStreamBuffer,
} from "./SilanTurnTrace.logic";

describe("SilanTurnTrace.logic", () => {
  it("transitions flower stages across pre-speech, streaming, buffer tail, and settled", () => {
    const baseInput = {
      conversationId: SilanConversationId.make("conv-stage"),
      messageCreatedAt: "2026-11-25T08:00:00.000Z",
      combinedText: "",
      notes: [],
      memories: [],
      bots: [],
      conversationTitles: new Map<SilanConversationId, string>(),
      canPauseMemory: true,
    };
    const makeRun = (status: "queued" | "running" | "completed") => ({
      id: SilanRunId.make("run-stage"),
      status,
      failure: null,
      materialNames: [] as readonly string[],
    });

    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("queued"),
        hasVisibleText: false,
        bufferDraining: false,
      }).stage,
    ).toBe("thinking");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("running"),
        hasVisibleText: false,
        bufferDraining: false,
      }).stage,
    ).toBe("thinking");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("running"),
        hasVisibleText: true,
        bufferDraining: true,
      }).stage,
    ).toBe("streaming");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("completed"),
        hasVisibleText: true,
        bufferDraining: true,
      }).stage,
    ).toBe("streaming");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("completed"),
        hasVisibleText: true,
        bufferDraining: false,
      }).stage,
    ).toBe("settled");
  });

  it("paces burst streaming smoothly and preserves emoji surrogate pairs", () => {
    const text = "你好 🌸 Silan";
    const codePoints = Array.from(text);
    expect(sliceSilanCodePoints(codePoints, text, 4)).toBe("你好 🌸");

    const step1 = stepSilanStreamBuffer({
      targetLength: 100,
      displayedLength: 0,
      carry: 0,
      deltaMs: 16,
      runActive: true,
    });
    expect(step1.displayedLength).toBeGreaterThan(0);
    expect(step1.displayedLength).toBeLessThan(20);
    expect(step1.draining).toBe(true);

    const reduced = stepSilanStreamBuffer({
      targetLength: 100,
      displayedLength: 0,
      carry: 0,
      deltaMs: 16,
      runActive: true,
      reducedMotion: true,
    });
    expect(reduced).toEqual({ displayedLength: 100, carry: 0, draining: false });
  });

  it.each([
    ["offLimits", false],
    ["recordingBlocked", false],
    ["writeFailed", true],
  ])("treats a saveMemory refused with %s as a failure: %s", (error, isFailure) => {
    const trace = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [{ kind: "tool", tool: "saveMemory", error }],
      },
      hasVisibleText: true,
      bufferDraining: false,
      combinedText: "按你的设置，财务类内容我不保存。",
      notes: [],
    });
    const steps = trace.items.filter((item) => item.kind === "step");
    expect(trace.metrics.failedToolCount).toBe(isFailure ? 1 : 0);
    expect(steps.some((item) => item.status === "error")).toBe(isFailure);
    if (!isFailure) expect(steps.map((item) => item.verb)).toEqual(["skippedMemoryBySetting"]);
  });

  it("projects thinking + coalesced inspections + clickable note and bot capsules", () => {
    const noteId = SilanWorkObjectId.make("note-checklist");
    const botId = SilanBotId.make("bot-qa");
    const trace = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "tool", tool: "listUnderstanding" },
          {
            kind: "inspection",
            name: "migrations/0119_backfill.sql:L42",
            range: { start: 0, end: 40 },
          },
          {
            kind: "inspection",
            name: "migrations/0119_backfill.sql:L42",
            range: { start: 40, end: 88 },
          },
          { kind: "tool", tool: "readNote" },
          { kind: "bot", action: "propose", botId, name: "质量核查员" },
        ],
        usage: {
          modelCalls: 2,
          inputTokens: 800,
          outputTokens: 210,
          reasoningTokens: 340,
          firstTokenMs: 3200,
          durationMs: 4900,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
      combinedText: "请看《发布前走查清单》",
      notes: [
        {
          id: noteId,
          title: "发布前走查清单",
        },
      ],
      reasoningSegments: [
        { text: "先核对生产迁移约定，再读 0119 脚本。" },
        { text: "确认《发布前走查清单》后拟核查草案。", afterActivityIndex: 2 },
      ],
    });

    expect(trace.stage).toBe("settled");
    expect(trace.hasThinking).toBe(true);
    expect(trace.thinkingSeconds).toBe("3.2");
    expect(trace.isPureGreeting).toBe(false);
    expect(trace.canExpand).toBe(true);
    expect(trace.metrics.readCount).toBe(3);
    expect(trace.metrics.draftedBotName).toBe("质量核查员");

    expect(trace.items.map((item) => item.kind)).toEqual([
      "thought",
      "step",
      "step",
      "thought",
      "step",
      "step",
    ]);

    const fileStep = trace.items[2];
    expect(fileStep).toMatchObject({
      kind: "step",
      verb: "readFile",
      pill: {
        kind: "file",
        path: "migrations/0119_backfill.sql",
        line: 42,
        label: "migrations/0119_backfill.sql · L42",
        byteRange: { start: 0, end: 88 },
      },
    });

    const noteStep = trace.items[4];
    expect(noteStep).toMatchObject({
      kind: "step",
      verb: "readNote",
      pill: {
        kind: "note",
        objectId: noteId,
        label: "《发布前走查清单》",
      },
    });
  });

  it("omits thinking duration and thought section for models without thinking, and marks pure greetings", () => {
    const noThinkTools = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "inspection", name: "README.md", range: { start: 0, end: 120 } },
          { kind: "tool", tool: "findNotes" },
        ],
        usage: {
          modelCalls: 1,
          inputTokens: 200,
          outputTokens: 90,
          durationMs: 1200,
          firstTokenMs: 650,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });

    expect(noThinkTools.hasThinking).toBe(false);
    expect(noThinkTools.thinkingSeconds).toBeNull();
    expect(noThinkTools.totalSeconds).toBe("1.2");
    expect(noThinkTools.isPureGreeting).toBe(false);
    expect(noThinkTools.items.every((item) => item.kind !== "thought")).toBe(true);

    const pureGreeting = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [],
        usage: {
          modelCalls: 1,
          inputTokens: 40,
          outputTokens: 18,
          durationMs: 420,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });
    expect(pureGreeting.isPureGreeting).toBe(true);
    expect(pureGreeting.canExpand).toBe(false);

    // Hidden reasoning tokens with no thought text and no other steps: do not show an expandable drawer.
    const hiddenOnly = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [],
        usage: {
          modelCalls: 1,
          inputTokens: 219,
          outputTokens: 39,
          reasoningTokens: 26,
          firstTokenMs: 9100,
          durationMs: 9127,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });
    expect(hiddenOnly.hasThinking).toBe(true);
    expect(hiddenOnly.thinkingSeconds).toBe("9.1");
    expect(hiddenOnly.canExpand).toBe(false);
    expect(hiddenOnly.items).toEqual([]);

    // Hidden reasoning tokens + auto-title (or tools): keep expandable for the steps and prepend a plain notice,
    // subtracting local tool duration from firstTokenMs so thinking time matches persisted reasoning duration.
    const hiddenWithTitle = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "tool", tool: "readNote", target: "1232", durationMs: 500 },
          { kind: "title", title: "新对话问候" },
        ],
        usage: {
          modelCalls: 2,
          inputTokens: 800,
          outputTokens: 120,
          reasoningTokens: 180,
          firstTokenMs: 4500,
          durationMs: 5200,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });
    expect(hiddenWithTitle.hasThinking).toBe(true);
    expect(hiddenWithTitle.thinkingSeconds).toBe("4.0");
    expect(hiddenWithTitle.canExpand).toBe(true);
    expect(hiddenWithTitle.items.map((item) => item.kind)).toEqual([
      "hiddenReasoning",
      "step",
      "step",
    ]);
  });

  it("interleaves persisted W-28 reasoning rounds, tool targets/durations, live round deltas, and activeTools", () => {
    const noteId = SilanWorkObjectId.make("note-ops");
    const liveTurn = projectSilanTurnTrace({
      run: {
        status: "running",
        failure: null,
        materialNames: [],
        activity: [
          {
            kind: "reasoning",
            round: 1,
            text: "先查迁移脚本有没有锁表风险。",
            durationMs: 1100,
          },
          {
            kind: "tool",
            tool: "readWorkFile",
            target: "migrations/0119_backfill.sql:L1-L74",
            durationMs: 420,
          },
          {
            kind: "note",
            tool: "appendToNote",
            objectId: noteId,
            revision: 2 as never,
            title: "发布前走查清单",
            durationMs: 180,
          },
        ],
      },
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "第 42 行缺 CONCURRENTLY，再搜下回滚脚本。",
      liveReasoningRound: 2,
      liveReasoningElapsedMs: 900,
      liveTools: [
        {
          id: "call-find-1",
          tool: "findNotes",
          targetLabel: "回滚脚本",
          status: "running",
        },
      ],
    });

    expect(liveTurn.stage).toBe("thinking");
    expect(liveTurn.hasThinking).toBe(true);
    // 1100ms persisted + 900ms live round = 2000ms ("2.0")
    expect(liveTurn.thinkingSeconds).toBe("2.0");
    expect(liveTurn.preSpeechHint).toEqual({
      kind: "verbTarget",
      verb: "searchingNotes",
      target: "回滚脚本",
    });
    expect(liveTurn.items).toEqual([
      {
        kind: "thought",
        key: "thought-act-0-r1",
        text: "先查迁移脚本有没有锁表风险。",
      },
      {
        kind: "step",
        key: "tool-1-readWorkFile",
        status: "done",
        verb: "readFile",
        pill: {
          kind: "file",
          path: "migrations/0119_backfill.sql",
          line: 1,
          label: "migrations/0119_backfill.sql · L1–74",
          isMaterialAttachment: false,
        },
        durationSeconds: "0.4",
      },
      {
        kind: "step",
        key: "note-2-note-ops",
        status: "done",
        verb: "updatedNote",
        pill: {
          kind: "note",
          objectId: noteId,
          label: "《发布前走查清单》",
        },
        durationSeconds: "0.2",
      },
      {
        kind: "thought",
        key: "thought-live-2",
        text: "第 42 行缺 CONCURRENTLY，再搜下回滚脚本。",
      },
      {
        kind: "step",
        key: "live-call-find-1",
        status: "running",
        verb: "searchingNotes",
        pill: {
          kind: "inline",
          drawerKey: "live-call-find-1",
          label: "回滚脚本",
          detailKind: "notes",
          toolName: "findNotes",
        },
      },
    ]);

    // Once activeTools clears and round 2 is still thinking, preSpeechHint returns null ("Thinking…")
    const thinkingRound2 = projectSilanTurnTrace({
      run: {
        status: "running",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "reasoning", round: 1, text: "先查迁移脚本。", durationMs: 1100 },
          { kind: "tool", tool: "readNote", target: "发布前走查清单", durationMs: 250 },
        ],
      },
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "确认完毕。",
      liveReasoningRound: 2,
      liveReasoningElapsedMs: 500,
    });
    expect(thinkingRound2.preSpeechHint).toBeNull();
    expect(thinkingRound2.thinkingSeconds).toBe("1.6");
    expect(thinkingRound2.items[1]).toMatchObject({
      kind: "step",
      verb: "readNote",
      durationSeconds: "0.3",
      pill: {
        kind: "note",
        label: "《发布前走查清单》",
      },
    });
  });

  it("projects spaceScope on memory/understanding sources, maps space activity to space pills, and parses paginated document pages", () => {
    const convId = SilanConversationId.make("conv-trace-details");
    const spaceId = SilanSpaceId.make("space-release");
    const memId = SilanMemoryId.make("mem-1");
    const undId = SilanMemoryId.make("u:und-1");

    const trace = projectSilanTurnTrace({
      conversationId: convId,
      messageCreatedAt: "2026-11-25T10:00:00.000Z",
      hasVisibleText: true,
      bufferDraining: false,
      canPauseMemory: true,
      spacesById: new Map([[spaceId, { title: "Silan 1 公开发布" }]]),
      conversationTitles: new Map([[convId, "生产发布复盘"]]),
      memories: [
        {
          id: memId,
          revision: SilanRevision.make(1),
          body: "线上表结构迁移必须先核对 down 回滚脚本。",
          kind: "fact",
          origin: "userStated",
          status: "active",
          conversationId: convId,
          scope: { kind: "space", spaceId },
          createdAt: "2026-11-18T09:00:00.000Z",
          updatedAt: "2026-11-25T10:00:02.000Z",
        },
        {
          id: undId,
          revision: SilanRevision.make(1),
          body: "偏好简短直接的检查结论。",
          kind: "preference",
          origin: "silanInferred",
          status: "active",
          conversationId: convId,
          scope: { kind: "global" },
          createdAt: "2026-11-20T09:00:00.000Z",
          updatedAt: "2026-11-25T10:00:03.000Z",
        },
      ],
      run: {
        status: "completed",
        failure: null,
        materialNames: ["发布核查方案.pdf", "architecture-review.pptx"],
        activity: [
          { kind: "memory", action: "record", memoryKind: "practical" },
          { kind: "understanding", action: "record" },
          {
            kind: "space",
            action: "revise",
            title: "Silan 1 公开发布",
            status: "active",
          },
          {
            kind: "inspection",
            name: "发布核查方案.pdf · 第 4 页",
            range: { start: 1024, end: 4096 },
          },
          {
            kind: "tool",
            tool: "inspectMaterial",
            target: "architecture-review.pptx:p3-5",
          },
        ],
      },
    });

    expect(trace.metrics.updatedSpace).toBe(true);
    expect(trace.metrics.updatedMatter).toBe(false);

    expect(trace.items[0]).toMatchObject({
      kind: "step",
      verb: "savedMemory",
      pill: {
        kind: "memory",
        source: {
          memoryId: memId,
          fromTopicTitle: "生产发布复盘",
          spaceScope: { kind: "space", spaceId, title: "Silan 1 公开发布" },
          canPause: true,
        },
      },
    });

    expect(trace.items[1]).toMatchObject({
      kind: "step",
      verb: "recordedUnderstanding",
      pill: {
        kind: "understanding",
        source: {
          memoryId: undId,
          spaceScope: { kind: "global" },
          canPause: true,
        },
      },
    });

    expect(trace.items[2]).toEqual({
      kind: "step",
      key: "space-2",
      status: "done",
      verb: "updatedSpace",
      pill: {
        kind: "space",
        label: "Silan 1 公开发布",
        spaceId,
      },
    });

    expect(trace.items[3]).toMatchObject({
      kind: "step",
      verb: "readFile",
      pill: {
        kind: "file",
        path: "发布核查方案.pdf",
        page: 4,
        label: "发布核查方案.pdf · 第 4 页",
        isMaterialAttachment: true,
      },
    });

    // `inspectMaterial` tool entry is deduplicated when structured `inspection` entries exist;
    // verify standalone `inspectMaterial` tool target page parsing directly as well:
    const toolOnlyTrace = projectSilanTurnTrace({
      hasVisibleText: true,
      bufferDraining: false,
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "tool", tool: "inspectMaterial", target: "architecture-review.pptx:p3-5" },
          { kind: "tool", tool: "readWorkFile", target: "docs/spec.pdf#page=7" },
        ],
      },
    });
    expect(toolOnlyTrace.items).toEqual([
      {
        kind: "step",
        key: "tool-0-inspectMaterial",
        status: "done",
        verb: "readFile",
        pill: {
          kind: "file",
          path: "architecture-review.pptx",
          page: 3,
          label: "architecture-review.pptx · p.3–5",
          isMaterialAttachment: true,
        },
      },
      {
        kind: "step",
        key: "tool-1-readWorkFile",
        status: "done",
        verb: "readFile",
        pill: {
          kind: "file",
          path: "docs/spec.pdf",
          page: 7,
          label: "docs/spec.pdf · p.7",
          isMaterialAttachment: false,
        },
      },
    ]);
  });

  it("prioritizes live tool action over latest bold thought heading over Thinking fallback", () => {
    const baseRun = {
      status: "running" as const,
      failure: null,
      materialNames: [],
      activity: [],
    };

    // 1. Live running tool wins over bold thought heading
    const withTool = projectSilanTurnTrace({
      run: baseRun,
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "**Analyzing Current Input** Checking release checklist.",
      liveTools: [
        {
          id: "call-read-note",
          tool: "readNote",
          targetLabel: "发布前走查清单",
          status: "running",
        },
      ],
    });
    expect(withTool.preSpeechHint).toEqual({
      kind: "verbTarget",
      verb: "readingNote",
      target: "《发布前走查清单》",
    });

    // 2. Without an active tool, latest line-start bold heading wins (ignoring inline bold mid-sentence)
    const withHeading = projectSilanTurnTrace({
      run: baseRun,
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText:
        "**Analyzing Current Input**\nReading logs.\n\n**Checking Migration Safety:** Inspecting **CONCURRENTLY** index.",
    });
    expect(withHeading.preSpeechHint).toEqual({
      kind: "thoughtHeading",
      text: "Checking Migration Safety",
    });

    // 3. Long headings truncate cleanly and plain thoughts fall back to null ("Thinking…")
    const truncated = extractLatestSilanThoughtHeading(
      `**${"Very long reasoning section heading ".repeat(3)}**\nBody.`,
      24,
    );
    expect(truncated).toBe("Very long reasoning sect…");

    const plainFallback = projectSilanTurnTrace({
      run: baseRun,
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "Just thinking with **inline bold** mid-sentence.",
    });
    expect(plainFallback.preSpeechHint).toBeNull();
  });

  it("maps webSearch tool steps into existing search disclosure bucket without new i18n verbs", () => {
    const trace = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          {
            kind: "tool",
            tool: "webSearch",
            target: "Silan release notes",
            durationMs: 340,
            textOffset: 12,
          },
        ],
      },
      hasVisibleText: true,
      bufferDraining: false,
    });
    expect(trace.metrics.searchCount).toBe(1);
    expect(trace.items).toEqual([
      {
        kind: "step",
        key: "tool-0-webSearch",
        status: "done",
        verb: "searchedRecords",
        pill: {
          kind: "inline",
          drawerKey: "tool-0",
          label: "Silan release notes",
          detailKind: "tool",
          toolName: "webSearch",
        },
        durationSeconds: "0.3",
      },
    ]);
  });
});
