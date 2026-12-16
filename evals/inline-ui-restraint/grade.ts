import {
  applyInlineCardAction,
  compileAssistantReply,
  createInlineCardState,
  promptVariantBinding,
  resolvePromptVariant,
  type SilanCompiledBlock,
} from "../../packages/silan-stream/src/headless.ts";
import { shouldInjectInlineUiGuidance } from "../../apps/server/src/silan/context/silanInlineUiGuidance.ts";
import type { Case } from "./cases.ts";

export interface Grade {
  readonly pass: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly fenceCount: number;
  readonly cardKind: string | null;
}

const FENCE_OPENERS = /^ {0,3}(?:`{3,}|~{3,})[ \t]*openui[ \t]*$|^\s*<openui>\s*$/gimu;

/** Card attempts the model wrote, valid or not; the guardrail must never be what saves a reply. */
export function countOpenUiFences(reply: string): number {
  return reply.match(FENCE_OPENERS)?.length ?? 0;
}

/** Switching the bound `$variable` changes the preview locally, with no model call involved. */
export function variantsSwitchLocally(block: SilanCompiledBlock): boolean {
  const binding = promptVariantBinding(block);
  const variants = Array.isArray(block.props["variants"]) ? block.props["variants"] : [];
  if (!binding || variants.length < 2) return false;
  const initial = createInlineCardState(block);
  const before = resolvePromptVariant(block, initial.variables);
  const other = variants
    .map((variant) => (variant as { id?: unknown }).id)
    .find((id) => typeof id === "string" && id !== before?.id);
  if (typeof other !== "string") return false;
  const switched = applyInlineCardAction(initial, {
    type: "setVariable",
    name: binding,
    value: other,
  });
  const after = resolvePromptVariant(block, switched.variables);
  return after?.id === other && after.preview !== before?.preview;
}

export function gradeReply(fixture: Case, reply: string): Grade {
  const reasons: string[] = [];
  const fenceCount = countOpenUiFences(reply);
  const compiled = compileAssistantReply(reply);
  const block = compiled.segments.find((segment) => segment.kind === "block");
  const cardKind = compiled.cardKind;

  if (fixture.expect.kind === "prose") {
    if (fenceCount > 0)
      reasons.push(`emitted ${fenceCount} OpenUI block(s) where prose was enough`);
    return { pass: reasons.length === 0, reasons, fenceCount, cardKind };
  }

  if (fenceCount === 0) reasons.push("no card");
  if (fenceCount > 1) reasons.push(`emitted ${fenceCount} cards; at most 1 is allowed`);
  if (compiled.malformedCount > 0)
    reasons.push(`${compiled.malformedCount} block(s) did not compile`);
  if (cardKind !== null && !fixture.expect.cardKinds.includes(cardKind)) {
    reasons.push(`card ${cardKind}, expected ${fixture.expect.cardKinds.join(" or ")}`);
  }
  if (block?.kind === "block") {
    if (fixture.expect.variants && !variantsSwitchLocally(block.block)) {
      reasons.push("PromptCard lacks two locally switchable $variable variants");
    }
    if (fixture.expect.preferenceSummary && block.block.kind === "CompareTable") {
      const options = Array.isArray(block.block.props["options"])
        ? block.block.props["options"]
        : [];
      const missing = options.filter(
        (option) =>
          typeof (option as { preferenceSummary?: unknown }).preferenceSummary !== "string",
      );
      if (missing.length > 0)
        reasons.push(`${missing.length} CompareTable option(s) lack a preferenceSummary`);
    }
  }
  return { pass: reasons.length === 0, reasons, fenceCount, cardKind };
}

/** Cases whose gate decision no longer matches what the case was written for. */
export function gateMismatches(fixtures: ReadonlyArray<Case>): ReadonlyArray<string> {
  return fixtures
    .filter((fixture) => shouldInjectInlineUiGuidance({ input: fixture.input }) !== fixture.gated)
    .map((fixture) => fixture.id);
}

export interface CaseSummary {
  readonly id: string;
  readonly expect: "prose" | "card";
  readonly samples: number;
  readonly failures: number;
  /** A case fails when half or more of its samples fail. */
  readonly pass: boolean;
}

export function summarizeCase(fixture: Case, grades: ReadonlyArray<Grade>): CaseSummary {
  const failures = grades.filter((grade) => !grade.pass).length;
  return {
    id: fixture.id,
    expect: fixture.expect.kind,
    samples: grades.length,
    failures,
    pass: grades.length > 0 && failures * 2 < grades.length,
  };
}
