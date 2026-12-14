import type { MindSqliteHandle } from "./database.ts";
import { SilanMindNotFoundError, SilanMindValidationError } from "./errors.ts";
import {
  charNgrams,
  clamp01,
  cosineSimilarity,
  diceSimilarity,
  domainTokens,
  extractSurfaceNounTokens,
  jaccardSimilarity,
  recallByFtsAndCitations,
  roleGraphFeatures,
} from "./recall.ts";
import type {
  PredicateRegistryEntry,
  RecordTensionCardInput,
  ScoredTensionNomination,
  TensionCard,
  TensionEdge,
  TensionNominationOptions,
  TensionNominationQuery,
  TensionNominationResult,
  TensionPremise,
  TensionRole,
} from "./schema.ts";

export { recallByFtsAndCitations } from "./recall.ts";

interface TensionCardRow {
  readonly card_id: string;
  readonly matter_id: string;
  readonly claim: string;
  readonly source_refs_json: string;
  readonly predicates_json: string;
  readonly proposed_predicates_json: string;
  readonly roles_json: string;
  readonly edges_json: string;
  readonly abstract_text: string;
  readonly embedding_json: string | null;
  readonly premises_json: string;
  readonly open_questions_json: string;
  readonly domain_sig: string;
  readonly created_at: number;
}

export const normalizePredicateName = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");

const mapTensionCardRow = (row: TensionCardRow): TensionCard => ({
  cardId: row.card_id,
  matterId: row.matter_id,
  claim: row.claim,
  sourceRefs: JSON.parse(row.source_refs_json) as ReadonlyArray<string>,
  predicates: JSON.parse(row.predicates_json) as ReadonlyArray<string>,
  proposedPredicates: JSON.parse(row.proposed_predicates_json) as ReadonlyArray<string>,
  roles: JSON.parse(row.roles_json) as ReadonlyArray<TensionRole>,
  edges: JSON.parse(row.edges_json) as ReadonlyArray<TensionEdge>,
  abstract: row.abstract_text,
  embedding:
    row.embedding_json === null ? null : (JSON.parse(row.embedding_json) as ReadonlyArray<number>),
  premises: JSON.parse(row.premises_json) as ReadonlyArray<TensionPremise>,
  openQuestions: JSON.parse(row.open_questions_json) as ReadonlyArray<string>,
  domainSig: row.domain_sig,
  createdAt: row.created_at,
});

const promotePredicateOnPriorCards = (handle: MindSqliteHandle, predicate: string): void => {
  const rows = handle.queryAll<{
    readonly card_id: string;
    readonly predicates_json: string;
    readonly proposed_predicates_json: string;
  }>("SELECT card_id, predicates_json, proposed_predicates_json FROM tension_cards");
  for (const row of rows) {
    const proposed = JSON.parse(row.proposed_predicates_json) as ReadonlyArray<string>;
    if (!proposed.includes(predicate)) continue;
    const formal = JSON.parse(row.predicates_json) as ReadonlyArray<string>;
    const nextFormal = formal.includes(predicate) ? formal : [...formal, predicate];
    const nextProposed = proposed.filter((item) => item !== predicate);
    handle.execute(
      "UPDATE tension_cards SET predicates_json = ?, proposed_predicates_json = ? WHERE card_id = ?",
      JSON.stringify(nextFormal),
      JSON.stringify(nextProposed),
      row.card_id,
    );
  }
};

export const listPredicateRegistry = (
  handle: MindSqliteHandle,
  options?: { readonly status?: "candidate" | "promoted" | undefined },
): ReadonlyArray<PredicateRegistryEntry> => {
  interface PredicateRow {
    readonly predicate: string;
    readonly is_seed: number;
    readonly status: "candidate" | "promoted";
    readonly distinct_matter_count: number;
    readonly promoted_at: number | null;
  }
  const rows =
    options?.status === undefined
      ? handle.queryAll<PredicateRow>("SELECT * FROM predicates_registry ORDER BY predicate ASC")
      : handle.queryAll<PredicateRow>(
          "SELECT * FROM predicates_registry WHERE status = ? ORDER BY predicate ASC",
          options.status,
        );

  return rows.map((row) => ({
    predicate: row.predicate,
    isSeed: row.is_seed === 1,
    status: row.status,
    distinctMatterCount: row.distinct_matter_count,
    promotedAt: row.promoted_at,
  }));
};

