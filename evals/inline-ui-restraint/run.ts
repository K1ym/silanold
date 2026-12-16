// @effect-diagnostics nodeBuiltinImport:off -- CLI invocation and environment variables.
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SilanModelProtocol } from "@t3tools/contracts";
import { SilanConversationId, SilanRevision, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { compileSilanContext } from "../../apps/server/src/silan/context/SilanContext.ts";
import { SILAN_INLINE_UI_GUIDANCE } from "../../apps/server/src/silan/context/silanInlineUiGuidance.ts";
import * as SilanModelDriver from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases, type Case } from "./cases.ts";
import { gateMismatches, gradeReply, summarizeCase, type Grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    protocol: { type: "string" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
    "dry-run": { type: "boolean" },
  },
});

const usage =
  "Pass --out <dir> [--case <id>...] [--samples <count>] [--baseline <earlier summary.json>] [--dry-run]. Without --dry-run also set SILAN_EVAL_BASE_URL and SILAN_EVAL_API_KEY and pass --model <id> [--protocol chatCompletions|responses].";
const fixtures = cases.filter(({ id }) => !values.case || values.case.includes(id));
for (const id of values.case ?? []) {
  if (!cases.some((fixture) => fixture.id === id)) throw new Error(`Unknown case id: ${id}.`);
}

const mismatched = gateMismatches(fixtures);
if (values["dry-run"]) {
  process.stdout.write(
    `${JSON.stringify(
      {
        dryRun: true,
        caseCount: fixtures.length,
        proseCases: fixtures.filter((fixture) => fixture.expect.kind === "prose").length,
        cardCases: fixtures.filter((fixture) => fixture.expect.kind === "card").length,
        guidanceChars: SILAN_INLINE_UI_GUIDANCE.length,
        gateMismatches: mismatched,
      },
      null,
      2,
    )}\n`,
  );
  process.exit(mismatched.length === 0 ? 0 : 1);
}

const baseUrl = process.env.SILAN_EVAL_BASE_URL;
const apiKey = process.env.SILAN_EVAL_API_KEY;
const protocol = values.protocol ?? process.env.SILAN_EVAL_PROTOCOL ?? "chatCompletions";
const sampleCount = Number(values.samples);
if (
  !values.out ||
  !values.model ||
  !baseUrl ||
  apiKey === undefined ||
  !Schema.is(SilanModelProtocol)(protocol) ||
  !Number.isInteger(sampleCount) ||
  sampleCount < 1
) {
  throw new Error(usage);
}
const model = values.model;
const out = values.out;

const conversation = {
  conversationId: SilanConversationId.make("conv-inline-ui-eval"),
  title: "Inline UI restraint",
  revision: SilanRevision.make(1),
  spaceId: SilanSpaceId.make("space-inline-ui-eval"),
};

const SummaryRow = Schema.Struct({
  id: Schema.String,
  failures: Schema.Number,
  samples: Schema.Number,
  pass: Schema.Boolean,
});
class ContextOverBudget extends Schema.TaggedError<ContextOverBudget>()("ContextOverBudget", {
  caseId: Schema.String,
}) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeBaseline = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ cases: Schema.Array(SummaryRow) })),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const binding = yield* SilanModelDriver.SilanModelDriver.pipe(
      Effect.flatMap((driver) => driver.binding),
      Effect.provide(
        SilanModelDriver.layer.pipe(
          Layer.provide(
            ServerSettings.layerTest({
              silanModel: { protocol, baseUrl, model, apiKey },
            }),
          ),
        ),
      ),
    );

    const sample = Effect.fn("sample")(function* (fixture: Case) {
      const compiled = compileSilanContext({
        input: fixture.input,
        conversation,
        materials: [],
        tools: [],
        checkpoint: undefined,
        recent: [],
        exchange: [],
      });
      if (!compiled) return yield* new ContextOverBudget({ caseId: fixture.id });
      let text = "";
      yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model },
          messages: compiled.messages,
        })
        .pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event.type === "textDelta") text += event.text;
            }),
          ),
          Effect.scoped,
        );
      return text;
    });

    const rows: Array<{ id: string; sample: number; reply: string; grade: Grade }> = [];
    const summaries = [];
    for (const fixture of fixtures) {
      const grades: Grade[] = [];
      for (let index = 0; index < sampleCount; index += 1) {
        const reply = yield* sample(fixture);
        const grade = gradeReply(fixture, reply);
        grades.push(grade);
        rows.push({ id: fixture.id, sample: index, reply, grade });
        process.stdout.write(
          `${fixture.id}#${index} ${grade.pass ? "pass" : grade.reasons.join("; ")}\n`,
        );
      }
      summaries.push(summarizeCase(fixture, grades));
    }

    const baseline = values.baseline
      ? (yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeBaseline))).cases
      : [];
    const regressions = summaries
      .filter((summary) => !summary.pass)
      .filter((summary) => baseline.find((row) => row.id === summary.id)?.pass === true)
      .map((summary) => summary.id);
    const totals = {
      prose: summaries.filter((summary) => summary.expect === "prose"),
      card: summaries.filter((summary) => summary.expect === "card"),
    };
    const report = {
      model,
      protocol,
      samples: sampleCount,
      gateMismatches: mismatched,
      proseCasesPassed: `${totals.prose.filter((summary) => summary.pass).length}/${totals.prose.length}`,
      cardCasesPassed: `${totals.card.filter((summary) => summary.pass).length}/${totals.card.length}`,
      regressions,
      cases: summaries,
    };

    yield* fs.makeDirectory(out, { recursive: true });
    const lines = yield* Effect.forEach(rows, (row) => encodeJson(row));
    yield* fs.writeFileString(path.join(out, "results.jsonl"), `${lines.join("\n")}\n`);
    yield* fs.writeFileString(path.join(out, "summary.json"), `${yield* encodeJson(report)}\n`);
    process.stdout.write(
      `prose ${report.proseCasesPassed} · card ${report.cardCasesPassed}${regressions.length ? ` · regressions: ${regressions.join(", ")}` : ""}\n`,
    );
  }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
);
