// @effect-diagnostics nodeBuiltinImport:off -- Read raw legacy SQLite bytes before and after import to verify SHA-256 immutability.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { make as makeSilanMind, sha256Hex } from "@silan/mind";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe } from "vite-plus/test";

import { importLegacyState } from "./LegacyStateImporter.ts";
import {
  DEV_TOKEN,
  buildLegacySnapshotFixture,
  getReq,
  issueDevSessionCookie,
  makeDeskRoutesLayer,
  makeDeskServiceLayer,
  makeRequestContext,
  parseSseFrames,
  postJson,
} from "./SilanDeskHttp.testkit.ts";
import * as SilanDeskService from "./SilanDeskService.ts";
import type {
  SilanDeskBootstrapPayload,
  SilanDeskCanvasUpdateResult,
  SilanDeskLegacyImportResult,
  SilanDeskPulseResult,
  SilanDeskTurnSseEvent,
} from "./SilanDeskTypes.ts";
import { parseOpenUILangSafely } from "./silanStreamBridge.ts";

const layerTestPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe("SilanDeskHttp & LegacyStateImporter", () => {
  it.effect(
    "enforces auth (401 unauthenticated, Cookie + Bearer 200), streams progressive OpenUI SSE lines, and restores full state after restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "silan-desk-sse-" }),
        );
        const requestContext = yield* makeRequestContext;

        const firstBootSummary = yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(makeDeskRoutesLayer(baseDir), { disableLogger: true }),
          ),
          (envA) =>
            Effect.promise(async () => {
              const unauthBoot = await envA.handler(
                getReq("/api/silan/desk/bootstrap"),
                requestContext,
              );
              expect(unauthBoot.status).toBe(401);

              const unauthTurn = await envA.handler(
                postJson("/api/silan/desk/turn", { text: "你好" }),
                requestContext,
              );
              expect(unauthTurn.status).toBe(401);

              const devCookie = await issueDevSessionCookie(envA.handler, requestContext);
              expect(devCookie.length).toBeGreaterThan(10);

              const tokenRes = await envA.handler(
                new Request("http://127.0.0.1/oauth/token", {
                  method: "POST",
                  body: new URLSearchParams({
                    grant_type: AuthTokenExchangeGrantType,
                    subject_token: DEV_TOKEN,
                    subject_token_type: AuthEnvironmentBootstrapTokenType,
                    requested_token_type: AuthAccessTokenType,
                  }),
                }),
                requestContext,
              );
              expect(tokenRes.status).toBe(200);
              const { access_token: bearerToken } = (await tokenRes.json()) as {
                readonly access_token: string;
              };

              const bootCookieRes = await envA.handler(
                getReq("/api/silan/desk/bootstrap", { cookie: devCookie }),
                requestContext,
              );
              expect(bootCookieRes.status).toBe(200);
              const initialPayload = (await bootCookieRes.json()) as SilanDeskBootstrapPayload;
              expect(initialPayload.version).toBe("1.2.1");
              expect(initialPayload.activeTopicId).toBe("brand-reading");
              expect(initialPayload.turns.length).toBe(3);
              expect(initialPayload.memories.length).toBe(4);
              for (const turn of initialPayload.turns) {
                expect(parseOpenUILangSafely(turn.openuiLang ?? "").canRenderOpenUI).toBe(true);
              }

              const sseRes = await envA.handler(
                postJson(
                  "/api/silan/desk/turn",
                  { text: "https://research.example.org/ai-usage-2026", model: "GPT-6.2" },
                  { authorization: `Bearer ${bearerToken}` },
                ),
                requestContext,
              );
              expect(sseRes.status).toBe(200);
              expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
              const frames = parseSseFrames(await sseRes.text());

              expect(frames[0]?.event).toBe("turn-start");
              if (frames[0]?.event === "turn-start") {
                expect(frames[0].data.userBookmark?.domain).toBe("research.example.org");
              }

              const lineFrames = frames.filter(
                (f): f is Extract<SilanDeskTurnSseEvent, { event: "openui-line" }> =>
                  f.event === "openui-line",
              );
              expect(lineFrames.length).toBeGreaterThanOrEqual(4);
              expect(lineFrames[0]?.data.line.startsWith("root = Turn(")).toBe(true);

              const doneFrame = frames.at(-1);
              expect(doneFrame?.event).toBe("turn-done");
              if (doneFrame?.event !== "turn-done") {
                throw new Error("Expected final SSE frame to be turn-done");
              }
              expect(doneFrame.data.turn.openuiLang).toContain("LinkBookmark(");
              expect(doneFrame.data.turn.openuiLang).toContain("EditorialShift(");
              expect(
                parseOpenUILangSafely(doneFrame.data.turn.openuiLang ?? "").canRenderOpenUI,
              ).toBe(true);
              expect(lineFrames.at(-1)?.data.openuiLang).toBe(doneFrame.data.turn.openuiLang);

              const editTurnRes = await envA.handler(
                postJson(
                  "/api/silan/desk/turn",
                  {
                    text: "帮我把稿纸第三段改成“分省决算可统筹付息净余额实为 -4.2%，年末回补滞后 45 天”",
                  },
                  { cookie: devCookie },
                ),
                requestContext,
              );
              const editFrames = parseSseFrames(await editTurnRes.text());
              expect(editFrames.some((f) => f.event === "canvas-update")).toBe(true);
              const editDone = editFrames.at(-1);
              if (editDone?.event === "turn-done") {
                expect(editDone.data.turn.openuiLang).toContain("ManuscriptFolioCard(");
              }

              return { linkTurnId: doneFrame.data.turnId, devCookie };
            }),
          (envA) => Effect.promise(() => envA.dispose()),
        );

        const mindDbFile = path.join(baseDir, "userdata", "silan-desk-mind.sqlite");
        expect(yield* fs.exists(mindDbFile)).toBe(true);

        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(makeDeskRoutesLayer(baseDir), { disableLogger: true }),
          ),
          (envB) =>
            Effect.promise(async () => {
              const recoveredRes = await envB.handler(
                getReq("/api/silan/desk/bootstrap", { cookie: firstBootSummary.devCookie }),
                requestContext,
              );
              expect(recoveredRes.status).toBe(200);
              const recovered = (await recoveredRes.json()) as SilanDeskBootstrapPayload;
              expect(recovered.selectedModel).toBe("GPT-6.2");
              expect(recovered.turns.length).toBe(5);
              expect(recovered.turns.some((t) => t.id === firstBootSummary.linkTurnId)).toBe(true);
              expect(recovered.canvasDocument.revision.insertedText).toContain(
                "年末回补滞后 45 天",
              );
            }),
          (envB) => Effect.promise(() => envB.dispose()),
        );
      }).pipe(Effect.provide(layerTestPlatform)),
  );

  it.effect(
    "handles four-word in-stream controls (删掉 / 别用 cascade), reversible canvas revision rollback, and memory mutations",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "silan-desk-ctrl-" }),
        );
        const requestContext = yield* makeRequestContext;

        const seededChain = yield* Effect.gen(function* () {
          const desk = yield* SilanDeskService.SilanDeskService;
          return yield* desk.recordTrackedSourceAndBelief({
            sourceTitle: "季度快报底表",
            sourceContent: "季度快报初始未核定草表",
            beliefText: "按季度快报草表估算县级结余为正",
            childBeliefText: "据此推断年末无需预留垫资窗口",
          });
        }).pipe(Effect.provide(makeDeskServiceLayer(baseDir)));

        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(makeDeskRoutesLayer(baseDir), { disableLogger: true }),
          ),
          (env) =>
            Effect.promise(async () => {
              const cookie = await issueDevSessionCookie(env.handler, requestContext);
              const authHeaders = { cookie };

              const amendRes = await env.handler(
                postJson(
                  "/api/silan/desk/memory",
                  { action: "amend", sentence: "对外发行业数字必须附分省样本底数" },
                  authHeaders,
                ),
                requestContext,
              );
              expect(amendRes.status).toBe(200);
              const amended = (await amendRes.json()) as {
                readonly ok: true;
                readonly memories: ReadonlyArray<{ readonly id: string; readonly text: string }>;
              };
              expect(
                amended.memories.some((m) => m.text === "对外发行业数字必须附分省样本底数"),
              ).toBe(true);

              const delRes = await env.handler(
                postJson(
                  "/api/silan/desk/memory",
                  { action: "delete", memoryId: "mem-2" },
                  authHeaders,
                ),
                requestContext,
              );
              const afterDelete = (await delRes.json()) as {
                readonly memories: ReadonlyArray<{ readonly id: string }>;
              };
              expect(afterDelete.memories.some((m) => m.id === "mem-2")).toBe(false);

              const avoidRes = await env.handler(
                postJson("/api/silan/desk/turn", { text: "别用 季度快报底表" }, authHeaders),
                requestContext,
              );
              const avoidMemUpdate = parseSseFrames(await avoidRes.text()).find(
                (f) => f.event === "memory-update",
              );
              expect(avoidMemUpdate).toBeDefined();
              if (avoidMemUpdate?.event === "memory-update") {
                const ids = avoidMemUpdate.data.memories.map((m) => m.id);
                expect(ids).not.toContain(seededChain.belief.beliefId);
                expect(ids).not.toContain(seededChain.childBelief?.beliefId);
              }

              const inlineDelRes = await env.handler(
                postJson("/api/silan/desk/turn", { text: "删掉 护肤品文案" }, authHeaders),
                requestContext,
              );
              const inlineMemUpdate = parseSseFrames(await inlineDelRes.text()).find(
                (f) => f.event === "memory-update",
              );
              expect(inlineMemUpdate).toBeDefined();
              if (inlineMemUpdate?.event === "memory-update") {
                expect(inlineMemUpdate.data.memories.some((m) => m.id === "mem-3")).toBe(false);
              }

              const bootRes = await env.handler(
                getReq("/api/silan/desk/bootstrap", authHeaders),
                requestContext,
              );
              const bootPayload = (await bootRes.json()) as SilanDeskBootstrapPayload;

              const revertCanvasRes = await env.handler(
                postJson(
                  "/api/silan/desk/canvas",
                  {
                    revision: {
                      ...bootPayload.canvasDocument.revision,
                      status: "reverted",
                      rejectedCount: 1,
                    },
                    halfStepNote: bootPayload.canvasDocument.halfStepNote
                      ? {
                          ...bootPayload.canvasDocument.halfStepNote,
                          glancePassCount: 2,
                          status: "pending",
                        }
                      : undefined,
                  },
                  authHeaders,
                ),
                requestContext,
              );
              expect(revertCanvasRes.status).toBe(200);
              const revertedPayload = (await revertCanvasRes.json()) as {
                readonly ok: true;
                readonly canvasDocument: SilanDeskBootstrapPayload["canvasDocument"];
              };
              expect(revertedPayload.canvasDocument.revision.status).toBe("reverted");
              expect(revertedPayload.canvasDocument.halfStepNote?.status).toBe("archived");
            }),
          (env) => Effect.promise(() => env.dispose()),
        );

        const diskMarkdown = yield* fs.readFileString(
          path.join(baseDir, "userdata", "silan-desk-files", "doc-fiscal.md"),
        );
        expect(diskMarkdown).toContain("账面上似乎可由上级转移支付兜底覆盖");
        expect(diskMarkdown).not.toContain("83.6% 的转移支付已锁死专项用途");

        yield* Effect.gen(function* () {
          const desk = yield* SilanDeskService.SilanDeskService;
          expect((yield* desk.getBelief(seededChain.belief.beliefId)).status).toBe("invalidated");
          if (seededChain.childBelief) {
            expect((yield* desk.getBelief(seededChain.childBelief.beliefId)).status).toBe(
              "invalidated",
            );
          }
        }).pipe(Effect.provide(makeDeskServiceLayer(baseDir)));
      }).pipe(Effect.provide(layerTestPlatform)),
  );

  it.effect(
    "imports legacy statev2.sqlite strictly read-only (identical SHA-256), filters retracted F1 without resurrection, and downgrades consolidated/botObserved to inferred",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "silan-desk-legacy-" }),
        );
        const legacySqlitePath = NodePath.join(baseDir, "legacy-statev2.sqlite");
        buildLegacySnapshotFixture(legacySqlitePath);

        const beforeBytes = NodeFS.readFileSync(legacySqlitePath);
        const beforeSha256 = sha256Hex(beforeBytes);

        const directMind = yield* makeSilanMind({ dbPath: ":memory:" }).pipe(Effect.orDie);
        const directSummary = yield* importLegacyState(directMind, legacySqlitePath).pipe(
          Effect.orDie,
        );
        expect(directSummary).toEqual({
          ok: true,
          importedSources: 1,
          importedStated: 1,
          importedInferred: 2,
          filteredRetracted: 2,
        });

        const requestContext = yield* makeRequestContext;
        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(makeDeskRoutesLayer(baseDir), { disableLogger: true }),
          ),
          (env) =>
            Effect.promise(async () => {
              const cookie = await issueDevSessionCookie(env.handler, requestContext);

              const importRes = await env.handler(
                postJson(
                  "/api/silan/desk/import-legacy",
                  { sqlitePath: legacySqlitePath },
                  { cookie },
                ),
                requestContext,
              );
              expect(importRes.status).toBe(200);
              expect((await importRes.json()) as SilanDeskLegacyImportResult).toEqual({
                ok: true,
                importedSources: 1,
                importedStated: 1,
                importedInferred: 2,
                filteredRetracted: 2,
              });

              const bootRes = await env.handler(
                getReq("/api/silan/desk/bootstrap", { cookie }),
                requestContext,
              );
              const boot = (await bootRes.json()) as SilanDeskBootstrapPayload;
              const allTexts = boot.memories.map((m) => m.text).join("\n");
              expect(allTexts).not.toContain("F1");
              expect(allTexts).not.toContain("小微线");
              expect(allTexts).toContain("合同外新增页面一律按第 4 条先报价再动笔");
              expect(allTexts).toContain("习惯先核分省样本底数再看全国汇总均值");
            }),
          (env) => Effect.promise(() => env.dispose()),
        );

        const afterBytes = NodeFS.readFileSync(legacySqlitePath);
        expect(sha256Hex(afterBytes)).toBe(beforeSha256);
        expect(Buffer.compare(beforeBytes, afterBytes)).toBe(0);

        yield* Effect.gen(function* () {
          const desk = yield* SilanDeskService.SilanDeskService;
          const stated = yield* desk.getBelief("legacy-mem-mem-u1");
          expect(stated.tier).toBe("stated");
          expect(stated.writtenByActor).toBe("user");

          const consolidated = yield* desk.getBelief("legacy-mem-mem-c1");
          expect(consolidated.tier).toBe("inferred");
          expect(consolidated.writtenByActor).toBe("model");

          const botObserved = yield* desk.getBelief("legacy-mem-mem-b1");
          expect(botObserved.tier).toBe("inferred");
          expect(botObserved.writtenByActor).toBe("model");
        }).pipe(Effect.provide(makeDeskServiceLayer(baseDir)));
      }).pipe(Effect.provide(layerTestPlatform)),
  );

  it.effect(
    "enforces D6 single-dim micro-sample feedback, CD-07/CD-08 half-step sovereignty & quota guards, and CD-12 POST /api/silan/desk/pulse stale_world halt",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "silan-desk-rt-" }),
        );
        const requestContext = yield* makeRequestContext;

        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(makeDeskRoutesLayer(baseDir), { disableLogger: true }),
          ),
          (env) =>
            Effect.promise(async () => {
              const cookie = await issueDevSessionCookie(env.handler, requestContext);
              const auth = { cookie };

              const d6Res = await env.handler(
                postJson("/api/silan/desk/turn", { text: "这段感觉不对，太硬了，差点意思" }, auth),
                requestContext,
              );
              const d6Frames = parseSseFrames(await d6Res.text());
              expect(d6Frames.some((f) => f.event === "canvas-update")).toBe(true);
              expect(d6Frames.some((f) => f.event === "memory-update")).toBe(false);
              const d6Done = d6Frames.at(-1);
              if (d6Done?.event !== "turn-done") throw new Error("Expected D6 turn-done");
              const d6Lang = d6Done.data.turn.openuiLang ?? "";
              expect(parseOpenUILangSafely(d6Lang).canRenderOpenUI).toBe(true);
              expect(d6Lang).toContain("单维对照");
              expect(d6Lang).toContain("ManuscriptFolioCard(");
              expect(d6Lang).not.toMatch(/[?？]|[A-D][.、]/u);

              const privateParagraph =
                "我想起那年冬天在站台告别故人，心里其实还在犹豫不知该不该写下去……";
              const cd07Res = await env.handler(
                postJson("/api/silan/desk/canvas", { draftParagraph: privateParagraph }, auth),
                requestContext,
              );
              const cd07Body = (await cd07Res.json()) as SilanDeskCanvasUpdateResult;
              expect(cd07Body.halfStepGuard?.status).toBe("retreated_private_whitespace");
              expect(cd07Body.halfStepGuard?.invariant).toBe("CD-07_CUSTODY_WITHOUT_MANDATE");
              expect(cd07Body.canvasDocument.closingParagraph).toBe(privateParagraph);
              expect(cd07Body.canvasDocument.halfStepNote).toBeUndefined();

              const objectiveParagraph =
                "省本级对县级调度资金年末回补占比约 62.5%，分省决算样本底数与加权口径待核。";
              const cd08Res = await env.handler(
                postJson("/api/silan/desk/canvas", { draftParagraph: objectiveParagraph }, auth),
                requestContext,
              );
              const cd08Body = (await cd08Res.json()) as SilanDeskCanvasUpdateResult;
              expect(cd08Body.halfStepGuard?.status).toBe("proposed_margin_note");
              expect(cd08Body.halfStepGuard?.quotaRatioAfter).toBeLessThanOrEqual(0.05);
              expect(cd08Body.canvasDocument.halfStepNote?.status).toBe("pending");
              expect(cd08Body.canvasDocument.halfStepNote?.summary).toContain("2px 矿物赭");

              const slipTurnRes = await env.handler(
                postJson("/api/silan/desk/turn", { text: "帮我核下王经理二期款催款和增项" }, auth),
                requestContext,
              );
              const slipDone = parseSseFrames(await slipTurnRes.text()).at(-1);
              if (slipDone?.event !== "turn-done") throw new Error("Expected slip turn-done");
              const slipId = slipDone.data.turn.turnInput?.pulseSlip?.slipId ?? "slip-wang";

              const commitRes = await env.handler(
                postJson("/api/silan/desk/pulse", { slipId, action: "send", tone: "soft" }, auth),
                requestContext,
              );
              const committed = (await commitRes.json()) as SilanDeskPulseResult;
              expect(committed).toMatchObject({ ok: true, status: "committed", idempotent: false });

              const repeatRes = await env.handler(
                postJson("/api/silan/desk/pulse", { slipId, action: "send", tone: "soft" }, auth),
                requestContext,
              );
              expect((await repeatRes.json()) as SilanDeskPulseResult).toMatchObject({
                ok: true,
                status: "committed",
                idempotent: true,
              });

              const undoRes = await env.handler(
                postJson("/api/silan/desk/pulse", { slipId, action: "undo" }, auth),
                requestContext,
              );
              expect((await undoRes.json()) as SilanDeskPulseResult).toMatchObject({
                ok: true,
                status: "undone",
              });

              await env.handler(
                postJson("/api/silan/desk/turn", { text: "二期款刚查到已入账" }, auth),
                requestContext,
              );

              const staleRes = await env.handler(
                postJson("/api/silan/desk/pulse", { slipId, action: "send" }, auth),
                requestContext,
              );
              const staleBody = (await staleRes.json()) as SilanDeskPulseResult;
              expect(staleBody.ok).toBe(false);
              expect(staleBody.status).toBe("stale_world");
              if (staleBody.status === "stale_world") {
                expect(staleBody.reason.length).toBeGreaterThan(0);
                expect(staleBody.refreshedNote).toContain("已到账");
                expect(staleBody.refreshedNote).not.toContain("已过 5 天");
              }
            }),
          (env) => Effect.promise(() => env.dispose()),
        );
      }).pipe(Effect.provide(layerTestPlatform)),
  );
});