export const getTensionCard = (handle: MindSqliteHandle, cardId: string): TensionCard => {
  const row = handle.queryGet<TensionCardRow>(
    "SELECT * FROM tension_cards WHERE card_id = ?",
    cardId,
  );
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "tension_card", entityId: cardId });
  }
  return mapTensionCardRow(row);
};

export const recordTensionCard = (
  handle: MindSqliteHandle,
  input: RecordTensionCardInput,
): TensionCard => {
  if (
    input.matterId.trim().length === 0 ||
    input.claim.trim().length === 0 ||
    input.abstract.trim().length === 0 ||
    input.domainSig.trim().length === 0
  ) {
    throw new SilanMindValidationError({
      operation: "recordTensionCard",
      field: "claimOrAbstract",
    });
  }

  return handle.inTransaction("recordTensionCard", () => {
    const cardId = input.cardId ?? handle.nextId("tc");
    const normalizedPreds = [
      ...new Set(input.predicates.map(normalizePredicateName).filter((p) => p.length > 0)),
    ];
    const formalPredicates: Array<string> = [];
    const proposedPredicates: Array<string> = [];

    for (const predicate of normalizedPreds) {
      const existing = handle.queryGet<{ readonly status: "candidate" | "promoted" }>(
        "SELECT status FROM predicates_registry WHERE predicate = ?",
        predicate,
      );

      if (existing?.status === "promoted") {
        formalPredicates.push(predicate);
        continue;
      }

      handle.execute(
        `INSERT OR IGNORE INTO predicate_matter_occurrences (predicate, matter_id, card_id, created_at)
         VALUES (?, ?, ?, ?)`,
        predicate,
        input.matterId,
        cardId,
        input.atMs,
      );

      const countRow = handle.queryGet<{ readonly cnt: number }>(
        "SELECT COUNT(DISTINCT matter_id) AS cnt FROM predicate_matter_occurrences WHERE predicate = ?",
        predicate,
      );
      const count = countRow?.cnt ?? 1;
      const promoted = count >= 3;

      handle.execute(
        `INSERT INTO predicates_registry
          (predicate, is_seed, status, distinct_matter_count, created_at, promoted_at)
         VALUES (?, 0, ?, ?, ?, ?)
         ON CONFLICT (predicate) DO UPDATE SET
           status = excluded.status,
           distinct_matter_count = excluded.distinct_matter_count,
           promoted_at = COALESCE(predicates_registry.promoted_at, excluded.promoted_at)`,
        predicate,
        promoted ? "promoted" : "candidate",
        count,
        input.atMs,
        promoted ? input.atMs : null,
      );

      if (promoted) {
        formalPredicates.push(predicate);
        promotePredicateOnPriorCards(handle, predicate);
        handle.appendOpLog(
          "predicate_promoted",
          predicate,
          { predicate, distinctMatterCount: count },
          input.atMs,
        );
      } else {
        proposedPredicates.push(predicate);
      }
    }

    const sourceRefs = [...new Set(input.sourceRefs ?? [])];
    const premises = input.premises.map((p) => ({
      text: p.text.trim(),
      fragility: clamp01(p.fragility),
    }));
    const openQuestions = (input.openQuestions ?? [])
      .map((q) => q.trim())
      .filter((q) => q.length > 0);
    const embeddingJson = input.embedding === undefined ? null : JSON.stringify(input.embedding);

    handle.execute(
      `INSERT INTO tension_cards (
        card_id, matter_id, claim, source_refs_json, predicates_json, proposed_predicates_json,
        roles_json, edges_json, abstract_text, embedding_json, premises_json,
        open_questions_json, domain_sig, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      cardId,
      input.matterId,
      input.claim.trim(),
      JSON.stringify(sourceRefs),
      JSON.stringify(formalPredicates),
      JSON.stringify(proposedPredicates),
      JSON.stringify(input.roles),
      JSON.stringify(input.edges),
      input.abstract.trim(),
      embeddingJson,
      JSON.stringify(premises),
      JSON.stringify(openQuestions),
      input.domainSig.trim(),
      input.atMs,
    );

    handle.upsertFts(
      "tension_card",
      cardId,
      input.matterId,
      input.claim.trim(),
      `${input.claim} ${input.abstract} ${formalPredicates.join(" ")}`,
    );

    const card = getTensionCard(handle, cardId);
    handle.appendOpLog("tension_card", cardId, card, input.atMs);
    return card;
  });
};

export const nominateCrossDomainTensions = (
  handle: MindSqliteHandle,
  query: TensionNominationQuery,
  options?: TensionNominationOptions,
): TensionNominationResult => {
  const limit = Math.max(1, Math.min(options?.limit ?? 5, 50));
  const minScore = options?.minScore ?? 0;
  const recallLimit = Math.max(1, Math.min(options?.recallLimit ?? 10, 50));

  const promotedSet = new Set(
    listPredicateRegistry(handle, { status: "promoted" }).map((item) => item.predicate),
  );
  const queryPreds = new Set(
    (query.predicates ?? []).map(normalizePredicateName).filter((pred) => promotedSet.has(pred)),
  );
  const queryGraph = roleGraphFeatures(query.roles ?? [], query.edges ?? []);
  const queryAbstractGrams = charNgrams(query.abstract ?? query.text);
  const querySurfaceNouns = extractSurfaceNounTokens(query.text, query.abstract);
  const queryDomains = domainTokens(query.domainSig);

  const rows =
    query.excludeMatterId === undefined
      ? handle.queryAll<TensionCardRow>("SELECT * FROM tension_cards")
      : handle.queryAll<TensionCardRow>(
          "SELECT * FROM tension_cards WHERE matter_id != ?",
          query.excludeMatterId,
        );

  const scored: Array<ScoredTensionNomination> = [];
  for (const row of rows) {
    const card = mapTensionCardRow(row);
    const predSim = diceSimilarity(queryPreds, new Set(card.predicates));
    const graphSim = diceSimilarity(queryGraph, roleGraphFeatures(card.roles, card.edges));

    const hasQueryPreds = queryPreds.size > 0;
    const hasQueryGraph = queryGraph.size > 0;
    const channel1 =
      hasQueryPreds && hasQueryGraph
        ? 0.65 * predSim + 0.35 * graphSim
        : hasQueryPreds
          ? predSim
          : hasQueryGraph
            ? graphSim
            : 0;

    const ngramSim = diceSimilarity(queryAbstractGrams, charNgrams(card.abstract));
    const vecSim = cosineSimilarity(query.embedding, card.embedding);
    const channel2 = vecSim === null ? ngramSim : 0.6 * vecSim + 0.4 * ngramSim;

    const hasChannel1 = hasQueryPreds || hasQueryGraph;
    const structuralSim = clamp01(
      !hasChannel1
        ? channel2
        : query.abstract !== undefined
          ? 0.6 * channel1 + 0.4 * channel2
          : 0.8 * channel1 + 0.2 * channel2,
    );

    const cardDomains = domainTokens(card.domainSig);
    const domainDistance =
      queryDomains.size > 0 && cardDomains.size > 0
        ? clamp01(1 - jaccardSimilarity(queryDomains, cardDomains))
        : 0;

    const maxFragility =
      card.premises.length === 0
        ? 0
        : Math.max(...card.premises.map((premise) => clamp01(premise.fragility)));

    const cardSurfaceNouns = extractSurfaceNounTokens(card.claim, card.abstract);
    let sharedNouns = 0;
    for (const token of querySurfaceNouns) {
      if (cardSurfaceNouns.has(token)) sharedNouns += 1;
    }
    const denom = Math.min(querySurfaceNouns.size, cardSurfaceNouns.size);
    const nounOverlap = denom === 0 ? 0 : sharedNouns / denom;
    // Penalize surface proper-noun overlap so zero-shared-noun structural isomorphisms rank ahead.
    const lexicalNounPenalty = clamp01(Math.max(0.18, 1 - 0.8 * nounOverlap));

    const score =
      structuralSim * (1 + domainDistance) * (0.5 + 0.5 * maxFragility) * lexicalNounPenalty;

    if (score >= minScore) {
      scored.push({
        card,
        score,
        breakdown: { structuralSim, domainDistance, maxFragility, lexicalNounPenalty },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.card.cardId.localeCompare(b.card.cardId));

  return {
    nominations: scored.slice(0, limit),
    baselineRecall: recallByFtsAndCitations(
      handle,
      query.text,
      query.sourceRefs ?? [],
      recallLimit,
    ),
  };
};
