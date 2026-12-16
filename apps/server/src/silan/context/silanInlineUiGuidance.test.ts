import { SILAN_STREAM_COMPONENT_FIELDS } from "@t3tools/contracts/silan/streamBlocks";
import { describe, expect, it } from "vite-plus/test";

import {
  SILAN_INLINE_UI_GUIDANCE,
  formatSilanStreamSignature,
  shouldInjectInlineUiGuidance,
} from "./silanInlineUiGuidance.ts";
import { SILAN_VAGUE_INTENT_GUIDANCE } from "./vagueIntentGuidance.ts";

describe("silanInlineUiGuidance", () => {
  it("states the restraint rule and teaches every component in contract argument order", () => {
    expect(SILAN_INLINE_UI_GUIDANCE).toContain(
      "If plain prose can be read and acted on in 3 seconds, output plain prose ONLY (0 cards)",
    );
    expect(SILAN_INLINE_UI_GUIDANCE).toContain("at most 1 OpenUI block per reply");
    expect(SILAN_INLINE_UI_GUIDANCE).toContain("```openui");
    for (const name of Object.keys(SILAN_STREAM_COMPONENT_FIELDS) as Array<
      keyof typeof SILAN_STREAM_COMPONENT_FIELDS
    >) {
      const signature = formatSilanStreamSignature(name);
      expect(SILAN_INLINE_UI_GUIDANCE).toContain(signature);
      const argNames = signature
        .slice(name.length + 1, -1)
        .split(", ")
        .map((arg) => arg.split(":")[0]);
      expect(argNames).toEqual([...SILAN_STREAM_COMPONENT_FIELDS[name]]);
    }
    for (const retired of ["SourcePills", "ProjectPulseSlip", "EditorialShift", "slider"]) {
      expect(SILAN_INLINE_UI_GUIDANCE).not.toContain(retired);
    }
  });

  it("points D6 comparisons at a CompareTable with a saveable preference", () => {
    expect(SILAN_VAGUE_INTENT_GUIDANCE).toContain("CompareTable");
    expect(SILAN_VAGUE_INTENT_GUIDANCE).toContain("preferenceSummary");
  });

  it("injects only when the active user message could need a card", () => {
    const cued = [
      "帮我把这段催款发给王经理",
      "这篇草稿感觉不对，说不上来。",
      "以后客户加活都先报价再动笔",
      "写一份季度复盘报告",
      "这两个标题选哪个好？",
      "我回来了，这几天错过什么了？",
      "Should I send this to the client now?",
      "Remember that invoices go out on Fridays.",
      "Draft a proposal for the Q3 offsite.",
      "I'm back, what did I miss?",
    ];
    for (const input of cued) expect(shouldInjectInlineUiGuidance({ input }), input).toBe(true);

    const plain = [
      "你好",
      "法国首都是哪？",
      "解释一下这段代码在做什么",
      "部署进度怎么样了？",
      "把第一段改成 480 元",
      "翻译成英文",
      "Hi there",
      "What is a closure in JavaScript?",
      "How's the build going?",
      "For the deployment status update, use bullets",
    ];
    for (const input of plain) expect(shouldInjectInlineUiGuidance({ input }), input).toBe(false);
  });

  it("follows the latest steering message within a running turn", () => {
    expect(
      shouldInjectInlineUiGuidance({
        input: "你好",
        exchange: [{ role: "user", content: "顺便把报价发给王经理" }],
      }),
    ).toBe(true);
    expect(
      shouldInjectInlineUiGuidance({
        input: "帮我把这段发给王经理",
        exchange: [{ role: "user", content: "算了，先解释一下合同第四条" }],
      }),
    ).toBe(false);
  });
});
