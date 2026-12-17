import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import { SilanMemoryEntryKind, SilanMemoryScope, SilanMemorySensitivity } from "./memory.ts";
import { SilanSpaceStatus } from "./spaces.ts";

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

export const SilanSearchWorkspaceInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(200)),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  limitPerKind: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type SilanSearchWorkspaceInput = typeof SilanSearchWorkspaceInput.Type;

export const SilanWorkspaceSearchNoteHit = Schema.Struct({
  objectId: SilanWorkObjectId,
  title: Schema.String,
  spaceId: Schema.NullOr(SilanSpaceId),
  revision: SilanRevision,
  blockId: Schema.optionalKey(SilanNoteBlockId),
  snippet: Schema.optionalKey(Schema.String),
  updatedAt: IsoDateTime,
});
export type SilanWorkspaceSearchNoteHit = typeof SilanWorkspaceSearchNoteHit.Type;

export const SilanWorkspaceSearchMessageHit = Schema.Struct({
  conversationId: SilanConversationId,
  conversationTitle: Schema.NullOr(Schema.String),
  spaceId: Schema.NullOr(SilanSpaceId),
  messageId: SilanMessageId,
  snippet: Schema.String,
  createdAt: IsoDateTime,
});
export type SilanWorkspaceSearchMessageHit = typeof SilanWorkspaceSearchMessageHit.Type;

export const SilanWorkspaceSearchMemoryHit = Schema.Struct({
  memoryId: SilanMemoryId,
  summary: Schema.String,
  body: Schema.String,
  scope: SilanMemoryScope,
  kind: SilanMemoryEntryKind,
  sensitivity: SilanMemorySensitivity,
  updatedAt: IsoDateTime,
  duplicateCount: PositiveInt,
});
export type SilanWorkspaceSearchMemoryHit = typeof SilanWorkspaceSearchMemoryHit.Type;

export const SilanWorkspaceSearchSpaceHit = Schema.Struct({
  spaceId: SilanSpaceId,
  title: Schema.String,
  goal: Schema.String,
  status: SilanSpaceStatus,
  updatedAt: IsoDateTime,
});
export type SilanWorkspaceSearchSpaceHit = typeof SilanWorkspaceSearchSpaceHit.Type;

export const SilanSearchWorkspaceResult = Schema.Struct({
  query: Schema.String,
  notes: Schema.Array(SilanWorkspaceSearchNoteHit),
  messages: Schema.Array(SilanWorkspaceSearchMessageHit),
  memories: Schema.Array(SilanWorkspaceSearchMemoryHit),
  spaces: Schema.Array(SilanWorkspaceSearchSpaceHit),
});
export type SilanSearchWorkspaceResult = typeof SilanSearchWorkspaceResult.Type;
