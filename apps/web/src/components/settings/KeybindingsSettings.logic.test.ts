import { assert, describe, expect, it } from "vite-plus/test";
import {
  STATIC_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";

import { resolveShortcutCommand } from "../../keybindings";

import {
  buildKeybindingCommandOptions,
  buildKeybindingRows,
  buildWhenVariableOptions,
  describeWhenExpression,
  isSilanVisibleKeybindingCommand,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  parseWhenExpressionDraft,
  shortcutToKeybindingInput,
  unknownWhenVariables,
  whenAstToExpression,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
  it("keeps sibling row identities when a saved binding moves to the end", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "chat.new", key: "mod+n" },
      { command: "terminal.toggle", key: "mod+j" },
      { command: "terminal.toggle", key: "mod+k", when: "terminalFocus" },
    ]);
    const before = buildKeybindingRows(bindings);
    const after = buildKeybindingRows([
      ...bindings.slice(1),
      ...compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+shift+n" }]),
    ]);

    expect(after.filter((row) => row.command === "terminal.toggle").map((row) => row.id)).toEqual(
      before.filter((row) => row.command === "terminal.toggle").map((row) => row.id),
    );
    expect(after.find((row) => row.command === "chat.new")?.id).not.toBe(
      before.find((row) => row.command === "chat.new")?.id,
    );
  });

  it("shares a stable editor for resolved duplicates but separates commands, shortcuts, and conditions", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+escape", when: "(terminalFocus)" },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
    ]);
    const rows = buildKeybindingRows(bindings);
    expect(rows.map(({ command, key, when }) => ({ command, key, when }))).toEqual([
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
    expect(rows.find((row) => row.command === "chat.new")?.conflicts).toEqual(["Terminal: Toggle"]);
    expect(buildKeybindingRows(bindings.slice(1)).map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    );
  });

  it("captures platform-specific mod shortcuts", () => {
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        "MacIntel",
      ),
    ).toBe("mod+shift+k");
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        "Win32",
      ),
    ).toBe("mod+shift+k");
  });

  it("waits for a key when only a modifier is pressed", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "Meta",
          code: "MetaLeft",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        "MacIntel",
      ),
    ).toBeNull();
  });

  it.each([
    ["@", "Digit2", "mod+shift+2"],
    ['"', "Digit2", "mod+shift+2"],
    ["@", "Quote", "mod+shift+'"],
  ])("captures %s at %s by physical key", (key, code, expected) => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key,
          code,
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        "MacIntel",
      ),
    ).toBe(expected);
  });

  it("records layout punctuation while preserving physical Alt shortcuts; saved bindings still trigger", () => {
    for (const { key, code, altKey = false, shiftKey, expected, defaultInput } of [
      { key: "#", code: "Backslash", shiftKey: false, expected: "#", defaultInput: "\\" },
      {
        key: "'",
        code: "Backslash",
        shiftKey: true,
        expected: "shift+'",
        defaultInput: "shift+\\",
      },
      {
        key: "¡",
        code: "Digit1",
        altKey: true,
        shiftKey: false,
        expected: "alt+1",
        defaultInput: "alt+1",
      },
    ]) {
      const pressed = {
        key,
        code,
        metaKey: false,
        ctrlKey: false,
        altKey,
        shiftKey,
      };
      expect(keybindingFromKeyboardEvent(pressed, "MacIntel")).toBe(defaultInput);
      const input = keybindingFromKeyboardEvent(pressed, "MacIntel", { layoutCharacter: true });
      expect(input).toBe(expected);
      assert(input);
      const shortcut = parseKeybindingShortcut(input);
      assert(shortcut);
      expect(
        resolveShortcutCommand(pressed, [{ command: "chat.new", shortcut }], {
          platform: "MacIntel",
        }),
      ).toBe("chat.new");
    }
  });

  it("captures Latin layout keys instead of their punctuation position", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "m",
          code: "Semicolon",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        "MacIntel",
      ),
    ).toBe("mod+m");
  });

  it("serializes shortcuts and when expressions for upserts", () => {
    expect(
      shortcutToKeybindingInput({
        key: " ",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe("mod+alt+space");

    expect(
      whenAstToExpression({
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      }),
    ).toBe("editorFocus && !terminalFocus");

    expect(parseWhenExpressionDraft("editorFocus && (!terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "or",
          left: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
    const previewOpenDraft = parseWhenExpressionDraft("previewOpen && !previewFocus");
    assert(previewOpenDraft.ok);
    expect(unknownWhenVariables(previewOpenDraft.value)).toEqual([]);
    expect(buildWhenVariableOptions()).toContain("previewOpen");
    expect(parseWhenExpressionDraft("editorFocus &&")).toEqual({
      ok: false,
      message: "Use variables with !, &&, ||, and parentheses.",
    });

    expect(parseWhenExpressionDraft("!(terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "not",
        node: {
          type: "or",
          left: { type: "identifier", name: "terminalFocus" },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
  });

  it("reports conflicting shortcuts that share an active when context", () => {
    const rows = buildKeybindingRows([
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.newLocal",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] satisfies ResolvedKeybindingsConfig);

    expect(rows[0]?.conflicts).toEqual(["Chat: New Local"]);
    const disabledRows = buildKeybindingRows([
      rows[0]!.binding,
      { ...rows[1]!.binding, whenAst: { type: "identifier", name: "false" } },
    ]);
    expect(disabledRows.map((row) => row.conflicts)).toEqual([[], []]);

    expect(
      keybindingConflictLabels(rows, {
        rowId: rows[0]?.id ?? "",
        key: "mod+n",
        when: "",
      }),
    ).toEqual(["Chat: New Local"]);
  });

  it.each([
    { platform: "Linux x86_64", ctrl: ["Chat: New"], meta: [] },
    { platform: "Win32", ctrl: ["Chat: New"], meta: [] },
    { platform: "MacIntel", ctrl: [], meta: ["Chat: New"] },
  ])("resolves mod to the $platform modifier when reporting conflicts", (expected) => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+k" },
        { command: "chat.newLocal", key: "ctrl+k" },
        { command: "thread.copyReference", key: "meta+k" },
      ]),
      expected.platform,
    );
    const conflictsFor = (key: string) => rows.find((row) => row.key === key)?.conflicts;

    expect(conflictsFor("ctrl+k")).toEqual(expected.ctrl);
    expect(conflictsFor("meta+k")).toEqual(expected.meta);
    expect(
      keybindingConflictLabels(rows, { rowId: "new", key: "ctrl+k", when: "" }, expected.platform),
    ).toEqual(["Chat: New Local", ...expected.ctrl].toSorted());
  });

  it("keeps mod and ctrl shortcuts apart when their when contexts differ", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+k", when: "!terminalFocus" },
        { command: "chat.newLocal", key: "ctrl+k", when: "terminalFocus" },
      ]),
      "Linux x86_64",
    );

    expect(rows.map((row) => row.conflicts)).toEqual([[], []]);
  });

  it("uses an explicit Silan allowlist that keeps core shortcuts and hides T3 IDE commands", () => {
    for (const allowed of [
      "silan.open",
      "silan.new",
      "commandPalette.toggle",
      "sidebar.toggle",
      "rightPanel.toggle",
      "rightPanel.toggleMaximized",
      "rightPanel.close",
      "navigation.back",
      "navigation.forward",
      "workspace.focusNext",
      "workspace.focusPrevious",
      "composer.sendAlternate",
      "thread.stop",
      "thread.regenerateTitle",
      "appearance.cycle",
      "usage.open",
    ] as const satisfies ReadonlyArray<KeybindingCommand>) {
      expect(isSilanVisibleKeybindingCommand(allowed), allowed).toBe(true);
    }

    for (const hidden of [
      "rightPanel.new",
      "threadPanel.toggle",
      "chat.find",
      "chat.newWithoutProject",
      "composer.stash",
      "composer.effort",
      "composer.increaseEffort",
      "composer.decreaseEffort",
      "composer.dictation",
      "composer.workspace",
      "composer.cycleHost",
      "modelPicker.toggle",
      "modelPicker.previousProvider",
      "modelPicker.nextProvider",
      "thread.steerQueuedMessage",
      "thread.editQueuedMessage",
      "thread.previous",
      "thread.next",
      "thread.settle",
      "thread.pin",
      "thread.undo",
      "terminal.toggle",
      "terminal.split",
      "terminal.splitVertical",
      "terminal.new",
      "terminal.close",
      "filePicker.toggle",
      "projectSearch.toggle",
      "editor.openFavorite",
      "view.reopenClosed",
      "preview.toggle",
      "preview.refresh",
      "preview.zoomIn",
      "preview.zoomOut",
      "preview.resetZoom",
      "preview.focusUrl",
      "preview.find",
      "diff.toggle",
      "pullRequest.copyNumber",
      "thread.copyReference",
      "composer.sendBackground",
      "composer.sendAndNewThread",
      "composer.previousWorktree",
      "composer.branch",
      "composer.host",
      "composer.mode",
      "chat.new",
      "chat.newLocal",
      "theme.select",
      "themeEditor.toggle",
      "thread.jump.1",
      "modelPicker.jump.1",
      "usage.period.day",
      "script.test.run",
    ] as const satisfies ReadonlyArray<KeybindingCommand>) {
      expect(isSilanVisibleKeybindingCommand(hidden), hidden).toBe(false);
    }

    const visibleStatic = STATIC_KEYBINDING_COMMANDS.filter(isSilanVisibleKeybindingCommand);
    expect(visibleStatic.length).toBeLessThanOrEqual(20);
    expect(
      visibleStatic.filter((cmd) =>
        /^(?:terminal|preview|diff|pullRequest|filePicker|projectSearch|editor|view|threadPanel|chat|modelPicker|theme|themeEditor|script)\./.test(
          cmd,
        ),
      ),
    ).toEqual([]);

    const mixedBindings = compileResolvedKeybindingsConfig([
      { command: "commandPalette.toggle", key: "mod+k" },
      { command: "terminal.toggle", key: "mod+j" },
      { command: "diff.toggle", key: "mod+d" },
      { command: "pullRequest.copyNumber", key: "mod+shift+c" },
      { command: "filePicker.toggle", key: "mod+p" },
      { command: "projectSearch.toggle", key: "mod+shift+f" },
      { command: "preview.toggle", key: "mod+shift+b" },
      { command: "composer.previousWorktree", key: "mod+shift+w" },
      { command: "composer.sendBackground", key: "mod+shift+enter" },
    ]);
    const commandOptions = buildKeybindingCommandOptions(mixedBindings);
    expect(commandOptions).toContain("commandPalette.toggle");
    expect(commandOptions).not.toContain("terminal.toggle");
    expect(commandOptions).not.toContain("diff.toggle");
    expect(commandOptions).not.toContain("pullRequest.copyNumber");
    expect(commandOptions).not.toContain("filePicker.toggle");
    expect(commandOptions).not.toContain("projectSearch.toggle");
    expect(commandOptions).not.toContain("preview.toggle");
    expect(commandOptions).not.toContain("composer.previousWorktree");
    expect(commandOptions).not.toContain("composer.sendBackground");
  });

  it.each([
    [undefined, "Always"],
    ["!terminalFocus", "Not typing in the terminal"],
    ["composerFocus && turnRunning", "Typing in the message box, and a reply is in progress"],
    ["terminalFocus || previewFocus", "Typing in the terminal, or using the preview"],
    ["!(terminalFocus && previewOpen)", "Not when typing in the terminal, and preview is open"],
    ["customFlag", "“customFlag” is on"],
    ["false", "Never"],
  ])("describes %j in plain words for the shortcut table", (expression, expected) => {
    const node = expression === undefined ? undefined : parseKeybindingWhenExpression(expression);
    const described = describeWhenExpression(node ?? undefined);
    expect(described).toBe(expected);
    expect(described).not.toMatch(/&&|\|\||!/);
  });
});

