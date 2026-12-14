const DEVTOOLS_AUTO_MOUNT_KEY = Symbol.for("openui.devtools.autoMount");

export function ensureOpenUIHeadlessQuietEnv(): void {
  const host = globalThis as Record<PropertyKey, unknown>;
  host[DEVTOOLS_AUTO_MOUNT_KEY] = true;

  const proc = host["process"] as { env?: Record<string, string | undefined> } | undefined;
  if (proc?.env && proc.env["OPENUI_TELEMETRY_DISABLED"] === undefined) {
    proc.env["OPENUI_TELEMETRY_DISABLED"] = "1";
  }
}

ensureOpenUIHeadlessQuietEnv();
