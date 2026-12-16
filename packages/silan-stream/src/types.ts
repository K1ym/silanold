/** Mirrors `SilanStreamBlockKind` in `@t3tools/contracts/silan/streamBlocks`. */
export type SilanStreamBlockKind =
  | "PromptCard"
  | "CompareTable"
  | "InlineActionRow"
  | "ArtifactCard"
  | "ReentryBriefCard";

export interface SilanCompiledBlock {
  readonly kind: SilanStreamBlockKind;
  /** Props with sub-components flattened to plain objects, nulls dropped, and `$variables` at their defaults. */
  readonly props: Readonly<Record<string, unknown>>;
  /** Prop name → the `$variable` it reads, so a surface can switch it locally without the model. */
  readonly bindings: Readonly<Record<string, string>>;
  /** Declared `$variable` defaults. */
  readonly state: Readonly<Record<string, unknown>>;
}

export type SilanOpenUiSegment =
  | { readonly kind: "prose"; readonly text: string }
  | { readonly kind: "block"; readonly block: SilanCompiledBlock }
  /** A fence still streaming: surfaces reserve the card's height instead of showing DSL. */
  | { readonly kind: "pending"; readonly kindHint: SilanStreamBlockKind | null };

export interface SilanCompiledReply {
  readonly segments: ReadonlyArray<SilanOpenUiSegment>;
  /** The one card this reply renders, if any. */
  readonly cardKind: SilanStreamBlockKind | null;
  /** Extra cards the one-card guardrail turned into prose. */
  readonly degradedKinds: ReadonlyArray<SilanStreamBlockKind>;
  /** Fences that did not compile and fell back to prose. */
  readonly malformedCount: number;
}
