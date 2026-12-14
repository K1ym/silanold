import type { MindSqliteHandle } from "./database.ts";
import { SilanMindNotFoundError, SilanMindValidationError } from "./errors.ts";
import type {
  ActorKind,
  ApplyCanvasPatchInput,
  CanvasBlockRecord,
  CanvasDocRecord,
  CanvasPatchResult,
  MarginProposalRecord,
} from "./schema.ts";

export { snapshotAndWriteFile, undoFileSnapshot } from "./snapshots.ts";

interface CanvasDocRow {
  readonly doc_id: string;
  readonly matter_id: string | null;
  readonly title: string;
  readonly doc_revision: number;
  readonly updated_at: number;
}

interface CanvasBlockRow {
  readonly doc_id: string;
  readonly block_id: string;
  readonly seq: number;
  readonly content: string;
  readonly block_revision: number;
  readonly last_actor: ActorKind;
  readonly updated_at: number;
}

interface MarginProposalRow {
  readonly proposal_id: string;
  readonly doc_id: string;
  readonly block_id: string;
  readonly base_revision: number;
  readonly current_block_revision: number;
  readonly current_content: string;
  readonly proposed_content: string;
  readonly source_refs_json: string;
  readonly indicator_style: "2px_amber_line";
  readonly ignore_count: number;
  readonly status: "pending" | "accepted" | "archived";
  readonly created_at: number;
  readonly updated_at: number;
}

const mapBlockRow = (row: CanvasBlockRow): CanvasBlockRecord => ({
  docId: row.doc_id,
  blockId: row.block_id,
  seq: row.seq,
  content: row.content,
  blockRevision: row.block_revision,
  lastActor: row.last_actor,
  updatedAt: row.updated_at,
});

const mapProposalRow = (row: MarginProposalRow): MarginProposalRecord => ({
  proposalId: row.proposal_id,
  docId: row.doc_id,
  blockId: row.block_id,
  baseRevision: row.base_revision,
  currentBlockRevision: row.current_block_revision,
  currentContent: row.current_content,
  proposedContent: row.proposed_content,
  sourceRefs: JSON.parse(row.source_refs_json) as ReadonlyArray<string>,
  indicatorStyle: "2px_amber_line",
  ignoreCount: row.ignore_count,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const requireProposalRow = (handle: MindSqliteHandle, proposalId: string): MarginProposalRow => {
  const row = handle.queryGet<MarginProposalRow>(
    "SELECT * FROM margin_proposals WHERE proposal_id = ?",
    proposalId,
  );
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "margin_proposal", entityId: proposalId });
  }
  return row;
};

export const getCanvasDoc = (handle: MindSqliteHandle, docId: string): CanvasDocRecord => {
  const doc = handle.queryGet<CanvasDocRow>("SELECT * FROM canvas_docs WHERE doc_id = ?", docId);
  if (doc === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "canvas_doc", entityId: docId });
  }
  const blockRows = handle.queryAll<CanvasBlockRow>(
    "SELECT * FROM canvas_blocks WHERE doc_id = ? ORDER BY seq ASC, block_id ASC",
    docId,
  );
  return {
    docId: doc.doc_id,
    matterId: doc.matter_id,
    title: doc.title,
    docRevision: doc.doc_revision,
    blocks: blockRows.map(mapBlockRow),
    updatedAt: doc.updated_at,
  };
};

