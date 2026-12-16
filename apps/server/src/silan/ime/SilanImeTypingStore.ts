import { IsoDateTime, type AuthSessionId } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import {
  IME_TYPING_EVENT_META_MAX_BYTES,
  ImeTypingEvent,
  ImeTypingEventMeta,
  SilanImeTypingError,
  type ImeAppScene,
  type ImeDeleteDeviceEventsRange,
  type ImeDeleteDeviceEventsResponse,
  type ImeIngestEventsResponse,
  type ImeTypingDeviceSummary,
  type ImeTypingEventInput,
  type ImeTypingEventKind,
  type SilanImeDeleteEventsInput,
  type SilanImeDeleteEventsResult,
  type SilanImeExportEventsInput,
  type SilanImeExportEventsResult,
  type SilanImeListEventsInput,
  type SilanImeListEventsResult,
  type SilanImePromoteEventToMemoryInput,
  type SilanImePromoteEventToMemoryResult,
} from "@t3tools/contracts/silan/ime";
import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  summarizeSilanMemoryBody,
} from "@t3tools/contracts/silan/memory";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../foundation/SilanFtsTerms.ts";
import {
  SilanMemoryStore,
  type SilanMemoryOwner,
  type SilanMemoryStoreError,
} from "../memory/SilanMemoryStore.ts";
import { AuthSessions, Scheduler, ServerEnvironment } from "../ports/HostPort.ts";
import { imeEventContainsSensitiveSecret } from "./secretFilter.ts";

export const IME_TYPING_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const IME_TYPING_PRUNE_INTERVAL_MS = DAY_MS;
const IME_EVENTS_RATE_LIMIT_MAX_REQUESTS = 20;
const IME_EVENTS_RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_TRACKED_SESSIONS = 512;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const MAX_EXPORT_EVENTS = 50_000;
const SQL_IN_CHUNK_SIZE = 400;

const LOCAL_OWNER_SCOPE = SilanScopeId.make("personal:local-owner");
const LOCAL_PRINCIPAL_ID = SilanPrincipalId.make("local-owner");

const encodeMeta = Schema.encodeSync(Schema.fromJsonString(ImeTypingEventMeta));
const decodeMeta = Schema.decodeUnknownResult(Schema.fromJsonString(ImeTypingEventMeta));
const decodeTypingEvent = Schema.decodeUnknownSync(ImeTypingEvent);
const encodePrettyJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

export class SilanImeTypingRateLimitedError extends Schema.TaggedError<SilanImeTypingRateLimitedError>()(
  "SilanImeTypingRateLimitedError",
  {
    retryAfterSeconds: Schema.Int,
  },
) {
  override get message(): string {
    return "IME typing event ingest rate limit exceeded for this session.";
  }
}

interface TypingEventRow {
  readonly position: number;
  readonly eventId: string;
  readonly deviceSessionId: string;
  readonly deviceLabel: string | null;
  readonly kind: ImeTypingEventKind;
  readonly scene: ImeAppScene;
  readonly appLabel: string | null;
  readonly text: string;
  readonly metaJson: string | null;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly digestedMemoryId: string | null;
}

interface DeviceSummaryRow {
  readonly deviceSessionId: string;
  readonly deviceLabel: string | null;
  readonly eventCount: number;
  readonly lastOccurredAt: string;
}

