import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanRunId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildSilanConversationSelectNav,
  clearAttachedNoteMention,
  describeSilanRunFailure,
  detectSilanComposerTrigger,
  filterSilanTraceCoveredCitations,
  formatSilanRecoveryFailureMessage,
  groupSilanTurnCitations,
  nextSilanScrollFollowState,
  reconcileComposerMentionsOnTextChange,
  removeComposerMention,
  resolveSilanPendingDisplay,
  runWriteReplyToNote,
  silanComposerAction,
  silanShortcutSearch,
  isSilanEntryPath,
  validateSilanNotesSearch,
  validateSilanSearch,
} from "./SilanConversation.logic";

describe("Silan routes", () => {
  it("reopens a conversation on its selected environment and drops unrelated search fields", () => {
    expect(
      validateSilanSearch({
        environmentId: "remote",
        conversationId: "conversation-1",
        focusMessageId: "message-2",
        focusRunId: "run-2",
        extra: true,
      }),
    ).toEqual({
      environmentId: "remote",
      conversationId: "conversation-1",
      focusMessageId: "message-2",
      focusRunId: "run-2",
    });
    expect(validateSilanSearch({ environmentId: "remote" })).toEqual({ environmentId: "remote" });
    expect(
      validateSilanSearch({
        environmentId: 123,
        conversationId: ["bad"],
        focusMessageId: 456,
        focusRunId: null,
      }),
    ).toEqual({});
    expect(
      buildSilanConversationSelectNav({
        currentExplicitEnvironmentId: EnvironmentId.make("remote"),
        targetEnvironmentId: EnvironmentId.make("remote"),
        conversationId: SilanConversationId.make("conversation-1"),
        focusMessageId: SilanMessageId.make("message-2"),
        focusRunId: SilanRunId.make("run-2"),
      }).search,
    ).toEqual({
      environmentId: "remote",
      conversationId: "conversation-1",
      focusMessageId: "message-2",
      focusRunId: "run-2",
    });
    expect(
      validateSilanNotesSearch({
        environmentId: "remote",
        pageId: "note_1",
        blockId: "blk_1",
        x: 1,
      }),
    ).toEqual({
      environmentId: "remote",
      pageId: "note_1",
      blockId: "blk_1",
    });
    expect(validateSilanNotesSearch({ pageId: 42, blockId: 99 })).toEqual({});
  });

  it("opens the same Silan conversation or starts a draft on its selected environment", () => {
    const search = { environmentId: "remote", conversationId: "conversation-1" };
    expect(silanShortcutSearch({ pathname: "/silan", search }, "open")).toEqual(search);
    expect(silanShortcutSearch({ pathname: "/", search }, "new")).toEqual({
      environmentId: "remote",
    });
    expect(silanShortcutSearch({ pathname: "/remote/thread", search }, "open")).toEqual({});
  });

  it("turns the send key into Stop only while she replies with nothing typed", () => {
    expect(silanComposerAction({ replying: true, pending: false, text: "" })).toBe("stop");
    expect(silanComposerAction({ replying: true, pending: false, text: "  " })).toBe("stop");
    // Typing or attaching mid-reply sends to her instead of stopping her.
    expect(silanComposerAction({ replying: true, pending: false, text: "also" })).toBe("send");
    expect(
      silanComposerAction({ replying: true, pending: false, text: "", hasAttachments: true }),
    ).toBe("send");
    expect(silanComposerAction({ replying: true, pending: true, text: "" })).toBe("send");
    expect(silanComposerAction({ replying: false, pending: false, text: "" })).toBe("send");
  });

  it("hides the pending confirmation banner while a send is in flight and shows it only after failure or reload", () => {
    expect(resolveSilanPendingDisplay({ hasPending: false, saving: false })).toEqual({
      showPendingBanner: false,
      showOptimisticMessage: false,
    });
    expect(resolveSilanPendingDisplay({ hasPending: true, saving: true })).toEqual({
      showPendingBanner: false,
      showOptimisticMessage: true,
    });
    expect(resolveSilanPendingDisplay({ hasPending: true, saving: false })).toEqual({
      showPendingBanner: true,
      showOptimisticMessage: false,
    });
  });

  it("allows the home and Silan routes through the first-run gate", () => {
    for (const path of ["/", "/silan", "/silan/"]) expect(isSilanEntryPath(path)).toBe(true);
    for (const path of ["/welcome", "/pair", "/settings", "/silan/thread"]) {
      expect(isSilanEntryPath(path)).toBe(false);
    }
  });
});