export const upsertCanvasDoc = (
  handle: MindSqliteHandle,
  input: {
    readonly docId: string;
    readonly matterId?: string | undefined;
    readonly title: string;
    readonly blocks: ReadonlyArray<{ readonly blockId: string; readonly content: string }>;
    readonly actor?: ActorKind | undefined;
    readonly atMs: number;
  },
): CanvasDocRecord => {
  if (input.docId.trim().length === 0 || input.blocks.length === 0) {
    throw new SilanMindValidationError({ operation: "upsertCanvasDoc", field: "docOrBlocks" });
  }
  return handle.inTransaction("upsertCanvasDoc", () => {
    const existing = handle.queryGet<{ readonly doc_revision: number }>(
      "SELECT doc_revision FROM canvas_docs WHERE doc_id = ?",
      input.docId,
    );
    const nextRevision = (existing?.doc_revision ?? 0) + 1;
    const actor = input.actor ?? "user";

    handle.execute(
      `INSERT INTO canvas_docs (doc_id, matter_id, title, doc_revision, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (doc_id) DO UPDATE SET
         matter_id = COALESCE(excluded.matter_id, canvas_docs.matter_id),
         title = excluded.title,
         doc_revision = excluded.doc_revision,
         updated_at = excluded.updated_at`,
      input.docId,
      input.matterId ?? null,
      input.title.trim(),
      nextRevision,
      input.atMs,
    );

    handle.execute("DELETE FROM canvas_blocks WHERE doc_id = ?", input.docId);
    const blockStmt = handle.db.prepare(
      `INSERT INTO canvas_blocks (doc_id, block_id, seq, content, block_revision, last_actor, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    input.blocks.forEach((block, idx) => {
      blockStmt.run(
        input.docId,
        block.blockId,
        idx + 1,
        block.content,
        nextRevision,
        actor,
        input.atMs,
      );
    });

    const saved = getCanvasDoc(handle, input.docId);
    handle.appendOpLog("canvas_doc", input.docId, saved, input.atMs);
    return saved;
  });
};

export const applyCanvasPatch = (
  handle: MindSqliteHandle,
  input: ApplyCanvasPatchInput,
): CanvasPatchResult =>
  handle.inTransaction("applyCanvasPatch", () => {
    const doc = handle.queryGet<CanvasDocRow>(
      "SELECT * FROM canvas_docs WHERE doc_id = ?",
      input.docId,
    );
    if (doc === undefined) {
      throw new SilanMindNotFoundError({ entityKind: "canvas_doc", entityId: input.docId });
    }
    const block = handle.queryGet<CanvasBlockRow>(
      "SELECT * FROM canvas_blocks WHERE doc_id = ? AND block_id = ?",
      input.docId,
      input.blockId,
    );
    if (block === undefined) {
      throw new SilanMindNotFoundError({
        entityKind: "canvas_block",
        entityId: `${input.docId}:${input.blockId}`,
      });
    }

    const patchId = input.patchId ?? handle.nextId("cp");
    const sourceRefs = [...new Set(input.sourceRefs ?? [])];

    if (input.baseRevision < block.block_revision) {
      const proposalId = handle.nextId("mp");
      handle.execute(
        `INSERT INTO margin_proposals (
          proposal_id, doc_id, block_id, base_revision, current_block_revision,
          current_content, proposed_content, source_refs_json, indicator_style,
          ignore_count, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2px_amber_line', 0, 'pending', ?, ?)`,
        proposalId,
        input.docId,
        input.blockId,
        input.baseRevision,
        block.block_revision,
        block.content,
        input.nextContent,
        JSON.stringify(sourceRefs),
        input.atMs,
        input.atMs,
      );

      handle.execute(
        `INSERT INTO canvas_patches (
          patch_id, doc_id, block_id, base_revision, applied_doc_revision,
          actor, prev_content, next_content, source_refs_json, outcome, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 'margin_proposal', ?)`,
        patchId,
        input.docId,
        input.blockId,
        input.baseRevision,
        input.actor,
        block.content,
        input.nextContent,
        JSON.stringify(sourceRefs),
        input.atMs,
      );

      const proposal = mapProposalRow(requireProposalRow(handle, proposalId));
      handle.appendOpLog("margin_proposal", proposalId, proposal, input.atMs);

      return {
        status: "margin_proposal",
        patchId,
        docRevision: doc.doc_revision,
        blockRevision: block.block_revision,
        content: block.content,
        proposal,
      };
    }

    const outcome = input.baseRevision < doc.doc_revision ? "rebased_applied" : "applied";
    const nextDocRevision = doc.doc_revision + 1;

    handle.execute(
      "UPDATE canvas_docs SET doc_revision = ?, updated_at = ? WHERE doc_id = ?",
      nextDocRevision,
      input.atMs,
      input.docId,
    );

    handle.execute(
      `UPDATE canvas_blocks
       SET content = ?, block_revision = ?, last_actor = ?, updated_at = ?
       WHERE doc_id = ? AND block_id = ?`,
      input.nextContent,
      nextDocRevision,
      input.actor,
      input.atMs,
      input.docId,
      input.blockId,
    );

    handle.execute(
      `INSERT INTO canvas_patches (
        patch_id, doc_id, block_id, base_revision, applied_doc_revision,
        actor, prev_content, next_content, source_refs_json, outcome, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      patchId,
      input.docId,
      input.blockId,
      input.baseRevision,
      nextDocRevision,
      input.actor,
      block.content,
      input.nextContent,
      JSON.stringify(sourceRefs),
      outcome,
      input.atMs,
    );

    handle.appendOpLog(
      "canvas_patch",
      patchId,
      {
        patchId,
        docId: input.docId,
        blockId: input.blockId,
        baseRevision: input.baseRevision,
        appliedDocRevision: nextDocRevision,
        actor: input.actor,
        outcome,
      },
      input.atMs,
    );

    return {
      status: outcome,
      patchId,
      docRevision: nextDocRevision,
      blockRevision: nextDocRevision,
      content: input.nextContent,
    };
  });

export const listMarginProposals = (
  handle: MindSqliteHandle,
  docId: string,
  options?: { readonly status?: "pending" | "accepted" | "archived" | undefined },
): ReadonlyArray<MarginProposalRecord> => {
  const rows =
    options?.status === undefined
      ? handle.queryAll<MarginProposalRow>(
          "SELECT * FROM margin_proposals WHERE doc_id = ? ORDER BY created_at ASC",
          docId,
        )
      : handle.queryAll<MarginProposalRow>(
          "SELECT * FROM margin_proposals WHERE doc_id = ? AND status = ? ORDER BY created_at ASC",
          docId,
          options.status,
        );
  return rows.map(mapProposalRow);
};

export const ignoreMarginProposal = (
  handle: MindSqliteHandle,
  input: { readonly proposalId: string; readonly atMs: number },
): MarginProposalRecord =>
  handle.inTransaction("ignoreMarginProposal", () => {
    const row = requireProposalRow(handle, input.proposalId);
    const nextIgnoreCount = row.ignore_count + 1;
    const nextStatus = nextIgnoreCount >= 2 ? "archived" : row.status;
    handle.execute(
      "UPDATE margin_proposals SET ignore_count = ?, status = ?, updated_at = ? WHERE proposal_id = ?",
      nextIgnoreCount,
      nextStatus,
      input.atMs,
      input.proposalId,
    );

    const updated = mapProposalRow(requireProposalRow(handle, input.proposalId));
    handle.appendOpLog("margin_proposal_ignore", input.proposalId, updated, input.atMs);
    return updated;
  });

export const acceptMarginProposal = (
  handle: MindSqliteHandle,
  input: { readonly proposalId: string; readonly atMs: number },
): CanvasDocRecord =>
  handle.inTransaction("acceptMarginProposal", () => {
    const row = requireProposalRow(handle, input.proposalId);
    const doc = getCanvasDoc(handle, row.doc_id);
    applyCanvasPatch(handle, {
      docId: row.doc_id,
      blockId: row.block_id,
      baseRevision: doc.docRevision,
      nextContent: row.proposed_content,
      actor: "user",
      sourceRefs: JSON.parse(row.source_refs_json) as ReadonlyArray<string>,
      atMs: input.atMs,
    });
    handle.execute(
      "UPDATE margin_proposals SET status = 'accepted', updated_at = ? WHERE proposal_id = ?",
      input.atMs,
      input.proposalId,
    );
    handle.appendOpLog(
      "margin_proposal_accept",
      input.proposalId,
      { proposalId: input.proposalId, docId: row.doc_id, blockId: row.block_id },
      input.atMs,
    );
    return getCanvasDoc(handle, row.doc_id);
  });
