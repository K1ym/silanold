import * as Schema from "effect/Schema";

export const SEED_PREDICATES = [
  "SILENCE_AS_EVIDENCE",
  "SURVIVORSHIP_BIAS",
  "DENOMINATOR_OMISSION",
  "GOODHART_DRIFT",
  "ASYMMETRIC_REVERSIBILITY",
  "OBSERVER_SELECTION",
  "STOCK_FLOW_ILLUSION",
  "AVERAGING_BIMODAL",
  "PROXY_SUBSTITUTION",
  "DELAYED_FEEDBACK_OVERSHOOT",
  "COMPOSITION_FALLACY",
  "BASE_RATE_NEGLECT",
  "SHIFTING_BASELINE",
  "REGIME_BOUNDARY_EXTRAPOLATION",
  "INCENTIVE_HORIZON_MISMATCH",
  "SINGLE_SOURCE_ECHO",
  "ATTRITION_MASKING",
  "THRESHOLD_CLIFF_GAMING",
  "HIDDEN_COMMON_CAUSE",
  "TAIL_CORRELATION_SPIKE",
  "CAPACITY_BOTTLENECK_SHIFT",
  "RETROACTIVE_RECLASSIFICATION",
  "MORAL_HAZARD_SHIELD",
  "UNOBSERVED_COUNTERFACTUAL",
  "AGGREGATION_SIMPSON_REVERSAL",
  "SIGNAL_DILUTION_BY_VOLUME",
  "LOCK_IN_PATH_DEPENDENCE",
  "PRINCIPAL_AGENT_DIVERGENCE",
  "NEGATIVE_CONVEXITY_TRAP",
  "BOUNDARY_LEAKAGE_DISPLACEMENT",
] as const;

export type SeedPredicate = (typeof SEED_PREDICATES)[number];

export const ActorKind = Schema.Literals(["user", "model"]);
export type ActorKind = typeof ActorKind.Type;

export const SourceKind = Schema.Literals(["utterance", "file", "link", "data_extract", "receipt"]);
export type SourceKind = typeof SourceKind.Type;

export const SourceAuthor = Schema.Literals(["user", "external", "ai"]);
export type SourceAuthor = typeof SourceAuthor.Type;

export const AccessTier = Schema.Literals(["local_only", "cloud_ok"]);
export type AccessTier = typeof AccessTier.Type;

export const BeliefTier = Schema.Literals(["stated", "claimed", "inferred"]);
export type BeliefTier = typeof BeliefTier.Type;

export const BeliefScope = Schema.Literals(["draft", "matter", "global"]);
export type BeliefScope = typeof BeliefScope.Type;

export const BeliefStatus = Schema.Literals(["active", "invalidated", "retracted"]);
export type BeliefStatus = typeof BeliefStatus.Type;

export const PlanStepStatus = Schema.Literals([
  "pending",
  "verified",
  "refuted",
  "frozen_by_refutation",
  "replanned",
]);
export type PlanStepStatus = typeof PlanStepStatus.Type;

export const AmbientEventKind = Schema.Literals([
  "file_view",
  "file_edit",
  "file_save",
  "canvas_open",
  "canvas_accept_patch",
  "canvas_undo_patch",
  "link_drop",
  "anchor_due",
  "stated_override",
]);
export type AmbientEventKind = typeof AmbientEventKind.Type;

export interface RelativeFileRef {
  readonly rootId: string;
  readonly relPath: string;
}

export interface OpLogEntry {
  readonly opId: string;
  readonly hlcClock: string;
  readonly deviceId: string;
  readonly entityKind: string;
  readonly entityId: string;
  readonly payloadJson: string;
  readonly createdAt: number;
}

export interface RecordSourceInput {
  readonly sourceId?: string | undefined;
  readonly kind: SourceKind;
  readonly title?: string | undefined;
  readonly content: string;
  readonly sha256?: string | undefined;
  readonly author: SourceAuthor;
  readonly accessTier?: AccessTier | undefined;
  readonly fileRef?: RelativeFileRef | undefined;
  readonly uri?: string | undefined;
  readonly matterId?: string | undefined;
  readonly atMs: number;
}

export interface SourceRecord {
  readonly sourceId: string;
  readonly kind: SourceKind;
  readonly title: string;
  readonly content: string;
  readonly sha256: string;
  readonly author: SourceAuthor;
  readonly accessTier: AccessTier;
  readonly rootId: string | null;
  readonly relPath: string | null;
  readonly uri: string | null;
  readonly matterId: string | null;
  readonly createdAt: number;
  readonly retractedAt: number | null;
}

