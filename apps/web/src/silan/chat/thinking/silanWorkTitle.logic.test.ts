import { describe, expect, it } from "vite-plus/test";

import { m } from "../../../i18n/messages";
import {
  isServerMcpWriteReason,
  isServerMcpWriteTitle,
  resolveSilanWorkApprovalReason,
  resolveSilanWorkDisplayTitle,
} from "./silanWorkTitle.logic";

describe("resolveSilanWorkDisplayTitle", () => {
  it("replaces the server's English MCP write title with a plain label", () => {
    expect(
      resolveSilanWorkDisplayTitle(
        { title: "MCP write", mcpOperation: { label: "calc-test/add" } },
        m,
      ),
    ).toBe("External tool write · calc-test/add");
    expect(resolveSilanWorkDisplayTitle({ title: "MCP write" }, m)).toBe("External tool write");
  });

  it("keeps human task titles unchanged", () => {
    expect(
      resolveSilanWorkDisplayTitle(
        { title: "Add hello.txt", mcpOperation: { label: "calc-test/add" } },
        m,
      ),
    ).toBe("Add hello.txt");
    expect(isServerMcpWriteTitle("Write MCP docs")).toBe(false);
    expect(isServerMcpWriteTitle(" MCP write ")).toBe(true);
  });
});

describe("resolveSilanWorkApprovalReason", () => {
  it("localizes the server's fixed MCP write reason and keeps other reasons", () => {
    const serverReason = "This action can change external data or send messages.";
    expect(isServerMcpWriteReason(serverReason)).toBe(true);
    const localized = resolveSilanWorkApprovalReason(serverReason, m);
    expect(localized).toBe("This can change data in another app or send messages for you.");
    expect(localized).not.toContain("external data");
    expect(resolveSilanWorkApprovalReason("Touches the billing sheet", m)).toBe(
      "Touches the billing sheet",
    );
    expect(resolveSilanWorkApprovalReason("  ", m)).toBeNull();
    expect(resolveSilanWorkApprovalReason(undefined, m)).toBeNull();
  });
});
