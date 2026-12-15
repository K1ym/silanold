import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { newPage } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { describe, expect, it } from "vite-plus/test";

import { SILAN_NOTE_PINNED_PROP } from "./silanNotes.logic";
import {
  buildSilanNotesIndexRows,
  formatSilanNotesIndexTimestamp,
  partitionSilanNotesIndexRows,
  resolveSilanNotesIndexSpaceFilter,
} from "./silanNotesIndex.logic";

const owner = SilanPrincipalId.make("owner");
const author = { principalId: owner, actor: "client" as const };

function makeSummary(
  id: string,
  opts: {
    readonly lifecycle?: SilanNotePage["lifecycle"];
    readonly spaceId?: SilanSpaceId | null;
    readonly title?: string;
    readonly kind?: "document" | "database";
    readonly parentId?: SilanWorkObjectId | null;
    readonly icon?: string;
    readonly pinned?: boolean;
    readonly readOnly?: boolean;
    readonly updatedAt?: string;
  } = {},
): SilanNotePage {
  return {
    id: SilanWorkObjectId.make(id),
    kind: "note",
    environmentId: EnvironmentId.make("env-1"),
    ownerScope: SilanScopeId.make("owner"),
    ...(opts.spaceId !== undefined ? { spaceId: opts.spaceId } : {}),
    revision: SilanRevision.make(1),
    lifecycle: opts.lifecycle ?? "active",
    readOnly: opts.readOnly ?? false,
    createdAt: "2026-11-24T10:00:00.000Z",
    updatedAt: opts.updatedAt ?? "2026-11-24T10:00:00.000Z",
    createdBy: author,
    updatedBy: author,
    participants: [author],
    title: opts.title ?? id,
    fields: {
      ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
      ...(opts.parentId !== undefined ? { parent_id: opts.parentId } : {}),
      ...(opts.icon !== undefined ? { icon: opts.icon } : {}),
      ...(opts.pinned ? { properties: { [SILAN_NOTE_PINNED_PROP]: "true" } } : {}),
    },
  };
}

function makePage(
  id: string,
  parentId: string | null,
  opts: { title?: string; pinned?: boolean } = {},
): NotePage {
  const page = newPage(
    id,
    "document",
    parentId,
    { author: "owner", now: "2026-11-24T10:00:00.000Z" },
    `root-${id}`,
  );
  return {
    ...page,
    title: opts.title ?? "",
    properties: opts.pinned ? { [SILAN_NOTE_PINNED_PROP]: "true" } : {},
  };
}

const spaceA = SilanSpaceId.make("space-a");
const spaceB = SilanSpaceId.make("space-b");

describe("buildSilanNotesIndexRows", () => {
  it("lists root notes only, counts active subpages, and inherits the root space", () => {
    const parent = SilanWorkObjectId.make("meetings");
    const child = SilanWorkObjectId.make("m1");
    const summaries = new Map<SilanWorkObjectId, SilanNotePage>([
      [
        parent,
        makeSummary("meetings", {
          spaceId: spaceA,
          title: "会议记录",
          updatedAt: "2026-11-24T09:00:00.000Z",
        }),
      ],
      [
        child,
        makeSummary("m1", {
          parentId: parent,
          title: "周会",
          updatedAt: "2026-11-24T12:00:00.000Z",
        }),
      ],
      [
        SilanWorkObjectId.make("loose"),
        makeSummary("loose", { spaceId: null, title: "", updatedAt: "2026-11-24T11:00:00.000Z" }),
      ],
    ]);
    const pages: Record<string, NotePage> = {
      meetings: makePage("meetings", null, { title: "会议记录" }),
      m1: makePage("m1", "meetings", { title: "周会" }),
    };

    const rows = buildSilanNotesIndexRows({ summaries, pages, untitledLabel: "Untitled" });
    expect(rows.map((row) => row.id)).toEqual([SilanWorkObjectId.make("loose"), parent]);
    expect(rows.find((row) => row.id === parent)).toMatchObject({
      title: "会议记录",
      spaceId: spaceA,
      subpageCount: 1,
      pinned: false,
      kind: "document",
      lifecycle: "active",
    });
    expect(rows.find((row) => row.id === SilanWorkObjectId.make("loose"))).toMatchObject({
      title: "Untitled",
      spaceId: null,
      subpageCount: 0,
    });
  });

  it("reads pinned/kind/icon from summary fields when the page document is not loaded", () => {
    const dbId = SilanWorkObjectId.make("db-1");
    const summaries = new Map<SilanWorkObjectId, SilanNotePage>([
      [
        dbId,
        makeSummary("db-1", {
          spaceId: spaceB,
          kind: "database",
          icon: "📊",
          pinned: true,
          title: "OKR 看板",
        }),
      ],
      [
        SilanWorkObjectId.make("arch"),
        makeSummary("arch", { lifecycle: "archived", title: "旧稿" }),
      ],
    ]);

    const rows = buildSilanNotesIndexRows({ summaries, pages: {}, untitledLabel: "Untitled" });
    const db = rows.find((row) => row.id === dbId);
    expect(db).toMatchObject({ kind: "database", icon: "📊", pinned: true, spaceId: spaceB });
    expect(rows.find((row) => row.id === SilanWorkObjectId.make("arch"))).toMatchObject({
      lifecycle: "archived",
    });
  });

  it("prefers the pending-space override over the stored root space", () => {
    const rootId = SilanWorkObjectId.make("root");
    const summaries = new Map<SilanWorkObjectId, SilanNotePage>([
      [rootId, makeSummary("root", { spaceId: spaceA, title: "根笔记" })],
    ]);
    const rows = buildSilanNotesIndexRows({
      summaries,
      pages: {},
      pendingSpaces: new Map([[rootId, spaceB]]),
      untitledLabel: "Untitled",
    });
    expect(rows[0]?.spaceId).toBe(spaceB);
  });

  it("keeps archived and trashed subpages visible with their parentTitle breadcrumb", () => {
    const parent = SilanWorkObjectId.make("parent-doc");
    const archivedChild = SilanWorkObjectId.make("child-arch");
    const trashedChild = SilanWorkObjectId.make("child-trash");
    const summaries = new Map<SilanWorkObjectId, SilanNotePage>([
      [parent, makeSummary("parent-doc", { spaceId: spaceA, title: "Product Spec" })],
      [
        archivedChild,
        makeSummary("child-arch", {
          spaceId: spaceA,
          parentId: parent,
          lifecycle: "archived",
          title: "Old Draft",
        }),
      ],
      [
        trashedChild,
        makeSummary("child-trash", {
          spaceId: spaceA,
          parentId: parent,
          lifecycle: "trashed",
          title: "Scratch",
        }),
      ],
    ]);

    const rows = buildSilanNotesIndexRows({ summaries, pages: {}, untitledLabel: "Untitled" });
    expect(rows.find((row) => row.id === parent)).toMatchObject({
      parentTitle: null,
      subpageCount: 0,
    });
    expect(rows.find((row) => row.id === archivedChild)).toMatchObject({
      parentTitle: "Product Spec",
      lifecycle: "archived",
    });
    expect(rows.find((row) => row.id === trashedChild)).toMatchObject({
      parentTitle: "Product Spec",
      lifecycle: "trashed",
    });
  });
});