export interface RecordBeliefInput {
  readonly beliefId?: string | undefined;
  readonly topicKey?: string | undefined;
  readonly text: string;
  readonly tier: BeliefTier;
  readonly scope?: BeliefScope | undefined;
  readonly writtenByActor: ActorKind;
  readonly matterId?: string | undefined;
  readonly sourceIds?: ReadonlyArray<string> | undefined;
  readonly parentBeliefIds?: ReadonlyArray<string> | undefined;
  readonly atMs: number;
}

export interface UpdateBeliefInput {
  readonly beliefId: string;
  readonly text?: string | undefined;
  readonly tier?: BeliefTier | undefined;
  readonly scope?: BeliefScope | undefined;
  readonly status?: BeliefStatus | undefined;
  readonly writtenByActor: ActorKind;
  readonly atMs: number;
}

export interface BeliefRecord {
  readonly beliefId: string;
  readonly topicKey: string;
  readonly text: string;
  readonly tier: BeliefTier;
  readonly scope: BeliefScope;
  readonly writtenByActor: ActorKind;
  readonly status: BeliefStatus;
  readonly matterId: string | null;
  readonly sourceIds: ReadonlyArray<string>;
  readonly parentBeliefIds: ReadonlyArray<string>;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly invalidatedAt: number | null;
}

export interface PlainMemoryItem {
  readonly id: string;
  readonly text: string;
  readonly matterId: string | null;
  readonly updatedAt: number;
}

export interface ListPlainMemoriesOptions {
  readonly matterId?: string | undefined;
  readonly limit?: number | undefined;
  readonly includeInferred?: boolean | undefined;
}

export interface InvalidationImpact {
  readonly invalidatedBeliefIds: ReadonlyArray<string>;
  readonly flaggedSynthesisMatterIds: ReadonlyArray<string>;
}

export interface CompetingView {
  readonly label: string;
  readonly summary: string;
  readonly supportingRefs: ReadonlyArray<string>;
  readonly refutingRefs: ReadonlyArray<string>;
}

export interface RequiredPremise {
  readonly premiseId: string;
  readonly text: string;
  readonly supportKind: "single" | "multi";
  readonly sourceRefs: ReadonlyArray<string>;
  readonly invalidated?: boolean | undefined;
}

export interface SynthesisFlip {
  readonly fromView: string;
  readonly toView: string;
  readonly triggerSourceId: string;
  readonly reason: string;
  readonly at: number;
}

export interface LivingSynthesis {
  readonly matterId: string;
  readonly version: number;
  readonly coreQuestion: string;
  readonly competingViews: ReadonlyArray<CompetingView>;
  readonly requiredPremises: ReadonlyArray<RequiredPremise>;
  readonly openGaps: ReadonlyArray<string>;
  readonly flipHistory: ReadonlyArray<SynthesisFlip>;
  readonly needsReview: boolean;
  readonly updatedAt: number;
}

export interface SynthesisPatch {
  readonly expectedVersion?: number | undefined;
  readonly coreQuestion?: string | undefined;
  readonly competingViews?: ReadonlyArray<CompetingView> | undefined;
  readonly requiredPremises?: ReadonlyArray<RequiredPremise> | undefined;
  readonly openGaps?: ReadonlyArray<string> | undefined;
  readonly appendFlip?: SynthesisFlip | undefined;
  readonly flipHistory?: ReadonlyArray<SynthesisFlip> | undefined;
  readonly atMs: number;
}

export interface RenderSynthesisHandoffOptions {
  readonly maxBytes?: number | undefined;
}

export interface TensionRole {
  readonly id: string;
  readonly role: string;
}

export interface TensionEdge {
  readonly from: string;
  readonly to: string;
  readonly relation: string;
}

export interface TensionPremise {
  readonly text: string;
  readonly fragility: number;
}

export interface RecordTensionCardInput {
  readonly cardId?: string | undefined;
  readonly matterId: string;
  readonly claim: string;
  readonly sourceRefs?: ReadonlyArray<string> | undefined;
  readonly predicates: ReadonlyArray<string>;
  readonly roles: ReadonlyArray<TensionRole>;
  readonly edges: ReadonlyArray<TensionEdge>;
  readonly abstract: string;
  readonly embedding?: ReadonlyArray<number> | undefined;
  readonly premises: ReadonlyArray<TensionPremise>;
  readonly openQuestions?: ReadonlyArray<string> | undefined;
  readonly domainSig: string;
  readonly atMs: number;
}