it("groups turn entities by action verb and filters tool entities already shown in SilanTurnTrace", () => {
  const grouped = groupSilanTurnCitations([
    { kind: "memory" as const, id: "m-1" },
    { kind: "bot" as const, id: "bot-qa", botReason: "draftedBot" as const },
    { kind: "note" as const, id: "n-ref", noteReason: "referencedNote" as const },
    { kind: "bot" as const, id: "bot-eng", botReason: "delegatedBot" as const },
    { kind: "note" as const, id: "n-new", noteReason: "createdNote" as const },
    { kind: "note" as const, id: "n-upd", noteReason: "updatedNote" as const },
    { kind: "bot" as const, id: "bot-sec", botReason: "mentionedBot" as const },
  ]);
  expect(grouped.map((g) => [g.kind, g.entities.map((e) => e.id)])).toEqual([
    ["draftedBot", ["bot-qa"]],
    ["delegatedBot", ["bot-eng"]],
    ["createdNote", ["n-new"]],
    ["updatedNote", ["n-upd"]],
    ["checkedNote", ["n-ref"]],
    ["used", ["m-1"]],
    ["mentionedBot", ["bot-sec"]],
  ]);

  const remaining = filterSilanTraceCoveredCitations(
    [
      { kind: "note" as const, objectId: "note-1", noteReason: "createdNote" as const },
      { kind: "note" as const, objectId: "note-2", noteReason: "referencedNote" as const },
      { kind: "bot" as const, botId: "bot-qa", botReason: "draftedBot" as const },
      { kind: "bot" as const, botId: "bot-eng", botReason: "delegatedBot" as const },
      { kind: "bot" as const, botId: "bot-sec", botReason: "mentionedBot" as const },
      { kind: "memory" as const, id: "m-1" },
      { kind: "understanding" as const, id: "u-1" },
    ],
    {
      activity: [
        { kind: "note", tool: "createNote", objectId: "note-1" as never, revision: 1 as never },
        { kind: "tool", tool: "readNote" },
        { kind: "bot", action: "propose", botId: "bot-qa" as never, name: "QA" },
        { kind: "tool", tool: "proposeWork" },
      ],
      anchoredWorks: [{ botId: "bot-eng" }],
    },
  );
  expect(remaining.map((entry) => entry.kind)).toEqual(["bot", "memory", "understanding"]);
  expect(remaining[0]).toMatchObject({ botId: "bot-sec" });
});
it("chooses failure explanations and recovery actions from run status and activity", () => {
  const ready = { isLatest: true, busy: false, modelConfigured: true, canSubmit: true };
  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "modelTimeout",
        usage: {
          modelCalls: 1,
          inputTokens: 0,
          outputTokens: 0,
          durationMs: 180_000,
        },
      },
      ready,
    ),
  ).toEqual({
    kind: "modelTimeout",
    waitedSeconds: 180,
    actions: ["retry", "settings"],
  });

  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "rateLimited",
        // Non-retry-safe side effect already committed: manual retry is withheld, continueNewTurn offered.
        activity: [{ kind: "memory", action: "record", memoryKind: "practical" }],
      },
      ready,
    ),
  ).toEqual({
    kind: "rateLimited",
    actions: ["continueNewTurn", "settings"],
  });

  for (const [failure, actions] of [
    ["modelOverloaded", ["retry"]],
    ["networkError", ["retry"]],
    ["modelAuthFailed", ["retry", "settings"]],
    ["modelNotFound", ["retry", "changeModel"]],
  ] as const) {
    expect(describeSilanRunFailure({ status: "failed", failure }, ready)).toEqual({
      kind: failure,
      actions,
    });
  }

  // Offline: generic model failures read as a connection drop, with Retry and no Settings link.
  for (const failure of ["modelFailed", "modelTimeout", "modelOverloaded"] as const) {
    expect(
      describeSilanRunFailure({ status: "failed", failure }, { ...ready, offline: true }),
    ).toEqual({ kind: "networkError", actions: ["retry"] });
  }
  expect(
    describeSilanRunFailure(
      { status: "failed", failure: "modelAuthFailed" },
      { ...ready, offline: true },
    ),
  ).toEqual({ kind: "modelAuthFailed", actions: ["retry", "settings"] });

  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "modelFailed",
        activity: [
          {
            kind: "note",
            tool: "appendToNote",
            objectId: "note_1" as never,
            revision: 2 as never,
          },
        ],
      },
      ready,
    ),
  ).toEqual({
    kind: "modelFailed",
    actions: ["continueNewTurn", "settings"],
  });

  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "budgetExceeded",
        activity: [{ kind: "budget", limit: "wallClock" }],
        usage: {
          modelCalls: 2,
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 300_000,
          wallClockBudgetMs: 360_000,
        },
      },
      ready,
    ),
  ).toEqual({
    kind: "budgetExceeded",
    budgetLimit: "wallClock",
    wallClockMinutes: 6,
    actions: ["continueNewTurn", "raiseLimit"],
  });

  expect(describeSilanRunFailure({ status: "failed", failure: "accessChanged" }, ready)).toEqual({
    kind: "accessChanged",
    actions: ["resend"],
  });

  expect(describeSilanRunFailure({ status: "interrupted", failure: null }, ready)).toEqual({
    kind: "interrupted",
    actions: ["continue"],
  });
});

