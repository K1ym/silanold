// @effect-diagnostics nodeBuiltinImport:off -- IsolatedHarnessHome materializes private CLI config directories on the local filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { HostEnvironment, HostHomeDirectory, HostPlatform } from "./HostRuntime.ts";

export type HarnessCliKind = "claude" | "codex" | "acp";
export type MaterialAdmissionTier = "local_only" | "inference_only" | "cloud_ok";

export class IsolatedHarnessHomeError extends Schema.TaggedError<IsolatedHarnessHomeError>()(
  "IsolatedHarnessHomeError",
  {
    operation: Schema.Literals([
      "makeDirectory",
      "copyCredential",
      "writeConfig",
      "admissionBlocked",
    ]),
    accountKey: Schema.String,
    path: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.operation === "admissionBlocked") {
      return `Cloud harness launch blocked for local_only material on account '${this.accountKey}'.`;
    }
    const target = this.path === undefined ? "" : ` at '${this.path}'`;
    return `IsolatedHarnessHome '${this.operation}' failed for '${this.accountKey}'${target}.`;
  }
}

export const isIsolatedHarnessHomeError = Schema.is(IsolatedHarnessHomeError);

export interface PrepareIsolatedHomeInput {
  readonly managedRootDir: string;
  readonly accountKey: string;
  readonly harnessKind: HarnessCliKind;
  readonly admissionTier: MaterialAdmissionTier;
  readonly hostHomeDir?: string | undefined;
  readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly preservedAuthEnvKeys?: ReadonlyArray<string> | undefined;
  readonly extraCredentialRelPaths?: ReadonlyArray<string> | undefined;
  readonly blockCloudOnLocalOnly?: boolean | undefined;
  readonly isLocalEndpoint?: boolean | undefined;
}

export interface IsolatedHarnessLaunchSpec {
  readonly accountDir: string;
  readonly homeDir: string;
  readonly xdgConfigHome: string;
  readonly claudeConfigDir: string;
  readonly codexHomeDir: string;
  readonly env: Record<string, string>;
  readonly cliArgs: ReadonlyArray<string>;
  readonly copiedCredentials: ReadonlyArray<string>;
}

const HOST_SESSION_BLEED_VARS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "ELECTRON_RUN_AS_NODE",
]);

const EXPLICIT_SECRET_ENV_NAMES = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROK_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "TAVILY_API_KEY",
  "EXA_API_KEY",
  "BRAVE_API_KEY",
  "SERPER_API_KEY",
  "PERPLEXITY_API_KEY",
  "SLACK_BOT_TOKEN",
  "SLACK_APP_TOKEN",
  "SLACK_WEBHOOK_URL",
  "DISCORD_BOT_TOKEN",
  "DISCORD_WEBHOOK_URL",
  "TELEGRAM_BOT_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "LINEAR_API_KEY",
  "NOTION_API_KEY",
  "FEISHU_APP_SECRET",
  "LARK_APP_SECRET",
  "SENDGRID_API_KEY",
  "RESEND_API_KEY",
  "POSTMARK_SERVER_TOKEN",
  "MAILGUN_API_KEY",
  "SMTP_PASSWORD",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "DATABASE_URL",
  "NEON_API_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
]);

const SECRET_ENV_NAME_PATTERN =
  /(?:^|_)(?:API_KEY|SECRET|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|AUTH_TOKEN|BOT_TOKEN|PASSWORD|PASSWD|WEBHOOK|WEBHOOK_URL|CREDENTIALS|CONNECTION_STRING|CLIENT_SECRET)(?:$|_)/iu;

function sanitizeSegment(accountKey: string): string {
  return accountKey.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 96) || "default";
}

export function isSensitiveBusinessEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (HOST_SESSION_BLEED_VARS.has(upper) || upper.startsWith("CLAUDE_CODE_")) return true;
  if (EXPLICIT_SECRET_ENV_NAMES.has(upper)) return true;
  return SECRET_ENV_NAME_PATTERN.test(upper);
}

