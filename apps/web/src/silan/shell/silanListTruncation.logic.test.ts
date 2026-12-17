import { describe, expect, it } from "vite-plus/test";

import { resolveSilanListTruncation } from "./silanListTruncation.logic";

describe("resolveSilanListTruncation", () => {
  it.each([
    ["complete list", { shown: 12 }, null],
    ["complete with total", { shown: 12, hasMore: false, totalCount: 12 }, null],
    [
      "clipped with total",
      { shown: 100, hasMore: true, totalCount: 340 },
      { shown: 100, total: 340 },
    ],
    ["clipped without total", { shown: 100, hasMore: true }, { shown: 100, total: null }],
    ["total larger even without hasMore", { shown: 50, totalCount: 51 }, { shown: 50, total: 51 }],
    [
      "stale total not above shown",
      { shown: 50, hasMore: true, totalCount: 50 },
      { shown: 50, total: null },
    ],
  ] as const)("%s", (_label, input, expected) => {
    expect(resolveSilanListTruncation(input)).toEqual(expected);
  });
});
