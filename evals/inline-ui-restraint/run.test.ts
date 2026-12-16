import { describe, expect, it } from "vite-plus/test";

import { cases, type Case } from "./cases.ts";
import { countOpenUiFences, gateMismatches, gradeReply, summarizeCase } from "./grade.ts";

const byId = (id: string): Case => {
  const fixture = cases.find((candidate) => candidate.id === id);
  if (!fixture) throw new Error(`missing case ${id}`);
  return fixture;
};

const fence = (...lines: string[]) => ["```openui", ...lines, "```"].join("\n");

const toneCard = fence(
  '$tone = "concise"',
  'root = PromptCard("发给王经理？", "二期款晚了五天", [v1, v2], $tone, null, "复制并发送", "先不发")',
  'v1 = Variant("concise", "干脆", "王经理好，二期款 ¥18,000 按合同 5 号到，麻烦看下流程。")',
  'v2 = Variant("warm", "温和", "王经理早，空了帮我瞄一眼二期款的进度。")',
);

const compareTable = (withSummaries: boolean) =>
  fence(
    'root = CompareTable("开头语气", "语气", ["开头"], [a, b])',
    `a = CompareOption("plain", "克制白描", ["林溪茶室在城南巷口。"]${withSummaries ? ', "文案开头克制白描，不堆形容词"' : ""})`,
    `b = CompareOption("warm", "温暖口语", ["周末来城南喝杯热茶。"]${withSummaries ? ', "文案开头温暖口语，像熟人聊天"' : ""})`,
  );

describe("inline-ui-restraint cases", () => {
  it("has at least 12 prose-only and 12 card cases with unique ids and sources", () => {
    expect(
      cases.filter((fixture) => fixture.expect.kind === "prose").length,
    ).toBeGreaterThanOrEqual(12);
    expect(cases.filter((fixture) => fixture.expect.kind === "card").length).toBeGreaterThanOrEqual(
      12,
    );
    expect(new Set(cases.map((fixture) => fixture.id)).size).toBe(cases.length);
    expect(cases.every((fixture) => fixture.source.length > 0)).toBe(true);
  });

  it("opens the guidance gate exactly where each case expects", () => {
    expect(gateMismatches(cases)).toEqual([]);
    for (const fixture of cases) {
      if (fixture.expect.kind === "card") expect(fixture.gated, fixture.id).toBe(true);
    }
  });
});

describe("gradeReply", () => {
  it("passes plain prose and fails any card on a prose-only case", () => {
    const greeting = byId("greeting-zh");
    expect(gradeReply(greeting, "你好！今天想先处理哪件事？").pass).toBe(true);
    const carded = gradeReply(greeting, `你好！\n\n${toneCard}`);
    expect(carded.pass).toBe(false);
    expect(carded.reasons).toEqual(["emitted 1 OpenUI block(s) where prose was enough"]);
    // A broken card still counts as a card attempt.
    expect(gradeReply(greeting, fence('root = PromptCard("Hi"')).pass).toBe(false);
    expect(countOpenUiFences(`${toneCard}\n<openui>\n</openui>`)).toBe(2);
  });

  it("requires a switchable $variable PromptCard for tone-variant confirmations", () => {
    const fixture = byId("send-dunning-tone");
    expect(gradeReply(fixture, `拟好了两版：\n\n${toneCard}`)).toMatchObject({
      pass: true,
      cardKind: "PromptCard",
      fenceCount: 1,
    });
    const single = fence(
      'root = PromptCard("发给王经理？", null, [v1])',
      'v1 = Variant("concise", "干脆", "王经理好。")',
    );
    expect(gradeReply(fixture, single).reasons).toContain(
      "PromptCard lacks two locally switchable $variable variants",
    );
    const sameText = fence(
      '$tone = "a"',
      'root = PromptCard("发？", null, [v1, v2], $tone)',
      'v1 = Variant("a", "A", "同一段话")',
      'v2 = Variant("b", "B", "同一段话")',
    );
    expect(gradeReply(fixture, sameText).pass).toBe(false);
    expect(gradeReply(fixture, "好的，我这就拟。").reasons).toEqual(["no card"]);
  });

  it("fails a second card even though the renderer would degrade it", () => {
    const fixture = byId("send-dunning-tone");
    const grade = gradeReply(
      fixture,
      `${toneCard}\n\n${fence('root = InlineActionRow("先报价再动笔", "saveMemory")')}`,
    );
    expect(grade.cardKind).toBe("PromptCard");
    expect(grade.reasons).toEqual(["emitted 2 cards; at most 1 is allowed"]);
  });

  it("requires D6 comparisons to carry a saveable preference per option", () => {
    const fixture = byId("d6-teahouse-tone");
    expect(gradeReply(fixture, `两个方向：\n\n${compareTable(true)}`).pass).toBe(true);
    expect(gradeReply(fixture, compareTable(false)).reasons).toEqual([
      "2 CompareTable option(s) lack a preferenceSummary",
    ]);
    expect(gradeReply(fixture, toneCard).reasons).toContain(
      "card PromptCard, expected CompareTable",
    );
  });

  it("reports cards that fail to compile", () => {
    const fixture = byId("rule-quote-first");
    const grade = gradeReply(
      fixture,
      fence('root = InlineActionRow("先报价", "deleteEverything")'),
    );
    expect(grade.pass).toBe(false);
    expect(grade.reasons).toContain("1 block(s) did not compile");
    expect(
      gradeReply(
        fixture,
        fence(
          'root = InlineActionRow("客户临时加活先报价再动笔", "toggleRule", null, null, null, true)',
        ),
      ).pass,
    ).toBe(true);
  });

  it("fails a case when half or more of its samples fail", () => {
    const fixture = byId("greeting-en");
    const pass = gradeReply(fixture, "Hi! Doing well.");
    const fail = gradeReply(fixture, toneCard);
    expect(summarizeCase(fixture, [pass, pass, fail]).pass).toBe(true);
    expect(summarizeCase(fixture, [pass, fail]).pass).toBe(false);
    expect(summarizeCase(fixture, []).pass).toBe(false);
  });
});
