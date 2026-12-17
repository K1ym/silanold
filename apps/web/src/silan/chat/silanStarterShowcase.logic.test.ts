import { describe, expect, it } from "vite-plus/test";

import {
  shouldOfferSilanSampleSpace,
  shouldShowSilanStarterShowcase,
} from "./silanStarterShowcase.logic";

const fresh = {
  newTopicStage: true,
  ready: true,
  conversationsLoaded: true,
  conversationCount: 0,
};

describe("shouldShowSilanStarterShowcase", () => {
  it.each([
    ["fresh workspace", fresh, true],
    ["list still loading", { ...fresh, conversationsLoaded: false }, false],
    ["has a conversation", { ...fresh, conversationCount: 1 }, false],
    ["inside a conversation", { ...fresh, newTopicStage: false }, false],
    ["offline", { ...fresh, ready: false }, false],
  ] as const)("%s", (_label, input, expected) => {
    expect(shouldShowSilanStarterShowcase(input)).toBe(expected);
  });
});

describe("shouldOfferSilanSampleSpace", () => {
  it.each([
    [{ canMutateSpace: true, spacesSupported: true, spaceCount: 0 }, true],
    [{ canMutateSpace: true, spacesSupported: true, spaceCount: 1 }, false],
    [{ canMutateSpace: false, spacesSupported: true, spaceCount: 0 }, false],
    [{ canMutateSpace: true, spacesSupported: false, spaceCount: 0 }, false],
  ] as const)("%j", (input, expected) => {
    expect(shouldOfferSilanSampleSpace(input)).toBe(expected);
  });
});
