import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- sync sha256 for fixture assertions.
import * as NodeCrypto from "node:crypto";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanPrincipalId, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import { makeSilanFileSnapshots } from "./SilanFileSnapshots.ts";

const owner: SilanOwner = {
  environmentId: EnvironmentId.make("nongit-test-env"),
  ownerScope: SilanScopeId.make("personal:local-owner"),
  principalId: SilanPrincipalId.make("local-owner"),
};
const workId = SilanWorkId.make("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4");

const layer = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  NodePlatformCrypto.layer,
  NodeServices.layer,
);

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const bytes = (text: string) => new TextEncoder().encode(text);

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* sql`
    INSERT INTO silan_scope_states (
      environment_id, owner_scope, owner_principal_id, scope_context_epoch, created_at, updated_at
    ) VALUES (
      ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0,
      '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'
    )
  `;
  const snapshots = makeSilanFileSnapshots({ sql, random });
  return { fs, path, snapshots };
});

it.live("restores three sequential non-Git edits step-by-step with byte fidelity", () =>
  Effect.gen(function* () {
    const { fs, path, snapshots } = yield* setup;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const root = { directory };
    const write = (relPath: string, text: string) =>
      snapshots.writeFile(owner, { root, workId, relPath, bytes: bytes(text) });
    const content = (rel: string) => fs.readFileString(path.join(directory, rel));

    yield* fs.writeFileString(path.join(directory, "notes.txt"), "v0 original");
    const s1 = yield* write("notes.txt", "v1 by work");
    const s2 = yield* write("notes.txt", "v2 by work");
    const s3 = yield* write("notes.txt", "v3 by work");
    expect(s1.status).toBe("written");
    if (s1.status !== "written" || s2.status !== "written" || s3.status !== "written")
      throw new Error("expected written outcomes");
    expect(s2.revisionSeq).toBe(2);
    expect(s3.revisionSeq).toBe(3);

    const u3 = yield* snapshots.undoWorkFiles(owner, {
      workId,
      rootDirectory: directory,
      snapshotId: s3.snapshotId,
    });
    expect(u3[0]).toMatchObject({ status: "restored", relPath: "notes.txt" });
    expect(yield* content("notes.txt")).toBe("v2 by work");

    const u2 = yield* snapshots.undoWorkFiles(owner, {
      workId,
      rootDirectory: directory,
      snapshotId: s2.snapshotId,
    });
    expect(u2[0]!.status).toBe("restored");
    expect(yield* content("notes.txt")).toBe("v1 by work");

    const u1 = yield* snapshots.undoWorkFiles(owner, {
      workId,
      rootDirectory: directory,
      snapshotId: s1.snapshotId,
    });
    expect(u1[0]!.status).toBe("restored");
    const restored = yield* content("notes.txt");
    expect(restored).toBe("v0 original");
    expect(sha256(restored)).toBe(sha256("v0 original"));
  }).pipe(Effect.provide(layer)),
);

it.live("batch undo restores files in reverse order and removes created files", () =>
  Effect.gen(function* () {
    const { fs, path, snapshots } = yield* setup;

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const root = { directory };
    yield* fs.writeFileString(path.join(directory, "a.txt"), "a0");
    yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "a.txt",
      bytes: bytes("a1"),
    });
    yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "created.txt",
      bytes: bytes("brand new"),
    });

    const outcomes = yield* snapshots.undoWorkFiles(owner, {
      workId,
      rootDirectory: directory,
    });
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["restored", "restored"]);
    expect(yield* fs.readFileString(path.join(directory, "a.txt"))).toBe("a0");
    expect(yield* fs.exists(path.join(directory, "created.txt"))).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.live("an external edit between write and restore is parked in a conflict draft", () =>
  Effect.gen(function* () {
    const { fs, path, snapshots } = yield* setup;

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const root = { directory };
    yield* fs.writeFileString(path.join(directory, "shared.txt"), "original bytes");
    yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "shared.txt",
      bytes: bytes("work version"),
    });
    // External editor overwrites the file after the Work wrote it.
    yield* fs.writeFileString(path.join(directory, "shared.txt"), "user external edit");

    const outcomes = yield* snapshots.undoWorkFiles(owner, {
      workId,
      rootDirectory: directory,
    });
    expect(outcomes).toHaveLength(1);
    const outcome = outcomes[0]!;
    expect(outcome.status).toBe("conflictSavedToDraft");
    // Zero data loss: the external edit survives and the restore is a side draft.
    expect(yield* fs.readFileString(path.join(directory, "shared.txt"))).toBe("user external edit");
    if (outcome.status !== "conflictSavedToDraft") return;
    expect(outcome.draftRelPath).toMatch(/shared\.silan-restored-[a-z0-9]{8}\.txt/u);
    expect(yield* fs.readFileString(path.join(directory, outcome.draftRelPath))).toBe(
      "original bytes",
    );
  }).pipe(Effect.provide(layer)),
);

it.live("a write over an externally edited file is parked as a conflict draft", () =>
  Effect.gen(function* () {
    const { fs, path, snapshots } = yield* setup;

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const root = { directory };
    yield* fs.writeFileString(path.join(directory, "live.txt"), "seed");
    yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "live.txt",
      bytes: bytes("work v1"),
    });
    yield* fs.writeFileString(path.join(directory, "live.txt"), "external between writes");

    const second = yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "live.txt",
      bytes: bytes("work v2"),
    });
    expect(second.status).toBe("conflictSavedToDraft");
    // The external edit is never clobbered and the proposed bytes live in a draft.
    expect(yield* fs.readFileString(path.join(directory, "live.txt"))).toBe(
      "external between writes",
    );
    if (second.status !== "conflictSavedToDraft") return;
    expect(second.draftRelPath).toMatch(/live\.silan-conflict-[a-z0-9]{8}\.txt/u);
    expect(yield* fs.readFileString(path.join(directory, second.draftRelPath))).toBe("work v2");
  }).pipe(Effect.provide(layer)),
);

it.live("rejects paths escaping the work root", () =>
  Effect.gen(function* () {
    const { fs, snapshots } = yield* setup;

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const exit = yield* Effect.exit(
      snapshots.writeFile(owner, {
        root: { directory },
        workId,
        relPath: "../escape.txt",
        bytes: bytes("nope"),
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  }).pipe(Effect.provide(layer)),
);

it.live("listWorkSnapshots reports recorded revisions newest first", () =>
  Effect.gen(function* () {
    const { fs, path, snapshots } = yield* setup;

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-nongit-" });
    const root = { directory };
    yield* fs.writeFileString(path.join(directory, "log.txt"), "one");
    yield* snapshots.writeFile(owner, { root, workId, relPath: "log.txt", bytes: bytes("two") });
    yield* snapshots.writeFile(owner, {
      root,
      workId,
      relPath: "log.txt",
      bytes: bytes("three"),
    });

    const list = yield* snapshots.listWorkSnapshots(owner, workId);
    expect(list.map((row) => row.revisionSeq)).toEqual([2, 1]);
    expect(list[1]).toMatchObject({
      relPath: "log.txt",
      beforeExisted: true,
      beforeSha256: sha256("one"),
      afterSha256: sha256("two"),
      restoredAt: null,
    });
  }).pipe(Effect.provide(layer)),
);
