import type { SilanCompiledBlock } from "../types.ts";

/** How long a confirmed card waits, showing its receipt and Undo, before it acts. */
export const SILAN_RECEIPT_UNDO_WINDOW_MS = 5_000;

/**
 * - `open`: waiting for the user.
 * - `grace`: confirmed; the receipt shows Undo and nothing has been dispatched yet.
 * - `committed`: dispatched; the receipt stays.
 * - `dismissed`: declined locally; Undo reopens it.
 */
export type SilanInlineCardPhase = "open" | "grace" | "committed" | "dismissed";

export interface SilanInlineCardState {
  /** Local `$variables`; switching them never calls the model. */
  readonly variables: Readonly<Record<string, unknown>>;
  readonly selectedId: string | null;
  readonly phase: SilanInlineCardPhase;
}

export type SilanInlineCardAction =
  | { readonly type: "setVariable"; readonly name: string; readonly value: unknown }
  | { readonly type: "select"; readonly id: string }
  | { readonly type: "confirm"; readonly id?: string | undefined }
  | { readonly type: "dismiss" }
  | { readonly type: "undo" }
  | { readonly type: "commit" };

export function createInlineCardState(block: SilanCompiledBlock): SilanInlineCardState {
  return { variables: block.state, selectedId: null, phase: "open" };
}

export function applyInlineCardAction(
  state: SilanInlineCardState,
  action: SilanInlineCardAction,
): SilanInlineCardState {
  switch (action.type) {
    case "setVariable":
      if (state.phase !== "open" || state.variables[action.name] === action.value) return state;
      return { ...state, variables: { ...state.variables, [action.name]: action.value } };
    case "select":
      if (state.phase !== "open" || state.selectedId === action.id) return state;
      return { ...state, selectedId: action.id };
    case "confirm":
      if (state.phase !== "open") return state;
      return { ...state, phase: "grace", selectedId: action.id ?? state.selectedId };
    case "dismiss":
      return state.phase === "open" ? { ...state, phase: "dismissed" } : state;
    case "undo":
      return state.phase === "grace" || state.phase === "dismissed"
        ? { ...state, phase: "open" }
        : state;
    case "commit":
      return state.phase === "grace" ? { ...state, phase: "committed" } : state;
  }
}

/** A prop's current value: its bound `$variable` when it has one, else the compiled prop. */
function resolveBoundProp(
  block: SilanCompiledBlock,
  variables: Readonly<Record<string, unknown>>,
  prop: string,
): unknown {
  const binding = block.bindings[prop];
  if (binding !== undefined && variables[binding] !== undefined) return variables[binding];
  return block.props[prop];
}

export interface SilanPromptVariant {
  readonly id: string;
  readonly label: string;
  readonly preview: string;
}

/** The PromptCard variant on screen: the bound selection, else the first variant. */
export function resolvePromptVariant(
  block: SilanCompiledBlock,
  variables: Readonly<Record<string, unknown>>,
): SilanPromptVariant | null {
  const raw = block.props["variants"];
  const variants = Array.isArray(raw)
    ? raw.filter(
        (item): item is SilanPromptVariant =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as SilanPromptVariant).id === "string" &&
          typeof (item as SilanPromptVariant).preview === "string",
      )
    : [];
  const selected = resolveBoundProp(block, variables, "variant");
  return variants.find((variant) => variant.id === selected) ?? variants[0] ?? null;
}

/** The `$variable` a PromptCard's variant tabs write; null only when it has no variants. */
export function promptVariantBinding(block: SilanCompiledBlock): string | null {
  return block.bindings["variant"] ?? null;
}
