// Wave 2D — offline reentry brief. On return after a long gap, aggregate real
// statev2 records (unfinished/finished work, pending proposals and credential
// requests, temporal memories that came due) into a concise brief. Pure reads
// only; nothing executes before the user reviews.

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanRunScope } from "../foundation/SilanRunStore.ts";

const SILAN_REENTRY_GAP_MS = 12 * 60 * 60 * 1000;
const SILAN_REENTRY_UPCOMING_MS = 24 * 60 * 60 * 1000;
const REENTRY_ITEM_LIMIT = 4;

export type SilanReentryItemKind =
  | "unfinishedWork"
  | "completedWork"
  | "pendingProposal"
  | "credentialRequest"
  | "dueMemory"
  | "upcomingMemory"
  | "queuedMessage";

export interface SilanReentryBriefItem {
  readonly kind: SilanReentryItemKind;
  readonly id: string;
  readonly summary: string;
}

export interface SilanReentryBrief {
  readonly gapMs: number;
  readonly items: ReadonlyArray<SilanReentryBriefItem>;
}

const clip = (text: string | null, max = 120) =>
  (text ?? "").replace(/\s+/gu, " ").trim().slice(0, max);

const loadTemporalItems = Effect.fn("SilanReentryBrief.temporal")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  window: { readonly previousIso: string; readonly nowIso: string; readonly upcomingIso: string },
) {
  const { previousIso, nowIso, upcomingIso } = window;
  const rows = yield* sql<{
    readonly id: string;
    readonly summary: string | null;
    readonly dueSoon: number;
  }>`
    SELECT t.lineage_id AS id, e.summary AS summary,
      CASE WHEN COALESCE(t.next_remind_at, t.due_at) > ${nowIso} THEN 1 ELSE 0 END AS dueSoon
    FROM silan_memory_temporal t
    JOIN silan_memory_entries e
      ON e.environment_id = t.environment_id
      AND e.owner_scope = t.owner_scope
      AND e.lineage_id = t.lineage_id
      AND e.status = 'active'
    WHERE t.environment_id = ${scope.environmentId}
      AND t.owner_scope = ${scope.ownerScope}
      AND t.time_status IN ('todo', 'in_progress')
      AND (
        (t.due_at IS NOT NULL AND t.due_at > ${previousIso} AND t.due_at <= ${upcomingIso})
        OR (t.next_remind_at IS NOT NULL AND t.next_remind_at > ${previousIso}
          AND t.next_remind_at <= ${upcomingIso})
      )
    ORDER BY COALESCE(t.next_remind_at, t.due_at) ASC
    LIMIT ${REENTRY_ITEM_LIMIT * 2}
  `;
  const due: SilanReentryBriefItem[] = [];
  const upcoming: SilanReentryBriefItem[] = [];
  for (const row of rows) {
    const target = row.dueSoon === 1 ? upcoming : due;
    if (target.length >= REENTRY_ITEM_LIMIT) continue;
    target.push({
      kind: row.dueSoon === 1 ? "upcomingMemory" : "dueMemory",
      id: row.id,
      summary: clip(row.summary) || "temporal memory",
    });
  }
  return [...due, ...upcoming];
});

