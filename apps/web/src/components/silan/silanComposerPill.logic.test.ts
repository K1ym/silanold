import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  SILAN_FILE_MAX_BYTES,
  SILAN_IMAGE_MAX_SINGLE_BYTES,
  applyComposerEffortSelection,
  applyComposerModelSelection,
  applyNonVisionFallbackModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  buildSilanRunRequestOverrides,
  classifySilanAttachmentFile,
  composerVisibleModelLimit,
  findFallbackVisionModel,
  formatComposerFileSize,
  formatSilanComposerModelLabel,
  formatSilanModelDisplayLabel,
  hasBlockingComposerAttachments,
  isKnownNonVisionSilanModel,
  isSilanComposerExpanded,
  orderSilanComposerModels,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  resolveEffortRailRatio,
  resolveModelPickerActiveIndex,
  resolveSilanModelThinking,
  shouldSubmitSilanComposerKeyDown,
  snapRatioToEffortLevel,
  stepEffortRailByKey,
  stepModelPickerIndex,
  supportedSilanEffortLevels,
  toggleFavoriteSilanModel,
} from "./silanComposerPill.logic";

const savedGemini = {
  protocol: "chatCompletions" as const,
  baseUrl: "https://openrouter.ai/api/v1",
  model: "google/gemini-2.5-pro",
  models: [
    "deepseek/deepseek-chat",
    "openai/gpt-4o",
    "google/gemini-2.5-pro",
    "gemini-4-hydrogen",
    "relay/mercury-alias-v1",
    "deepseek-r1-toggle",
    "claude-haiku-4-5",
  ],
  apiKey: "••••",
  reasoningEffort: "medium" as const,
};

