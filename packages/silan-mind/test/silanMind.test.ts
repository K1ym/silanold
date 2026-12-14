// @effect-diagnostics nodeBuiltinImport:off -- Native filesystem checks for SQLite WAL and binary snapshot rollback.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  MindSqliteHandle,
  SEED_PREDICATES,
  SilanMind,
  isSilanMindConflictError,
  layer,
  sha256Hex,
} from "../src/index.ts";
import {
  CROSS_DOMAIN_ISOMORPH_CARD,
  FISCAL_DENOMINATOR_QUERY,
  LEXICAL_DISTRACTOR_CARD,
  T0,
  THREE_ACT_PLAN_STEPS,
  expectForbiddenViolation,
  withTempDir,
} from "./fixtures.ts";

describe("@silan/mind cognitive ledger core", () => {
  it.effect(
    "physically blocks model writes to stated/claimed via SQLite triggers and protects authoritative beliefs",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "mind.sqlite");
        const rawHandle = yield* Effect.acquireRelease(
          Effect.sync(() => new MindSqliteHandle({ dbPath, deviceId: "dev-a" })),
          (h) => Effect.sync(() => h.close()),
        );

        const modeRow = rawHandle.queryGet<{ readonly journal_mode: string }>(
          "PRAGMA journal_mode",
        );
        expect(modeRow?.journal_mode.toLowerCase()).toBe("wal");

        expect(() =>
          rawHandle.db
            .prepare(
              `INSERT INTO beliefs
                (belief_id, topic_key, text, tier, scope, written_by_actor, status, matter_id, created_at, updated_at, invalidated_at)
               VALUES ('b_raw', 'topic.auth', 'forged', 'claimed', 'global', 'model', 'active', NULL, ?, ?, NULL)`,
            )
            .run(T0, T0),
        ).toThrow(/MODEL_FORBIDDEN_TIER/u);
        rawHandle.close();

        const program = Effect.gen(function* () {
          const mind = yield* SilanMind;

          expectForbiddenViolation(
            yield* Effect.exit(
              mind.recordBelief({
                topicKey: "export.rule",
                text: "Forged claimed principle",
                tier: "claimed",
                scope: "global",
                writtenByActor: "model",
                atMs: T0 + 10,
              }),
            ),
            "MODEL_FORBIDDEN_TIER",
          );

          const stated = yield* mind.recordBelief({
            beliefId: "b_user_stated",
            topicKey: "fiscal.caliber",
            text: "只用一般公共预算与政府性基金并表口径",
            tier: "stated",
            scope: "matter",
            writtenByActor: "user",
            atMs: T0 + 20,
          });
          expect(stated.tier).toBe("stated");

          expectForbiddenViolation(
            yield* Effect.exit(
              mind.recordBelief({
                topicKey: "fiscal.caliber",
                text: "模型猜测可只看单表",
                tier: "inferred",
                scope: "matter",
                writtenByActor: "model",
                atMs: T0 + 30,
              }),
            ),
            "INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE",
          );

          expectForbiddenViolation(
            yield* Effect.exit(
              mind.updateBelief({
                beliefId: "b_user_stated",
                tier: "inferred",
                text: "降级覆盖原话",
                writtenByActor: "model",
                atMs: T0 + 40,
              }),
            ),
            "INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE",
          );

          const src = yield* mind.recordSource({
            sourceId: "src_1",
            kind: "file",
            title: "2026 决算表",
            content: "全口径底数 420 亿",
            author: "user",
            fileRef: { rootId: "case_root", relPath: "tables/budget-2026.csv" },
            atMs: T0 + 50,
          });
          expect([src.rootId, src.relPath]).toEqual(["case_root", "tables/budget-2026.csv"]);

          const ops = yield* mind.listOpLog();
          expect(ops.length).toBeGreaterThanOrEqual(2);
          for (let idx = 1; idx < ops.length; idx += 1) {
            const prev = ops[idx - 1];
            const curr = ops[idx];
            if (prev !== undefined && curr !== undefined) {
              expect(curr.hlcClock > prev.hlcClock).toBe(true);
            }
          }
        });

        yield* program.pipe(Effect.provide(layer({ dbPath, deviceId: "dev-a" })));
      }),
  );

  it.effect(
    "cascades 3-level belief invalidation via recursive CTE, flags syntheses, and filters plain memories",
    () =>
      Effect.gen(function* () {
        const mind = yield* SilanMind;

        const rootSource = yield* mind.recordSource({
          sourceId: "src_root",
          kind: "data_extract",
          content: "样本有效率 82%",
          author: "external",
          matterId: "m_study",
          atMs: T0,
        });

        const b1 = yield* mind.recordBelief({
          beliefId: "b_lvl1",
          text: "原始样本有效率超过八成",
          tier: "inferred",
          writtenByActor: "model",
          sourceIds: [rootSource.sourceId],
          matterId: "m_study",
          atMs: T0 + 10,
        });
        expect(b1.scope).toBe("draft");

        yield* mind.recordBelief({
          beliefId: "b_lvl2",
          text: "干预组净增益显著高于基线",
          tier: "inferred",
          writtenByActor: "model",
          parentBeliefIds: ["b_lvl1"],
          matterId: "m_study",
          atMs: T0 + 20,
        });
        yield* mind.recordBelief({
          beliefId: "b_lvl3",
          text: "可据此提交终版建议",
          tier: "claimed",
          scope: "matter",
          writtenByActor: "user",
          parentBeliefIds: ["b_lvl2"],
          matterId: "m_study",
          atMs: T0 + 30,
        });
        yield* mind.recordBelief({
          beliefId: "b_independent",
          text: "图表统一使用温润石纸配色与等宽数字对齐",
          tier: "stated",
          scope: "global",
          writtenByActor: "user",
          atMs: T0 + 40,
        });

        const s1 = yield* mind.applySynthesisPatch("m_study", {
          coreQuestion: "干预方案是否具备推广稳健性？",
          competingViews: [
            {
              label: "稳健可推广",
              summary: "三层推导支持显著净增益",
              supportingRefs: ["src_root", "b_lvl2"],
              refutingRefs: [],
            },
          ],
          requiredPremises: [
            {
              premiseId: "p_cohort",
              text: "原始队列未发生高比例中途脱落",
              supportKind: "single",
              sourceRefs: ["b_lvl2"],
            },
          ],
          openGaps: ["核查失访分母"],
          appendFlip: {
            fromView: "中性待定",
            toView: "稳健可推广",
            triggerSourceId: "src_root",
            reason: "初步有效率达标",
            at: T0 + 50,
          },
          atMs: T0 + 50,
        });
        expect(s1.version).toBe(1);

        const beforeMemories = yield* mind.listPlainMemories();
        expect(beforeMemories.map((m) => m.id)).toEqual([
          "b_independent",
          "b_lvl3",
          "b_lvl2",
          "b_lvl1",
        ]);
        expect("tier" in (beforeMemories[0] ?? {})).toBe(false);

        const impact = yield* mind.retractSource("src_root", T0 + 100);
        expect([...impact.invalidatedBeliefIds].sort()).toEqual(["b_lvl1", "b_lvl2", "b_lvl3"]);
        expect(impact.flaggedSynthesisMatterIds).toEqual(["m_study"]);
        expect((yield* mind.getBelief("b_lvl3")).status).toBe("invalidated");
        expect((yield* mind.listPlainMemories()).map((m) => m.id)).toEqual(["b_independent"]);

        const handoff = yield* mind.renderSynthesisHandoff("m_study");
        expect(handoff).toContain("[NEEDS_REVIEW]");
        expect(handoff).toContain("[INVALIDATED][single] (p_cohort)");
        expect(handoff).toContain("中性待定 -> 稳健可推广");

        yield* mind.recordBelief({
          beliefId: "b_chain_a",
          text: "独立链路根节点",
          tier: "inferred",
          writtenByActor: "model",
          atMs: T0 + 110,
        });
        yield* mind.recordBelief({
          beliefId: "b_chain_b",
          text: "独立链路子节点",
          tier: "inferred",
          writtenByActor: "model",
          parentBeliefIds: ["b_chain_a"],
          atMs: T0 + 120,
        });
        const directImpact = yield* mind.invalidateBelief("b_chain_a", T0 + 130);
        expect([...directImpact.invalidatedBeliefIds].sort()).toEqual(["b_chain_a", "b_chain_b"]);
      }).pipe(Effect.provide(layer({ dbPath: ":memory:", deviceId: "dev-b" }))),
  );

  it.effect(
    "promotes candidate predicates across 3 distinct matters and ranks zero-shared-noun cross-domain isomorphisms above lexical distractors",
    () =>
      Effect.gen(function* () {
        const mind = yield* SilanMind;
        expect(SEED_PREDICATES.length).toBe(30);

        for (let idx = 0; idx < 3; idx += 1) {
          yield* mind.recordTensionCard({
            matterId: "m_same",
            claim: `同事项第 ${idx + 1} 次观察队列折叠`,
            predicates: ["COHORT_MIX_COLLAPSE"],
            roles: [{ id: "r1", role: "cohort" }],
            edges: [],
            abstract: "子群权重漂移掩盖个体均值恒定",
            premises: [{ text: "分层比例稳定", fragility: 0.6 }],
            domainSig: "analytics",
            atMs: T0 + idx,
          });
        }
        const cand = yield* mind.listPredicateRegistry({ status: "candidate" });
        expect(cand.find((p) => p.predicate === "COHORT_MIX_COLLAPSE")?.distinctMatterCount).toBe(
          1,
        );

        yield* mind.recordTensionCard({
          cardId: "tc_m2",
          matterId: "m_second",
          claim: "医院转诊分流引起重症比例变化",
          predicates: ["COHORT_MIX_COLLAPSE"],
          roles: [{ id: "r1", role: "cohort" }],
          edges: [],
          abstract: "子群权重漂移掩盖个体均值恒定",
          premises: [{ text: "转诊阈值不变", fragility: 0.7 }],
          domainSig: "healthcare",
          atMs: T0 + 10,
        });
        yield* mind.recordTensionCard({
          cardId: "tc_m3",
          matterId: "m_third",
          claim: "扩招结构改变导致平均分假性下滑",
          predicates: ["COHORT_MIX_COLLAPSE"],
          roles: [{ id: "r1", role: "cohort" }],
          edges: [],
          abstract: "子群权重漂移掩盖个体均值恒定",
          premises: [{ text: "生源构成不变", fragility: 0.8 }],
          domainSig: "education",
          atMs: T0 + 20,
        });
        expect((yield* mind.getTensionCard("tc_m2")).predicates).toContain("COHORT_MIX_COLLAPSE");

        yield* mind.recordSource({
          sourceId: "src_fiscal_note",
          kind: "file",
          title: "城投专项债附注",
          content: "地方财政城投平台隐性担保未计入显性债务分母",
          author: "external",
          matterId: "m_distractor",
          atMs: T0 + 30,
        });
        yield* mind.recordTensionCard(LEXICAL_DISTRACTOR_CARD);
        yield* mind.recordTensionCard(CROSS_DOMAIN_ISOMORPH_CARD);

        const result = yield* mind.nominateCrossDomainTensions(FISCAL_DENOMINATOR_QUERY);
        const top = result.nominations[0];
        const distractor = result.nominations.find(
          (item) => item.card.cardId === "tc_lexical_distractor",
        );
        expect(top?.card.cardId).toBe("tc_cross_domain_isomorph");
        expect(top?.breakdown.domainDistance).toBe(1);
        expect(top?.breakdown.lexicalNounPenalty).toBe(1);
        if (top !== undefined && distractor !== undefined) {
          expect(top.score).toBeGreaterThan(distractor.score * 3);
          expect(distractor.breakdown.lexicalNounPenalty).toBeLessThan(0.8);
        }
        expect(result.baselineRecall.some((hit) => hit.entityId === "src_fiscal_note")).toBe(true);
      }).pipe(Effect.provide(layer({ dbPath: ":memory:", deviceId: "dev-c" }))),
  );

  it.effect(
    "freezes downstream steps on assumption refutation while preserving verified artifacts and bounding SituationFrame <= 1536 bytes",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* withTempDir;
        const dbPath = NodePath.join(tempDir, "plan.sqlite");
        const program = Effect.gen(function* () {
          const mind = yield* SilanMind;
          yield* mind.registerRoot("work", tempDir);

          expectForbiddenViolation(
            yield* Effect.exit(
              mind.upsertMatter({
                matterId: "m_research",
                title: "算力资本开支核查",
                goal: "模型越权篡改目标",
                actor: "model",
                atMs: T0,
              }),
            ),
            "MATTER_GOAL_FORBIDDEN_ACTOR",
          );

          yield* mind.upsertMatter({
            matterId: "m_research",
            title: "算力资本开支回报率核查",
            goal: "核实三家云厂商折旧年限变更对真实自由现金流的影响",
            actor: "user",
            dueAt: T0 + 2 * 86_400_000,
            atMs: T0,
          });

          yield* mind.addPlanSteps({
            matterId: "m_research",
            steps: THREE_ACT_PLAN_STEPS,
            atMs: T0 + 10,
          });

          yield* mind.snapshotAndWriteFile({
            rootId: "work",
            relPath: "artifacts/s1-capex.json",
            content: '{"capex":1280}',
            atMs: T0 + 20,
          });
          yield* mind.snapshotAndWriteFile({
            rootId: "work",
            relPath: "artifacts/s2-leases.json",
            content: '{"leases":340}',
            atMs: T0 + 30,
          });
          yield* mind.verifyPlanStep({ stepId: "s1", atMs: T0 + 25 });
          yield* mind.verifyPlanStep({ stepId: "s2", atMs: T0 + 35 });

          const signal = yield* mind.refuteStepAssumption("s3", "src_10q_footnote", T0 + 60);
          expect(signal.frozenStepIds).toEqual(["s4", "s5"]);
          expect(signal.preservedVerifiedSteps.map((s) => s.stepId)).toEqual(["s1", "s2"]);

          const staleExit = yield* Effect.exit(
            mind.verifyPlanStep({ stepId: "s4", atMs: T0 + 70 }),
          );
          expect(Exit.isFailure(staleExit)).toBe(true);
          const err = Exit.findErrorOption(staleExit);
          expect(err._tag === "Some" && isSilanMindConflictError(err.value)).toBe(true);
          expect(
            NodeFS.readFileSync(NodePath.join(tempDir, "artifacts/s1-capex.json"), "utf8"),
          ).toBe('{"capex":1280}');
          expect(
            NodeFS.readFileSync(NodePath.join(tempDir, "artifacts/s2-leases.json"), "utf8"),
          ).toBe('{"leases":340}');

          yield* mind.upsertMatter({
            matterId: "m_old_parked",
            title: "去年归档读书笔记",
            goal: "仅供查阅",
            actor: "user",
            status: "parked",
            atMs: T0 - 20 * 86_400_000,
          });

          for (let idx = 0; idx < 12; idx += 1) {
            yield* mind.upsertMatter({
              matterId: `m_bulk_${idx}`,
              title: `高频研究事项编号_${idx}_验证处境帧字节上限绝不越界`,
              goal: "持续跟踪长周期指标",
              actor: "user",
              dueAt: T0 + (idx + 1) * 3_600_000,
              atMs: T0 + idx * 100,
            });
            yield* mind.recordAmbientEvent({
              kind: "file_edit",
              matterId: `m_bulk_${idx}`,
              fileRef: { rootId: "work", relPath: `notes/sec-${idx}.md` },
              blockId: `blk_${idx}`,
              dwellMs: 45_000,
              embedding: [1, 0, 0.2],
              atMs: T0 + 1000 + idx * 100,
            });
          }

          yield* mind.recordAmbientEvent({
            kind: "stated_override",
            detailText: "今天只盯算力折旧重算，其他杂事一律免打扰",
            atMs: T0 + 5_000,
          });
          yield* mind.recordAmbientEvent({
            kind: "file_view",
            matterId: "m_old_parked",
            fileRef: { rootId: "work", relPath: "archive/2025-old.md" },
            dwellMs: 120_000,
            atMs: T0 + 9_000,
          });

          const frame = yield* mind.reduceSituationFrame(T0 + 10_000);
          const bytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
          expect(bytes).toBeLessThanOrEqual(1536);
          expect(frame.byteLength).toBe(bytes);
          expect(frame.focus.length).toBeLessThanOrEqual(5);
          expect(frame.parked.length).toBeLessThanOrEqual(5);
          expect(frame.statedOverride).toBe("今天只盯算力折旧重算，其他杂事一律免打扰");
          expect(frame.focus.some((item) => item.matterId === "m_old_parked")).toBe(false);
        });

        yield* program.pipe(Effect.provide(layer({ dbPath, deviceId: "dev-d" })));
      }),
  );

  it.effect(
    "converts concurrent same-block canvas edits into 2px amber margin proposals and runs 3-step byte-exact Git-free rollback",
    () =>
      Effect.gen(function* () {
        const plainDir = yield* withTempDir;
        expect(NodeFS.existsSync(NodePath.join(plainDir, ".git"))).toBe(false);
        const dbPath = NodePath.join(plainDir, ".ledger/mind.sqlite");

        const program = Effect.gen(function* () {
          const mind = yield* SilanMind;
          yield* mind.registerRoot("plain", plainDir);

          yield* mind.upsertCanvasDoc({
            docId: "doc_folio_1",
            title: "口径复算主稿",
            blocks: [
              { blockId: "blk_1", content: "第一段：用户初始定稿。" },
              { blockId: "blk_2", content: "第二段：待补充数据。" },
            ],
            atMs: T0,
          });

          const userEdit = yield* mind.applyCanvasPatch({
            docId: "doc_folio_1",
            blockId: "blk_1",
            baseRevision: 1,
            nextContent: "第一段：用户亲手改写了核心论断。",
            actor: "user",
            atMs: T0 + 10,
          });
          expect([userEdit.status, userEdit.docRevision]).toEqual(["applied", 2]);

          const rebasedEdit = yield* mind.applyCanvasPatch({
            docId: "doc_folio_1",
            blockId: "blk_2",
            baseRevision: 1,
            nextContent: "第二段：已补齐附注分母复算。",
            actor: "model",
            atMs: T0 + 20,
          });
          expect([rebasedEdit.status, rebasedEdit.docRevision]).toEqual(["rebased_applied", 3]);

          const marginEdit = yield* mind.applyCanvasPatch({
            docId: "doc_folio_1",
            blockId: "blk_1",
            baseRevision: 1,
            nextContent: "第一段：模型基于旧版生成的建议。",
            actor: "model",
            sourceRefs: ["src_t4"],
            atMs: T0 + 30,
          });
          expect(marginEdit.status).toBe("margin_proposal");
          if (marginEdit.status === "margin_proposal") {
            expect(marginEdit.proposal.indicatorStyle).toBe("2px_amber_line");
            expect(marginEdit.content).toBe("第一段：用户亲手改写了核心论断。");
            yield* mind.ignoreMarginProposal(marginEdit.proposal.proposalId, T0 + 40);
            const archived = yield* mind.ignoreMarginProposal(
              marginEdit.proposal.proposalId,
              T0 + 50,
            );
            expect(archived.status).toBe("archived");
          }

          const targetPath = NodePath.join(plainDir, "manuscript/chapter1.bin");
          NodeFS.mkdirSync(NodePath.dirname(targetPath), { recursive: true });
          const bytesV0 = Buffer.from([0x00, 0xff, 0x41, 0xe6, 0x80, 0x9d, 0x0a, 0x10]);
          const bytesV1 = Buffer.from("第一次修订：补充原始表底数\n", "utf8");
          const bytesV2 = Buffer.from("第二次修订：修正加权口径\r\n\0binary-tail", "utf8");
          const bytesV3 = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x20, 0x33]);
          NodeFS.writeFileSync(targetPath, bytesV0);

          for (const [idx, buf] of [bytesV1, bytesV2, bytesV3].entries()) {
            yield* mind.snapshotAndWriteFile({
              rootId: "plain",
              relPath: "manuscript/chapter1.bin",
              content: buf,
              atMs: T0 + 100 + idx * 10,
            });
          }
          expect(Buffer.compare(NodeFS.readFileSync(targetPath), bytesV3)).toBe(0);

          for (const [idx, expectedBytes] of [bytesV2, bytesV1, bytesV0].entries()) {
            const undone = yield* mind.undoFileSnapshot({
              rootId: "plain",
              relPath: "manuscript/chapter1.bin",
              atMs: T0 + 130 + idx * 10,
            });
            expect(undone.status).toBe("restored");
            expect(Buffer.compare(NodeFS.readFileSync(targetPath), expectedBytes)).toBe(0);
          }

          yield* mind.snapshotAndWriteFile({
            rootId: "plain",
            relPath: "manuscript/chapter1.bin",
            content: "Silan base draft",
            atMs: T0 + 200,
          });
          const externalBytes = Buffer.from("External editor urgent edit!", "utf8");
          NodeFS.writeFileSync(targetPath, externalBytes);

          const raced = yield* mind.snapshotAndWriteFile({
            rootId: "plain",
            relPath: "manuscript/chapter1.bin",
            content: "Silan conflicting overwrite attempt",
            atMs: T0 + 210,
          });
          expect(raced.status).toBe("conflict_draft");
          expect(Buffer.compare(NodeFS.readFileSync(targetPath), externalBytes)).toBe(0);
          if (raced.status === "conflict_draft") {
            expect(raced.actualDiskSha256).toBe(sha256Hex(externalBytes));
            expect(
              NodeFS.readFileSync(NodePath.join(plainDir, raced.conflictRelPath), "utf8"),
            ).toBe("Silan conflicting overwrite attempt");
          }
        });

        yield* program.pipe(Effect.provide(layer({ dbPath, deviceId: "dev-e" })));
      }),
  );
});
