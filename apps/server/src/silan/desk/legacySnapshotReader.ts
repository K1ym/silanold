// @effect-diagnostics nodeBuiltinImport:off -- Synchronous read-only SQLite boundary for legacy statev2 snapshot migration.
import * as NodeSqlite from "node:sqlite";

export interface ExtractedLegacyNote {
  readonly id: string;
  readonly title: string;
  readonly content: string;
}

export interface ExtractedLegacySnapshot {
  readonly notes: ReadonlyArray<ExtractedLegacyNote>;
  readonly statedMemories: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly inferredMemories: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly filteredRetracted: number;
}

interface RawLegacyMemoryRow {
  readonly id: string;
  readonly lineageId: string | null;
  readonly origin: string;
  readonly status: string;
  readonly retractedAt: string | null;
  readonly deletedAt: string | null;
  readonly supersededBy: string | null;
  readonly ruleKey: string | null;
  readonly summary: string;
  readonly body: string;
  readonly tagsJson: string | null;
  readonly supportingSourceJson: string | null;
  readonly retractMarker: string | null;
}

const SAFE_SQL_IDENT_RE = /^[A-Za-z0-9_]+$/u;
const RETRACTED_STATUSES = new Set(["retracted", "deleted", "invalidated", "rejected"]);
const SUPERSEDED_STATUSES = new Set(["superseded"]);
const RETRACTION_DIRECTIVE_RE =
  /^(?:删掉|别用|撤回|作废|废弃|忘掉|不要用|不再使用|retract|delete)\s*[:：]?\s*(.+)$/iu;
const INLINE_RETRACTION_SCAN_RE =
  /(?:删掉|别用|撤回|作废|废弃|不要用|不再使用)\s*[:：]?\s*([^\n。！？!?，,;；]{1,48})/gu;
const CODE_TOKEN_RE = /\b([A-Za-z]{1,4}\d{1,4}(?:[-_][A-Za-z0-9]+)?)\b/gu;

const nonEmptyStr = (value: unknown): string | null => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return typeof value === "number" && Number.isFinite(value) ? String(value) : null;
};

const normalizeTextKey = (value: string): string =>
  value.replace(/\s+/gu, " ").trim().toLowerCase();
const escapeRegExp = (raw: string): string => raw.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function extractInlineTextFromNoteBlock(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (Array.isArray(parsed.content)) {
      const joined = parsed.content
        .map((item) =>
          item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string"
            ? (item as { text: string }).text.replaceAll("\u2063", "")
            : "",
        )
        .join("")
        .trim();
      if (joined.length > 0) return joined;
    }
    if (typeof parsed.text === "string" && parsed.text.trim().length > 0) return parsed.text.trim();
    if (typeof parsed.name === "string" && parsed.name.trim().length > 0) return parsed.name.trim();
  } catch {
    return "";
  }
  return "";
}

function listTables(db: NodeSqlite.DatabaseSync): ReadonlySet<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as ReadonlyArray<{ readonly name?: unknown }>;
  const names = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string" && SAFE_SQL_IDENT_RE.test(row.name)) names.add(row.name);
  }
  return names;
}

function listColumns(db: NodeSqlite.DatabaseSync, tableName: string): ReadonlySet<string> {
  if (!SAFE_SQL_IDENT_RE.test(tableName)) return new Set();
  const rows = db.prepare(`PRAGMA table_info("${tableName}")`).all() as ReadonlyArray<{
    readonly name?: unknown;
  }>;
  const cols = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string" && SAFE_SQL_IDENT_RE.test(row.name)) cols.add(row.name);
  }
  return cols;
}