describe("silanComposerPill logic", () => {
  it("reports expanded composer state on multiline text, attachment, or mentions", () => {
    expect(isSilanComposerExpanded({ text: "", hasAttachments: false })).toBe(false);
    expect(isSilanComposerExpanded({ text: "h", hasAttachments: false })).toBe(false);
    expect(isSilanComposerExpanded({ text: "line 1\nline 2", hasAttachments: false })).toBe(true);
    expect(isSilanComposerExpanded({ text: "", hasAttachments: true })).toBe(true);
    expect(isSilanComposerExpanded({ text: "", hasAttachments: false, hasMentions: true })).toBe(
      true,
    );
  });

  it("derives thinking tiers for known, binary, non-thinking, and unrecognized gateway aliases", () => {
    expect(resolveSilanModelThinking("openai/gpt-4o")).toEqual({
      kind: "none",
      levels: [],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("deepseek/deepseek-chat")).toEqual({
      kind: "none",
      levels: [],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("claude-haiku-4-5")).toEqual({
      kind: "none",
      levels: [],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("deepseek-r1-toggle")).toEqual({
      kind: "binary",
      levels: ["none", "high"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("openai/gpt-6.2-sol")).toEqual({
      kind: "levels",
      levels: ["low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("gemini-4-neon")).toEqual({
      kind: "levels",
      levels: ["low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("claude-sonnet-5-5")).toEqual({
      kind: "levels",
      levels: ["low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("openai/gpt-5.4")).toEqual({
      kind: "levels",
      levels: ["none", "low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("google/gemini-2.5-pro")).toEqual({
      kind: "levels",
      levels: ["none", "low", "medium", "high"],
      isUnrecognized: false,
    });
    expect(resolveSilanModelThinking("relay/mercury-alias-v1")).toEqual({
      kind: "generic",
      levels: ["low", "medium", "high"],
      isUnrecognized: true,
    });
    expect(supportedSilanEffortLevels("custom/mystery-alias-v1")).toEqual([
      "low",
      "medium",
      "high",
    ]);
  });

  it("omits upstream reasoning parameter on default for unrecognized & non-thinking models, and resets once scope", () => {
    const choices = buildSilanComposerModelChoices(savedGemini);

    // Default known thinking model + default effort omits both overrides so server inherits global settings.
    const defaultResolved = resolveEffectiveComposerSelection({
      state: INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      savedModel: savedGemini,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({ selection: defaultResolved, savedModel: savedGemini }),
    ).toEqual({});

    // Switching to a non-thinking model sends `reasoningEffort: null` so global effort is omitted upstream.
    let state = applyComposerEffortSelection(INITIAL_SILAN_COMPOSER_OVERRIDE_STATE, "high", "once");
    state = applyComposerModelSelection(state, "deepseek/deepseek-chat", "topic");
    const resolved = resolveEffectiveComposerSelection({
      state,
      savedModel: savedGemini,
      choices,
    });
    expect(resolved.activeModelId).toBe("deepseek/deepseek-chat");
    expect(resolved.supportedEfforts).toEqual([]);
    expect(resolved.activeEffort).toBe("default");
    expect(buildSilanRunRequestOverrides({ selection: resolved, savedModel: savedGemini })).toEqual(
      {
        model: "deepseek/deepseek-chat",
        reasoningEffort: null,
      },
    );
    expect(findFallbackVisionModel(choices, resolved.activeModelId)?.id).toBe(
      "google/gemini-2.5-pro",
    );

    // Unrecognized gateway alias (`relay/mercury-alias-v1`) sends NO reasoning param on default even when
    // global `reasoningEffort` is set, and sends explicit effort once adjusted by the user.
    const unknownDefaultState = applyComposerModelSelection(
      INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      "relay/mercury-alias-v1",
      "topic",
    );
    const unknownDefault = resolveEffectiveComposerSelection({
      state: unknownDefaultState,
      savedModel: savedGemini,
      choices,
    });
    expect(unknownDefault.thinking.isUnrecognized).toBe(true);
    expect(
      buildSilanRunRequestOverrides({ selection: unknownDefault, savedModel: savedGemini }),
    ).toEqual({
      model: "relay/mercury-alias-v1",
      reasoningEffort: null,
    });
    const { reasoningEffort: _unusedEffort, ...savedWithoutGlobalEffort } = savedGemini;
    const savedUnknownWithoutGlobal = {
      ...savedWithoutGlobalEffort,
      model: "relay/mercury-alias-v1",
    };
    const unknownNoGlobal = resolveEffectiveComposerSelection({
      state: INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      savedModel: savedUnknownWithoutGlobal,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({
        selection: unknownNoGlobal,
        savedModel: savedUnknownWithoutGlobal,
      }),
    ).toEqual({});

    const unknownManual = resolveEffectiveComposerSelection({
      state: applyComposerEffortSelection(unknownDefaultState, "high", "topic"),
      savedModel: savedGemini,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({ selection: unknownManual, savedModel: savedGemini }),
    ).toEqual({
      model: "relay/mercury-alias-v1",
      reasoningEffort: "high",
    });

    // Explicit once effort on default model sends only `reasoningEffort` and clears after send.
    const onceHigh = applyComposerEffortSelection(
      INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      "high",
      "once",
    );
    const onceResolved = resolveEffectiveComposerSelection({
      state: onceHigh,
      savedModel: savedGemini,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({ selection: onceResolved, savedModel: savedGemini }),
    ).toEqual({
      reasoningEffort: "high",
    });

    const afterSend = resetOnceComposerOverrides(onceHigh);
    expect(afterSend.onceEffort).toBeNull();
    expect(afterSend.topicEffort).toBe("default");
  });

  it("orders favorites first then MRU, slices by viewport height, searches all models, and preserves apiKey on favorite writes", () => {
    const choices = buildSilanComposerModelChoices(savedGemini);
    expect(composerVisibleModelLimit(720)).toBe(4);
    expect(composerVisibleModelLimit(780)).toBe(5);
    expect(composerVisibleModelLimit(960)).toBe(5);

    const orderedShort = orderSilanComposerModels({
      choices,
      favoriteIds: ["gemini-4-hydrogen", "openai/gpt-4o"],
      recentIds: ["claude-haiku-4-5", "deepseek-r1-toggle"],
      activeModelId: "gemini-4-hydrogen",
      query: "",
      maxVisible: composerVisibleModelLimit(720),
    });
    expect(orderedShort.items.map((c) => c.id)).toEqual([
      "gemini-4-hydrogen",
      "openai/gpt-4o",
      "claude-haiku-4-5",
      "deepseek-r1-toggle",
    ]);

    const searched = orderSilanComposerModels({
      choices,
      favoriteIds: ["gemini-4-hydrogen"],
      recentIds: [],
      query: "gem",
      maxVisible: 1,
    });
    expect(searched.isSearching).toBe(true);
    expect(searched.items.map((c) => c.id)).toEqual(["gemini-4-hydrogen", "google/gemini-2.5-pro"]);

    const toggledOn = toggleFavoriteSilanModel(["openai/gpt-4o"], "gemini-4-hydrogen");
    expect(toggledOn).toEqual(["openai/gpt-4o", "gemini-4-hydrogen"]);
    expect(toggleFavoriteSilanModel(toggledOn, "openai/gpt-4o")).toEqual(["gemini-4-hydrogen"]);

    const write = buildSilanModelSettingsWriteWithFavorites(savedGemini, toggledOn);
    expect(write).toEqual({
      protocol: "chatCompletions",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemini-2.5-pro",
      models: savedGemini.models,
      favoriteModels: ["openai/gpt-4o", "gemini-4-hydrogen"],
      reasoningEffort: "medium",
    });
    expect(write).not.toHaveProperty("apiKey");
  });

  it("snaps pointer ratios and steps rail keyboard keys including Backspace/Delete reset", () => {
    const levels = ["none", "low", "medium", "high", "xhigh"] as const;
    expect(resolveEffortRailRatio(levels, "default")).toBeNull();
    expect(resolveEffortRailRatio(levels, "none")).toBe(0);
    expect(resolveEffortRailRatio(levels, "high")).toBe(0.75);
    expect(snapRatioToEffortLevel(levels, -0.2)).toBe("none");
    expect(snapRatioToEffortLevel(levels, 0.72)).toBe("high");
    expect(snapRatioToEffortLevel(levels, 1.3)).toBe("xhigh");

    expect(stepEffortRailByKey(levels, "default", "ArrowRight")).toBe("none");
    expect(stepEffortRailByKey(levels, "low", "ArrowRight")).toBe("medium");
    expect(stepEffortRailByKey(levels, "medium", "ArrowLeft")).toBe("low");
    expect(stepEffortRailByKey(levels, "high", "Home")).toBe("none");
    expect(stepEffortRailByKey(levels, "low", "End")).toBe("xhigh");
    expect(stepEffortRailByKey(levels, "high", "Backspace")).toBe("default");
    expect(stepEffortRailByKey(levels, "high", "Delete")).toBe("default");
  });

  it("resolves and steps active index for model picker keyboard navigation", () => {
    const items = [
      { id: "openai/gpt-6.2-sol" },
      { id: "anthropic/claude-sonnet-5-5" },
      { id: "anthropic/claude-haiku-5-5" },
    ];
    expect(
      resolveModelPickerActiveIndex({
        items: [],
        activeId: null,
        selectedModelId: "openai/gpt-6.2-sol",
        isSearching: false,
      }),
    ).toBe(-1);
    expect(
      resolveModelPickerActiveIndex({
        items,
        activeId: null,
        selectedModelId: "anthropic/claude-sonnet-5-5",
        isSearching: false,
      }),
    ).toBe(1);
    expect(
      resolveModelPickerActiveIndex({
        items,
        activeId: null,
        selectedModelId: "anthropic/claude-sonnet-5-5",
        isSearching: true,
      }),
    ).toBe(0);
    expect(
      resolveModelPickerActiveIndex({
        items,
        activeId: "anthropic/claude-haiku-5-5",
        selectedModelId: "openai/gpt-6.2-sol",
        isSearching: true,
      }),
    ).toBe(2);

    expect(stepModelPickerIndex(0, 3, "ArrowDown")).toBe(1);
    expect(stepModelPickerIndex(2, 3, "ArrowDown")).toBe(0);
    expect(stepModelPickerIndex(0, 3, "ArrowUp")).toBe(2);
    expect(stepModelPickerIndex(1, 3, "ArrowUp")).toBe(0);
    expect(stepModelPickerIndex(0, 0, "ArrowDown")).toBeNull();
    expect(stepModelPickerIndex(0, 3, "Escape")).toBeNull();
  });

  it("classifies image and document attachments against W-20 limits, checks conservative vision guard, and detects blocking states", () => {
    expect(
      classifySilanAttachmentFile({ name: "notes.md", type: "text/markdown", size: 1200 }),
    ).toEqual({
      kind: "document",
      mimeType: "text/markdown",
      extension: "MD",
      maxBytes: SILAN_FILE_MAX_BYTES,
      oversize: false,
      supportedImageMime: true,
    });
    expect(
      classifySilanAttachmentFile({
        name: "huge.pdf",
        type: "application/pdf",
        size: SILAN_FILE_MAX_BYTES + 1,
      }).oversize,
    ).toBe(true);
    expect(
      classifySilanAttachmentFile({
        name: "screen.png",
        type: "image/png",
        size: SILAN_IMAGE_MAX_SINGLE_BYTES + 1,
      }),
    ).toMatchObject({ kind: "image", oversize: true, maxBytes: SILAN_IMAGE_MAX_SINGLE_BYTES });

    expect(isKnownNonVisionSilanModel("deepseek/deepseek-chat")).toBe(true);
    expect(isKnownNonVisionSilanModel("qwen3:8b")).toBe(true);
    expect(isKnownNonVisionSilanModel("google/gemini-2.5-pro")).toBe(false);
    expect(isKnownNonVisionSilanModel("custom/my-private-model")).toBe(false);

    expect(hasBlockingComposerAttachments([{ status: "ready" }])).toBe(false);
    expect(hasBlockingComposerAttachments([{ status: "ready" }, { status: "uploading" }])).toBe(
      true,
    );
    expect(hasBlockingComposerAttachments([{ status: "failed" }])).toBe(true);
    expect(hasBlockingComposerAttachments([{ status: "oversize" }])).toBe(true);
    expect(formatComposerFileSize(2_516_582)).toBe("2.4 MB");
    expect(formatComposerFileSize(32_768)).toBe("32 KB");

    const baseKey = {
      key: "Enter",
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      platform: "Linux x86_64",
    };
    expect(
      shouldSubmitSilanComposerKeyDown({ ...baseKey, sendShortcut: "enter", text: "hi" }),
    ).toBe(true);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        shiftKey: true,
        sendShortcut: "enter",
        text: "hi",
      }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({ ...baseKey, sendShortcut: "mod-enter", text: "hi" }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        ctrlKey: true,
        sendShortcut: "mod-enter",
        text: "hi",
      }),
    ).toBe(true);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        sendShortcut: "mod-enter-multiline",
        text: "line1\nline2",
      }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        metaKey: true,
        platform: "MacIntel",
        sendShortcut: "mod-enter-multiline",
        text: "line1\nline2",
      }),
    ).toBe(true);
  });

  it("switches to a fallback vision model with scope 'once' by default without overwriting the topic model", () => {
    const initial = applyComposerModelSelection(
      INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      "deepseek/deepseek-chat",
      "topic",
    );
    const switched = applyNonVisionFallbackModelSelection(initial, "openai/gpt-4o");
    expect(switched.onceModel).toBe("openai/gpt-4o");
    expect(switched.topicModel).toBe("deepseek/deepseek-chat");
    const afterSend = resetOnceComposerOverrides(switched);
    expect(afterSend.onceModel).toBeNull();
    expect(afterSend.topicModel).toBe("deepseek/deepseek-chat");
  });

  it("humanizes raw model slugs while preserving already-formatted display labels", () => {
    expect(formatSilanModelDisplayLabel("gemini-4-hydrogen")).toBe("Gemini 4 Hydrogen");
    expect(formatSilanModelDisplayLabel("newapi/gemini-4-neon")).toBe("Gemini 4 Neon");
    expect(formatSilanModelDisplayLabel("gpt-6.3-astra")).toBe("GPT-6.3 Astra");
    expect(formatSilanModelDisplayLabel("gpt-6-3-astra")).toBe("GPT-6.3 Astra");
    expect(formatSilanModelDisplayLabel("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(formatSilanModelDisplayLabel("claude-sonnet-4-5-20250929")).toBe("Claude Sonnet 4.5");
    expect(formatSilanModelDisplayLabel("o3-mini")).toBe("o3 Mini");
    expect(formatSilanModelDisplayLabel("deepseek-r1")).toBe("DeepSeek R1");
    expect(formatSilanModelDisplayLabel("qwen3-235b")).toBe("Qwen3 235B");
    expect(formatSilanModelDisplayLabel("Claude Opus 5.5")).toBe("Claude Opus 5.5");
    expect(formatSilanModelDisplayLabel("GPT-6.2")).toBe("GPT-6.2");
    expect(formatSilanComposerModelLabel("gemini-4-hydrogen", "gemini-4-hydrogen")).toBe(
      "Gemini 4 Hydrogen",
    );
    expect(formatSilanComposerModelLabel("gemini-4-hydrogen", "Gemini 4 Custom")).toBe(
      "Gemini 4 Custom",
    );

    const choices = buildSilanComposerModelChoices(savedGemini);
    expect(choices.find((choice) => choice.id === "gemini-4-hydrogen")?.label).toBe(
      "Gemini 4 Hydrogen",
    );
    expect(choices.find((choice) => choice.id === "google/gemini-2.5-pro")?.label).toBe(
      "Gemini 2.5 Pro",
    );
    expect(choices.find((choice) => choice.id === "openai/gpt-4o")?.label).toBe("GPT-4o");
  });
});