it("detects @mention and leading /slash composer triggers", () => {
  expect(detectSilanComposerTrigger("Check @eng now", 10)).toEqual({
    mode: "mention",
    query: "eng",
    replaceStart: 6,
    replaceEnd: 10,
  });
  expect(detectSilanComposerTrigger("email@example.com", 17)).toBeNull();
  expect(detectSilanComposerTrigger("/new", 4)).toEqual({
    mode: "slash",
    query: "new",
    replaceStart: 0,
    replaceEnd: 4,
  });
  expect(detectSilanComposerTrigger("mid /new", 8)).toBeNull();
});

it("follows streaming growth at bottom, stops on user scroll-up, and resumes back at bottom", () => {
  // Pinned at bottom during programmatic auto-scroll -> stays following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: true,
      scrollTop: 900,
      prevScrollTop: 800,
      scrollHeight: 1400,
      clientHeight: 500,
      userInitiated: false,
    }),
  ).toBe(true);

  // User scrolls up even slightly (< 48px from bottom) -> immediately stops following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: true,
      scrollTop: 880,
      prevScrollTop: 900,
      scrollHeight: 1400,
      clientHeight: 500,
      userInitiated: true,
    }),
  ).toBe(false);

  // While scrolled up and more content streams in -> remains not following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: false,
      scrollTop: 880,
      prevScrollTop: 880,
      scrollHeight: 1700,
      clientHeight: 500,
      userInitiated: false,
    }),
  ).toBe(false);

  // User scrolls back down into the bottom band -> resumes following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: false,
      scrollTop: 1180,
      prevScrollTop: 880,
      scrollHeight: 1700,
      clientHeight: 500,
      userInitiated: true,
    }),
  ).toBe(true);
});

it("drives write-to-note state through writing -> written or failed without duplicate writes", async () => {
  const states: string[] = [];
  const writeSuccess = vi.fn(async () => true);
  await runWriteReplyToNote({
    currentState: "idle",
    markdown: "Reply body",
    write: writeSuccess,
    setState: (next) => states.push(next),
  });
  expect(writeSuccess).toHaveBeenCalledTimes(1);
  expect(states).toEqual(["writing", "written"]);

  // Ignored while writing or after written
  await runWriteReplyToNote({
    currentState: "writing",
    markdown: "Reply body",
    write: writeSuccess,
    setState: (next) => states.push(next),
  });
  await runWriteReplyToNote({
    currentState: "written",
    markdown: "Reply body",
    write: writeSuccess,
    setState: (next) => states.push(next),
  });
  expect(writeSuccess).toHaveBeenCalledTimes(1);

  // Failure returns to failed so user can retry
  const failStates: string[] = [];
  await runWriteReplyToNote({
    currentState: "idle",
    markdown: "Reply body",
    write: async () => false,
    setState: (next) => failStates.push(next),
  });
  expect(failStates).toEqual(["writing", "failed"]);

  const retryStates: string[] = [];
  await runWriteReplyToNote({
    currentState: "failed",
    markdown: "Reply body",
    write: async () => true,
    setState: (next) => retryStates.push(next),
  });
  expect(retryStates).toEqual(["writing", "written"]);
});

