import { describe, expect, it } from "vite-plus/test";

import {
  parseSilanDataPackageFile,
  serializeSilanDataPackage,
  silanDataPackageFilename,
  summarizeSilanDataPackageCounts,
  summarizeSilanDataPackageImport,
} from "./silanDataPackage.logic";

const EMPTY_PAYLOAD = {
  schemaVersion: 1,
  exportedAt: "2026-12-17T08:00:00.000Z",
  security: { secretsExcluded: true, secretsEncrypted: true, mainDatabaseEncrypted: false },
  spaces: [],
  notes: { pages: [], blocks: [], backlinks: [] },
  conversations: [],
  messages: [],
  memories: [],
  bots: [],
  botGroups: [],
  settings: { offLimitsCategories: ["health"] },
} as const;

const entity = (imported: number, skipped: number) => ({ imported, skipped });

describe("silanDataPackage.logic", () => {
  it("names the backup after the local calendar day", () => {
    expect(silanDataPackageFilename(new Date(2026, 0, 5, 23, 59))).toBe(
      "silan-backup-2026-01-05.json",
    );
  });

  it("round-trips an exported package and accepts the export result wrapper", () => {
    const text = serializeSilanDataPackage(EMPTY_PAYLOAD as never);
    const direct = parseSilanDataPackageFile(text);
    expect(direct.ok).toBe(true);
    const wrapped = parseSilanDataPackageFile(
      JSON.stringify({ package: EMPTY_PAYLOAD, counts: {} }),
    );
    expect(wrapped).toMatchObject({ ok: true, payload: { schemaVersion: 1 } });
  });

  it.each([
    ["not json", "{oops", "notBackup"],
    ["an unrelated object", JSON.stringify({ hello: "world" }), "notBackup"],
    ["an array", "[]", "notBackup"],
    ["a newer schema", JSON.stringify({ ...EMPTY_PAYLOAD, schemaVersion: 2 }), "newerVersion"],
  ])("rejects %s", (_label, text, reason) => {
    expect(parseSilanDataPackageFile(text)).toEqual({ ok: false, reason });
  });

  it("summarizes headline counts and the dry-run add/skip split", () => {
    expect(
      summarizeSilanDataPackageCounts({
        spaces: 2,
        notePages: 5,
        noteBlocks: 40,
        noteBacklinks: 1,
        conversations: 7,
        messages: 30,
        memories: 12,
        bots: 1,
        botGroups: 0,
      } as never),
    ).toEqual({ spaces: 2, notes: 5, conversations: 7, memories: 12 });

    const preview = summarizeSilanDataPackageImport({
      spaces: entity(1, 1),
      notePages: entity(0, 5),
      noteBlocks: entity(3, 0),
      noteBacklinks: entity(0, 0),
      conversations: entity(0, 0),
      messages: entity(4, 0),
      memories: entity(0, 2),
      bots: entity(0, 0),
      botGroups: entity(0, 0),
      settingsApplied: false,
    } as never);
    expect(preview.rows.map((row) => row.entity)).toEqual([
      "spaces",
      "notePages",
      "messages",
      "memories",
    ]);
    expect(preview).toMatchObject({ totalImported: 8, totalSkipped: 8, nothingToAdd: false });

    const repeat = summarizeSilanDataPackageImport({
      spaces: entity(0, 1),
      notePages: entity(0, 5),
      noteBlocks: entity(0, 3),
      noteBacklinks: entity(0, 0),
      conversations: entity(0, 0),
      messages: entity(0, 4),
      memories: entity(0, 2),
      bots: entity(0, 0),
      botGroups: entity(0, 0),
      settingsApplied: false,
    } as never);
    expect(repeat).toMatchObject({ totalImported: 0, nothingToAdd: true });
  });
});
