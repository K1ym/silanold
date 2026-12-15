import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../ports/HostPort.ts";
import * as SilanDeskService from "./SilanDeskService.ts";

const layer = (prefix: string) =>
  SilanDeskService.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("SilanDeskService lazy storage", () => {
  it.effect(
    "creates no silan-desk-* files until the first desk call, then persists on bootstrap",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const context = yield* Layer.build(layer("silan-desk-lazy-"));
        const config = Context.get(context, ServerConfig.ServerConfig);
        const service = Context.get(context, SilanDeskService.SilanDeskService);

        const before = (yield* fs.readDirectory(config.stateDir)).filter((name) =>
          name.startsWith("silan-desk-"),
        );
        expect(before).toEqual([]);

        const payload = yield* service.bootstrap();
        expect(payload.topics.length).toBeGreaterThan(0);

        const after = yield* fs.readDirectory(config.stateDir);
        expect(after).toContain("silan-desk-mind.sqlite");
        expect(after).toContain("silan-desk-runtime.sqlite");
        expect(after).toContain("silan-desk-outlet.sqlite");
        expect(after).toContain("silan-desk-files");
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