export interface TensionCard {
  readonly cardId: string;
  readonly matterId: string;
  readonly claim: string;
  readonly sourceRefs: ReadonlyArray<string>;
  readonly predicates: ReadonlyArray<string>;
  readonly proposedPredicates: ReadonlyArray<string>;
  readonly roles: ReadonlyArray<TensionRole>;
  readonly edges: ReadonlyArray<TensionEdge>;
  readonly abstract: string;
  readonly embedding: ReadonlyArray<number> | null;
  readonly premises: ReadonlyArray<TensionPremise>;
  readonly openQuestions: ReadonlyArray<string>;
  readonly domainSig: string;
  readonly createdAt: number;
}

export interface PredicateRegistryEntry {
  readonly predicate: string;
  readonly isSeed: boolean;
  readonly status: "candidate" | "promoted";
  readonly distinctMatterCount: number;
  readonly promotedAt: number | null;
}

export interface TensionNominationQuery {
  readonly text: string;
  readonly abstract?: string | undefined;
  readonly predicates?: ReadonlyArray<string> | undefined;
  readonly roles?: ReadonlyArray<TensionRole> | undefined;
  readonly edges?: ReadonlyArray<TensionEdge> | undefined;
  readonly embedding?: ReadonlyArray<number> | undefined;
  readonly domainSig?: string | undefined;
  readonly excludeMatterId?: string | undefined;
  readonly sourceRefs?: ReadonlyArray<string> | undefined;
}

export interface TensionNominationOptions {
  readonly limit?: number | undefined;
  readonly minScore?: number | undefined;
  readonly recallLimit?: number | undefined;
}

export interface ScoredTensionNomination {
  readonly card: TensionCard;
  readonly score: number;
  readonly breakdown: {
    readonly structuralSim: number;
    readonly domainDistance: number;
    readonly maxFragility: number;
    readonly lexicalNounPenalty: number;
  };
}

export interface DirectRecallHit {
  readonly entityKind: "source" | "belief" | "tension_card";
  readonly entityId: string;
  readonly matterId: string | null;
  readonly snippet: string;
  readonly channel: "fts5" | "citation_edge";
}

export interface TensionNominationResult {
  readonly nominations: ReadonlyArray<ScoredTensionNomination>;
  readonly baselineRecall: ReadonlyArray<DirectRecallHit>;
}

export interface UpsertMatterInput {
  readonly matterId: string;
  readonly title: string;
  readonly goal: string;
  readonly actor: ActorKind;
  readonly status?: "active" | "parked" | "done" | "archived" | undefined;
  readonly dueAt?: number | null | undefined;
  readonly atMs: number;
}

