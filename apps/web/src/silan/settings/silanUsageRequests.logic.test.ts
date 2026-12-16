import { describe, expect, it } from "vite-plus/test";

import type { SilanUsageSample } from "./silanUsage.logic";
import {
  buildSilanUsageCsv,
  buildSilanUsageRequestRows,
  silanUsageCsvFilename,
  summarizeSilanUsageRequestRows,
} from "./silanUsageRequests.logic";

const referenceNow = new Date(2026, 11, 16, 12, 30);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();

function sample(overrides: Partial<SilanUsageSample>): SilanUsageSample {
  return {
    actorId: "silan",
    actorLabel: "Silan",
    actorSubtitle: "",
    isSilanSelf: true,
    occurredAt: at(16, 9),
    modelCalls: 1,
    inputTokens: 100,
    outputTokens: 20,
    ...overrides,
  };
}

describe("buildSilanUsageRequestRows", () => {
  it("keeps only samples inside the window, newest first, and sums like the chart", () => {
    const samples = [
      sample({ requestId: "run-old", occurredAt: at(8, 9) }),
      sample({ requestId: "run-a", occurredAt: at(15, 9), costUsd: 0.01, modelCalls: 3 }),
      sample({ requestId: "run-b", occurredAt: at(16, 11), requestKind: "background" }),
      sample({
        requestId: "work-c",
        isSilanSelf: false,
        occurredAt: at(14, 9),
        costUsd: 0.02,
      }),
      sample({ requestId: "run-future", occurredAt: at(17, 9) }),
    ];
    const rows = buildSilanUsageRequestRows({ samples, period: "7d", referenceNow });
    expect(rows.map((row) => [row.key, row.kind])).toEqual([
      ["run-b", "background"],
      ["run-a", "reply"],
      ["work-c", "delegation"],
    ]);
    const totals = summarizeSilanUsageRequestRows(rows);
    expect(totals).toMatchObject({ rowCount: 3, modelCalls: 5, inputTokens: 300 });
    expect(totals.costUsd).toBeCloseTo(0.03);

    const dayRows = buildSilanUsageRequestRows({ samples, period: "24h", referenceNow });
    expect(dayRows.map((row) => row.key)).toEqual(["run-b"]);
    expect(summarizeSilanUsageRequestRows(dayRows).costUsd).toBeNull();
  });
});

describe("buildSilanUsageCsv", () => {
  it("leaves unknown cost and cache empty and neutralizes formula cells", () => {
    const rows = buildSilanUsageRequestRows({
      samples: [
        sample({
          requestId: "run-a",
          conversationTitle: '=HYPERLINK("x"), "quoted"',
          model: "claude-sonnet-5-5",
          cachedInputTokens: 40,
          costUsd: 0.0125,
        }),
        sample({ requestId: "run-b", occurredAt: at(16, 8), conversationTitle: "Plain" }),
      ],
      period: "7d",
      referenceNow,
    });
    const lines = buildSilanUsageCsv(rows).split("\r\n");
    expect(lines[0]).toBe(
      "occurred_at,kind,actor,model,provider,conversation,space,model_requests,input_tokens,cached_input_tokens,output_tokens,cost_usd",
    );
    expect(lines[1]).toBe(
      `${at(16, 9)},reply,Silan,claude-sonnet-5-5,,"'=HYPERLINK(""x""), ""quoted""",,1,100,40,20,0.012500`,
    );
    expect(lines[2]).toBe(`${at(16, 8)},reply,Silan,,,Plain,,1,100,,20,`);
    expect(lines.at(-1)).toBe("");
  });

  it("names the export after the period and local day", () => {
    expect(silanUsageCsvFilename("30d", referenceNow)).toBe("silan-usage-30d-20261216.csv");
  });
});
