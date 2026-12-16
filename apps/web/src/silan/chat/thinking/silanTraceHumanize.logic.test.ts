import { describe, expect, it } from "vite-plus/test";

import {
  classifySilanToolError,
  isSilanThoughtHeadingReadable,
  redactSilanInternalText,
} from "./silanTraceHumanize.logic";

describe("classifySilanToolError", () => {
  it.each([
    ["baseRevisionConflict", "conflict"],
    ["noteNotFound", "notFound"],
    ["permissionDenied", "denied"],
    ["toolTimeout", "timeout"],
    ["noMountedFolder", "unavailable"],
    ["repeatedToolCall", "limit"],
    ["invalidArguments", "invalid"],
    ["somethingElse", "generic"],
    [undefined, "generic"],
  ] as const)("maps %s to %s", (code, kind) => {
    expect(classifySilanToolError(code)).toBe(kind);
  });
});

describe("redactSilanInternalText", () => {
  it.each([
    ["Notes · 3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", "Notes"],
    ["fetch https://internal.example.com/api?x=1 failed", "fetch failed"],
    ["connect to devbox.tail1234.ts.net:3773 · 10.0.0.12", "connect to"],
    ["周报草稿", "周报草稿"],
  ])("redacts %s", (input, expected) => {
    expect(redactSilanInternalText(input)).toBe(expected);
  });
});

describe("isSilanThoughtHeadingReadable", () => {
  it.each([
    ["Planning the reply", "en", true],
    ["Planning the reply", "zh", false],
    ["整理 API 调用", "zh-CN", true],
    ["…", "zh", true],
  ])("%s in %s → %s", (heading, locale, readable) => {
    expect(isSilanThoughtHeadingReadable(heading, locale)).toBe(readable);
  });
});
