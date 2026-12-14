// @effect-diagnostics nodeBuiltinImport:off -- HostRuntime wraps Node OS and process defaults into Context.Reference values.
import * as NodeOS from "node:os";

import * as Context from "effect/Context";

export const HostPlatform = Context.Reference<NodeJS.Platform>(
  "@silan/drivers/HostRuntime/HostPlatform",
  {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- @silan/drivers owns its standalone platform reference.
    defaultValue: () => process.platform,
  },
);

export const HostHomeDirectory = Context.Reference<string>(
  "@silan/drivers/HostRuntime/HostHomeDirectory",
  {
    defaultValue: () => NodeOS.homedir(),
  },
);

export const HostEnvironment = Context.Reference<Readonly<Record<string, string | undefined>>>(
  "@silan/drivers/HostRuntime/HostEnvironment",
  {
    defaultValue: () => process.env,
  },
);