it("routes Silan topic selections to / and replaces history on first-send creation or env pin", () => {
  const env = EnvironmentId.make("remote");
  const conv = SilanConversationId.make("conv-1");

  expect(
    buildSilanConversationSelectNav({
      currentExplicitEnvironmentId: undefined,
      targetEnvironmentId: env,
      conversationId: conv,
      replace: true,
    }),
  ).toEqual({
    to: "/",
    search: { conversationId: conv },
    replace: true,
    rememberedExplicitEnvironmentId: undefined,
  });

  expect(
    buildSilanConversationSelectNav({
      currentExplicitEnvironmentId: env,
      targetEnvironmentId: env,
      conversationId: conv,
    }),
  ).toEqual({
    to: "/",
    search: { environmentId: env, conversationId: conv },
    replace: false,
    rememberedExplicitEnvironmentId: env,
  });

  expect(
    buildSilanConversationSelectNav({
      currentExplicitEnvironmentId: undefined,
      targetEnvironmentId: env,
      pinEnvironment: true,
      replace: true,
    }),
  ).toEqual({
    to: "/",
    search: { environmentId: env },
    replace: true,
    rememberedExplicitEnvironmentId: env,
  });
});

it("keeps inline note mentions and noteReference synchronized as one source of truth", () => {
  const noteA = SilanWorkObjectId.make("note-a");
  const noteB = SilanWorkObjectId.make("note-b");
  const mentionA = { key: `note:${noteA}`, label: "Spec", token: "《Spec》", noteId: noteA };
  const mentionB = { key: `note:${noteB}`, label: "Plan", token: "《Plan》", noteId: noteB };

  // Clicking × on the attached note chip removes the inline 《title》 marker and mention together.
  expect(
    clearAttachedNoteMention({
      text: "Check 《Spec》 please",
      attachedNote: { kind: "note", objectId: noteA },
      selectedMentions: [mentionA],
    }),
  ).toEqual({
    nextText: "Check please",
    nextMentions: [],
    nextNoteReference: null,
  });

  // Deleting 《Spec》 from the text clears the mention-originated noteReference.
  expect(
    reconcileComposerMentionsOnTextChange({
      nextText: "Check  please",
      selectedMentions: [mentionA],
      noteReference: { kind: "note", objectId: noteA },
    }),
  ).toEqual({
    nextMentions: [],
    nextNoteReference: null,
    noteReferenceChanged: true,
  });

  // Deleting text does NOT clear an explicit block selection from the Notes panel.
  expect(
    reconcileComposerMentionsOnTextChange({
      nextText: "Updated question",
      selectedMentions: [],
      noteReference: { kind: "note", objectId: noteB, blockIds: ["b1"] },
    }),
  ).toEqual({
    nextMentions: [],
    nextNoteReference: { kind: "note", objectId: noteB, blockIds: ["b1"] },
    noteReferenceChanged: false,
  });

  // Removing the active note mention promotes the remaining note mention if another exists.
  expect(
    removeComposerMention({
      text: "Compare 《Spec》 and 《Plan》",
      mention: mentionB,
      selectedMentions: [mentionA, mentionB],
      noteReference: { kind: "note", objectId: noteB },
    }),
  ).toEqual({
    nextText: "Compare 《Spec》 and",
    nextMentions: [mentionA],
    nextNoteReference: { kind: "note", objectId: noteA },
    noteReferenceChanged: true,
  });
});

it("formats user-facing errors for run recovery and provider-ready continuation failures", () => {
  const id = (text: string) => text;
  expect(formatSilanRecoveryFailureMessage({ _tag: "SilanRevisionConflictError" }, id)).toContain(
    "changed",
  );
  expect(
    formatSilanRecoveryFailureMessage({ _tag: "SilanRunRequestError", reason: "busy" }, id),
  ).toContain("Wait");
  expect(
    formatSilanRecoveryFailureMessage({ _tag: "SilanRunRequestError", reason: "unconfigured" }, id),
  ).toContain("unavailable");
  expect(formatSilanRecoveryFailureMessage(new Error("network down"), id)).toContain("Try again");
});
