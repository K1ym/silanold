import type {
  SilanBlindReviewRound1Entry,
  SilanBlindReviewRound2Entry,
  SilanBlindReviewSubject,
} from "@t3tools/contracts/silan/bots";

import { formatSubjectBlock, joinSections } from "./workBlindReview.ts";

export function buildModeratorSynthesisPrompt(input: {
  readonly moderatorName: string;
  readonly moderatorInstructions?: string | undefined;
  readonly groupTitle: string;
  readonly groupGoal: string | null;
  readonly subject: SilanBlindReviewSubject;
  readonly round1Entries: ReadonlyArray<{
    readonly botName: string;
    readonly status: SilanBlindReviewRound1Entry["status"];
    readonly content?: string | undefined;
    readonly abstainReason?: string | undefined;
  }>;
  readonly round2Entries: ReadonlyArray<{
    readonly botName: string;
    readonly status: SilanBlindReviewRound2Entry["status"];
    readonly critique?: string | undefined;
    readonly abstainReason?: string | undefined;
  }>;
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  const renderRound = (
    entries: ReadonlyArray<{
      readonly botName: string;
      readonly status: string;
      readonly body?: string | undefined;
      readonly abstainReason?: string | undefined;
    }>,
  ) =>
    entries
      .map((e) =>
        e.status === "abstained"
          ? `- ${e.botName}: [Abstained${e.abstainReason ? `: ${e.abstainReason}` : ""}]`
          : `### ${e.botName}\n${e.body ?? ""}`,
      )
      .join("\n\n");
  return {
    systemPrompt: joinSections([
      `You are ${input.moderatorName}, the moderator concluding a strict 2-round blind review in Group "${input.groupTitle}".`,
      input.moderatorInstructions?.trim()
        ? `Moderator guidance:\n${input.moderatorInstructions.trim()}`
        : null,
      [
        "Conclude the review now. Do NOT schedule a 3rd round.",
        "Synthesize both rounds into a single JSON object (no commentary outside JSON):",
        '{"summary":"...","consensusItems":["..."],"resolvedItems":["..."],"needsOwnerDecision":null|{"summary":"...","options":[{"id":"opt-a","label":"...","rationale":"..."},{"id":"opt-b","label":"...","rationale":"..."}]}}',
        "Only include needsOwnerDecision when reviewers hold a real unresolved preference divergence.",
      ].join("\n"),
    ]),
    userPrompt: joinSections([
      input.groupGoal ? `Group goal: ${input.groupGoal}` : null,
      formatSubjectBlock(input.subject),
      `Round 1 (Unsealed Independent Reviews):\n\n${renderRound(
        input.round1Entries.map((e) => ({ ...e, body: e.content })),
      )}`,
      `Round 2 (Cross-Critiques):\n\n${renderRound(
        input.round2Entries.map((e) => ({ ...e, body: e.critique })),
      )}`,
      "Output the structured JSON synthesis verdict now.",
    ]),
  };
}
