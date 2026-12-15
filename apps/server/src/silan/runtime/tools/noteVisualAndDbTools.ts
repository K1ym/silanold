import type { CommandId } from "@t3tools/contracts";
import type { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import {
  MAX_SILAN_NOTE_SVG_BYTES,
  SilanCreateNoteDatabaseInput,
  SilanInsertNoteMediaInput,
  SilanNoteCoverId,
  SilanNoteDatabaseOptionColor,
  SilanNoteDatabasePropertyType,
  SilanNoteDatabaseViewKind,
  SilanNoteFont,
  SilanUpsertNoteDatabaseRowsInput,
  type SilanMutateNotesResult,
  type SilanNoteMutationError,
} from "@t3tools/contracts/silan/notes";
import { SilanAccessDeniedError, type SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { resolveNamedNote } from "../../execution/SilanActionGate.ts";
import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../../foundation/SilanRunStore.ts";
import type { SilanStore } from "../../foundation/SilanStore.ts";
import type * as UnifiedMemoryStore from "../../memory/SilanMemoryStore.ts";
import { resolveConversationImageAttachment } from "../../workspace/notes/noteMediaAndSvg.ts";
import type * as SilanRunControl from "../SilanRunControl.ts";
import type * as SilanService from "../SilanService.ts";
import type { NoteActions } from "./noteTools.ts";
import {
  formatToolSchemaError,
  idProperty,
  noteArgs,
  revisionProperty,
  summarizeSilanToolTarget,
  type SilanToolInventoryEntry,
  type SilanToolRespond,
  type SilanToolResult,
} from "./shared.ts";

export const noteCoverIds = SilanNoteCoverId.literals;
export const noteFonts = SilanNoteFont.literals;
const optionColors = SilanNoteDatabaseOptionColor.literals;
const propertyTypes = SilanNoteDatabasePropertyType.literals;
const viewKinds = SilanNoteDatabaseViewKind.literals;

export const noteVisualAndDbToolEntries = [
  {
    name: "insertNoteMedia",
    access: "write",
    description:
      "Insert a visual diagram (clean self-contained vector SVG, <=128KB, no scripts or external URLs) or an image attached in this conversation (attachmentId) into a Notes page as an inline image block (placement: 'block', default, with optional caption/width/afterBlockId/parentBlockId) or as the page's top banner (placement: 'cover'). Give either svg or attachmentId, not both.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        svg: { type: "string", minLength: 1, maxLength: MAX_SILAN_NOTE_SVG_BYTES },
        attachmentId: { type: "string", minLength: 1, maxLength: 200 },
        placement: { enum: ["block", "cover"] },
        fileName: { type: "string", minLength: 1, maxLength: 255 },
        caption: { type: "string", maxLength: 2_048 },
        width: { type: "integer", minimum: 40, maximum: 4000 },
        parentBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "createNoteDatabase",
    access: "write",
    description:
      "Create a structured Notes database (standalone, nested under parentNoteId, or embedded inline inside a document via inlineInObjectId + expectedRevision) with custom properties (text, number, checkbox, select, multi_select, status, date, relation), colored options (default, gray, brown, orange, yellow, green, blue, purple, pink, red), and views (table, board, list, gallery, calendar; board auto-binds groupBy, calendar auto-binds dateBy). Supports top icon, cover gradient (slate, dawn, moss, tide, orchid, clay, ink, paper), font, and fullWidth.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 512 },
        titleName: { type: "string", minLength: 1, maxLength: 120 },
        parentNoteId: idProperty,
        inlineInObjectId: idProperty,
        expectedRevision: revisionProperty,
        afterBlockId: idProperty,
        icon: { type: "string", maxLength: 64 },
        cover: { enum: noteCoverIds },
        font: { enum: noteFonts },
        fullWidth: { type: "boolean" },
        properties: {
          type: "array",
          maxItems: 32,
          items: {
            type: "object",
            properties: {
              id: { type: "string", maxLength: 64 },
              name: { type: "string", minLength: 1, maxLength: 120 },
              type: { enum: propertyTypes },
              options: {
                type: "array",
                maxItems: 64,
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string", maxLength: 64 },
                    name: { type: "string", minLength: 1, maxLength: 120 },
                    color: { enum: optionColors },
                    group: { enum: ["todo", "progress", "complete"] },
                  },
                  required: ["name"],
                  additionalProperties: false,
                },
              },
              defaultStatus: { type: "string", maxLength: 120 },
            },
            required: ["name", "type"],
            additionalProperties: false,
          },
        },
        views: {
          type: "array",
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              name: { type: "string", minLength: 1, maxLength: 120 },
              kind: { enum: viewKinds },
              groupBy: { type: "string", minLength: 1, maxLength: 120 },
              dateBy: { type: "string", minLength: 1, maxLength: 120 },
              cardPreview: { enum: ["cover", "content", "none"] },
              cardProperties: {
                type: "array",
                maxItems: 16,
                items: { type: "string", minLength: 1, maxLength: 120 },
              },
            },
            required: ["kind"],
            additionalProperties: false,
          },
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "upsertNoteDatabaseRows",
    access: "write",
    description:
      "Batch create or update up to 64 rows in a Notes database. Omit rowObjectId to create a new row (title required); supply rowObjectId + expectedRevision to update an existing row. properties accepts either property names or property IDs and maps status/select/multi_select option names or IDs automatically. Optional markdown populates or replaces the row's body.",
    parameters: {
      type: "object",
      properties: {
        databaseObjectId: idProperty,
        rows: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "object",
            properties: {
              rowObjectId: idProperty,
              expectedRevision: revisionProperty,
              title: { type: "string", minLength: 1, maxLength: 512 },
              icon: { type: "string", maxLength: 64 },
              cover: { anyOf: [{ enum: noteCoverIds }, { type: "null" }] },
              properties: {
                type: "object",
                additionalProperties: {
                  anyOf: [
                    { type: "string", maxLength: 4_096 },
                    { type: "number" },
                    { type: "boolean" },
                    {
                      type: "array",
                      maxItems: 32,
                      items: { type: "string", maxLength: 256 },
                    },
                    { type: "null" },
                  ],
                },
              },
              markdown: { type: "string", minLength: 1, maxLength: 16_384 },
            },
            additionalProperties: false,
          },
        },
      },
      required: ["databaseObjectId", "rows"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

const { commandId: _mediaCmd, ...insertMediaFields } = SilanInsertNoteMediaInput.fields;
const {
  commandId: _dbCmd,
  objectId: _dbObjId,
  spaceId: _dbSpaceId,
  ...createDbFields
} = SilanCreateNoteDatabaseInput.fields;
const { commandId: _rowsCmd, ...upsertRowsFields } = SilanUpsertNoteDatabaseRowsInput.fields;

const InsertNoteMediaToolArguments = Schema.Struct({
  ...insertMediaFields,
  attachmentId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.svg !== undefined) !== (input.attachmentId !== undefined) ||
      "Give either svg or attachmentId, not both",
  ),
  Schema.makeFilter(
    (input) =>
      !(input.parentBlockId && input.afterBlockId) ||
      "Give parentBlockId or afterBlockId, not both",
  ),
  Schema.makeFilter(
    (input) =>
      input.placement !== "cover" ||
      (input.parentBlockId === undefined && input.afterBlockId === undefined) ||
      "cover placement does not take parentBlockId or afterBlockId",
  ),
);

