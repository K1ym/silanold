import { describe, expect, it } from "vite-plus/test";

import { SETTINGS_NAV_GROUPS } from "./settingsSearch";
import {
  hasSettingsComputerConnection,
  isSettingsPathAvailableWithoutComputer,
  orderSettingsMobileGroups,
  resolveSettingsLanding,
} from "./settingsLanding.logic";

describe("settingsLanding.logic", () => {
  it("redirects wide viewports to silan-model when connected and connections when disconnected", () => {
    expect(
      resolveSettingsLanding({
        isNarrow: false,
        hasConnectedEnvironment: true,
      }),
    ).toEqual({ kind: "redirect", to: "/settings/silan-model" });

    expect(
      resolveSettingsLanding({
        isNarrow: false,
        hasConnectedEnvironment: false,
      }),
    ).toEqual({ kind: "redirect", to: "/settings/connections" });
  });

  it("keeps narrow viewports on the settings index regardless of connection state", () => {
    expect(
      resolveSettingsLanding({
        isNarrow: true,
        hasConnectedEnvironment: true,
      }),
    ).toEqual({ kind: "index" });

    expect(
      resolveSettingsLanding({
        isNarrow: true,
        hasConnectedEnvironment: false,
      }),
    ).toEqual({ kind: "index" });
  });

  it("marks only connections, appearance, and about as available without a computer", () => {
    expect(isSettingsPathAvailableWithoutComputer("/settings/connections")).toBe(true);
    expect(isSettingsPathAvailableWithoutComputer("/settings/appearance")).toBe(true);
    expect(isSettingsPathAvailableWithoutComputer("/settings/about")).toBe(true);

    expect(isSettingsPathAvailableWithoutComputer("/settings/silan-model")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/providers")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/delegation")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/usage")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/chat")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/keybindings")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/projects")).toBe(false);
    expect(isSettingsPathAvailableWithoutComputer("/settings/maintenance")).toBe(false);
  });

  it("preserves canonical group order when connected and surfaces usable groups first when disconnected", () => {
    const connectedOrder = orderSettingsMobileGroups({
      groups: SETTINGS_NAV_GROUPS,
      hasConnectedEnvironment: true,
    });
    expect(connectedOrder.map((group) => group.paths[0])).toEqual(
      SETTINGS_NAV_GROUPS.map((group) => group.paths[0]),
    );

    const disconnectedOrder = orderSettingsMobileGroups({
      groups: SETTINGS_NAV_GROUPS,
      hasConnectedEnvironment: false,
    });
    // Connections, data & about (/settings/connections) and General & models (/settings/appearance) come first.
    expect(disconnectedOrder.slice(0, 2).map((group) => group.paths[0])).toEqual([
      "/settings/connections",
      "/settings/appearance",
    ]);
  });

  it("treats connected, connecting, and cold authenticated local boots as having a computer, and hosted-static/offline as disconnected", () => {
    expect(
      hasSettingsComputerConnection({
        phases: ["connected"],
        primaryEnvironmentAuthenticated: false,
      }),
    ).toBe(true);
    expect(
      hasSettingsComputerConnection({
        phases: ["connecting"],
        primaryEnvironmentAuthenticated: true,
      }),
    ).toBe(true);
    expect(
      hasSettingsComputerConnection({
        phases: [],
        primaryEnvironmentAuthenticated: true,
      }),
    ).toBe(true);
    expect(
      hasSettingsComputerConnection({
        phases: [],
        primaryEnvironmentAuthenticated: false,
      }),
    ).toBe(false);
    expect(
      hasSettingsComputerConnection({
        phases: ["offline", "error"],
        primaryEnvironmentAuthenticated: true,
      }),
    ).toBe(false);
  });
});
