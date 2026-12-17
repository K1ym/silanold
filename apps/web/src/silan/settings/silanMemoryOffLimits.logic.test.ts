import { describe, expect, it } from "vite-plus/test";

import { toggleSilanOffLimitsCategory } from "./silanMemoryOffLimits.logic";

describe("toggleSilanOffLimitsCategory", () => {
  it.each([
    [[], "finance", true, ["finance"]],
    [["intimate"], "health", true, ["health", "intimate"]],
    [["health", "finance"], "health", true, ["health", "finance"]],
    [["health", "finance"], "health", false, ["finance"]],
    [["credentials"], "finance", false, ["credentials"]],
  ] as const)("%j + %s(%s) -> %j", (current, category, off, expected) => {
    expect(toggleSilanOffLimitsCategory(current, category, off)).toEqual(expected);
  });
});
