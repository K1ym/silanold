import { describe, expect, it } from "vite-plus/test";

import {
  isOpaqueMachineHostname,
  resolveSilanEnvironmentDisplayLabel,
  resolveSilanMachineDisplayLabel,
  silanFolderDisplayName,
} from "./silanMachineLabel.logic";

describe("resolveSilanMachineDisplayLabel", () => {
  it("replaces container hex hostname hashes and empty labels with the fallback name", () => {
    expect(resolveSilanMachineDisplayLabel("94f4171bf12b", "This machine")).toBe("This machine");
    expect(resolveSilanMachineDisplayLabel("94f4171bf12b".repeat(5) + "abcd", "这台机器")).toBe(
      "这台机器",
    );
    expect(resolveSilanMachineDisplayLabel("   ", "这台机器")).toBe("这台机器");
    expect(resolveSilanMachineDisplayLabel(null, "这台机器")).toBe("这台机器");
    expect(resolveSilanMachineDisplayLabel("T3 environment", "这台机器")).toBe("这台机器");
  });

  it("preserves user-recognizable host names", () => {
    expect(resolveSilanMachineDisplayLabel("MacBook Pro", "这台机器")).toBe("MacBook Pro");
    expect(resolveSilanMachineDisplayLabel("levps", "这台机器")).toBe("levps");
    expect(resolveSilanMachineDisplayLabel("Local", "这台机器")).toBe("Local");
    expect(isOpaqueMachineHostname("devbox-01")).toBe(false);
  });
});

describe("resolveSilanEnvironmentDisplayLabel", () => {
  const labels = { thisComputer: "This computer", thisMachine: "This machine" };

  it.each([
    [{ rawLabel: "lev-desktop", isPrimary: true, isDesktopApp: true }, "This computer"],
    [{ rawLabel: "my-vps", isPrimary: true, isDesktopApp: false }, "my-vps"],
    [{ rawLabel: "94f4171bf12b", isPrimary: false, isDesktopApp: true }, "This machine"],
    [{ rawLabel: "Studio Mac", isPrimary: false, isDesktopApp: true }, "Studio Mac"],
  ])("labels %j as %s", (input, expected) => {
    expect(resolveSilanEnvironmentDisplayLabel(input, labels)).toBe(expected);
  });

  it.each([
    ["/home/someone/projects/silan", "silan"],
    ["C:\\Users\\someone\\notes\\", "notes"],
    ["", ""],
  ])("shows %s as folder %s", (path, expected) => {
    expect(silanFolderDisplayName(path)).toBe(expected);
  });
});
