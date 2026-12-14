// @effect-diagnostics nodeBuiltinImport:off -- Temporary legacy SQLite snapshot fixture builder for tests.
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as SilanDeskHttp from "./SilanDeskHttp.ts";
import * as SilanDeskService from "./SilanDeskService.ts";
import type { SilanDeskTurnSseEvent } from "./SilanDeskTypes.ts";

export const DEV_TOKEN = "reusable-dev-auth-token-for-silan-desk-test";

class DeskAuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const makeTestConfigLayer = (baseDir: string) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode: "web",
        devUrl: new URL("http://127.0.0.1:5173"),
        devAuthToken: Redacted.make(DEV_TOKEN),
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)));

export const makeDeskRoutesLayer = (baseDir: string) => {
  const layerConfig = makeTestConfigLayer(baseDir);
  const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
  );
  return Layer.mergeAll(
    HttpApiBuilder.layer(DeskAuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    SilanDeskHttp.layerRoutes,
  ).pipe(
    Layer.provide(SilanDeskService.layer),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

export const makeDeskServiceLayer = (baseDir: string) =>
  SilanDeskService.layer.pipe(
    Layer.provide(makeTestConfigLayer(baseDir)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

export const makeRequestContext = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
    get: () => Effect.succeedNone,
    set: () => Effect.void,
    create: () => Effect.void,
    getOrCreateRandom: () => Effect.die("Unused in desk HTTP tests."),
    remove: () => Effect.void,
  });
  return Context.make(SecureRandom.SecureRandom, random).pipe(
    Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
  );
});

export const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

export const getReq = (path: string, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "GET",
    ...(headers ? { headers } : {}),
  });

export async function issueDevSessionCookie<R>(
  handler: (request: Request, context: Context.Context<R>) => Promise<Response>,
  requestContext: Context.Context<R>,
): Promise<string> {
  const sessionRes = await handler(
    postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
    requestContext,
  );
  return (
    sessionRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("t3_dev_session_"))
      ?.split(";", 1)[0] ?? ""
  );
}

export function parseSseFrames(rawSse: string): ReadonlyArray<SilanDeskTurnSseEvent> {
  const blocks = rawSse
    .split("\n\n")
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
  const events: Array<SilanDeskTurnSseEvent> = [];
  for (const block of blocks) {
    let eventName = "";
    const dataLines: Array<string> = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) eventName = line.slice("event:".length).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trim());
    }
    if (eventName.length > 0 && dataLines.length > 0) {
      events.push({
        event: eventName,
        data: JSON.parse(dataLines.join("\n")),
      } as SilanDeskTurnSseEvent);
    }
  }
  return events;
}

export function buildLegacySnapshotFixture(sqlitePath: string): void {
  const db = new NodeSqlite.DatabaseSync(sqlitePath, { allowExtension: false });
  try {
    db.exec(`
      CREATE TABLE silan_work_objects (object_id TEXT PRIMARY KEY, lifecycle TEXT NOT NULL);
      CREATE TABLE silan_note_pages (object_id TEXT PRIMARY KEY, page_json TEXT NOT NULL);
      CREATE TABLE silan_note_blocks (
        object_id TEXT NOT NULL,
        block_id TEXT NOT NULL,
        block_json TEXT NOT NULL,
        PRIMARY KEY (object_id, block_id)
      );
      CREATE TABLE silan_memory_entries (
        memory_id TEXT PRIMARY KEY,
        lineage_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        status TEXT NOT NULL,
        retracted_at TEXT,
        superseded_by TEXT,
        summary TEXT NOT NULL,
        body TEXT NOT NULL
      );
    `);

    db.prepare("INSERT INTO silan_work_objects (object_id, lifecycle) VALUES (?, ?)").run(
      "note-1",
      "active",
    );
    db.prepare("INSERT INTO silan_note_pages (object_id, page_json) VALUES (?, ?)").run(
      "note-1",
      JSON.stringify({ title: "地方城投调研手记" }),
    );
    db.prepare(
      "INSERT INTO silan_note_blocks (object_id, block_id, block_json) VALUES (?, ?, ?)",
    ).run(
      "note-1",
      "blk-1",
      JSON.stringify({ content: [{ text: "展期拉长 2.4 年但付息现金流仍按季刚性划转。" }] }),
    );

    const ins = db.prepare(`
      INSERT INTO silan_memory_entries
        (memory_id, lineage_id, origin, status, retracted_at, superseded_by, summary, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run(
      "mem-u1",
      "lin-u1",
      "userStated",
      "active",
      null,
      null,
      "合同外新增页面一律按第 4 条先报价再动笔",
      "合同外新增页面一律按第 4 条先报价再动笔",
    );
    ins.run(
      "mem-c1",
      "lin-c1",
      "consolidated",
      "active",
      null,
      null,
      "习惯先核分省样本底数再看全国汇总均值",
      "多次对话归纳：先查分母再引用比例",
    );
    ins.run(
      "mem-b1",
      "lin-b1",
      "botObserved",
      "active",
      null,
      null,
      "晚间常集中复核财政统计附表",
      "执行器观察到的时间分布习惯",
    );
    ins.run(
      "mem-f1-retracted",
      "lin-f1",
      "silanInferred",
      "retracted",
      "2026-11-20T09:00:00Z",
      null,
      "F1 小微线默认推双周复盘",
      "F1 小微线默认推双周复盘与自动催办",
    );
    ins.run(
      "mem-f1-washback",
      "lin-wash",
      "consolidated",
      "active",
      null,
      null,
      "F1 小微线客户周报综合摘要",
      "由旧版合并器残留的 F1 小微线推断条目",
    );
  } finally {
    db.close();
  }
}
