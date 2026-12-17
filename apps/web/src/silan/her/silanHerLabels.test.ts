import type { SilanMemorySuppression } from "@t3tools/contracts/silan/memory";
import type { useGT } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { createSilanHerLabelFormatters } from "./silanHerLabels";

const gt = ((text: string, values: Record<string, unknown> = {}) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]))) as ReturnType<
  typeof useGT
>;

const labels = createSilanHerLabelFormatters(gt, {
  globalLabel: "Global",
  botNameById: new Map(),
  spacesById: new Map(),
});

const suppression = (ruleKey: string) => ({ ruleKey }) as unknown as SilanMemorySuppression;

describe("formatSuppressionLabel", () => {
  it.each([
    ["no-memory:finance", "Finances · Excluded by your settings"],
    ["no-memory:health", "Health & wellbeing · Excluded by your settings"],
    ["no-memory:credentials", "Passwords & account details · Excluded by your settings"],
    ["no-memory:intimate", "Intimate & private life · Excluded by your settings"],
    ["no-memory", "This topic · Not remembered"],
    ["inference:finances", "Finances · Not inferred"],
    ["inference:unknownCategory", "Excluded by your settings"],
    ["reply.format", "Reply · Format"],
    ["code.language", "Code · Language"],
    ["future-rule:whatever", "Excluded by your settings"],
    ["", "Excluded by your settings"],
  ])("%s → %s", (ruleKey, expected) => {
    const label = labels.formatSuppressionLabel(suppression(ruleKey));
    expect(label).toBe(expected);
    expect(label).not.toMatch(/undefined|null/);
  });
});
