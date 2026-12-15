import type { MetacogPreflight } from "@silan/drivers";
import type { ScoredTensionNomination, SituationFrame, SourceRecord } from "@silan/mind";
import type {
  SilanCandidateCardInput,
  SilanEditorialShiftInput,
  SilanLinkBookmarkInput,
  SilanTurnCompileInput,
} from "@silan/stream/headless";

import type { S2ToolSideEffects } from "./NativeToolLoop.ts";
import type { PlaybookRecord } from "./RuntimeTypes.ts";

export type InStreamControlCommand =
  | { readonly kind: "stop" }
  | { readonly kind: "abandon_matter" }
  | { readonly kind: "retract_source"; readonly targetQuery: string }
  | { readonly kind: "delete_memory"; readonly targetQuery: string };

function cleanTargetToken(raw: string): string {
  return raw
    .trim()
    .replace(/^[：:]+/u, "")
    .trim()
    .replace(/^[《「『"'“‘]+|[》」』"'”’。！!？?]+$/gu, "")
    .trim();
}

export function parseInStreamControl(rawText: string): InStreamControlCommand | null {
  const trimmed = rawText.trim();
  if (trimmed === "停" || /^停[!！。]?$/u.test(trimmed)) {
    return { kind: "stop" };
  }
  if (trimmed === "算了" || /^算了[!！。]?$/u.test(trimmed)) {
    return { kind: "abandon_matter" };
  }
  const retractMatch = /^别再?用(?:\s+|[：:]|[《「『"'“‘])?(.+)$/u.exec(trimmed);
  if (retractMatch?.[1] !== undefined) {
    const targetQuery = cleanTargetToken(retractMatch[1]);
    if (targetQuery.length > 0) {
      return { kind: "retract_source", targetQuery };
    }
  }
  const deleteMatch = /^删掉(?:\s+|[：:]|[《「『"'“‘])?(.+)$/u.exec(trimmed);
  if (deleteMatch?.[1] !== undefined) {
    const targetQuery = cleanTargetToken(deleteMatch[1]);
    if (targetQuery.length > 0) {
      return { kind: "delete_memory", targetQuery };
    }
  }
  return null;
}

const MAX_PREFIX_BYTES = 1536;

export function formatSituationFramePrefix(frame: SituationFrame): string {
  const focusLine =
    frame.focus.length > 0
      ? `聚焦:${frame.focus.map((f) => `${f.title}(${f.heat.toFixed(2)})`).join("; ")}`
      : "聚焦:无";
  const dueLine =
    frame.due.length > 0
      ? `临近:${frame.due.map((d) => `${d.title}${d.overdue ? "[逾]" : ""}`).join("; ")}`
      : "";
  const overrideLine = frame.statedOverride ? `主体口径:${frame.statedOverride}` : "";
  const narrative = frame.narrative3Lines.join(" / ");
  const lines = [
    "<situation_frame>",
    overrideLine,
    focusLine,
    dueLine,
    `偏移:${frame.driftScore}`,
    narrative,
    "</situation_frame>",
  ].filter((line) => line.length > 0);

  let joined = lines.join("\n");
  while (Buffer.byteLength(joined, "utf8") > MAX_PREFIX_BYTES && joined.length > 64) {
    joined = `${joined.slice(0, Math.max(48, joined.length - 48))}\n</situation_frame>`;
  }
  return joined;
}

export interface VerifiedCrossDomainAnalogy {
  readonly nomination: ScoredTensionNomination;
  readonly roleMappingSummary: string;
  readonly derivedProbe: string;
}

export function verifyCrossDomainRoleMapping(
  nomination: ScoredTensionNomination,
  queryText: string,
): VerifiedCrossDomainAnalogy | null {
  const { card } = nomination;
  if (card.roles.length === 0) return null;
  const firstEdge = card.edges[0];
  const fragilePremise = card.premises.find((p) => p.fragility >= 0.5);
  if (firstEdge === undefined && fragilePremise === undefined) {
    return null;
  }

  const candidateQuestion = card.openQuestions.find((q) => q.trim().length > 0);
  const derivedProbe =
    candidateQuestion !== undefined
      ? `新检验问题：${candidateQuestion.trim()}`
      : fragilePremise !== undefined
        ? `脆弱前提反例核查：${fragilePremise.text} (脆弱度 ${fragilePremise.fragility})`
        : "";

  if (derivedProbe.length === 0) return null;
  const normalizedQuery = queryText.toLowerCase();
  const rawProbeCore = (candidateQuestion ?? fragilePremise?.text ?? "").trim().toLowerCase();
  if (rawProbeCore.length > 0 && normalizedQuery.includes(rawProbeCore)) {
    return null;
  }

  const roleSummary = card.roles.map((r) => `${r.id}=${r.role}`).join(", ");
  const edgeSummary = firstEdge
    ? ` [${firstEdge.from} -(${firstEdge.relation})-> ${firstEdge.to}]`
    : "";

  return {
    nomination,
    roleMappingSummary: `${roleSummary}${edgeSummary}`,
    derivedProbe,
  };
}

export function renderRuntimeContextAddendum(input: {
  readonly analogies: ReadonlyArray<VerifiedCrossDomainAnalogy>;
  readonly playbooks: ReadonlyArray<PlaybookRecord>;
  readonly citedSources: ReadonlyArray<MetacogPreflight.CitedSourceSnippet>;
}): string | undefined {
  const sections: string[] = [];

  if (input.playbooks.length > 0) {
    const primary = input.playbooks[0];
    if (primary !== undefined) {
      sections.push(
        `<active_playbook id="${primary.playbookId}" title="${primary.title}">\n步骤：${primary.procedureSteps.join(" -> ")}\n交付栏位：${primary.deliveryRubric}\n</active_playbook>`,
      );
    }
  }

  if (input.analogies.length > 0) {
    const items = input.analogies.map(
      (item) =>
        `- [${item.nomination.card.predicates.join(",")}] 结构:${item.nomination.card.abstract}\n  映射:${item.roleMappingSummary}\n  ${item.derivedProbe}`,
    );
    sections.push(`<cross_domain_tensions>\n${items.join("\n")}\n</cross_domain_tensions>`);
  }

  if (input.citedSources.length > 0) {
    const excerpts = input.citedSources.map((src) => `[${src.sourceId}] ${src.excerpt}`);
    sections.push(`<grounded_sources>\n${excerpts.join("\n")}\n</grounded_sources>`);
  }

  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

export function toCitedSourceSnippet(source: SourceRecord): MetacogPreflight.CitedSourceSnippet {
  return {
    sourceId: source.sourceId,
    excerpt: source.content.slice(0, 600),
  };
}

export function buildTurnCompileInput(input: {
  readonly turnId?: string | undefined;
  readonly leadingHeader?: string | undefined;
  readonly prose: string;
  readonly bookmark: SilanLinkBookmarkInput | null;
  readonly sideEffects: S2ToolSideEffects;
  readonly groundedSources: ReadonlyArray<SourceRecord>;
  readonly candidateCards?: ReadonlyArray<SilanCandidateCardInput> | undefined;
  readonly editorialShift?: SilanEditorialShiftInput | undefined;
}): SilanTurnCompileInput {
  const candidates: SilanCandidateCardInput[] = [...(input.candidateCards ?? [])];

  const firstStaged = input.sideEffects.stagedOutlets[0];
  if (firstStaged !== undefined) {
    candidates.push({
      kind: "ProjectPulseSlip",
      slipId: firstStaged.stagedId,
      tiles: [
        {
          label: "渠道与对象",
          value: `${firstStaged.channel} -> ${firstStaged.target}`,
          status: "待放行",
          tone: "neutral",
        },
        {
          label: "实时基线摘要",
          value: firstStaged.baseline.worldDigest.slice(0, 10),
          status: "已锁定快照",
          tone: "ok",
        },
      ],
      draftTitle: firstStaged.draftTitle,
      calmDraft: firstStaged.calmDraft,
      softDraft: firstStaged.softDraft,
      actionLabel: "确认放行",
      receiptText: "已通过实时基线对账并送出",
    });
  }

  const firstPatch = input.sideEffects.canvasPatches[0];
  if (firstPatch !== undefined) {
    const excerpt =
      firstPatch.result.status === "margin_proposal"
        ? firstPatch.result.proposal.proposedContent.slice(0, 140)
        : firstPatch.result.content.slice(0, 140);
    const kicker =
      firstPatch.result.status === "margin_proposal"
        ? "已留置 2px 矿物赭页边对照"
        : `已原位修订至 v${firstPatch.result.docRevision}`;
    candidates.push({
      kind: "ManuscriptFolioCard",
      folioId: firstPatch.result.patchId,
      title: firstPatch.docTitle,
      kicker,
      excerpt,
    });
  }

  if (input.editorialShift !== undefined) {
    candidates.push({ ...input.editorialShift, kind: "EditorialShift" });
  }

  const pills: string[] = [];
  const excerpts: string[] = [];
  for (const src of input.groundedSources) {
    if (src.author === "user" && src.kind === "utterance") continue;
    const label = src.title.trim().length > 0 ? src.title.trim() : src.sourceId;
    if (!pills.includes(label)) {
      pills.push(label);
      excerpts.push(src.content.slice(0, 180));
    }
  }

  return {
    id: input.turnId,
    ...(input.leadingHeader === undefined ? {} : { leadingHeader: input.leadingHeader }),
    prose: input.prose,
    ...(input.bookmark === null ? {} : { bookmarks: [input.bookmark] }),
    ...(candidates.length === 0 ? {} : { cards: candidates }),
    ...(pills.length === 0 ? {} : { sources: { pills, excerpts } }),
  };
}