export interface MatterRecord {
  readonly matterId: string;
  readonly title: string;
  readonly goal: string;
  readonly goalVersion: number;
  readonly status: "active" | "parked" | "done" | "archived";
  readonly dueAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PlanStepInput {
  readonly stepId: string;
  readonly seq: number;
  readonly title: string;
  readonly assumption: string;
  readonly checkCondition: string;
  readonly dependsOn?: ReadonlyArray<string> | undefined;
  readonly rootId?: string | undefined;
  readonly artifactRelPath?: string | undefined;
}

export interface PlanStepRecord {
  readonly stepId: string;
  readonly matterId: string;
  readonly seq: number;
  readonly title: string;
  readonly assumption: string;
  readonly checkCondition: string;
  readonly dependsOn: ReadonlyArray<string>;
  readonly rootId: string | null;
  readonly artifactRelPath: string | null;
  readonly status: PlanStepStatus;
  readonly evidenceSourceId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ReplanSignal {
  readonly matterId: string;
  readonly goal: string;
  readonly refutedStepId: string;
  readonly refutedAssumption: string;
  readonly evidenceSourceId: string;
  readonly frozenStepIds: ReadonlyArray<string>;
  readonly preservedVerifiedSteps: ReadonlyArray<{
    readonly stepId: string;
    readonly seq: number;
    readonly title: string;
    readonly rootId: string | null;
    readonly artifactRelPath: string | null;
  }>;
  readonly at: number;
}

export interface RecordAmbientEventInput {
  readonly eventId?: string | undefined;
  readonly kind: AmbientEventKind;
  readonly matterId?: string | undefined;
  readonly fileRef?: RelativeFileRef | undefined;
  readonly blockId?: string | undefined;
  readonly dwellMs?: number | undefined;
  readonly detailText?: string | undefined;
  readonly embedding?: ReadonlyArray<number> | undefined;
  readonly atMs: number;
}

export interface SituationFocusItem {
  readonly matterId: string;
  readonly title: string;
  readonly heat: number;
  readonly lastRelPath: string | null;
  readonly lastBlockId: string | null;
  readonly updatedAt: number;
}

export interface SituationParkedItem {
  readonly matterId: string;
  readonly title: string;
  readonly parkedDays: number;
  readonly openGapCount: number;
}

export interface SituationDueItem {
  readonly id: string;
  readonly title: string;
  readonly dueAt: number;
  readonly overdue: boolean;
}

export interface SituationFrame {
  readonly generatedAt: number;
  readonly focus: ReadonlyArray<SituationFocusItem>;
  readonly parked: ReadonlyArray<SituationParkedItem>;
  readonly due: ReadonlyArray<SituationDueItem>;
  readonly driftScore: number;
  readonly statedOverride: string | null;
  readonly narrative3Lines: ReadonlyArray<string>;
  readonly byteLength: number;
}

export interface CanvasBlockRecord {
  readonly docId: string;
  readonly blockId: string;
  readonly seq: number;
  readonly content: string;
  readonly blockRevision: number;
  readonly lastActor: ActorKind;
  readonly updatedAt: number;
}

export interface CanvasDocRecord {
  readonly docId: string;
  readonly matterId: string | null;
  readonly title: string;
  readonly docRevision: number;
  readonly blocks: ReadonlyArray<CanvasBlockRecord>;
  readonly updatedAt: number;
}

export interface MarginProposalRecord {
  readonly proposalId: string;
  readonly docId: string;
  readonly blockId: string;
  readonly baseRevision: number;
  readonly currentBlockRevision: number;
  readonly currentContent: string;
  readonly proposedContent: string;
  readonly sourceRefs: ReadonlyArray<string>;
  readonly indicatorStyle: "2px_amber_line";
  readonly ignoreCount: number;
  readonly status: "pending" | "accepted" | "archived";
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ApplyCanvasPatchInput {
  readonly patchId?: string | undefined;
  readonly docId: string;
  readonly blockId: string;
  readonly baseRevision: number;
  readonly nextContent: string;
  readonly actor: ActorKind;
  readonly sourceRefs?: ReadonlyArray<string> | undefined;
  readonly atMs: number;
}

export type CanvasPatchResult =
  | {
      readonly status: "applied" | "rebased_applied";
      readonly patchId: string;
      readonly docRevision: number;
      readonly blockRevision: number;
      readonly content: string;
    }
  | {
      readonly status: "margin_proposal";
      readonly patchId: string;
      readonly docRevision: number;
      readonly blockRevision: number;
      readonly content: string;
      readonly proposal: MarginProposalRecord;
    };

export interface SnapshotAndWriteFileInput {
  readonly snapshotId?: string | undefined;
  readonly rootId: string;
  readonly relPath: string;
  readonly content: Uint8Array | string;
  readonly expectedSha256?: string | null | undefined;
  readonly allowExternalOverwrite?: boolean | undefined;
  readonly atMs: number;
}

export type FileSnapshotWriteResult =
  | {
      readonly status: "written";
      readonly snapshotId: string;
      readonly seq: number;
      readonly rootId: string;
      readonly relPath: string;
      readonly existedBefore: boolean;
      readonly prevSha256: string | null;
      readonly writtenSha256: string;
    }
  | {
      readonly status: "conflict_draft";
      readonly conflictId: string;
      readonly rootId: string;
      readonly relPath: string;
      readonly conflictRelPath: string;
      readonly expectedSha256: string | null;
      readonly actualDiskSha256: string | null;
      readonly proposedSha256: string;
    };

export interface UndoFileSnapshotInput {
  readonly rootId: string;
  readonly relPath: string;
  readonly atMs: number;
}

export type FileSnapshotUndoResult =
  | {
      readonly status: "restored";
      readonly snapshotId: string;
      readonly seq: number;
      readonly rootId: string;
      readonly relPath: string;
      readonly existedBefore: boolean;
      readonly restoredSha256: string | null;
      readonly remainingSnapshots: number;
    }
  | {
      readonly status: "conflict_draft";
      readonly conflictId: string;
      readonly rootId: string;
      readonly relPath: string;
      readonly conflictRelPath: string;
      readonly expectedSha256: string;
      readonly actualDiskSha256: string | null;
      readonly proposedSha256: string;
    };