export function buildIsolatedEnvironment(input: {
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly xdgConfigHome: string;
  readonly claudeConfigDir: string;
  readonly codexHomeDir: string;
  readonly preservedAuthEnvKeys?: ReadonlyArray<string> | undefined;
}): Record<string, string> {
  const preserved = new Set((input.preservedAuthEnvKeys ?? []).map((key) => key.toUpperCase()));
  const clean: Record<string, string> = {};

  for (const [key, value] of Object.entries(input.baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (HOST_SESSION_BLEED_VARS.has(upper) || upper.startsWith("CLAUDE_CODE_")) continue;
    if (!preserved.has(upper) && isSensitiveBusinessEnvKey(key)) continue;
    clean[key] = value;
  }

  clean.HOME = input.homeDir;
  clean.XDG_CONFIG_HOME = input.xdgConfigHome;
  clean.CLAUDE_CONFIG_DIR = input.claudeConfigDir;
  clean.CODEX_HOME = input.codexHomeDir;
  if (input.platform === "win32") {
    clean.USERPROFILE = input.homeDir;
    clean.APPDATA = input.xdgConfigHome;
  }
  return clean;
}

export function buildNativeRestrictionArgs(
  harnessKind: HarnessCliKind,
  admissionTier: MaterialAdmissionTier,
): ReadonlyArray<string> {
  if (admissionTier === "cloud_ok") {
    switch (harnessKind) {
      case "claude":
        return ["--strict-mcp-config", "--disable-slash-commands"];
      case "codex":
        return ["-c", "mcp_servers={}"];
      case "acp":
        return [];
    }
  }

  switch (harnessKind) {
    case "claude":
      return [
        "--disallowedTools",
        "WebSearch,WebFetch",
        ...(admissionTier === "local_only" ? ["--tools", "Read,Grep,Glob"] : []),
        "--strict-mcp-config",
        "--disable-slash-commands",
      ];
    case "codex":
      return [
        "-s",
        "read-only",
        "-c",
        "sandbox_workspace_write.network_access=false",
        "-c",
        "tools.web_search=false",
        "-c",
        "mcp_servers={}",
      ];
    case "acp":
      return ["--no-network", "--disable-web-search"];
  }
}

async function copyRegularFileIfPresent(sourcePath: string, targetPath: string): Promise<boolean> {
  try {
    const stat = await NodeFSP.lstat(sourcePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    await NodeFSP.mkdir(NodePath.dirname(targetPath), { recursive: true });
    const bytes = await NodeFSP.readFile(sourcePath);
    await NodeFSP.writeFile(targetPath, bytes, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

async function writeSanitizedDefaults(
  claudeConfigDir: string,
  codexHomeDir: string,
): Promise<void> {
  await NodeFSP.writeFile(
    NodePath.join(claudeConfigDir, "settings.json"),
    '{"disableAllHooks":true}\n',
    { mode: 0o600 },
  );
  await NodeFSP.writeFile(NodePath.join(claudeConfigDir, "mcp.json"), '{"mcpServers":{}}\n', {
    mode: 0o600,
  });
  await NodeFSP.writeFile(NodePath.join(codexHomeDir, "config.toml"), "[mcp_servers]\n", {
    mode: 0o600,
  });
}

function defaultCredentialPairs(
  harnessKind: HarnessCliKind,
  hostHomeDir: string,
  claudeConfigDir: string,
  codexHomeDir: string,
  homeDir: string,
  extraRelPaths: ReadonlyArray<string>,
): ReadonlyArray<readonly [source: string, target: string, label: string]> {
  const pairs: Array<readonly [string, string, string]> = [];
  if (harnessKind === "claude") {
    for (const fileName of [".credentials.json", "auth.json"]) {
      pairs.push([
        NodePath.join(hostHomeDir, ".claude", fileName),
        NodePath.join(claudeConfigDir, fileName),
        `claude:${fileName}`,
      ]);
    }
  } else if (harnessKind === "codex") {
    pairs.push([
      NodePath.join(hostHomeDir, ".codex", "auth.json"),
      NodePath.join(codexHomeDir, "auth.json"),
      "codex:auth.json",
    ]);
  }
  for (const relPath of extraRelPaths) {
    const normalized = NodePath.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/u, "");
    if (normalized.length === 0) continue;
    pairs.push([
      NodePath.join(hostHomeDir, normalized),
      NodePath.join(homeDir, normalized),
      `extra:${normalized}`,
    ]);
  }
  return pairs;
}

export const prepareIsolatedHarnessHome = Effect.fn("SilanDrivers.IsolatedHarnessHome.prepare")(
  function* (input: PrepareIsolatedHomeInput) {
    if (
      input.blockCloudOnLocalOnly === true &&
      input.admissionTier === "local_only" &&
      input.isLocalEndpoint !== true
    ) {
      return yield* new IsolatedHarnessHomeError({
        operation: "admissionBlocked",
        accountKey: input.accountKey,
      });
    }

    const platform = yield* HostPlatform;
    const defaultHostHome = yield* HostHomeDirectory;
    const defaultEnv = yield* HostEnvironment;
    const hostHomeDir = input.hostHomeDir ?? defaultHostHome;
    const baseEnv = input.baseEnv ?? defaultEnv;

    const accountDir = NodePath.resolve(input.managedRootDir, sanitizeSegment(input.accountKey));
    const homeDir = NodePath.join(accountDir, "home");
    const xdgConfigHome = NodePath.join(homeDir, ".config");
    const claudeConfigDir = NodePath.join(accountDir, "claude-config");
    const codexHomeDir = NodePath.join(accountDir, "codex-home");

    yield* Effect.forEach(
      [homeDir, xdgConfigHome, claudeConfigDir, codexHomeDir],
      (dir) =>
        Effect.tryPromise({
          try: () => NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 }),
          catch: (cause) =>
            new IsolatedHarnessHomeError({
              operation: "makeDirectory",
              accountKey: input.accountKey,
              path: dir,
              cause,
            }),
        }),
      { discard: true },
    );

    yield* Effect.tryPromise({
      try: () => writeSanitizedDefaults(claudeConfigDir, codexHomeDir),
      catch: (cause) =>
        new IsolatedHarnessHomeError({
          operation: "writeConfig",
          accountKey: input.accountKey,
          path: accountDir,
          cause,
        }),
    });

    const credentialPairs = defaultCredentialPairs(
      input.harnessKind,
      hostHomeDir,
      claudeConfigDir,
      codexHomeDir,
      homeDir,
      input.extraCredentialRelPaths ?? [],
    );

    const copiedCredentials: string[] = [];
    for (const [source, target, label] of credentialPairs) {
      const copied = yield* Effect.tryPromise({
        try: () => copyRegularFileIfPresent(source, target),
        catch: (cause) =>
          new IsolatedHarnessHomeError({
            operation: "copyCredential",
            accountKey: input.accountKey,
            path: target,
            cause,
          }),
      });
      if (copied) copiedCredentials.push(label);
    }

    const env = buildIsolatedEnvironment({
      baseEnv,
      platform,
      homeDir,
      xdgConfigHome,
      claudeConfigDir,
      codexHomeDir,
      preservedAuthEnvKeys: input.preservedAuthEnvKeys,
    });
    const cliArgs = buildNativeRestrictionArgs(input.harnessKind, input.admissionTier);

    return {
      accountDir,
      homeDir,
      xdgConfigHome,
      claudeConfigDir,
      codexHomeDir,
      env,
      cliArgs,
      copiedCredentials,
    } satisfies IsolatedHarnessLaunchSpec;
  },
);
