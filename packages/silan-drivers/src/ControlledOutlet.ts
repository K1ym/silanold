// @effect-diagnostics nodeBuiltinImport:off -- ControlledOutlet persists crash-safe idempotency journals via built-in node:sqlite and SHA-256.
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export type OutletActionState = "not_started" | "unknown" | "committed";

export interface OutletObjectiveSnapshot {
  readonly recipient?: string | undefined;
  readonly amount?: number | string | undefined;
  readonly currency?: string | undefined;
  readonly externalTarget?: string | undefined;
  readonly scope?: string | undefined;
}

export interface ClaimedPrincipleRule {
  readonly principleId: string;
  readonly tier: "stated" | "claimed" | "inferred";
  readonly statedQuote: string;
  readonly riskSummary: string;
  readonly matches: (action: {
    readonly channel: string;
    readonly target: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly objective: OutletObjectiveSnapshot;
  }) => boolean;
}

export interface PrincipleConflictWarning {
  readonly principleId: string;
  readonly statedQuote: string;
  readonly riskSummary: string;
}

export interface OutletActionRecord {
  readonly actionKey: string;
  readonly channel: string;
  readonly target: string;
  readonly payloadJson: string;
  readonly objectiveJson: string;
  readonly state: OutletActionState;
  readonly receiptJson: string | null;
  readonly warnedPrincipleIdsJson: string | null;
  readonly updatedAt: number;
}

export interface OutletJournalStore {
  readonly get: (actionKey: string) => OutletActionRecord | undefined;
  readonly upsert: (record: OutletActionRecord) => void;
  readonly listUnknown: () => ReadonlyArray<OutletActionRecord>;
  readonly close?: () => void;
}

export class ControlledOutletError extends Schema.TaggedError<ControlledOutletError>()(
  "ControlledOutletError",
  {
    operation: Schema.Literals(["storage", "reconcileMissing"]),
    actionKey: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `ControlledOutlet '${this.operation}' failed for action '${this.actionKey}'.`;
  }
}

export const isControlledOutletError = Schema.is(ControlledOutletError);

export type OutletCounselOption = "proceed_now" | "verify_first" | "reschedule";

export type ControlledOutletOutcome<Receipt = Readonly<Record<string, unknown>>> =
  | {
      readonly status: "committed";
      readonly actionKey: string;
      readonly state: "committed";
      readonly receipt: Receipt;
    }
  | {
      readonly status: "already_committed";
      readonly actionKey: string;
      readonly state: "committed";
      readonly receipt: Receipt;
    }
  | {
      readonly status: "paused_objective_drift";
      readonly actionKey: string;
      readonly state: OutletActionState;
      readonly driftedFields: ReadonlyArray<keyof OutletObjectiveSnapshot>;
    }
  | {
      readonly status: "paused_principle_warning";
      readonly actionKey: string;
      readonly state: "not_started";
      readonly conflicts: ReadonlyArray<PrincipleConflictWarning>;
      readonly options: readonly [OutletCounselOption, OutletCounselOption, OutletCounselOption];
    }
  | {
      readonly status: "paused_unknown_state";
      readonly actionKey: string;
      readonly state: "unknown";
    };

export interface ControlledOutletRequest<
  Receipt = Readonly<Record<string, unknown>>,
  SendError = never,
> {
  readonly channel: string;
  readonly target: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly authorizedSnapshot: OutletObjectiveSnapshot;
  readonly currentObjective: OutletObjectiveSnapshot;
  readonly claimedPrinciples?: ReadonlyArray<ClaimedPrincipleRule> | undefined;
  readonly overridePrincipleWarning?: boolean | undefined;
  readonly send: () => Effect.Effect<Receipt, SendError>;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return typeof value === "string" ? value.trim() : value;
  }
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) out[key] = canonicalizeValue(record[key]);
  }
  return out;
}