export const loadReentryBrief = Effect.fn("SilanReentryBrief.load")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  options: { readonly previousUserMessageAt: string | undefined; readonly nowMs: number },
) {
  if (options.previousUserMessageAt === undefined) return undefined;
  const previousMs = Date.parse(options.previousUserMessageAt);
  if (!Number.isFinite(previousMs)) return undefined;
  const gapMs = options.nowMs - previousMs;
  if (gapMs < SILAN_REENTRY_GAP_MS) return undefined;
  const previousIso = DateTime.formatIso(DateTime.makeUnsafe(previousMs));
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(options.nowMs));
  const upcomingIso = DateTime.formatIso(
    DateTime.makeUnsafe(options.nowMs + SILAN_REENTRY_UPCOMING_MS),
  );

  // Time-sensitive items lead the brief so a returning user sees them first.
  const items: SilanReentryBriefItem[] = [];
  items.push(...(yield* loadTemporalItems(sql, scope, { previousIso, nowIso, upcomingIso })));

  const proposalRows = yield* sql<{ readonly id: string; readonly title: string | null }>`
    SELECT w.id AS id, json_extract(w.work_json, '$.title') AS title
    FROM silan_work w
    WHERE w.environment_id = ${scope.environmentId}
      AND w.owner_scope = ${scope.ownerScope}
      AND w.conversation_id = ${scope.conversationId}
      AND w.status = 'proposed'
      AND w.expires_at_ms > ${options.nowMs}
    ORDER BY w.rowid DESC
    LIMIT ${REENTRY_ITEM_LIMIT}
  `;
  for (const row of proposalRows) {
    items.push({
      kind: "pendingProposal",
      id: row.id,
      summary: clip(row.title) || "work proposal",
    });
  }

  const unfinishedRows = yield* sql<{ readonly id: string; readonly title: string | null }>`
    SELECT w.id AS id, json_extract(w.work_json, '$.title') AS title
    FROM silan_work w
    WHERE w.environment_id = ${scope.environmentId}
      AND w.owner_scope = ${scope.ownerScope}
      AND w.conversation_id = ${scope.conversationId}
      AND w.status = 'approved'
      AND w.expires_at_ms > ${options.nowMs}
    ORDER BY w.rowid DESC
    LIMIT ${REENTRY_ITEM_LIMIT}
  `;
  for (const row of unfinishedRows) {
    items.push({
      kind: "unfinishedWork",
      id: row.id,
      summary: clip(row.title) || "work item",
    });
  }

  const finishedRows = yield* sql<{ readonly id: string; readonly title: string | null }>`
    SELECT w.id AS id, json_extract(w.work_json, '$.title') AS title
    FROM silan_work w
    JOIN silan_work_delegations d ON d.work_id = w.id
    WHERE w.environment_id = ${scope.environmentId}
      AND w.owner_scope = ${scope.ownerScope}
      AND w.conversation_id = ${scope.conversationId}
      AND w.status = 'completed'
      AND json_extract(d.delegation_json, '$.finishedAt') > ${previousIso}
      AND json_extract(d.delegation_json, '$.finishedAt') <= ${nowIso}
    ORDER BY json_extract(d.delegation_json, '$.finishedAt') DESC
    LIMIT ${REENTRY_ITEM_LIMIT}
  `;
  for (const row of finishedRows) {
    items.push({
      kind: "completedWork",
      id: row.id,
      summary: clip(row.title) || "work item",
    });
  }

  const credentialRows = yield* sql<{
    readonly id: string;
    readonly label: string | null;
  }>`
    SELECT request_id AS id, label
    FROM silan_credential_requests
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
      AND status = 'pending'
      AND (expires_at IS NULL OR expires_at > ${nowIso})
    ORDER BY created_at DESC
    LIMIT ${REENTRY_ITEM_LIMIT}
  `;
  for (const row of credentialRows) {
    items.push({
      kind: "credentialRequest",
      id: row.id,
      summary: clip(row.label) || "credential request",
    });
  }

  const queuedRows = yield* sql<{ readonly id: string; readonly content: string | null }>`
    SELECT queued_message_id AS id, substr(content, 1, 160) AS content
    FROM silan_queued_messages
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
    ORDER BY position ASC
    LIMIT ${REENTRY_ITEM_LIMIT}
  `;
  for (const row of queuedRows) {
    items.push({
      kind: "queuedMessage",
      id: row.id,
      summary: clip(row.content) || "queued message",
    });
  }

  if (items.length === 0) return undefined;
  return { gapMs, items } satisfies SilanReentryBrief;
});

/** Load the brief and render it as a system-appendix line block ("" when none). */
export const loadReentryBriefAppendix = Effect.fn("SilanReentryBrief.appendix")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  previousUserMessageAt: string | undefined,
  nowMs: number,
) {
  const brief = yield* loadReentryBrief(sql, scope, { previousUserMessageAt, nowMs });
  return brief === undefined ? "" : `\n\n${formatReentryBriefContext(brief)}`;
});

const ITEM_LABELS: Record<SilanReentryItemKind, string> = {
  unfinishedWork: "unfinished work",
  completedWork: "finished while away",
  pendingProposal: "proposal awaiting decision",
  credentialRequest: "credential request awaiting decision",
  dueMemory: "came due while away",
  upcomingMemory: "due or reminding within the next 24h",
  queuedMessage: "queued message",
};

/**
 * Render the brief as a compact system-context appendix for the model. The
 * brief never executes anything — it only surfaces what changed so the first
 * reply can acknowledge it.
 */
export function formatReentryBriefContext(brief: SilanReentryBrief): string {
  const gapHours = Math.round(brief.gapMs / 3_600_000);
  const lines = brief.items.map((item) => `- ${ITEM_LABELS[item.kind]}: "${item.summary}"`);
  return [
    `The user is returning after ~${gapHours}h away. Since their last message:`,
    ...lines,
    ...(brief.items.some((item) => item.kind === "dueMemory" || item.kind === "upcomingMemory")
      ? [
          "Lead with the due and upcoming time items in plain words. Reminders only alert while Silan is open, so a missed one is expected after time away.",
        ]
      : []),
    "Acknowledge briefly if relevant; do not act on any of it without the user's direction.",
  ].join("\n");
}
