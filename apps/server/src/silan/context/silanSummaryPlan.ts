import { SilanMessageId } from "@t3tools/contracts/silan/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  appendAttachmentMarkers,
  formatAttachmentsAsMarkers,
} from "../foundation/SilanAttachments.ts";
import type {
  SilanAnchor,
  SilanCheckpoint,
  SilanContextTurn,
} from "../foundation/SilanRunStore.ts";

import { defaultSilanPrompts } from "./SilanPrompts.ts";
import { contextReply, turnMessages } from "./silanContextModel.ts";
import {
  bytes,
  estimateSilanExchange,
  estimateSilanInput,
  estimateSilanText,
  SILAN_DEFAULT_WINDOW,
  silanAnchorBudget,
  silanBaseBudget,
  silanContextOutputReserve,
  SUMMARY_OUTPUT_TOKENS,
  utf8Prefix,
  utf8Suffix,
} from "./silanEstimates.ts";

const Summary = Schema.fromJsonString(
  Schema.Struct({
    anchors: Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["decision", "correction", "openQuestion"]),
        text: Schema.NonEmptyString.check(Schema.isMaxLength(280)),
        messageIds: Schema.Array(SilanMessageId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(4),
        ),
      }),
    ).check(Schema.isMaxLength(10)),
  }),
);
const parseSummary = Schema.decodeUnknownOption(Summary);
// Models often wrap the requested JSON in one ```json (or bare) fence; unwrap a
// single layer and tolerate surrounding whitespace. Everything else is invalid.
const decodeSummary = (output: string) => {
  const trimmed = output.trim();
  const unwrapped = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```$/.exec(trimmed)?.[1];
  return parseSummary((unwrapped ?? trimmed).trim());
};

function boundedAnchors(anchors: ReadonlyArray<SilanAnchor>, anchorBudget: number) {
  const kept: SilanAnchor[] = [];
  for (const anchor of anchors) {
    if (estimateSilanText(JSON.stringify([...kept, anchor])) <= anchorBudget) kept.push(anchor);
  }
  return kept;
}

function fitFirstSummaryEvidence<
  E extends { readonly input: string; readonly reply: string | null },
>(evidence: E, allowInputExcerpt: boolean, fits: (candidate: E) => boolean): E | undefined {
  if (fits(evidence)) return evidence;
  if (evidence.reply !== null && fits({ ...evidence, reply: null })) {
    const marker = "\n[… assistant reply truncated …]";
    let low = 0;
    let high = bytes(evidence.reply);
    let best: E = { ...evidence, reply: null };
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const prefix = utf8Prefix(evidence.reply, mid);
      const candidate = {
        ...evidence,
        reply: prefix.length > 0 ? `${prefix}${marker}` : null,
      };
      if (fits(candidate)) {
        best = candidate;
        low = mid + 1;
      } else high = mid - 1;
    }
    return best;
  }
  if (!allowInputExcerpt) return undefined;
  const separator = "\n[… middle text omitted …]\n";
  const totalBytes = bytes(evidence.input);
  let low = 2;
  let high = totalBytes;
  let best: E | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const half = Math.floor(mid / 2);
    const head = utf8Prefix(evidence.input, half);
    const tail = utf8Suffix(evidence.input, mid - half);
    const candidate = { ...evidence, input: `${head}${separator}${tail}`, reply: null };
    if (fits(candidate)) {
      if (head.length > 0 || tail.length > 0) best = candidate;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

export function planSilanSummary(
  checkpoint: SilanCheckpoint | undefined,
  candidates: ReadonlyArray<SilanContextTurn>,
  window = SILAN_DEFAULT_WINDOW,
  compaction = defaultSilanPrompts.compaction,
  maxOutputTokens?: number,
  policyEvidence: ReadonlySet<SilanMessageId> = new Set(),
) {
  const previous = (checkpoint?.anchors ?? []).filter(({ sources }) =>
    sources.every(({ messageId }) => !policyEvidence.has(messageId)),
  );
  const sources: SilanContextTurn[] = [];
  const dialogue: Array<{
    messageId: SilanMessageId;
    revision: number;
    input: string;
    reply: string | null;
  }> = [];
  const messages = (turns: typeof dialogue) => [
    compaction,
    { role: "user", content: JSON.stringify({ previous, turns }) } as const,
  ];
  const base = silanBaseBudget(window, maxOutputTokens);
  const anchorBudget = silanAnchorBudget(window);
  const summaryBudget =
    window - Math.min(SUMMARY_OUTPUT_TOKENS, silanContextOutputReserve(window, maxOutputTokens));
  // Compact the oldest complete prefix, aiming to free the 75% to 50% gap and anchor space.
  const target = base * (0.75 - 0.5) + anchorBudget;
  let sourceSize = 0;
  for (const turn of candidates) {
    const { messageId, revision } = turn;
    const input = turn.attachments?.length
      ? appendAttachmentMarkers(turn.input, formatAttachmentsAsMarkers(turn.attachments))
      : turn.input;
    const rawEvidence = { messageId, revision, input, reply: contextReply(turn) };
    const evidence =
      dialogue.length === 0
        ? fitFirstSummaryEvidence(
            rawEvidence,
            candidates.length > 1,
            (candidate) => estimateSilanInput(messages([candidate])) <= summaryBudget,
          )
        : estimateSilanInput(messages([...dialogue, rawEvidence])) <= summaryBudget
          ? rawEvidence
          : undefined;
    if (!evidence) break;
    sources.push(turn);
    dialogue.push(evidence);
    sourceSize += estimateSilanExchange(turnMessages(turn));
    if (sourceSize >= target) break;
  }

  const last = sources.at(-1);
  if (!last) return undefined;

  const knownSources = new Map(
    [...previous.flatMap((anchor) => anchor.sources), ...sources].map((source) => [
      source.messageId,
      { messageId: source.messageId, revision: source.revision },
    ]),
  );
  const positions = new Map(sources.map(({ messageId, ordinal }) => [messageId, ordinal]));
  return {
    messages: messages(dialogue),
    previous: checkpoint?.through ?? 0,
    through: last.ordinal,
    sources,
    anchors: (
      output: string,
    ):
      | { readonly anchors: ReadonlyArray<SilanAnchor> }
      | { readonly reason: "invalidOutput" | "noAnchors" } => {
      const parsed = decodeSummary(output);
      if (Option.isNone(parsed)) return { reason: "invalidOutput" };
      const fresh: Array<{ anchor: SilanAnchor; ordinal: number }> = [];
      let droppedPolicyEvidence = false;
      for (const { kind, text, messageIds } of parsed.value.anchors) {
        if (messageIds.some((id) => policyEvidence.has(id))) {
          droppedPolicyEvidence = true;
          continue;
        }
        const references = messageIds.flatMap((id) => {
          const found = knownSources.get(id);
          return found ? [found] : [];
        });
        if (references.length !== messageIds.length) return { reason: "invalidOutput" };
        const ordinal = Math.max(0, ...messageIds.map((id) => positions.get(id) ?? 0));
        if (ordinal > 0) fresh.push({ anchor: { kind, text, sources: references }, ordinal });
      }
      if (fresh.length === 0) {
        return droppedPolicyEvidence ? { anchors: previous } : { reason: "noAnchors" };
      }
      const newest = fresh.sort((a, b) => b.ordinal - a.ordinal).map(({ anchor }) => anchor);
      const ordered = [
        ...newest.filter(({ kind }) => kind === "correction"),
        ...previous,
        ...newest.filter(({ kind }) => kind !== "correction"),
      ];
      const seen = new Set<string>();
      const anchors = boundedAnchors(
        ordered.filter((anchor) => {
          const key = JSON.stringify(anchor);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
        anchorBudget,
      );
      return anchors.some((anchor) => newest.includes(anchor))
        ? { anchors }
        : { reason: "noAnchors" };
    },
  };
}
