// @effect-diagnostics nodeBuiltinImport:off -- File existence check before read-only SQLite open.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SilanMind } from "@silan/mind";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { readLegacySnapshotSync } from "./legacySnapshotReader.ts";
import {
  SilanDeskLegacyImportError,
  SilanDeskPersistenceError,
  type SilanDeskLegacyImportResult,
} from "./SilanDeskTypes.ts";

export interface LegacyImportDetailedOutcome {
  readonly result: SilanDeskLegacyImportResult;
  readonly importedBeliefIds: ReadonlyArray<string>;
  readonly importedSourceIds: ReadonlyArray<string>;
}

export const importLegacyStateDetailed = Effect.fn("LegacyStateImporter.importDetailed")(function* (
  mind: SilanMind["Service"],
  sqlitePath: string,
): Effect.fn.Return<
  LegacyImportDetailedOutcome,
  SilanDeskLegacyImportError | SilanDeskPersistenceError
> {
  const trimmedPath = sqlitePath.trim();
  if (trimmedPath.length === 0 || trimmedPath.includes("\0")) {
    return yield* new SilanDeskLegacyImportError({ reason: "invalid_path" });
  }
  const resolvedPath = NodePath.resolve(trimmedPath);
  const existsAsFile = yield* Effect.sync(() => {
    try {
      return NodeFS.existsSync(resolvedPath) && NodeFS.statSync(resolvedPath).isFile();
    } catch {
      return false;
    }
  });
  if (!existsAsFile) {
    return yield* new SilanDeskLegacyImportError({ reason: "file_not_found" });
  }

  const snapshot = yield* Effect.try({
    try: () => readLegacySnapshotSync(resolvedPath),
    catch: (cause) => new SilanDeskLegacyImportError({ reason: "sqlite_read_failed", cause }),
  });

  const nowMs = yield* Clock.currentTimeMillis;
  const importedSourceIds: Array<string> = [];
  const importedBeliefIds: Array<string> = [];
  let importedSources = 0;
  let importedStated = 0;
  let importedInferred = 0;

  for (const note of snapshot.notes) {
    const sourceId = `legacy-note-${note.id}`;
    const existing = yield* mind.getSource(sourceId).pipe(
      Effect.as(true),
      Effect.catchTags({ SilanMindNotFoundError: () => Effect.succeed(false) }),
      Effect.mapError(
        (cause) => new SilanDeskPersistenceError({ operation: "importLegacy.getSource", cause }),
      ),
    );
    if (existing) continue;
    yield* mind
      .recordSource({
        sourceId,
        kind: "file",
        title: note.title,
        content: note.content,
        author: "user",
        accessTier: "local_only",
        atMs: nowMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanDeskPersistenceError({ operation: "importLegacy.recordNoteSource", cause }),
        ),
      );
    importedSources += 1;
    importedSourceIds.push(sourceId);
  }

  for (const stated of snapshot.statedMemories) {
    const beliefId = `legacy-mem-${stated.id}`;
    const already = yield* mind.getBelief(beliefId).pipe(
      Effect.as(true),
      Effect.catchTags({ SilanMindNotFoundError: () => Effect.succeed(false) }),
      Effect.mapError(
        (cause) => new SilanDeskPersistenceError({ operation: "importLegacy.getBelief", cause }),
      ),
    );
    if (already) continue;
    const utteranceSourceId = `legacy-utterance-${stated.id}`;
    yield* mind
      .recordSource({
        sourceId: utteranceSourceId,
        kind: "utterance",
        title: "旧库原话迁入",
        content: stated.text,
        author: "user",
        accessTier: "local_only",
        atMs: nowMs,
      })
      .pipe(
        Effect.catchTags({ SilanMindConflictError: () => Effect.void }),
        Effect.mapError(
          (cause) =>
            new SilanDeskPersistenceError({ operation: "importLegacy.recordStatedSource", cause }),
        ),
      );
    yield* mind
      .recordBelief({
        beliefId,
        topicKey: beliefId,
        text: stated.text,
        tier: "stated",
        scope: "global",
        writtenByActor: "user",
        sourceIds: [utteranceSourceId],
        atMs: nowMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanDeskPersistenceError({ operation: "importLegacy.recordStatedBelief", cause }),
        ),
      );
    importedStated += 1;
    importedBeliefIds.push(beliefId);
  }

  for (const inferred of snapshot.inferredMemories) {
    const beliefId = `legacy-mem-${inferred.id}`;
    const already = yield* mind.getBelief(beliefId).pipe(
      Effect.as(true),
      Effect.catchTags({ SilanMindNotFoundError: () => Effect.succeed(false) }),
      Effect.mapError(
        (cause) => new SilanDeskPersistenceError({ operation: "importLegacy.getBelief", cause }),
      ),
    );
    if (already) continue;
    yield* mind
      .recordBelief({
        beliefId,
        topicKey: beliefId,
        text: inferred.text,
        tier: "inferred",
        scope: "global",
        writtenByActor: "model",
        atMs: nowMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanDeskPersistenceError({
              operation: "importLegacy.recordInferredBelief",
              cause,
            }),
        ),
      );
    importedInferred += 1;
    importedBeliefIds.push(beliefId);
  }

  return {
    result: {
      ok: true,
      importedSources,
      importedStated,
      importedInferred,
      filteredRetracted: snapshot.filteredRetracted,
    },
    importedBeliefIds,
    importedSourceIds,
  };
});

export const importLegacyState = Effect.fn("LegacyStateImporter.import")(function* (
  mind: SilanMind["Service"],
  sqlitePath: string,
): Effect.fn.Return<
  SilanDeskLegacyImportResult,
  SilanDeskLegacyImportError | SilanDeskPersistenceError
> {
  const outcome = yield* importLegacyStateDetailed(mind, sqlitePath);
  return outcome.result;
});