function extractLegacyNotes(
  db: NodeSqlite.DatabaseSync,
  tables: ReadonlySet<string>,
): ReadonlyArray<ExtractedLegacyNote> {
  const notes: Array<ExtractedLegacyNote> = [];
  const seenIds = new Set<string>();

  if (tables.has("silan_note_pages")) {
    const inactiveIds = new Set<string>();
    if (tables.has("silan_work_objects")) {
      const objCols = listColumns(db, "silan_work_objects");
      if (objCols.has("object_id") && objCols.has("lifecycle")) {
        const objRows = db
          .prepare("SELECT object_id, lifecycle FROM silan_work_objects")
          .all() as ReadonlyArray<Record<string, unknown>>;
        for (const obj of objRows) {
          const lc = (nonEmptyStr(obj.lifecycle) ?? "active").toLowerCase();
          const id = nonEmptyStr(obj.object_id);
          if (id && (lc === "trashed" || lc === "deleted")) inactiveIds.add(id);
        }
      }
    }

    const blocksByObject = new Map<string, Array<string>>();
    if (tables.has("silan_note_blocks")) {
      const bCols = listColumns(db, "silan_note_blocks");
      if (bCols.has("object_id") && bCols.has("block_json")) {
        const bRows = db
          .prepare(
            "SELECT object_id, block_json FROM silan_note_blocks WHERE block_json IS NOT NULL",
          )
          .all() as ReadonlyArray<Record<string, unknown>>;
        for (const bRow of bRows) {
          const objId = nonEmptyStr(bRow.object_id);
          const jsonStr = nonEmptyStr(bRow.block_json);
          const line = jsonStr ? extractInlineTextFromNoteBlock(jsonStr) : "";
          if (objId && line.length > 0) {
            const list = blocksByObject.get(objId) ?? [];
            list.push(line);
            blocksByObject.set(objId, list);
          }
        }
      }
    } else if (tables.has("silan_note_block_search")) {
      const sCols = listColumns(db, "silan_note_block_search");
      if (sCols.has("object_id") && sCols.has("plain_text")) {
        const sRows = db
          .prepare("SELECT object_id, plain_text FROM silan_note_block_search")
          .all() as ReadonlyArray<Record<string, unknown>>;
        for (const sRow of sRows) {
          const objId = nonEmptyStr(sRow.object_id);
          const plain = nonEmptyStr(sRow.plain_text);
          if (objId && plain) {
            const list = blocksByObject.get(objId) ?? [];
            list.push(plain);
            blocksByObject.set(objId, list);
          }
        }
      }
    }

    const pageRows = db.prepare("SELECT * FROM silan_note_pages").all() as ReadonlyArray<
      Record<string, unknown>
    >;
    pageRows.forEach((pRow, idx) => {
      const objectId = nonEmptyStr(pRow.object_id ?? pRow.id) ?? `page-${idx + 1}`;
      if (inactiveIds.has(objectId) || seenIds.has(objectId)) return;
      let title = nonEmptyStr(pRow.title) ?? "";
      const pageJson = nonEmptyStr(pRow.page_json);
      if (title.length === 0 && pageJson) {
        try {
          const parsed = JSON.parse(pageJson) as { readonly title?: unknown };
          if (typeof parsed.title === "string") title = parsed.title.trim();
        } catch {
          title = "";
        }
      }
      const directBody = nonEmptyStr(pRow.body ?? pRow.content ?? pRow.markdown) ?? "";
      const blockBody = (blocksByObject.get(objectId) ?? []).join("\n");
      const content = [directBody, blockBody]
        .filter((s) => s.length > 0)
        .join("\n")
        .trim();
      const finalTitle = title.length > 0 ? title : `旧笔记 ${objectId}`;
      seenIds.add(objectId);
      notes.push({
        id: objectId,
        title: finalTitle,
        content: content.length > 0 ? content : finalTitle,
      });
    });
  }

  for (const fallbackTable of ["silan_notes", "notes"] as const) {
    if (!tables.has(fallbackTable)) continue;
    const rows = db.prepare(`SELECT * FROM "${fallbackTable}"`).all() as ReadonlyArray<
      Record<string, unknown>
    >;
    rows.forEach((row, idx) => {
      const status = (nonEmptyStr(row.status ?? row.lifecycle) ?? "active").toLowerCase();
      if (
        RETRACTED_STATUSES.has(status) ||
        status === "trashed" ||
        nonEmptyStr(row.deleted_at ?? row.retracted_at) !== null
      ) {
        return;
      }
      const id = nonEmptyStr(row.note_id ?? row.object_id ?? row.id) ?? `note-${idx + 1}`;
      if (seenIds.has(id)) return;
      const title = nonEmptyStr(row.title) ?? `旧笔记 ${id}`;
      const body = nonEmptyStr(row.body ?? row.content ?? row.markdown ?? row.text) ?? title;
      seenIds.add(id);
      notes.push({ id, title, content: body });
    });
  }

  return notes;
}

