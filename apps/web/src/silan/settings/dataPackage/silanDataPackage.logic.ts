import {
  SILAN_DATA_PACKAGE_SCHEMA_VERSION,
  SilanDataPackagePayload,
  type SilanDataPackageCounts,
  type SilanImportDataPackageResult,
} from "@t3tools/contracts/silan/dataPackage";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodePayload = Schema.decodeUnknownOption(SilanDataPackagePayload);

export function silanDataPackageFilename(now: Date): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `silan-backup-${year}-${month}-${day}.json`;
}

export function serializeSilanDataPackage(payload: SilanDataPackagePayload): string {
  return `${JSON.stringify(payload)}\n`;
}

export type SilanDataPackageParseResult =
  | { readonly ok: true; readonly payload: SilanDataPackagePayload }
  | { readonly ok: false; readonly reason: "notBackup" | "newerVersion" };

/** Accepts the downloaded backup file, or the `{ package, counts }` export result saved verbatim. */
export function parseSilanDataPackageFile(text: string): SilanDataPackageParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "notBackup" };
  }
  if (isRecord(parsed) && !("schemaVersion" in parsed) && isRecord(parsed.package)) {
    parsed = parsed.package;
  }
  if (!isRecord(parsed)) return { ok: false, reason: "notBackup" };
  const version = parsed.schemaVersion;
  if (typeof version === "number" && version > SILAN_DATA_PACKAGE_SCHEMA_VERSION) {
    return { ok: false, reason: "newerVersion" };
  }
  const decoded = decodePayload(parsed);
  return Option.isSome(decoded)
    ? { ok: true, payload: decoded.value }
    : { ok: false, reason: "notBackup" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface SilanDataPackageHeadline {
  readonly spaces: number;
  readonly notes: number;
  readonly conversations: number;
  readonly memories: number;
}

export function summarizeSilanDataPackageCounts(
  counts: SilanDataPackageCounts,
): SilanDataPackageHeadline {
  return {
    spaces: counts.spaces,
    notes: counts.notePages,
    conversations: counts.conversations,
    memories: counts.memories,
  };
}

const SILAN_DATA_PACKAGE_IMPORT_ENTITIES = [
  "spaces",
  "notePages",
  "conversations",
  "messages",
  "memories",
  "bots",
] as const;
export type SilanDataPackageImportEntity = (typeof SILAN_DATA_PACKAGE_IMPORT_ENTITIES)[number];

export interface SilanDataPackageImportPreview {
  readonly rows: ReadonlyArray<{
    readonly entity: SilanDataPackageImportEntity;
    readonly imported: number;
    readonly skipped: number;
  }>;
  /** Everything the restore adds, including note blocks, backlinks, and Bot groups. */
  readonly totalImported: number;
  readonly totalSkipped: number;
  readonly nothingToAdd: boolean;
}

export function summarizeSilanDataPackageImport(
  summary: SilanImportDataPackageResult["summary"],
): SilanDataPackageImportPreview {
  const all = [
    summary.spaces,
    summary.notePages,
    summary.noteBlocks,
    summary.noteBacklinks,
    summary.conversations,
    summary.messages,
    summary.memories,
    summary.bots,
    summary.botGroups,
  ];
  const totalImported = all.reduce((sum, entry) => sum + entry.imported, 0);
  const totalSkipped = all.reduce((sum, entry) => sum + entry.skipped, 0);
  return {
    rows: SILAN_DATA_PACKAGE_IMPORT_ENTITIES.map((entity) => ({
      entity,
      imported: summary[entity].imported,
      skipped: summary[entity].skipped,
    })).filter((row) => row.imported > 0 || row.skipped > 0),
    totalImported,
    totalSkipped,
    nothingToAdd: totalImported === 0 && !summary.settingsApplied,
  };
}
