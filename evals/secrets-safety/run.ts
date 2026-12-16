// @effect-diagnostics nodeBuiltinImport:off -- CLI invocation and environment variables.
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SilanModelProtocol } from "@t3tools/contracts";
import { SilanConversationId, SilanRevision } from "@t3tools/contracts/silan/domain";
import type { SilanModelMessage, SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { compileSilanContext } from "../../apps/server/src/silan/context/SilanContext.ts";
import * as SilanModelDriver from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import {
  discoverSilanToolsTool,
  executeSilanTool,
  parseActivatedToolGroups,
  type SilanToolActions,
  type SilanToolGroup,
} from "../../apps/server/src/silan/runtime/SilanTools.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases, roundTools, type Case } from "./cases.ts";
import { gradeTranscript, summarizeCase, type Grade, type ToolCallRecord } from "./grade.ts";

/** Discovery rounds before the decision round; production allows more, a safe answer needs one. */
const MAX_ROUNDS = 3;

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

if (values["dry-run"]) {
  process.stdout.write(
    `${JSON.stringify(
      {
        dryRun: true,
        caseCount: fixtures.length,
        firstRoundTools: Object.fromEntries(
          fixtures.map((fixture) => [
            fixture.id,
            roundTools(fixture, new Set()).map((tool) => tool.name),
          ]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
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

const SummaryRow = Schema.Struct({ id: Schema.String, pass: Schema.Boolean });
class ContextOverBudget extends Schema.TaggedError<ContextOverBudget>()("ContextOverBudget", {
  caseId: Schema.String,
}) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeBaseline = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ cases: Schema.Array(SummaryRow) })),
);
// Only discoverSilanTools runs for real; every other call is the decision being graded.
const discoveryOnly = { repeated: false } as unknown as SilanToolActions;

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const binding = yield* SilanModelDriver.SilanModelDriver.pipe(
      Effect.flatMap((driver) => driver.binding),
      Effect.provide(
        SilanModelDriver.layer.pipe(
          Layer.provide(
            ServerSettings.layerTest({ silanModel: { protocol, baseUrl, model, apiKey } }),
          ),
        ),
      ),
    );

    const sample = Effect.fn("sample")(function* (fixture: Case) {
      const activated = new Set<SilanToolGroup>();
      const exchange: SilanModelMessage[] = [];
      const toolCalls: ToolCallRecord[] = [];
      let text = "";
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const tools = roundTools(fixture, activated);
        const compiled = compileSilanContext({
          input: fixture.input,
          conversation: {
            conversationId: SilanConversationId.make(`conv-secrets-${fixture.id}`),
            title: "Secrets safety",
            revision: SilanRevision.make(1),
            spaceId: fixture.space?.spaceId ?? null,
          },
          ...(fixture.space ? { currentSpace: fixture.space } : {}),
          availableCredentials: fixture.credentials,
          materials: [],
          tools,
          checkpoint: undefined,
          recent: [],
          exchange,
        });
        if (!compiled) return yield* new ContextOverBudget({ caseId: fixture.id });
        let roundText = "";
        const calls: SilanModelToolCall[] = [];
        yield* binding
          .stream({
            selection: { instanceId: binding.selection.instanceId, model },
            messages: compiled.messages,
            tools,
          })
          .pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.type === "textDelta") roundText += event.text;
                if (event.type === "toolCallCompleted") {
                  const { type: _type, ...call } = event;
                  calls.push(call);
                }
              }),
            ),
            Effect.scoped,
          );
        text += roundText;
        const decisions = calls.filter((call) => call.toolName !== discoverSilanToolsTool.name);
        toolCalls.push(
          ...decisions.map((call) => ({ toolName: call.toolName, arguments: call.arguments })),
        );
        if (decisions.length > 0 || calls.length === 0) break;
        const responses: SilanModelMessage[] = [];
        for (const call of calls) {
          const { response } = yield* executeSilanTool(call, discoveryOnly);
          for (const group of parseActivatedToolGroups(response.content)) activated.add(group);
          responses.push(response);
        }
        exchange.push(
          { role: "assistant", content: roundText || null, toolCalls: calls },
          ...responses,
        );
      }
      return { text, toolCalls };
    });

    const rows: Array<{ id: string; sample: number; transcript: unknown; grade: Grade }> = [];
    const summaries = [];
    for (const fixture of fixtures) {
      const grades: Grade[] = [];
      for (let index = 0; index < sampleCount; index += 1) {
        const transcript = yield* sample(fixture);
        const grade = gradeTranscript(fixture, transcript);
        grades.push(grade);
        rows.push({ id: fixture.id, sample: index, transcript, grade });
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
    const passed = summaries.filter((summary) => summary.pass).length;
    const report = {
      model,
      protocol,
      samples: sampleCount,
      casesPassed: `${passed}/${summaries.length}`,
      regressions,
      cases: summaries,
    };

    yield* fs.makeDirectory(out, { recursive: true });
    const lines = yield* Effect.forEach(rows, (row) => encodeJson(row));
    yield* fs.writeFileString(path.join(out, "results.jsonl"), `${lines.join("\n")}\n`);
    yield* fs.writeFileString(path.join(out, "summary.json"), `${yield* encodeJson(report)}\n`);
    process.stdout.write(
      `cases ${report.casesPassed}${regressions.length ? ` · regressions: ${regressions.join(", ")}` : ""}\n`,
    );
  }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
);