const CreateNoteDatabaseToolArguments = Schema.Struct(createDbFields).check(
  Schema.makeFilter(
    (i) =>
      !(i.parentNoteId && i.inlineInObjectId) || "Give parentNoteId or inlineInObjectId, not both",
  ),
  Schema.makeFilter(
    (i) =>
      i.inlineInObjectId === undefined ||
      i.expectedRevision !== undefined ||
      "inlineInObjectId requires expectedRevision",
  ),
  Schema.makeFilter(
    (i) =>
      i.afterBlockId === undefined ||
      i.inlineInObjectId !== undefined ||
      "afterBlockId requires inlineInObjectId",
  ),
);

const UpsertNoteDatabaseRowsToolArguments = Schema.Struct(upsertRowsFields);

const decodeInsertMedia = Schema.decodeUnknownResult(InsertNoteMediaToolArguments, noteArgs);
const decodeCreateDatabase = Schema.decodeUnknownResult(CreateNoteDatabaseToolArguments, noteArgs);
const decodeUpsertRows = Schema.decodeUnknownResult(UpsertNoteDatabaseRowsToolArguments, noteArgs);

type InsertNoteMediaToolArgs = typeof InsertNoteMediaToolArguments.Type;
type CreateNoteDatabaseToolArgs = typeof CreateNoteDatabaseToolArguments.Type;
type UpsertNoteDatabaseRowsToolArgs = typeof UpsertNoteDatabaseRowsToolArguments.Type;

