import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  canRegenerateSilanReply,
  resolveSilanFailureActionTarget,
  shouldRetryAsResendWithModelOverride,
} from "./runRecovery.logic";

describe("runRecovery.logic", () => {
  it("routes timeout settings straight to /settings/silan-model with machine search and anchor", () => {
    const remoteEnv = EnvironmentId.make("env-remote");
    expect(
      resolveSilanFailureActionTarget({
        action: "settings",
        explicitEnvironmentId: remoteEnv,
        hasInPlaceModelPicker: true,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/settings/silan-model",
      search: { machine: "env-remote" },
      hash: "silan-model",
    });

    expect(
      resolveSilanFailureActionTarget({
        action: "raiseLimit",
        explicitEnvironmentId: undefined,
        hasInPlaceModelPicker: true,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/settings/silan-model",
      search: {},
      hash: "silan-model",
    });
  });

  it("opens the composer model picker in place for changeModel when available", () => {
    expect(
      resolveSilanFailureActionTarget({
        action: "changeModel",
        explicitEnvironmentId: EnvironmentId.make("env-remote"),
        hasInPlaceModelPicker: true,
      }),
    ).toEqual({ kind: "openModelPicker" });

    expect(
      resolveSilanFailureActionTarget({
        action: "changeModel",
        explicitEnvironmentId: EnvironmentId.make("env-remote"),
        hasInPlaceModelPicker: false,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/settings/silan-model",
      search: { machine: "env-remote" },
      hash: "silan-model",
    });
  });

  it("resends with the newly picked model override when retrying after switching models", () => {
    expect(
      shouldRetryAsResendWithModelOverride({
        runModel: "openai/gpt-4o",
        overrideModel: "anthropic/claude-sonnet-4",
      }),
    ).toBe(true);
    expect(
      shouldRetryAsResendWithModelOverride({
        runModel: "openai/gpt-4o",
        overrideModel: "openai/gpt-4o",
      }),
    ).toBe(false);
    expect(
      shouldRetryAsResendWithModelOverride({
        runModel: "openai/gpt-4o",
        overrideModel: undefined,
      }),
    ).toBe(false);
  });

  it("offers regenerate only on the latest finished reply the user can resend", () => {
    const ready = {
      runStatus: "completed",
      runOrigin: "user",
      messageLifecycle: "active",
      isLatest: true,
      busy: false,
      modelConfigured: true,
      canSubmit: true,
    } as const;
    expect(canRegenerateSilanReply(ready)).toBe(true);
    expect(canRegenerateSilanReply({ ...ready, runOrigin: undefined })).toBe(true);
    for (const blocked of [
      { isLatest: false },
      { busy: true },
      { modelConfigured: false },
      { canSubmit: false },
      { runStatus: "failed" },
      { runOrigin: "coordinator_continuation" },
      { messageLifecycle: "archived" },
    ] as const) {
      expect(canRegenerateSilanReply({ ...ready, ...blocked })).toBe(false);
    }
  });
});
