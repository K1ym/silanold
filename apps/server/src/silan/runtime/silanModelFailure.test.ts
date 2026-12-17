import { describe, expect, it } from "vite-plus/test";

import { classifySilanModelErrorCode, classifySilanModelFailure } from "./silanModelFailure.ts";

describe("classifySilanModelFailure", () => {
  it.each([
    { reason: "network_unreachable", status: undefined, expected: "networkError" },
    { reason: "network_unreachable", status: 502, expected: "networkError" },
    { reason: "transportError", status: 503, expected: "modelOverloaded" },
    { reason: "transportError", status: 502, expected: "modelOverloaded" },
    { reason: "rateLimited", status: 529, expected: "modelOverloaded" },
    { reason: "authenticationFailed", status: 401, expected: "modelAuthFailed" },
    { reason: "authenticationFailed", status: 403, expected: "modelAuthFailed" },
    { reason: "transportError", status: undefined, expected: "networkError" },
    { reason: "transportError", status: 408, expected: "networkError" },
    { reason: "prematureEof", status: undefined, expected: "networkError" },
    { reason: "modelNotFound", status: 404, expected: "modelNotFound" },
    { reason: "rateLimited", status: 429, expected: "rateLimited" },
    { reason: "modelTimeout", status: undefined, expected: "modelTimeout" },
    { reason: "unconfigured", status: undefined, expected: "modelUnavailable" },
    { reason: "protocolError", status: undefined, expected: "invalidResponse" },
    { reason: "transportError", status: 418, expected: "modelFailed" },
    { reason: "aborted", status: undefined, expected: "modelFailed" },
  ] as const)("maps $reason ($status) to $expected", ({ reason, status, expected }) => {
    expect(classifySilanModelFailure(status === undefined ? { reason } : { reason, status })).toBe(
      expected,
    );
  });
});

describe("classifySilanModelErrorCode", () => {
  it.each([
    { reason: "network_unreachable", status: undefined, expected: "network_unreachable" },
    { reason: "network_unreachable", status: 503, expected: "network_unreachable" },
    { reason: "modelTimeout", status: undefined, expected: "network_unreachable" },
    { reason: "transportError", status: undefined, expected: "network_unreachable" },
    { reason: "authenticationFailed", status: 401, expected: "auth_failed" },
    { reason: "modelNotFound", status: 404, expected: "model_not_found" },
    { reason: "rateLimited", status: 429, expected: "rate_limited" },
    { reason: "transportError", status: 500, expected: "provider_error" },
    { reason: "protocolError", status: undefined, expected: "provider_error" },
  ] as const)("classifies $reason ($status) as $expected", ({ reason, status, expected }) => {
    expect(
      classifySilanModelErrorCode(status === undefined ? { reason } : { reason, status }),
    ).toBe(expected);
  });
});
