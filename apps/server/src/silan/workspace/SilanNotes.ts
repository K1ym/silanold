import type { CommandId } from "@t3tools/contracts";
import {
  type SilanRevision,
  type SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanCreateNoteBlockInput,
  type SilanCreateNoteDatabaseInput,
  SilanCreateNotePageInput,
  type SilanDeleteNoteBlocksInput,
  type SilanExportNoteMarkdownInput,
  type SilanExportNoteMarkdownResult,
  type SilanFindNotePagesInput,
  type SilanFindNotePagesResult,
  SilanImportNoteMarkdownInput,
  type SilanInsertNoteMediaInput,
  type SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  type SilanObjectRef,
  type SilanReplaceNoteMarkdownInput,
  SilanSetNotePageLifecycleInput,
  type SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  type SilanUpsertNoteDatabaseRowsInput,
  type SilanGetNoteHistoryInput,
  type SilanGetNoteHistoryResult,
  type SilanGetNoteInput,
  type SilanGetNoteResult,
  type SilanListNoteBacklinksInput,
  type SilanListNoteBacklinksResult,
  type SilanListNoteHistoryInput,
  type SilanListNoteHistoryResult,
  type SilanListNotesInput,
  type SilanListNotesResult,
  SilanMutateNotesInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNotePageFields,
  SilanNoteError,
  type SilanNoteMutation,
  type SilanNoteMutationError,
  type SilanNoteReadError,
  type SilanWorkObject,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { newPage, normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import type { Block, BlockMutation, NotePage } from "@t3tools/notes/core/types";
import { applyMutations } from "@t3tools/notes/core/workspace-state";
import {
  blockWrites,
  pagePatchWrites,
  pageVersion,
  type Author,
} from "@t3tools/notes/model/actions";
import {
  createBlock as createModelBlock,
  importMarkdown as importModelMarkdown,
  type Model,
} from "@t3tools/notes/model/operations";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { ServerConfig } from "../ports/HostPort.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import { makeNoteBlockEdits } from "./notes/noteBlockEdits.ts";
import { makeNoteDatabaseOps } from "./notes/noteDatabaseOps.ts";
import {
  checkRevision,
  editableFields,
  editablePatch,
  encodeJson,
  makeNoteHistory,
  maxPageBlocks,
  pageState,
  type SilanNoteBotAuthor,
} from "./notes/noteHistory.ts";
import { makeNoteMediaOps, type VerifiedConversationAttachment } from "./notes/noteMediaAndSvg.ts";
import { makeNoteSchemaAndFts } from "./notes/noteSchemaAndFts.ts";
import { makeNoteSpaceHelpers } from "./notes/noteSpaceHelpers.ts";
import * as SilanNoteFiles from "./SilanNoteFiles.ts";
import * as SilanWorkObjects from "./SilanWorkObjects.ts";

export type { SilanNoteBotAuthor, VerifiedConversationAttachment };

type Read<Input, Result> = (
  caller: SilanStore.SilanCaller,
  input: Input,
) => Effect.Effect<Result, SilanNoteReadError>;
type Change = SilanMutateNotesResult["changes"][number];

const strict = { onExcessProperty: "error" } as const;
const decodeCreatePage = Schema.decodeUnknownResult(SilanCreateNotePageInput, strict);
const decodeCreateBlock = Schema.decodeUnknownResult(SilanCreateNoteBlockInput, strict);
const decodeImport = Schema.decodeUnknownResult(SilanImportNoteMarkdownInput, strict);
const decodeUpdatePage = Schema.decodeUnknownResult(SilanUpdateNotePageInput, strict);
const decodeMovePage = Schema.decodeUnknownResult(SilanMoveNotePageInput, strict);
const decodeSetLifecycle = Schema.decodeUnknownResult(SilanSetNotePageLifecycleInput, strict);
const maxImportBlocks = 256;
const validMutation = Schema.is(SilanMutateNotesInput);
const validBlock = Schema.is(SilanNoteBlockData);
const decodePageFields = Schema.decodeUnknownOption(SilanNotePageFields);

const blockId = (
  change: NonNullable<Extract<SilanNoteMutation, { action: "edit" }>["blocks"]>[number],
) => (change.action === "put" ? change.block.id : change.blockId);

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
type NoteWrite<Input> = (
  authorize: Authorize,
  input: Input,
  actor: SilanNoteActor,
  botAuthor?: SilanNoteBotAuthor,
) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;

export class SilanNotes extends Context.Service<
  SilanNotes,
  {
    readonly findPages: (
      authorize: Authorize,
      input: SilanFindNotePagesInput,
    ) => Effect.Effect<SilanFindNotePagesResult, SilanNoteReadError>;
    readonly exportMarkdown: (
      authorize: Authorize,
      input: SilanExportNoteMarkdownInput,
    ) => Effect.Effect<SilanExportNoteMarkdownResult, SilanNoteReadError>;
    readonly pinReference: (
      owner: SilanStore.SilanOwner,
      reference: SilanObjectRef,
    ) => Effect.Effect<SilanRevision | undefined>;
    readonly readObject: (
      owner: SilanStore.SilanOwner,
      objectId: SilanWorkObjectId,
    ) => Effect.Effect<SilanWorkObject, SilanNoteError>;
    readonly createPage: NoteWrite<SilanCreateNotePageInput>;
    readonly createBlock: NoteWrite<SilanCreateNoteBlockInput>;
    readonly importMarkdown: NoteWrite<SilanImportNoteMarkdownInput>;
    readonly replaceMarkdown: NoteWrite<SilanReplaceNoteMarkdownInput>;
    readonly updatePage: NoteWrite<SilanUpdateNotePageInput>;
    readonly insertMedia: (
      authorize: Authorize,
      input: SilanInsertNoteMediaInput,
      actor: SilanNoteActor,
      resolvedAttachment?: VerifiedConversationAttachment,
      botAuthor?: SilanNoteBotAuthor,
    ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
    readonly createDatabase: NoteWrite<SilanCreateNoteDatabaseInput>;
    readonly upsertDatabaseRows: NoteWrite<SilanUpsertNoteDatabaseRowsInput>;
    readonly movePage: NoteWrite<SilanMoveNotePageInput>;
    readonly setPageLifecycle: NoteWrite<SilanSetNotePageLifecycleInput>;
    readonly updateBlocks: NoteWrite<SilanUpdateNoteBlocksInput>;
    readonly deleteBlocks: NoteWrite<SilanDeleteNoteBlocksInput>;
    readonly moveBlocks: NoteWrite<SilanMoveNoteBlocksInput>;
    readonly list: Read<SilanListNotesInput, SilanListNotesResult>;
    readonly get: Read<SilanGetNoteInput, SilanGetNoteResult>;
    readonly listBacklinks: Read<SilanListNoteBacklinksInput, SilanListNoteBacklinksResult>;
    readonly listHistory: Read<SilanListNoteHistoryInput, SilanListNoteHistoryResult>;
    readonly getHistory: Read<SilanGetNoteHistoryInput, SilanGetNoteHistoryResult>;
    readonly mutate: (
      authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateNotesInput,
      actor: SilanNoteActor,
    ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
  }
>()("t3/silan/workspace/SilanNotes") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore.SilanStore;
  const objects = yield* SilanWorkObjects.SilanWorkObjects;
  const noteFiles = yield* SilanNoteFiles.SilanNoteFiles;
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const scope = (owner: SilanStore.SilanOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;
  const target = (owner: SilanStore.SilanOwner, id: SilanWorkObjectId) =>
    sql`${scope(owner)} AND object_id = ${id}`;
  const {
    dropPageSearchIndex,
    syncBlocksSearchIndex,
    rebuildPageSearchIndex,
    dropPageLinks,
    syncBlocksLinks,
    rebuildPageLinks,
    refreshIncomingLinkExcerpts,
    resolveAgentWikilinksInBlocks,
    findPages,
    listBacklinks,
  } = makeNoteSchemaAndFts({ sql, store, objects });
  const {
    readPage,
    readBlocks,
    pinReference,
    exportMarkdown: exportRawMarkdown,
    list,
    get,
    listHistory,
    getHistory,
    writeHistory,
    writeBlocks,
  } = makeNoteHistory({ sql, store, objects });

  // Every notes commit sweeps files whose last reference just dropped. The sweep runs after the
  // transaction commits so a failure never rolls the notes write back.
  const commitNotes = Effect.fn("SilanNotes.commitNotes")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    command: {
      readonly commandId: CommandId;
      readonly objectId: SilanWorkObjectId;
      readonly fingerprint: ReadonlyArray<unknown>;
    },
    actor: SilanNoteActor,
    mutate: (
      owner: SilanStore.SilanOwner,
      now: string,
    ) => Effect.Effect<
      Omit<SilanMutateNotesResult, "receipt">,
      SilanNoteMutationError | SqlError.SqlError
    >,
  ) {
    const owner = yield* authorize;
    const committed = yield* store.commitNotes(Effect.succeed(owner), command, actor, mutate).pipe(
      Effect.tapError((error) =>
        error._tag === "SilanRevisionConflictError"
          ? Effect.annotateCurrentSpan({
              "silan.notes.revision_conflict": true,
              "silan.notes.expected_revision": error.expectedRevision,
              "silan.notes.actual_revision": error.actualRevision,
            })
          : Effect.void,
      ),
    );
    if (!committed.replayed) {
      yield* noteFiles.collectGarbage(owner).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to collect unreferenced Silan note files.", {
            objectId: command.objectId,
            cause,
          }),
        ),
      );
    }
    return committed;
  });

  const { ensureValidSpace, resolveParentSpace, propagateDescendantSpace } = makeNoteSpaceHelpers({
    sql,
    objects,
    readPage,
  });

  const mutateObject = Effect.fn("SilanNotes.mutateObject")(function* (
    owner: SilanStore.SilanOwner,
    change: SilanNoteMutation,
    actor: SilanNoteActor,
    now: string,
    botAuthor?: SilanNoteBotAuthor,
  ): Effect.fn.Return<Change, SilanNoteMutationError | SqlError.SqlError> {
    const { objectId: id, action } = change;
    const invalid = new SilanNoteError({ objectId: id, reason: "invalidChange" });
    const readOnlyError = new SilanNoteError({ objectId: id, reason: "readOnly" });
    const author: Author = {
      id: owner.principalId,
      name: actor === "silan" ? "Silan" : owner.principalId,
      now,
    };
    const changes = "blocks" in change ? (change.blocks ?? []) : [];
    if (new Set(changes.map(blockId)).size !== changes.length) return yield* invalid;
    const removedBlockIds = changes.flatMap((block) =>
      block.action === "delete" ? [block.blockId] : [],
    );
    const puts = changes.flatMap((block): BlockMutation[] => {
      if (block.action !== "put") return [];
      const { id } = block.block;
      const normalized = normalizeBlockTree({ by_id: { [id]: block.block } }).by_id[id]!;
      return [{ action: "put", block: normalized }];
    });
    let page: NotePage;
    let revision: SilanRevision;
    let lifecycle: SilanWorkObject["lifecycle"] = "active";
    let shouldPropagateSpace: { readonly spaceId: SilanSpaceId | null } | undefined;
    let titleChanged = false;

    if (action === "create") {
      if (removedBlockIds.length) return yield* invalid;
      const parentId = change.fields?.parent_id ?? null;
      let effectiveSpaceId: SilanSpaceId | null;
      if (parentId !== null) {
        effectiveSpaceId = yield* resolveParentSpace(
          owner,
          id,
          SilanWorkObjectId.make(parentId),
          change.spaceId,
        );
      } else {
        effectiveSpaceId = change.spaceId ?? null;
        yield* ensureValidSpace(owner, id, effectiveSpaceId);
      }
      revision = (yield* objects.create(owner, id, actor, now, effectiveSpaceId)).revision;
      const initial = newPage(
        id,
        "document",
        null,
        { now, author: author.name },
        `block_${id}_root`,
      );
      page = {
        ...initial,
        title: change.title,
        ...(puts.length ? { block_tree: { by_id: {} } } : {}),
      };
    } else {
      const current = yield* objects.read(owner, id);
      yield* checkRevision(id, change.expectedRevision, current.revision);
      if (action === "setReadOnly" ? actor !== "client" : current.readOnly)
        return yield* readOnlyError;
      if (action === "permanentlyDelete") {
        if (actor !== "client") return yield* readOnlyError;
        revision = yield* objects.revise(current, "deleted", current.readOnly, actor, now);
        yield* dropPageSearchIndex(owner, id);
        yield* dropPageLinks(owner, id);
        yield* sql`DELETE FROM silan_note_pages WHERE ${target(owner, id)}`;
        yield* noteFiles.dropPageReferences(owner, id);
        return { objectId: id, revision, lifecycle: null };
      }
      if (
        action === "edit" &&
        (current.lifecycle !== "active" ||
          (change.title === undefined &&
            change.spaceId === undefined &&
            !Object.keys(change.fields ?? {}).length &&
            !changes.length))
      ) {
        return yield* invalid;
      }
      lifecycle =
        action === "archive"
          ? "archived"
          : action === "trash"
            ? "trashed"
            : action === "restore"
              ? "active"
              : current.lifecycle;
      if (
        (action === "archive" || action === "trash" || action === "restore") &&
        lifecycle === current.lifecycle
      ) {
        return yield* invalid;
      }
      const storedPage = yield* readPage(owner, id);
      titleChanged =
        action === "edit" && change.title !== undefined && change.title !== storedPage.title;
      const currentSpaceId = current.spaceId ?? null;
      let nextSpaceId = currentSpaceId;
      if (action === "edit") {
        const previousParentId = storedPage.parent_id ?? null;
        const nextParentId =
          change.fields?.parent_id === undefined ? previousParentId : change.fields.parent_id;
        if (nextParentId !== null) {
          nextSpaceId = yield* resolveParentSpace(
            owner,
            id,
            SilanWorkObjectId.make(nextParentId),
            change.spaceId,
          );
        } else if (change.spaceId !== undefined) {
          nextSpaceId = change.spaceId;
          yield* ensureValidSpace(owner, id, nextSpaceId);
        }
        if (nextSpaceId !== currentSpaceId) {
          shouldPropagateSpace = { spaceId: nextSpaceId };
        }
      }
      const readOnly = action === "setReadOnly" ? change.readOnly : current.readOnly;
      revision = yield* objects.revise(current, lifecycle, readOnly, actor, now, nextSpaceId);
      page = { ...storedPage, block_tree: { by_id: {} } };
    }
    const state = pageState(page);
    const updated = applyMutations(state, [
      ...pagePatchWrites(
        state,
        id,
        action === "create" || action === "edit"
          ? {
              ...editablePatch(change.fields),
              ...(action === "edit" && change.title !== undefined ? { title: change.title } : {}),
            }
          : {},
        author,
      ),
      ...blockWrites(id, puts, author),
    ]).pages[id]!;
    const version = {
      ...pageVersion(
        { ...updated, updated_at: now, updated_by: author.name },
        author,
        action,
        action === "restore",
      ),
      delta: true as const,
      ...(actor === "silan" ? { by_agent: true } : {}),
    };
    if (!Object.values(updated.block_tree.by_id).every(validBlock)) return yield* invalid;
    const { block_tree: _blocks, ...header } = version.snapshot;
    if (decodePageFields(editableFields(header))._tag === "None") return yield* invalid;
    yield* sql`
      INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${encodeJson(header)})
      ON CONFLICT (environment_id, owner_scope, object_id) DO UPDATE SET page_json = excluded.page_json
    `;
    if (shouldPropagateSpace !== undefined) {
      yield* propagateDescendantSpace(owner, id, shouldPropagateSpace.spaceId, now);
    }
    yield* writeBlocks(
      owner,
      id,
      revision,
      actor,
      version.snapshot,
      removedBlockIds,
      now,
      botAuthor,
    );
    if (action === "archive" || action === "trash") {
      yield* dropPageSearchIndex(owner, id);
      yield* dropPageLinks(owner, id);
    } else if (action === "restore") {
      yield* rebuildPageSearchIndex(owner, id);
      yield* rebuildPageLinks(owner, id);
    } else if (lifecycle === "active") {
      const updatedBlocks = Object.values(version.snapshot.block_tree.by_id);
      yield* syncBlocksSearchIndex(owner, id, updatedBlocks, removedBlockIds);
      yield* syncBlocksLinks(owner, id, updatedBlocks, removedBlockIds);
    }
    if (titleChanged) {
      yield* refreshIncomingLinkExcerpts(owner, id);
    }
    // These versions contain changed blocks only. The history entry records deletions alongside them.
    yield* writeHistory(owner, id, version, {
      revision,
      action,
      author: { principalId: owner.principalId, actor },
      createdAt: now,
      removedBlockIds,
    });
    yield* noteFiles.syncPageReferences(
      owner,
      id,
      header,
      Object.values(version.snapshot.block_tree.by_id),
      removedBlockIds,
      now,
    );
    return { objectId: id, revision, lifecycle };
  });

  const mutate = Effect.fn("SilanNotes.mutate")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateNotesInput,
    actor: SilanNoteActor,
  ) {
    const [first] = input.mutations;
    if (
      !validMutation(input) ||
      new Set(input.mutations.map(({ objectId }) => objectId)).size !== input.mutations.length
    ) {
      return yield* new SilanNoteError({ objectId: first.objectId, reason: "invalidChange" });
    }
    return yield* commitNotes(
      authorize,
      {
        commandId: input.commandId,
        objectId: first.objectId,
        fingerprint: [stableStringify(input.mutations)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const changes = yield* Effect.forEach(input.mutations, (change) =>
            mutateObject(owner, change, actor, now),
          );
          const scopeContextEpoch = yield* changes.some(({ lifecycle }) => lifecycle === null)
            ? store.advanceEpoch(owner, now)
            : store.readEpoch(owner);
          return { changes, scopeContextEpoch };
        }),
    );
  });

  const createPage = Effect.fn("SilanNotes.createPage")(function* (
    authorize: Authorize,
    input: SilanCreateNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeCreatePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, spaceId, title, icon, cover, font, fullWidth } = decoded.success;
    const fields: SilanNotePageFields = {
      ...(icon === undefined ? {} : { icon }),
      ...(cover === undefined ? {} : { cover }),
      ...(font === undefined ? {} : { font }),
      ...(fullWidth === undefined ? {} : { full_width: fullWidth }),
    };
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "createPage",
          objectId,
          title,
          ...(spaceId === undefined ? [] : [["space", spaceId]]),
          ...(Object.keys(fields).length ? [["fields", stableStringify(fields)]] : []),
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action: "create",
              objectId,
              title,
              ...(spaceId === undefined ? {} : { spaceId }),
              ...(Object.keys(fields).length ? { fields } : {}),
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const append = Effect.fn("SilanNotes.append")(function* (
    authorize: Authorize,
    input: SilanCreateNoteBlockInput | SilanImportNoteMarkdownInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = "markdown" in input ? decodeImport(input) : decodeCreateBlock(input);
    const invalid = new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (decoded._tag === "Failure") {
      yield* authorize;
      return yield* invalid;
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "append",
          objectId,
          expectedRevision,
          stableStringify(payload),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const current = yield* objects.read(owner, objectId);
          yield* checkRevision(objectId, expectedRevision, current.revision);
          if (current.readOnly) return yield* new SilanNoteError({ objectId, reason: "readOnly" });
          if (current.lifecycle !== "active") return yield* invalid;
          const page = {
            ...(yield* readPage(owner, objectId)),
            block_tree: yield* readBlocks(owner, objectId),
          };
          const state = pageState(page);
          const writes: Parameters<Model["commit"]>[0] = [];
          const model: Model = {
            state,
            selectedPageId: objectId,
            author: {
              id: owner.principalId,
              name: actor === "silan" ? "Silan" : owner.principalId,
              now,
            },
            canEdit: (id) => id === objectId,
            commit: (mutations) => {
              writes.push(...mutations);
            },
          };
          const result = yield* Effect.try({
            try: () =>
              "markdown" in payload
                ? importModelMarkdown(model, { page_id: objectId, markdown: payload.markdown })
                : createModelBlock(model, {
                    page_id: objectId,
                    text: payload.text,
                    ...(payload.kind === undefined ? {} : { kind: payload.kind }),
                    ...(payload.icon === undefined ? {} : { icon: payload.icon }),
                    ...(payload.color === undefined ? {} : { color: payload.color }),
                    ...(payload.parentBlockId === undefined
                      ? {}
                      : { parent_block_id: payload.parentBlockId }),
                    ...(payload.afterBlockId === undefined
                      ? {}
                      : { after_id: payload.afterBlockId }),
                  }),
            catch: () => invalid,
          });
          const roots = new Set("block_id" in result ? [result.block_id] : result.block_ids);
          const additions: unknown[] = [];
          const deletions: Array<SilanNoteBlockId> = [];
          for (const write of writes) {
            if (
              write.path.length !== 5 ||
              write.path[0] !== "pages" ||
              write.path[1] !== objectId ||
              write.path[2] !== "block_tree" ||
              write.path[3] !== "by_id"
            )
              continue;
            if (write.type === "set") additions.push(write.value);
            else if (write.type === "delete") deletions.push(SilanNoteBlockId.make(write.path[4]!));
          }
          if (
            additions.length === 0 ||
            additions.length > maxImportBlocks ||
            Object.keys(page.block_tree.by_id).length - deletions.length + additions.length >
              maxPageBlocks ||
            !additions.every(validBlock) ||
            additions.some(({ id }) => Object.hasOwn(page.block_tree.by_id, id)) ||
            !Array.from(roots).every((root) => additions.some(({ id }) => id === root))
          )
            return yield* invalid;
          const ids = additions.map(({ id }) => id);
          if (new Set(ids).size !== ids.length) return yield* invalid;
          const [existing] = yield* sql`
          SELECT block_id FROM silan_note_blocks WHERE ${target(owner, objectId)}
            AND block_id IN ${sql.in(ids)} LIMIT 1
        `;
          if (existing) return yield* invalid;
          const resolvedAdditions = yield* resolveAgentWikilinksInBlocks(
            owner,
            current.spaceId ?? null,
            additions as unknown as ReadonlyArray<Block>,
          );
          if (!resolvedAdditions.every(validBlock)) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              blocks: [
                ...resolvedAdditions.map((block) => ({ action: "put" as const, block })),
                ...deletions.map((blockId) => ({ action: "delete" as const, blockId })),
              ],
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [change],
            createdBlockIds: ids,
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  const createBlock = Effect.fn("SilanNotes.createBlock")(
    (
      authorize: Authorize,
      input: SilanCreateNoteBlockInput,
      actor: SilanNoteActor,
      botAuthor?: SilanNoteBotAuthor,
    ) => append(authorize, input, actor, botAuthor),
  );
  const importMarkdown = Effect.fn("SilanNotes.importMarkdown")(
    (
      authorize: Authorize,
      input: SilanImportNoteMarkdownInput,
      actor: SilanNoteActor,
      botAuthor?: SilanNoteBotAuthor,
    ) => append(authorize, input, actor, botAuthor),
  );

  const updatePage = Effect.fn("SilanNotes.updatePage")(function* (
    authorize: Authorize,
    input: SilanUpdateNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeUpdatePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["updatePage", objectId, expectedRevision, stableStringify(payload)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const fields: SilanNotePageFields = {
            ...(payload.icon === undefined ? {} : { icon: payload.icon }),
            ...(payload.favorite === undefined ? {} : { favorite: payload.favorite }),
            ...(payload.cover === undefined ? {} : { cover: payload.cover, cover_image: null }),
            ...(payload.font === undefined ? {} : { font: payload.font }),
            ...(payload.fullWidth === undefined ? {} : { full_width: payload.fullWidth }),
          };
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              ...(payload.title === undefined ? {} : { title: payload.title }),
              ...(Object.keys(fields).length ? { fields } : {}),
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const movePage = Effect.fn("SilanNotes.movePage")(function* (
    authorize: Authorize,
    input: SilanMoveNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeMovePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["movePage", objectId, expectedRevision, stableStringify(payload)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              fields: {
                parent_id: payload.parentId,
                ...(payload.rowOrder === undefined ? {} : { row_order: payload.rowOrder }),
              },
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const setPageLifecycle = Effect.fn("SilanNotes.setPageLifecycle")(function* (
    authorize: Authorize,
    input: SilanSetNotePageLifecycleInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeSetLifecycle(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, lifecycle } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["setPageLifecycle", objectId, expectedRevision, lifecycle],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action:
                lifecycle === "archived"
                  ? "archive"
                  : lifecycle === "trashed"
                    ? "trash"
                    : "restore",
              objectId,
              expectedRevision,
            },
            actor,
            now,
          );
          const scopeContextEpoch = yield* store.readEpoch(owner);
          return { changes: [change], scopeContextEpoch };
        }),
    );
  });

  const { updateBlocks, deleteBlocks, moveBlocks, replaceMarkdown } = makeNoteBlockEdits({
    sql,
    store,
    objects,
    readPage,
    readBlocks,
    resolveAgentWikilinksInBlocks,
    mutateObject,
    commitNotes,
  });
  const { insertMedia } = makeNoteMediaOps({
    store,
    objects,
    noteFiles,
    fileSystem,
    config,
    readPage,
    readBlocks,
    mutateObject,
    commitNotes,
  });
  const { createDatabase, upsertDatabaseRows, readDatabaseExport } = makeNoteDatabaseOps({
    sql,
    store,
    objects,
    readPage,
    readBlocks,
    resolveAgentWikilinksInBlocks,
    mutateObject,
    commitNotes,
  });
  const exportMarkdown = Effect.fn("SilanNotes.exportMarkdown")(function* (
    authorize: Authorize,
    input: SilanExportNoteMarkdownInput,
  ) {
    const owner = yield* authorize;
    const exported = yield* exportRawMarkdown(Effect.succeed(owner), input);
    if (input.cursor !== undefined) return exported;
    const dbMeta = yield* readDatabaseExport(owner, exported.objectId);
    return dbMeta.database
      ? { ...exported, kind: "database" as const, database: dbMeta.database }
      : exported;
  }, store.readSnapshot);

  return SilanNotes.of({
    list,
    get,
    listBacklinks,
    listHistory,
    getHistory,
    mutate,
    findPages,
    exportMarkdown,
    pinReference,
    readObject: objects.read,
    createPage,
    createBlock,
    importMarkdown,
    replaceMarkdown,
    updatePage,
    insertMedia,
    createDatabase,
    upsertDatabaseRows,
    movePage,
    setPageLifecycle,
    updateBlocks,
    deleteBlocks,
    moveBlocks,
  });
});

export const layer = Layer.effect(SilanNotes, make);