function serializeCanonical(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function parseStoredJson<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function computeActionKey(input: {
  readonly channel: string;
  readonly target: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): string {
  const canonical = serializeCanonical({
    channel: input.channel.trim().toLowerCase(),
    target: input.target.trim(),
    payload: input.payload,
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}

const OBJECTIVE_KEYS: ReadonlyArray<keyof OutletObjectiveSnapshot> = [
  "recipient",
  "amount",
  "currency",
  "externalTarget",
  "scope",
];

function normalizeObjectiveField(
  key: keyof OutletObjectiveSnapshot,
  value: string | number | undefined,
): string {
  if (value === undefined) return "";
  if (key === "amount") {
    const numeric =
      typeof value === "number" ? value : Number(String(value).replace(/,/gu, "").trim());
    return Number.isFinite(numeric) ? String(numeric) : String(value).trim();
  }
  return String(value).trim();
}

export function detectObjectiveDrift(
  authorized: OutletObjectiveSnapshot,
  current: OutletObjectiveSnapshot,
): ReadonlyArray<keyof OutletObjectiveSnapshot> {
  return OBJECTIVE_KEYS.filter(
    (key) =>
      normalizeObjectiveField(key, authorized[key]) !== normalizeObjectiveField(key, current[key]),
  );
}

export function makeInMemoryOutletStore(): OutletJournalStore {
  const rows = new Map<string, OutletActionRecord>();
  return {
    get: (actionKey) => rows.get(actionKey),
    upsert: (record) => {
      rows.set(record.actionKey, record);
    },
    listUnknown: () => [...rows.values()].filter((row) => row.state === "unknown"),
  };
}

function decodeSqliteRow(row: Record<string, unknown>): OutletActionRecord {
  return {
    actionKey: String(row.actionKey),
    channel: String(row.channel),
    target: String(row.target),
    payloadJson: String(row.payloadJson),
    objectiveJson: String(row.objectiveJson),
    state: row.state as OutletActionState,
    receiptJson: row.receiptJson === null ? null : String(row.receiptJson),
    warnedPrincipleIdsJson:
      row.warnedPrincipleIdsJson === null ? null : String(row.warnedPrincipleIdsJson),
    updatedAt: Number(row.updatedAt),
  };
}

const JOURNAL_COLUMNS = `
  action_key AS actionKey, channel, target, payload_json AS payloadJson,
  objective_json AS objectiveJson, state, receipt_json AS receiptJson,
  warned_principle_ids_json AS warnedPrincipleIdsJson, updated_at AS updatedAt
`;

export function makeSqliteOutletStore(
  databaseOrPath: string | NodeSqlite.DatabaseSync,
): OutletJournalStore {
  const ownsDb = typeof databaseOrPath === "string";
  const db = ownsDb ? new NodeSqlite.DatabaseSync(databaseOrPath) : databaseOrPath;
  db.exec(
    "CREATE TABLE IF NOT EXISTS outlet_action_journal (action_key TEXT PRIMARY KEY, channel TEXT NOT NULL, target TEXT NOT NULL, payload_json TEXT NOT NULL, objective_json TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('not_started', 'unknown', 'committed')), receipt_json TEXT, warned_principle_ids_json TEXT, updated_at INTEGER NOT NULL)",
  );

  const selectStmt = db.prepare(
    `SELECT ${JOURNAL_COLUMNS} FROM outlet_action_journal WHERE action_key = ?`,
  );
  const listUnknownStmt = db.prepare(
    `SELECT ${JOURNAL_COLUMNS} FROM outlet_action_journal WHERE state = 'unknown' ORDER BY updated_at ASC`,
  );
  const upsertStmt = db.prepare(
    "INSERT INTO outlet_action_journal (action_key, channel, target, payload_json, objective_json, state, receipt_json, warned_principle_ids_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (action_key) DO UPDATE SET objective_json = excluded.objective_json, state = excluded.state, receipt_json = excluded.receipt_json, warned_principle_ids_json = excluded.warned_principle_ids_json, updated_at = excluded.updated_at",
  );

  return {
    get: (actionKey) => {
      const row = selectStmt.get(actionKey) as Record<string, unknown> | undefined;
      return row === undefined ? undefined : decodeSqliteRow(row);
    },
    upsert: (r) => {
      upsertStmt.run(
        r.actionKey,
        r.channel,
        r.target,
        r.payloadJson,
        r.objectiveJson,
        r.state,
        r.receiptJson,
        r.warnedPrincipleIdsJson,
        r.updatedAt,
      );
    },
    listUnknown: () =>
      (listUnknownStmt.all() as Array<Record<string, unknown>>).map(decodeSqliteRow),
    close: () => {
      if (ownsDb) db.close();
    },
  };
}

export class ControlledOutlet extends Context.Service<
  ControlledOutlet,
  {
    readonly execute: <Receipt = Readonly<Record<string, unknown>>, SendError = never>(
      request: ControlledOutletRequest<Receipt, SendError>,
    ) => Effect.Effect<ControlledOutletOutcome<Receipt>, ControlledOutletError>;
    readonly inspect: (
      actionKey: string,
    ) => Effect.Effect<OutletActionRecord | undefined, ControlledOutletError>;
    readonly listUnknown: () => Effect.Effect<
      ReadonlyArray<OutletActionRecord>,
      ControlledOutletError
    >;
    readonly reconcileUnknown: (
      actionKey: string,
      resolution:
        | {
            readonly outcome: "confirmed_sent";
            readonly receipt: Readonly<Record<string, unknown>>;
          }
        | { readonly outcome: "confirmed_unsent_allow_retry" },
    ) => Effect.Effect<OutletActionState, ControlledOutletError>;
  }
>()("@silan/drivers/ControlledOutlet") {}

export function createControlledOutlet(store: OutletJournalStore): ControlledOutlet["Service"] {
  const readRecord = (actionKey: string) =>
    Effect.try({
      try: () => store.get(actionKey),
      catch: (cause) => new ControlledOutletError({ operation: "storage", actionKey, cause }),
    });

  const writeRecord = (record: OutletActionRecord) =>
    Effect.try({
      try: () => store.upsert(record),
      catch: (cause) =>
        new ControlledOutletError({ operation: "storage", actionKey: record.actionKey, cause }),
    });

  const execute = Effect.fn("SilanDrivers.ControlledOutlet.execute")(function* <
    Receipt = Readonly<Record<string, unknown>>,
    SendError = never,
  >(
    request: ControlledOutletRequest<Receipt, SendError>,
  ): Effect.fn.Return<ControlledOutletOutcome<Receipt>, ControlledOutletError> {
    const actionKey = computeActionKey({
      channel: request.channel,
      target: request.target,
      payload: request.payload,
    });
    const now = yield* Clock.currentTimeMillis;
    const prior = yield* readRecord(actionKey);

    if (prior?.state === "committed") {
      return {
        status: "already_committed",
        actionKey,
        state: "committed",
        receipt: parseStoredJson<Receipt>(prior.receiptJson, {} as Receipt),
      };
    }
    if (prior?.state === "unknown") {
      return { status: "paused_unknown_state", actionKey, state: "unknown" };
    }

    const driftedFields = detectObjectiveDrift(
      request.authorizedSnapshot,
      request.currentObjective,
    );
    if (driftedFields.length > 0) {
      return {
        status: "paused_objective_drift",
        actionKey,
        state: prior?.state ?? "not_started",
        driftedFields,
      };
    }

    // Only stated or claimed user principles may counsel against an authorized action; inferred rules never block.
    const conflicts: PrincipleConflictWarning[] = [];
    for (const rule of request.claimedPrinciples ?? []) {
      if (rule.tier === "inferred") continue;
      if (
        rule.matches({
          channel: request.channel,
          target: request.target,
          payload: request.payload,
          objective: request.currentObjective,
        })
      ) {
        conflicts.push({
          principleId: rule.principleId,
          statedQuote: rule.statedQuote,
          riskSummary: rule.riskSummary,
        });
      }
    }

    const payloadJson = serializeCanonical(request.payload);
    const objectiveJson = serializeCanonical(request.currentObjective);

    if (conflicts.length > 0 && request.overridePrincipleWarning !== true) {
      yield* writeRecord({
        actionKey,
        channel: request.channel,
        target: request.target,
        payloadJson,
        objectiveJson,
        state: "not_started",
        receiptJson: null,
        warnedPrincipleIdsJson: serializeCanonical(conflicts.map((item) => item.principleId)),
        updatedAt: now,
      });
      return {
        status: "paused_principle_warning",
        actionKey,
        state: "not_started",
        conflicts,
        options: ["proceed_now", "verify_first", "reschedule"],
      };
    }

    // Persist 'unknown' synchronously before external I/O so any crash or power loss prevents blind resend.
    const warnedJson =
      prior?.warnedPrincipleIdsJson ??
      (conflicts.length > 0 ? serializeCanonical(conflicts.map((item) => item.principleId)) : null);

    yield* writeRecord({
      actionKey,
      channel: request.channel,
      target: request.target,
      payloadJson,
      objectiveJson,
      state: "unknown",
      receiptJson: null,
      warnedPrincipleIdsJson: warnedJson,
      updatedAt: now,
    });

    const sendResult = yield* request.send().pipe(Effect.result);
    if (Result.isFailure(sendResult)) {
      return { status: "paused_unknown_state", actionKey, state: "unknown" };
    }

    const committedAt = yield* Clock.currentTimeMillis;
    yield* writeRecord({
      actionKey,
      channel: request.channel,
      target: request.target,
      payloadJson,
      objectiveJson,
      state: "committed",
      receiptJson: serializeCanonical(sendResult.success),
      warnedPrincipleIdsJson: warnedJson,
      updatedAt: committedAt,
    });

    return {
      status: "committed",
      actionKey,
      state: "committed",
      receipt: sendResult.success,
    };
  });

  const inspect = Effect.fn("SilanDrivers.ControlledOutlet.inspect")(function* (actionKey: string) {
    return yield* readRecord(actionKey);
  });

  const listUnknown = Effect.fn("SilanDrivers.ControlledOutlet.listUnknown")(function* () {
    return yield* Effect.try({
      try: () => store.listUnknown(),
      catch: (cause) => new ControlledOutletError({ operation: "storage", actionKey: "*", cause }),
    });
  });

  const reconcileUnknown = Effect.fn("SilanDrivers.ControlledOutlet.reconcileUnknown")(function* (
    actionKey: string,
    resolution:
      | { readonly outcome: "confirmed_sent"; readonly receipt: Readonly<Record<string, unknown>> }
      | { readonly outcome: "confirmed_unsent_allow_retry" },
  ) {
    const existing = yield* readRecord(actionKey);
    if (existing === undefined || existing.state !== "unknown") {
      return yield* new ControlledOutletError({ operation: "reconcileMissing", actionKey });
    }
    const now = yield* Clock.currentTimeMillis;
    const nextState: OutletActionState =
      resolution.outcome === "confirmed_sent" ? "committed" : "not_started";
    yield* writeRecord({
      ...existing,
      state: nextState,
      receiptJson:
        resolution.outcome === "confirmed_sent" ? serializeCanonical(resolution.receipt) : null,
      updatedAt: now,
    });
    return nextState;
  });

  return ControlledOutlet.of({ execute, inspect, listUnknown, reconcileUnknown });
}

export const layerInMemory = Layer.sync(ControlledOutlet, () =>
  createControlledOutlet(makeInMemoryOutletStore()),
);

export const layerSqlite = (databaseOrPath: string | NodeSqlite.DatabaseSync) =>
  Layer.effect(
    ControlledOutlet,
    Effect.acquireRelease(
      Effect.sync(() => makeSqliteOutletStore(databaseOrPath)),
      (store) => Effect.sync(() => store.close?.()),
    ).pipe(Effect.map(createControlledOutlet)),
  );