function collectMarkers(text: string, codeSet: Set<string>, phraseSet: Set<string>): void {
  const cleaned = text.trim();
  if (cleaned.length === 0) return;
  for (const match of cleaned.matchAll(CODE_TOKEN_RE)) {
    const code = match[1]?.toUpperCase();
    if (code) codeSet.add(code);
  }
  if (cleaned.length >= 2 && cleaned.length <= 48) {
    phraseSet.add(normalizeTextKey(cleaned));
  }
}

function hasRetractedTag(tagsJson: string | null): boolean {
  if (!tagsJson) return false;
  const lower = tagsJson.toLowerCase();
  return (
    lower.includes('"retracted"') ||
    lower.includes('"deleted"') ||
    lower.includes('"superseded"') ||
    lower.includes('"invalidated"')
  );
}

export function readLegacySnapshotSync(resolvedPath: string): ExtractedLegacySnapshot {
  const db = new NodeSqlite.DatabaseSync(resolvedPath, {
    readOnly: true,
    allowExtension: false,
  });
  try {
    const tables = listTables(db);
    const notes = extractLegacyNotes(db, tables);
    const memoryTable = tables.has("silan_memory_entries")
      ? "silan_memory_entries"
      : tables.has("silan_memories")
        ? "silan_memories"
        : null;

    if (memoryTable === null) {
      return { notes, statedMemories: [], inferredMemories: [], filteredRetracted: 0 };
    }

    const rawDbRows = db.prepare(`SELECT * FROM "${memoryTable}"`).all() as ReadonlyArray<
      Record<string, unknown>
    >;

    const rows: Array<RawLegacyMemoryRow> = rawDbRows.map((row, idx) => {
      const summary = nonEmptyStr(row.summary) ?? "";
      const body = nonEmptyStr(row.body ?? row.text ?? row.content) ?? summary;
      return {
        id: nonEmptyStr(row.memory_id ?? row.id) ?? `mem-${idx + 1}`,
        lineageId: nonEmptyStr(row.lineage_id),
        origin: nonEmptyStr(row.origin) ?? "silanInferred",
        status: (nonEmptyStr(row.status) ?? "active").toLowerCase(),
        retractedAt: nonEmptyStr(row.retracted_at),
        deletedAt: nonEmptyStr(row.deleted_at),
        supersededBy: nonEmptyStr(row.superseded_by),
        ruleKey: nonEmptyStr(row.rule_key),
        summary: summary.length > 0 ? summary : body,
        body: body.length > 0 ? body : summary,
        tagsJson: nonEmptyStr(row.tags_json ?? row.tags),
        supportingSourceJson: nonEmptyStr(row.supporting_source_json),
        retractMarker: nonEmptyStr(
          row.retracted_by ?? row.retract_reason ?? row.retract_command ?? row.command_tag,
        ),
      };
    });

    const retractedIds = new Set<string>();
    const retractedLineages = new Set<string>();
    const retractedRuleKeys = new Set<string>();
    const retractedTexts = new Set<string>();
    const retractedCodes = new Set<string>();
    const retractedPhrases = new Set<string>();
    const supersededTransitionIds = new Set<string>();

    if (tables.has("silan_memory_suppressions")) {
      const supRows = db.prepare("SELECT * FROM silan_memory_suppressions").all() as ReadonlyArray<
        Record<string, unknown>
      >;
      for (const sRow of supRows) {
        const mode = (nonEmptyStr(sRow.mode) ?? "block").toLowerCase();
        const rk = nonEmptyStr(sRow.rule_key);
        if (rk && mode === "block") retractedRuleKeys.add(rk);
      }
    }

    if (tables.has("silan_memory_transitions")) {
      const trRows = db.prepare("SELECT * FROM silan_memory_transitions").all() as ReadonlyArray<
        Record<string, unknown>
      >;
      for (const tRow of trRows) {
        const fromId = nonEmptyStr(tRow.from_memory_id);
        if (fromId) supersededTransitionIds.add(fromId);
        const userSaid = nonEmptyStr(tRow.user_said);
        const dir = userSaid ? RETRACTION_DIRECTIVE_RE.exec(userSaid) : null;
        if (dir?.[1]) collectMarkers(dir[1], retractedCodes, retractedPhrases);
      }
    }

    if (tables.has("silan_conversation_messages")) {
      const msgCols = listColumns(db, "silan_conversation_messages");
      if (msgCols.has("content")) {
        const msgRows = db
          .prepare("SELECT * FROM silan_conversation_messages")
          .all() as ReadonlyArray<Record<string, unknown>>;
        for (const mRow of msgRows) {
          const role = (nonEmptyStr(mRow.role) ?? "user").toLowerCase();
          const content = nonEmptyStr(mRow.content);
          if (role !== "user" || !content) continue;
          for (const match of content.matchAll(INLINE_RETRACTION_SCAN_RE)) {
            if (match[1]) collectMarkers(match[1], retractedCodes, retractedPhrases);
          }
        }
      }
    }

    // Pass 1: collect all retracted items and retraction command markers so nothing resurrects.
    for (const row of rows) {
      const directive =
        RETRACTION_DIRECTIVE_RE.exec(row.summary) ?? RETRACTION_DIRECTIVE_RE.exec(row.body);
      const isRetracted =
        row.retractedAt !== null ||
        row.deletedAt !== null ||
        RETRACTED_STATUSES.has(row.status) ||
        hasRetractedTag(row.tagsJson) ||
        row.retractMarker !== null ||
        directive !== null;

      if (isRetracted) {
        retractedIds.add(row.id);
        if (row.lineageId) retractedLineages.add(row.lineageId);
        if (row.ruleKey) retractedRuleKeys.add(row.ruleKey);
        if (row.summary.length > 0) retractedTexts.add(normalizeTextKey(row.summary));
        if (row.body.length > 0) retractedTexts.add(normalizeTextKey(row.body));
        if (directive?.[1]) {
          collectMarkers(directive[1], retractedCodes, retractedPhrases);
        } else {
          collectMarkers(row.summary, retractedCodes, retractedPhrases);
          collectMarkers(row.id, retractedCodes, retractedPhrases);
        }
        if (row.retractMarker) collectMarkers(row.retractMarker, retractedCodes, retractedPhrases);
      }
    }

    const codeMatchers = [...retractedCodes].map(
      (code) => new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(code)}(?:$|[^A-Za-z0-9])`, "iu"),
    );

    const touchesRetractedMarker = (row: RawLegacyMemoryRow): boolean => {
      const combined = `${row.id}\n${row.summary}\n${row.body}\n${row.ruleKey ?? ""}\n${row.tagsJson ?? ""}`;
      if (codeMatchers.some((re) => re.test(combined))) return true;
      const normCombined = normalizeTextKey(`${row.summary} ${row.body}`);
      for (const phrase of retractedPhrases) {
        if (phrase.length >= 2 && normCombined.includes(phrase)) return true;
      }
      if (row.supportingSourceJson) {
        for (const rId of retractedIds) {
          if (row.supportingSourceJson.includes(rId)) return true;
        }
      }
      return false;
    };

    const statedMemories: Array<{ readonly id: string; readonly text: string }> = [];
    const inferredMemories: Array<{ readonly id: string; readonly text: string }> = [];
    let filteredRetracted = 0;

    // Pass 2: filter retracted/superseded items and downgrade all non-userStated origins.
    for (const row of rows) {
      const isInactive =
        retractedIds.has(row.id) ||
        row.supersededBy !== null ||
        SUPERSEDED_STATUSES.has(row.status) ||
        supersededTransitionIds.has(row.id) ||
        (row.lineageId !== null && retractedLineages.has(row.lineageId)) ||
        (row.ruleKey !== null && retractedRuleKeys.has(row.ruleKey)) ||
        retractedTexts.has(normalizeTextKey(row.summary)) ||
        retractedTexts.has(normalizeTextKey(row.body)) ||
        touchesRetractedMarker(row);

      if (isInactive) {
        filteredRetracted += 1;
        continue;
      }

      const displayText = row.summary.trim() || row.body.trim();
      if (displayText.length === 0) continue;

      if (row.origin === "userStated") {
        statedMemories.push({ id: row.id, text: displayText });
      } else {
        inferredMemories.push({ id: row.id, text: displayText });
      }
    }

    return { notes, statedMemories, inferredMemories, filteredRetracted };
  } finally {
    db.close();
  }
}