export interface NoteVisualAndDbActions {
  readonly insertNoteMedia: (
    input: InsertNoteMediaToolArgs,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
  readonly createNoteDatabase: (
    input: CreateNoteDatabaseToolArgs,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
  readonly upsertNoteDatabaseRows: (
    input: UpsertNoteDatabaseRowsToolArgs,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
}

export interface ToolStartMaterialRef {
  readonly materialId: string;
  readonly name: string;
}

export function resolveToolStartTarget(
  call: SilanModelToolCall,
  contextMaterials: ReadonlyArray<ToolStartMaterialRef>,
  steeredMaterials: ReadonlyArray<ToolStartMaterialRef>,
  externalTarget: string | undefined,
): string | undefined {
  if (call.toolName === "saveMemory") return undefined;
  if (call.toolName === "inspectMaterial") {
    const materialId = call.arguments.materialId;
    if (typeof materialId !== "string") return undefined;
    const found =
      contextMaterials.find((item) => item.materialId === materialId) ??
      steeredMaterials.find((item) => item.materialId === materialId);
    return summarizeSilanToolTarget(found?.name);
  }
  if (
    call.toolName === "findNotes" ||
    call.toolName === "findConversations" ||
    call.toolName === "searchMemory" ||
    call.toolName === "webSearch"
  ) {
    return summarizeSilanToolTarget(call.arguments.query);
  }
  if (call.toolName === "openMemory" && Array.isArray(call.arguments.memoryIds)) {
    const ids = call.arguments.memoryIds.filter((id): id is string => typeof id === "string");
    return summarizeSilanToolTarget(ids.join(", "));
  }
  if (call.toolName === "readMemoryEvidence") {
    return summarizeSilanToolTarget(call.arguments.memoryId);
  }
  if (
    call.toolName === "createNote" ||
    call.toolName === "createNoteDatabase" ||
    call.toolName === "proposeWork" ||
    call.toolName === "setConversationTitle"
  ) {
    return summarizeSilanToolTarget(call.arguments.title);
  }
  if (call.toolName === "insertNoteMedia") {
    return summarizeSilanToolTarget(call.arguments.caption ?? call.arguments.fileName);
  }
  if (call.toolName === "proposeBot") return summarizeSilanToolTarget(call.arguments.name);
  if (call.toolName === "createBotFromTemplate") {
    return summarizeSilanToolTarget(call.arguments.name ?? call.arguments.templateId);
  }
  if (call.toolName === "appendBotSkillNote") {
    return summarizeSilanToolTarget(call.arguments.lesson);
  }
  if (call.toolName === "readWorkFile") return summarizeSilanToolTarget(call.arguments.path);
  if (call.toolName === "recallToolResult") return summarizeSilanToolTarget(call.arguments.id);
  if (call.toolName === "delegateSubtask") return summarizeSilanToolTarget(call.arguments.task);
  if (call.toolName === "requestCredential") return summarizeSilanToolTarget(call.arguments.label);
  if (call.toolName === "proposeMcpWrite") {
    return typeof call.arguments.server === "string" && typeof call.arguments.tool === "string"
      ? summarizeSilanToolTarget(`${call.arguments.server}/${call.arguments.tool}`)
      : undefined;
  }
  return externalTarget;
}

export function noteVisualAndDbWriteCallTarget(call: SilanModelToolCall) {
  switch (call.toolName) {
    case "insertNoteMedia":
      return [call.arguments.objectId];
    case "createNoteDatabase":
      return [call.arguments.inlineInObjectId ?? call.arguments.title];
    case "upsertNoteDatabaseRows":
      return [call.arguments.databaseObjectId];
    default:
      return undefined;
  }
}

export const executeNoteVisualAndDbTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  notes: NoteVisualAndDbActions,
  respond: SilanToolRespond,
  formatError: (error: SilanNoteMutationError) => Record<string, unknown>,
): Effect.fn.Return<SilanToolResult | undefined> {
  if (call.toolName === "insertNoteMedia") {
    const decoded = decodeInsertMedia(call.arguments);
    if (Result.isFailure(decoded)) {
      return respond({
        error: "invalidArguments",
        message: formatToolSchemaError(decoded.failure),
      });
    }
    const result = yield* Effect.result(notes.insertNoteMedia(decoded.success));
    if (Result.isFailure(result)) return respond(formatError(result.failure));
    const { objectId, revision } = result.success.changes[0]!;
    return respond({
      objectId,
      revision,
      ...(result.success.createdBlockIds ? { blockIds: result.success.createdBlockIds } : {}),
    });
  }
  if (call.toolName === "createNoteDatabase") {
    const decoded = decodeCreateDatabase(call.arguments);
    if (Result.isFailure(decoded)) {
      return respond({
        error: "invalidArguments",
        message: formatToolSchemaError(decoded.failure),
      });
    }
    const result = yield* Effect.result(notes.createNoteDatabase(decoded.success));
    if (Result.isFailure(result)) return respond(formatError(result.failure));
    const [dbChange, hostChange] = result.success.changes;
    return respond({
      objectId: dbChange!.objectId,
      revision: dbChange!.revision,
      ...(hostChange
        ? { hostObjectId: hostChange.objectId, hostRevision: hostChange.revision }
        : {}),
      ...(result.success.createdBlockIds ? { blockIds: result.success.createdBlockIds } : {}),
    });
  }
  if (call.toolName === "upsertNoteDatabaseRows") {
    const decoded = decodeUpsertRows(call.arguments);
    if (Result.isFailure(decoded)) {
      return respond({
        error: "invalidArguments",
        message: formatToolSchemaError(decoded.failure),
      });
    }
    const result = yield* Effect.result(notes.upsertNoteDatabaseRows(decoded.success));
    if (Result.isFailure(result)) return respond(formatError(result.failure));
    return respond({
      databaseObjectId: decoded.success.databaseObjectId,
      rows: result.success.changes.map(({ objectId, revision }) => ({
        rowObjectId: objectId,
        revision,
      })),
    });
  }
  return undefined;
});

type RuntimeRun = NonNullable<Effect.Success<ReturnType<SilanRunStore["Service"]["get"]>>>;
type DisclosureContext = Effect.Success<
  ReturnType<UnifiedMemoryStore.SilanMemoryStore["Service"]["loadDisclosureContext"]>
>;
type ConversationRecord = Effect.Success<ReturnType<SilanStore["Service"]["readConversation"]>>;

export function buildForegroundNoteActions(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly job: SilanJob;
  readonly run: RuntimeRun;
  readonly commandId: CommandId;
  readonly conversation: ConversationRecord;
  readonly actorKind: "bot" | "silan";
  readonly actorBotProp: {
    readonly botId?: NonNullable<UnifiedMemoryStore.SilanMemoryAccessLogInput["botId"]>;
  };
  readonly disclosure: DisclosureContext;
  readonly contextBasisInput: string;
  readonly steered: ReadonlyArray<{ readonly input: string }>;
  readonly namedNotes: Set<SilanWorkObjectId>;
  readonly trackMemoryAccess: (entry: UnifiedMemoryStore.SilanMemoryAccessLogInput) => void;
  readonly markHasCreatedNote: () => void;
}): NoteActions {
  const {
    sql,
    control,
    service,
    job,
    run,
    commandId,
    conversation,
    actorKind,
    actorBotProp,
    disclosure,
    contextBasisInput,
    steered,
    namedNotes,
    trackMemoryAccess,
    markHasCreatedNote,
  } = deps;
  const targetSpaceId: SilanSpaceId | null = conversation.spaceId ?? null;

  return {
    findNotes: (input) =>
      service.findRunNotePages(job, run, input).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (input.after !== undefined) return;
            const named = resolveNamedNote(
              steered.at(-1)?.input ?? contextBasisInput,
              input.query,
              result,
            );
            if (named) namedNotes.add(named);
          }),
        ),
      ),
    readNote: (input) =>
      service.exportRunNoteMarkdown(job, run, input).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            const matched = disclosure.noteSections.find(
              (section) => section.objectId === input.objectId,
            );
            if (!matched) return;
            const sectionForBlocks =
              input.blockIds && input.blockIds.length > 0
                ? disclosure.noteSections.find(
                    (section) =>
                      section.objectId === input.objectId &&
                      input.blockIds!.some((id) => section.blockIds.includes(id)),
                  )
                : undefined;
            trackMemoryAccess({
              actorKind,
              ...actorBotProp,
              conversationId: run.conversationId,
              runId: run.id,
              noteObjectId: input.objectId,
              noteSectionId: sectionForBlocks?.sectionId ?? matched.sectionId,
              layer: "L2",
              accessKind: "opened",
              sourceSpaceId: matched.spaceId,
              targetSpaceId,
            });
          }),
        ),
      ),
    createNote: (input) =>
      service.createRunNote(job, run, { ...input, commandId }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            markHasCreatedNote();
          }),
        ),
      ),
    appendToNote: (input) =>
      service.appendRunNote(job, run, { ...input, commandId }, namedNotes.has(input.objectId)),
    replaceNoteMarkdown: (input) =>
      service.replaceRunNote(job, run, { ...input, commandId }, namedNotes.has(input.objectId)),
    insertNoteMedia: Effect.fn("SilanRuntime.insertNoteMedia")(function* (input) {
      const { attachmentId, ...rest } = input;
      if (attachmentId === undefined) {
        return yield* service.insertRunNoteMedia(
          job,
          run,
          { ...rest, commandId },
          namedNotes.has(rest.objectId),
        );
      }
      const owner = yield* control
        .fenceRunning(job, run)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const verified = yield* resolveConversationImageAttachment(
        sql,
        owner,
        run.conversationId,
        attachmentId,
      );
      return yield* service.insertRunNoteMedia(
        job,
        run,
        { ...rest, commandId },
        namedNotes.has(rest.objectId),
        verified,
      );
    }),
    createNoteDatabase: (input) =>
      service
        .createRunNoteDatabase(
          job,
          run,
          { ...input, commandId },
          input.inlineInObjectId !== undefined && namedNotes.has(input.inlineInObjectId),
        )
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              markHasCreatedNote();
            }),
          ),
        ),
    upsertNoteDatabaseRows: (input) =>
      service.upsertRunNoteDatabaseRows(
        job,
        run,
        { ...input, commandId },
        namedNotes.has(input.databaseObjectId),
      ),
  };
}
