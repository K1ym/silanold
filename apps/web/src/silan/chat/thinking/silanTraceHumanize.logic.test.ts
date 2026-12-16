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
    ["已保存 mem-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", "已保存"],
    ["Opened mem-0a1b2c3d4e", "Opened"],
    ["conv-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab · 对话", "对话"],
    ["work-0123abcd failed", "failed"],
    ["space-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", ""],
    ["note-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", ""],
    ["bot-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", ""],
    ["run-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", ""],
    ["msg-3f2b1c4d-1a2b-4c3d-8e9f-0123456789ab", ""],
    ["open '/home/ubuntu/.silan/userdata/statev2.sqlite' failed", "open failed"],
    ["/Users/lev/Documents/plan.md not found", "not found"],
    ["wrote /var/folders/xy/T/out.json", "wrote"],
    ["log at /tmp/silan-123/out.log", "log at"],
    ["/opt/silan/bin missing", "missing"],
    ["read /etc/hosts", "read"],
    ["C:\\Users\\lev\\AppData\\silan.db locked", "locked"],
    ["edit src/var/config.ts", "edit src/var/config.ts"],
    ["ip-10-0-1-23 refused", "refused"],
    ["ip-172-31-5-9.ec2.internal unreachable", "unreachable"],
    ["db.internal down", "down"],
    ["macbook.local timed out", "timed out"],
    ["localhost refused", "refused"],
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