describe("partitionSilanNotesIndexRows", () => {
  const rows = buildSilanNotesIndexRows({
    summaries: new Map<SilanWorkObjectId, SilanNotePage>([
      [SilanWorkObjectId.make("a"), makeSummary("a", { spaceId: spaceA, title: "甲" })],
      [SilanWorkObjectId.make("b"), makeSummary("b", { spaceId: null, pinned: true, title: "乙" })],
      [
        SilanWorkObjectId.make("c"),
        makeSummary("c", { spaceId: spaceA, kind: "database", title: "丙" }),
      ],
      [
        SilanWorkObjectId.make("d"),
        makeSummary("d", { spaceId: spaceA, lifecycle: "archived", title: "丁" }),
      ],
      [
        SilanWorkObjectId.make("e"),
        makeSummary("e", { spaceId: null, lifecycle: "trashed", title: "戊" }),
      ],
    ]),
    pages: {},
    untitledLabel: "Untitled",
  });

  it("counts every view within the selected space scope", () => {
    const all = partitionSilanNotesIndexRows({
      rows,
      view: "all",
      spaceFilter: { kind: "all" },
    });
    expect(all.counts).toEqual({
      all: 3,
      pinned: 1,
      databases: 1,
      unassigned: 1,
      archived: 1,
      trashed: 1,
    });
    expect(all.sections.pinned.map((row) => row.id)).toEqual([SilanWorkObjectId.make("b")]);
    expect(all.sections.recent.map((row) => row.id)).toEqual([
      SilanWorkObjectId.make("a"),
      SilanWorkObjectId.make("c"),
    ]);

    const scoped = partitionSilanNotesIndexRows({
      rows,
      view: "all",
      spaceFilter: { kind: "space", spaceId: spaceA },
    });
    expect(scoped.counts).toEqual({
      all: 2,
      pinned: 0,
      databases: 1,
      unassigned: 0,
      archived: 1,
      trashed: 0,
    });

    const other = partitionSilanNotesIndexRows({
      rows,
      view: "unassigned",
      spaceFilter: { kind: "other" },
    });
    expect(other.visible.map((row) => row.id)).toEqual([SilanWorkObjectId.make("b")]);
  });

  it("flattens rows for non-all views and filters by lifecycle", () => {
    const trashed = partitionSilanNotesIndexRows({
      rows,
      view: "trashed",
      spaceFilter: { kind: "all" },
    });
    expect(trashed.sections.pinned).toEqual([]);
    expect(trashed.visible.map((row) => row.id)).toEqual([SilanWorkObjectId.make("e")]);
  });
});

describe("resolveSilanNotesIndexSpaceFilter", () => {
  it("falls back to all when the persisted space is gone", () => {
    expect(
      resolveSilanNotesIndexSpaceFilter({ kind: "space", spaceId: spaceA }, new Set([spaceB])),
    ).toEqual({ kind: "all" });
    expect(
      resolveSilanNotesIndexSpaceFilter({ kind: "space", spaceId: spaceA }, new Set([spaceA])),
    ).toEqual({ kind: "space", spaceId: spaceA });
    expect(resolveSilanNotesIndexSpaceFilter({ kind: "other" }, new Set())).toEqual({
      kind: "other",
    });
  });
});

describe("formatSilanNotesIndexTimestamp", () => {
  const now = "2026-11-24T15:30:00"; // 2026-11-24 15:30 local

  it("renders today as HH:mm, yesterday by label, older as month/day", () => {
    expect(
      formatSilanNotesIndexTimestamp("2026-11-24T09:05:00.000Z", now, "en", "Yesterday"),
    ).toMatch(/^\d{2}:\d{2}$/);
    expect(formatSilanNotesIndexTimestamp("2026-11-23T09:05:00.000Z", now, "en", "Yesterday")).toBe(
      "Yesterday",
    );
    expect(formatSilanNotesIndexTimestamp("2026-10-01T09:05:00.000Z", now, "en", "Yesterday")).toBe(
      "10/1",
    );
    expect(formatSilanNotesIndexTimestamp("not-a-date", now, "en", "Yesterday")).toBe("");
  });
});