interface EventsFilterFields {
  readonly query?: string | undefined;
  readonly deviceSessionId?: string | undefined;
  readonly scene?: ImeAppScene | undefined;
  readonly kind?: ImeTypingEventKind | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

function rowToTypingEvent(row: TypingEventRow): ImeTypingEvent {
  let meta: ImeTypingEvent["meta"] = null;
  if (row.metaJson !== null) {
    const decoded = decodeMeta(row.metaJson);
    if (Result.isSuccess(decoded)) {
      meta = decoded.success;
    }
  }
  return decodeTypingEvent({
    position: row.position,
    eventId: row.eventId,
    deviceSessionId: row.deviceSessionId,
    deviceLabel: row.deviceLabel,
    kind: row.kind,
    scene: row.scene,
    appLabel: row.appLabel,
    text: row.text,
    meta,
    occurredAt: IsoDateTime.make(row.occurredAt),
    receivedAt: IsoDateTime.make(row.receivedAt),
    digestedMemoryId:
      row.digestedMemoryId === null ? null : SilanMemoryId.make(row.digestedMemoryId),
  });
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function serializeBoundedMeta(meta: ImeTypingEventInput["meta"]): string | null {
  if (meta === undefined || meta === null) return null;
  const encoded = encodeMeta(meta);
  if (Buffer.byteLength(encoded, "utf8") > IME_TYPING_EVENT_META_MAX_BYTES) {
    return null;
  }
  return encoded;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function buildFtsAndQuery(query: string): string | undefined {
  const tokens = [...new Set(silanFtsTerms(query))].slice(0, 32);
  if (tokens.length === 0) return undefined;
  return tokens.map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND ");
}

function chunkArray<T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> {
  const chunks: Array<ReadonlyArray<T>> = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function formatMarkdownExport(events: ReadonlyArray<ImeTypingEvent>, exportedAt: string): string {
  const lines: string[] = [
    "# Silan IME Typing Data Export",
    "",
    `- Exported at: ${exportedAt}`,
    `- Total events: ${events.length}`,
  ];
  if (events.length === 0) {
    lines.push("", "_No typing events matched the export filter._");
    return `${lines.join("\n")}\n`;
  }

  let currentDate = "";
  for (const event of events) {
    const datePart = event.occurredAt.slice(0, 10);
    if (datePart !== currentDate) {
      currentDate = datePart;
      lines.push("", `## ${currentDate}`);
    }
    const timePart = event.occurredAt.slice(11, 19);
    const headerParts = [`**${timePart}Z**`, `\`${event.kind}\``, `\`${event.scene}\``];
    if (event.appLabel !== null) {
      headerParts.push(`app: ${event.appLabel}`);
    }
    if (event.deviceLabel !== null) {
      headerParts.push(`device: ${event.deviceLabel}`);
    }
    if (event.digestedMemoryId !== null) {
      headerParts.push(`memory: \`${event.digestedMemoryId}\``);
    }
    lines.push("", `- ${headerParts.join(" · ")}`, "");
    for (const textLine of event.text.split("\n")) {
      lines.push(`  > ${textLine}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function makeSlidingWindowLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();

  const pruneOld = (now: number) => {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, kept);
      }
    }
    while (buckets.size > RATE_LIMIT_MAX_TRACKED_SESSIONS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  // Untraced: called inside SilanImeTypingStore.ingestBatch which owns the tracing span.
  return Effect.fnUntraced(function* (sessionId: AuthSessionId) {
    const now = yield* Clock.currentTimeMillis;
    const cutoff = now - windowMs;
    const existing = buckets.get(sessionId);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (active.length >= maxRequests) {
      buckets.set(sessionId, active);
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return yield* new SilanImeTypingRateLimitedError({ retryAfterSeconds });
    }
    active.push(now);
    buckets.set(sessionId, active);
    if (buckets.size > RATE_LIMIT_MAX_TRACKED_SESSIONS) {
      pruneOld(now);
    }
  });
}

function hasAnyDeleteFilter(input: SilanImeDeleteEventsInput): boolean {
  return (
    input.all === true ||
    (input.eventIds !== undefined && input.eventIds.length > 0) ||
    (input.query !== undefined && input.query.trim().length > 0) ||
    input.deviceSessionId !== undefined ||
    input.scene !== undefined ||
    input.kind !== undefined ||
    input.from !== undefined ||
    input.to !== undefined
  );
}

export interface SilanImeIngestBatchInput {
  readonly sessionId: AuthSessionId;
  readonly deviceLabel?: string | null | undefined;
  readonly events: ReadonlyArray<ImeTypingEventInput>;
  readonly owner?: SilanMemoryOwner | undefined;
}

export interface SilanImeDeleteForDeviceSessionInput {
  readonly sessionId: AuthSessionId;
  readonly range: ImeDeleteDeviceEventsRange;
  readonly owner?: SilanMemoryOwner | undefined;
}

export interface SilanImePruneExpiredInput {
  readonly now?: DateTime.Utc | undefined;
  readonly retentionDays?: number | undefined;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const memoryStore = yield* SilanMemoryStore;
  const environmentIdentity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const authSessions = Option.getOrUndefined(
    yield* Effect.serviceOption(AuthSessions.AuthSessionRepository),
  );
  const checkIngestRateLimit = makeSlidingWindowLimiter(
    IME_EVENTS_RATE_LIMIT_MAX_REQUESTS,
    IME_EVENTS_RATE_LIMIT_WINDOW_MS,
  );

  // Untraced: helper inside service operations that own their tracing spans.
  const resolveDefaultOwner = Effect.fnUntraced(function* (): Effect.fn.Return<SilanMemoryOwner> {
    const environmentId = yield* environmentIdentity.getEnvironmentId;
    return { environmentId, ownerScope: LOCAL_OWNER_SCOPE };
  });

  // Untraced: helper inside ingestBatch/promoteToMemory which own their tracing spans.
  const ensureScopeState = Effect.fnUntraced(function* (owner: SilanMemoryOwner, nowIso: string) {
    yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${LOCAL_PRINCIPAL_ID}, 0, 0, ${nowIso}, ${nowIso}
      )
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `.pipe(Effect.orDie);
  });

  // Untraced: helper inside delete operations which own their tracing spans.
  const withSecureDelete = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
    const [pragma] = yield* sql<{ readonly secure_delete: number }>`PRAGMA secure_delete`.pipe(
      Effect.orDie,
    );
    return yield* Effect.acquireUseRelease(
      sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
      () => effect,
      () =>
        pragma?.secure_delete === 1
          ? Effect.void
          : (pragma?.secure_delete === 2
              ? sql`PRAGMA secure_delete = FAST`
              : sql`PRAGMA secure_delete = OFF`
            ).pipe(Effect.orDie),
    );
  });

  // Untraced: helper inside delete operations which own their tracing spans.
  const deletePositions = Effect.fnUntraced(function* (positions: ReadonlyArray<number>) {
    if (positions.length === 0) return 0;
    for (const chunk of chunkArray(positions, SQL_IN_CHUNK_SIZE)) {
      yield* sql`DELETE FROM silan_ime_typing_events_fts WHERE rowid IN ${sql.in(chunk)}`;
      yield* sql`DELETE FROM silan_ime_typing_events WHERE position IN ${sql.in(chunk)}`;
    }
    return positions.length;
  }, Effect.orDie);

  const eventColumns = sql`
    e.position AS position,
    e.event_id AS eventId,
    e.device_session_id AS deviceSessionId,
    e.device_label AS deviceLabel,
    e.kind AS kind,
    e.scene AS scene,
    e.app_label AS appLabel,
    e.text AS text,
    e.meta_json AS metaJson,
    e.occurred_at AS occurredAt,
    e.received_at AS receivedAt,
    e.digested_memory_id AS digestedMemoryId
  `;

  const buildFilterClauses = (owner: SilanMemoryOwner, filter: EventsFilterFields) => {
    const trimmedQuery = filter.query?.trim() ?? "";
    const ftsMatch = trimmedQuery.length > 0 ? buildFtsAndQuery(trimmedQuery) : undefined;
    const fromClause =
      ftsMatch !== undefined
        ? sql`FROM silan_ime_typing_events_fts fts JOIN silan_ime_typing_events e ON e.position = fts.rowid`
        : sql`FROM silan_ime_typing_events e`;
    const queryClause =
      ftsMatch !== undefined
        ? sql`AND silan_ime_typing_events_fts MATCH ${ftsMatch}`
        : trimmedQuery.length > 0
          ? sql`AND (e.text LIKE ${`%${escapeLikePattern(trimmedQuery)}%`} ESCAPE '\\' OR COALESCE(e.app_label, '') LIKE ${`%${escapeLikePattern(trimmedQuery)}%`} ESCAPE '\\')`
          : sql``;
    const whereClause = sql`
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        ${queryClause}
        ${filter.deviceSessionId === undefined ? sql`` : sql`AND e.device_session_id = ${filter.deviceSessionId}`}
        ${filter.scene === undefined ? sql`` : sql`AND e.scene = ${filter.scene}`}
        ${filter.kind === undefined ? sql`` : sql`AND e.kind = ${filter.kind}`}
        ${filter.from === undefined ? sql`` : sql`AND e.occurred_at >= ${filter.from}`}
        ${filter.to === undefined ? sql`` : sql`AND e.occurred_at <= ${filter.to}`}
    `;
    return { fromClause, whereClause };
  };

  // Untraced: helper inside ingestBatch which owns the tracing span.
  const resolveDeviceLabel = Effect.fnUntraced(function* (
    sessionId: AuthSessionId,
    explicitLabel: string | null | undefined,
  ): Effect.fn.Return<string | null> {
    if (explicitLabel !== undefined) {
      return normalizeOptionalString(explicitLabel);
    }
    if (authSessions === undefined) return null;
    const session = yield* authSessions
      .getById({ sessionId })
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(session) ? normalizeOptionalString(session.value.client.label) : null;
  });

  const ingestBatch = Effect.fn("SilanImeTypingStore.ingestBatch")(function* (
    input: SilanImeIngestBatchInput,
  ): Effect.fn.Return<ImeIngestEventsResponse, SilanImeTypingRateLimitedError> {
    yield* checkIngestRateLimit(input.sessionId);
    if (input.events.length === 0) {
      return { acceptedIds: [], deduplicatedIds: [], filteredIds: [] };
    }

    const owner = input.owner ?? (yield* resolveDefaultOwner());
    const receivedAt = DateTime.formatIso(yield* DateTime.now);
    const deviceLabel = yield* resolveDeviceLabel(input.sessionId, input.deviceLabel);

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* ensureScopeState(owner, receivedAt);

          const acceptedIds: string[] = [];
          const deduplicatedIds: string[] = [];
          const filteredIds: string[] = [];
          const seenInBatch = new Set<string>();

          for (const event of input.events) {
            if (seenInBatch.has(event.clientEventId)) {
              deduplicatedIds.push(event.clientEventId);
              continue;
            }
            seenInBatch.add(event.clientEventId);

            if (imeEventContainsSensitiveSecret({ text: event.text, meta: event.meta })) {
              filteredIds.push(event.clientEventId);
              continue;
            }

            const appLabel = normalizeOptionalString(event.appLabel);
            const metaJson = serializeBoundedMeta(event.meta);
            const [inserted] = yield* sql<{ readonly position: number }>`
              INSERT OR IGNORE INTO silan_ime_typing_events (
                environment_id, owner_scope, event_id, device_session_id, device_label,
                kind, scene, app_label, text, meta_json, occurred_at, received_at, digested_memory_id
              ) VALUES (
                ${owner.environmentId},
                ${owner.ownerScope},
                ${event.clientEventId},
                ${input.sessionId},
                ${deviceLabel},
                ${event.kind},
                ${event.scene},
                ${appLabel},
                ${event.text},
                ${metaJson},
                ${event.occurredAt},
                ${receivedAt},
                NULL
              )
              RETURNING position
            `.pipe(Effect.orDie);

            if (!inserted) {
              deduplicatedIds.push(event.clientEventId);
              continue;
            }

            const tokens = silanFtsTerms(event.text).join(" ");
            const appTokens = appLabel !== null ? silanFtsTerms(appLabel).join(" ") : "";
            yield* sql`
              INSERT INTO silan_ime_typing_events_fts (
                rowid, tokens, app_tokens, environment_id, owner_scope, event_id
              ) VALUES (
                ${inserted.position},
                ${tokens},
                ${appTokens},
                ${owner.environmentId},
                ${owner.ownerScope},
                ${event.clientEventId}
              )
            `.pipe(Effect.orDie);
            acceptedIds.push(event.clientEventId);
          }

          return { acceptedIds, deduplicatedIds, filteredIds };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  const deleteForDeviceSession = Effect.fn("SilanImeTypingStore.deleteForDeviceSession")(function* (
    input: SilanImeDeleteForDeviceSessionInput,
  ): Effect.fn.Return<ImeDeleteDeviceEventsResponse> {
    const owner = input.owner ?? (yield* resolveDefaultOwner());
    const now = yield* DateTime.now;
    const cutoffIso =
      input.range === "24h"
        ? DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(now) - DAY_MS))
        : undefined;

    const deletedCount = yield* sql
      .withTransaction(
        withSecureDelete(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly position: number }>`
              SELECT position
              FROM silan_ime_typing_events
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND device_session_id = ${input.sessionId}
                ${cutoffIso === undefined ? sql`` : sql`AND occurred_at >= ${cutoffIso}`}
            `.pipe(Effect.orDie);
            return yield* deletePositions(rows.map((row) => row.position));
          }),
        ),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    return { deletedCount };
  });

  const list = Effect.fn("SilanImeTypingStore.list")(function* (
    owner: SilanMemoryOwner,
    input: SilanImeListEventsInput = {},
  ) {
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_LIST_LIMIT), MAX_LIST_LIMIT);
    const { fromClause, whereClause } = buildFilterClauses(owner, input);

    let cursorClause = sql``;
    if (input.before !== undefined) {
      const [cursorRow] = yield* sql<{
        readonly occurredAt: string;
        readonly position: number;
      }>`
        SELECT occurred_at AS occurredAt, position
        FROM silan_ime_typing_events
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND position = ${input.before}
        LIMIT 1
      `;
      cursorClause =
        cursorRow !== undefined
          ? sql`AND (e.occurred_at < ${cursorRow.occurredAt} OR (e.occurred_at = ${cursorRow.occurredAt} AND e.position < ${cursorRow.position}))`
          : sql`AND e.position < ${input.before}`;
    }

    const rows = yield* sql<TypingEventRow>`
      SELECT ${eventColumns}
      ${fromClause}
      ${whereClause}
      ${cursorClause}
      ORDER BY e.occurred_at DESC, e.position DESC
      LIMIT ${limit + 1}
    `;

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const events = pageRows.map(rowToTypingEvent);
    const nextCursor = hasMore ? (pageRows[pageRows.length - 1]?.position ?? null) : null;

    const [countRow] = yield* sql<{ readonly total: number }>`
      SELECT count(*) AS total
      ${fromClause}
      ${whereClause}
    `;

    const deviceRows = yield* sql<DeviceSummaryRow>`
      SELECT
        device_session_id AS deviceSessionId,
        MAX(device_label) AS deviceLabel,
        count(*) AS eventCount,
        MAX(occurred_at) AS lastOccurredAt
      FROM silan_ime_typing_events
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
      GROUP BY device_session_id
      ORDER BY lastOccurredAt DESC, deviceSessionId ASC
    `;

    const devices: ImeTypingDeviceSummary[] = deviceRows.map((row) => ({
      deviceSessionId: row.deviceSessionId,
      deviceLabel: row.deviceLabel,
      eventCount: row.eventCount,
      lastOccurredAt: IsoDateTime.make(row.lastOccurredAt),
    }));

    return {
      events,
      nextCursor,
      totalCount: countRow?.total ?? 0,
      devices,
    };
  }, Effect.orDie);

  const exportEvents = Effect.fn("SilanImeTypingStore.exportEvents")(function* (
    owner: SilanMemoryOwner,
    input: SilanImeExportEventsInput,
  ): Effect.fn.Return<SilanImeExportEventsResult> {
    const exportedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const { fromClause, whereClause } = buildFilterClauses(owner, input);
    const rows = yield* sql<TypingEventRow>`
      SELECT ${eventColumns}
      ${fromClause}
      ${whereClause}
      ORDER BY e.occurred_at DESC, e.position DESC
      LIMIT ${MAX_EXPORT_EVENTS}
    `.pipe(Effect.orDie);
    const events = rows.map(rowToTypingEvent);
    const dateSlug = exportedAt.slice(0, 10);

    if (input.format === "json") {
      return {
        format: "json",
        filename: `silan-ime-typing-${dateSlug}.json`,
        mimeType: "application/json; charset=utf-8",
        content: encodePrettyJson({
          version: 1,
          exportedAt,
          eventCount: events.length,
          events,
        }),
        eventCount: events.length,
        exportedAt,
      };
    }

    return {
      format: "markdown",
      filename: `silan-ime-typing-${dateSlug}.md`,
      mimeType: "text/markdown; charset=utf-8",
      content: formatMarkdownExport(events, exportedAt),
      eventCount: events.length,
      exportedAt,
    };
  });

  const deleteEvents = Effect.fn("SilanImeTypingStore.deleteEvents")(function* (
    owner: SilanMemoryOwner,
    input: SilanImeDeleteEventsInput,
  ): Effect.fn.Return<SilanImeDeleteEventsResult, SilanImeTypingError> {
    if (!hasAnyDeleteFilter(input)) {
      return yield* new SilanImeTypingError({ reason: "invalidFilter" });
    }

    const { fromClause, whereClause } = buildFilterClauses(owner, input);
    const eventIdClause =
      input.eventIds !== undefined && input.eventIds.length > 0
        ? sql`AND e.event_id IN ${sql.in(input.eventIds)}`
        : sql``;

    const { deletedCount, candidateMemoryIds } = yield* sql
      .withTransaction(
        withSecureDelete(
          Effect.gen(function* () {
            const matched = yield* sql<{
              readonly position: number;
              readonly eventId: string;
              readonly digestedMemoryId: string | null;
            }>`
              SELECT e.position AS position, e.event_id AS eventId, e.digested_memory_id AS digestedMemoryId
              ${fromClause}
              ${whereClause}
              ${eventIdClause}
            `.pipe(Effect.orDie);

            if (matched.length === 0) {
              return { deletedCount: 0, candidateMemoryIds: [] as SilanMemoryId[] };
            }

            const candidateIds = new Set<SilanMemoryId>();
            if (input.deleteUnconfirmedMemories === true) {
              const eventIds = matched.map((row) => row.eventId);
              for (const chunk of chunkArray(eventIds, SQL_IN_CHUNK_SIZE)) {
                const sourceRows = yield* sql<{ readonly memoryId: string }>`
                  SELECT memory_id AS memoryId
                  FROM silan_memory_entries
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND status = 'candidate'
                    AND confirmed = 0
                    AND source_kind = 'imeEvent'
                    AND source_id IN ${sql.in(chunk)}
                `.pipe(Effect.orDie);
                for (const row of sourceRows) {
                  candidateIds.add(SilanMemoryId.make(row.memoryId));
                }
              }
              const digestedIds = matched
                .map((row) => row.digestedMemoryId)
                .filter((id): id is string => id !== null);
              for (const chunk of chunkArray(digestedIds, SQL_IN_CHUNK_SIZE)) {
                const digestedRows = yield* sql<{ readonly memoryId: string }>`
                  SELECT memory_id AS memoryId
                  FROM silan_memory_entries
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND status = 'candidate'
                    AND confirmed = 0
                    AND memory_id IN ${sql.in(chunk)}
                `.pipe(Effect.orDie);
                for (const row of digestedRows) {
                  candidateIds.add(SilanMemoryId.make(row.memoryId));
                }
              }
            }

            const deleted = yield* deletePositions(matched.map((row) => row.position));
            return { deletedCount: deleted, candidateMemoryIds: [...candidateIds] };
          }),
        ),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    let deletedCandidateMemoryCount = 0;
    for (const memoryId of candidateMemoryIds) {
      const removed = yield* memoryStore.forget(owner, { memoryId }).pipe(
        Effect.as(true),
        Effect.catchTags({
          SilanMemoryStoreError: (error) =>
            error.reason === "notFound" ? Effect.succeed(false) : Effect.die(error),
        }),
      );
      if (removed) deletedCandidateMemoryCount += 1;
    }

    return { deletedCount, deletedCandidateMemoryCount };
  });

  const promoteToMemory = Effect.fn("SilanImeTypingStore.promoteToMemory")(function* (
    owner: SilanMemoryOwner,
    input: SilanImePromoteEventToMemoryInput,
  ): Effect.fn.Return<
    SilanImePromoteEventToMemoryResult,
    SilanImeTypingError | SilanMemoryStoreError
  > {
    const [row] = yield* sql<TypingEventRow>`
      SELECT ${eventColumns}
      FROM silan_ime_typing_events e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.event_id = ${input.eventId}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!row) {
      return yield* new SilanImeTypingError({ reason: "notFound" });
    }
    const event = rowToTypingEvent(row);

    if (event.digestedMemoryId !== null) {
      const existing = yield* memoryStore.get(owner, event.digestedMemoryId);
      if (existing !== null) {
        return { event, memory: existing, alreadyPromoted: true };
      }
    }

    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* ensureScopeState(owner, nowIso);

    const rawBody = input.body?.trim() ?? event.text.trim();
    const boundedBody =
      rawBody.length <= SILAN_MEMORY_BODY_MAX_LENGTH
        ? rawBody
        : summarizeSilanMemoryBody(rawBody, SILAN_MEMORY_BODY_MAX_LENGTH);

    const memory = yield* memoryStore.record(owner, {
      scope: { kind: "global" },
      kind: input.kind ?? "fact",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      confirmed: false,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      body: boundedBody,
      tags: ["source:ime"],
      source: {
        kind: "imeEvent",
        id: event.eventId,
        revision: SilanRevision.make(1),
      },
      evidenceQuote: event.text,
      now: nowIso,
    });

    yield* sql`
      UPDATE silan_ime_typing_events
      SET digested_memory_id = ${memory.id}
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND event_id = ${event.eventId}
    `.pipe(Effect.orDie);

    return {
      event: { ...event, digestedMemoryId: memory.id },
      memory,
      alreadyPromoted: false,
    };
  });

  const pruneExpired = Effect.fn("SilanImeTypingStore.pruneExpired")(function* (
    input: SilanImePruneExpiredInput = {},
  ): Effect.fn.Return<{ readonly deletedCount: number }> {
    const retentionDays = input.retentionDays ?? IME_TYPING_RETENTION_DAYS;
    if (retentionDays <= 0) {
      return { deletedCount: 0 };
    }
    const now = input.now ?? (yield* DateTime.now);
    const cutoffIso = DateTime.formatIso(
      DateTime.makeUnsafe(DateTime.toEpochMillis(now) - retentionDays * DAY_MS),
    );
    const deletedCount = yield* sql
      .withTransaction(
        withSecureDelete(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly position: number }>`
              SELECT position
              FROM silan_ime_typing_events
              WHERE received_at < ${cutoffIso}
            `.pipe(Effect.orDie);
            return yield* deletePositions(rows.map((row) => row.position));
          }),
        ),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    return { deletedCount };
  });

  const scheduler = Option.getOrUndefined(yield* Effect.serviceOption(Scheduler.Scheduler));
  if (scheduler !== undefined) {
    const lastPrunedAtMs = yield* Ref.make<number | null>(null);
    const runDailyRetention = Effect.fn("SilanImeTypingStore.runDailyRetention")(function* () {
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const previousMs = yield* Ref.get(lastPrunedAtMs);
      if (
        previousMs !== null &&
        nowMs >= previousMs &&
        nowMs - previousMs < IME_TYPING_PRUNE_INTERVAL_MS
      ) {
        return;
      }
      yield* pruneExpired({ now });
      yield* Ref.set(lastPrunedAtMs, nowMs);
    });
    yield* scheduler.register("silan-ime-typing-retention", runDailyRetention());
  }

  return SilanImeTypingStore.of({
    ingestBatch,
    deleteForDeviceSession,
    list,
    exportEvents,
    deleteEvents,
    promoteToMemory,
    pruneExpired,
  });
});

export class SilanImeTypingStore extends Context.Service<
  SilanImeTypingStore,
  {
    readonly ingestBatch: (
      input: SilanImeIngestBatchInput,
    ) => Effect.Effect<ImeIngestEventsResponse, SilanImeTypingRateLimitedError>;
    readonly deleteForDeviceSession: (
      input: SilanImeDeleteForDeviceSessionInput,
    ) => Effect.Effect<ImeDeleteDeviceEventsResponse>;
    readonly list: (
      owner: SilanMemoryOwner,
      input?: SilanImeListEventsInput,
    ) => Effect.Effect<SilanImeListEventsResult>;
    readonly exportEvents: (
      owner: SilanMemoryOwner,
      input: SilanImeExportEventsInput,
    ) => Effect.Effect<SilanImeExportEventsResult>;
    readonly deleteEvents: (
      owner: SilanMemoryOwner,
      input: SilanImeDeleteEventsInput,
    ) => Effect.Effect<SilanImeDeleteEventsResult, SilanImeTypingError>;
    readonly promoteToMemory: (
      owner: SilanMemoryOwner,
      input: SilanImePromoteEventToMemoryInput,
    ) => Effect.Effect<
      SilanImePromoteEventToMemoryResult,
      SilanImeTypingError | SilanMemoryStoreError
    >;
    readonly pruneExpired: (
      input?: SilanImePruneExpiredInput,
    ) => Effect.Effect<{ readonly deletedCount: number }>;
  }
>()("t3/silan/ime/SilanImeTypingStore") {}

export const layer = Layer.effect(SilanImeTypingStore, make);
