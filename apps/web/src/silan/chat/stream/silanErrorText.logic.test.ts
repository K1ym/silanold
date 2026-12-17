import { describe, expect, it } from "vite-plus/test";

import {
  isSilanNetworkErrorText,
  resolveSilanRunFailureKind,
  scrubSilanLocalAddresses,
} from "./silanErrorText.logic";

describe("isSilanNetworkErrorText", () => {
  it.each([
    "network_unreachable",
    "The device is offline",
    "connect ECONNREFUSED 127.0.0.1:18080",
    "getaddrinfo ENOTFOUND api.example.com",
    "TypeError: fetch failed",
    "Failed to fetch",
    "Upstream returned 502 Bad Gateway",
    "HTTP 503 Service Unavailable",
    "Request timed out after 120s",
    "connection refused",
    "Connection lost while streaming",
  ])("treats %j as a network failure", (text) => {
    expect(isSilanNetworkErrorText(text)).toBe(true);
  });

  it.each([
    "Invalid API key",
    "model gpt-x not found",
    "Some acceptance checks did not pass",
    "",
    undefined,
    null,
  ])("does not treat %j as a network failure", (text) => {
    expect(isSilanNetworkErrorText(text)).toBe(false);
  });
});

describe("scrubSilanLocalAddresses", () => {
  it.each([
    ["127.0.0.1:18080 doesn't offer model x", "this computer doesn't offer model x"],
    ["Couldn't reach http://localhost:3773/v1/chat", "Couldn't reach this computer"],
    ["Proxy at [::1]:8080 refused the connection", "Proxy at this computer refused the connection"],
    ["bound 0.0.0.0:443 and 127.0.0.5", "bound this computer and this computer"],
  ])("removes loopback addresses from %j", (raw, expected) => {
    expect(scrubSilanLocalAddresses(raw, "this computer")).toBe(expected);
  });

  it("leaves public hosts and plain text alone", () => {
    expect(scrubSilanLocalAddresses("api.openai.com returned 500", "this computer")).toBe(
      "api.openai.com returned 500",
    );
  });
});

describe("resolveSilanRunFailureKind", () => {
  it("reads generic model failures as network errors only while offline", () => {
    expect(resolveSilanRunFailureKind("modelFailed", { offline: true })).toBe("networkError");
    expect(resolveSilanRunFailureKind("modelTimeout", { offline: true })).toBe("networkError");
    expect(resolveSilanRunFailureKind("modelFailed", { offline: false })).toBe("modelFailed");
    expect(resolveSilanRunFailureKind("modelAuthFailed", { offline: true })).toBe(
      "modelAuthFailed",
    );
    expect(resolveSilanRunFailureKind("budgetExceeded", { offline: true })).toBe("budgetExceeded");
  });
});
