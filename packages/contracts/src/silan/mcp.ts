import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SilanCredentialEnvVarName, SilanCredentialId } from "./credentials.ts";
import { SilanSpaceId } from "./domain.ts";
import type { SilanAccessDeniedError } from "./protocol.ts";

const text = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const serverId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/u));
const toolName = text(128);
const modelName = Schema.String.check(Schema.isPattern(/^mcp_[a-f0-9]{16}_[a-f0-9]{24}$/u));
export const SilanMcpCategory = Schema.Literals(["read", "write"]);
export type SilanMcpCategory = typeof SilanMcpCategory.Type;

export const SilanMcpCredentialBinding = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("env"),
    envVar: SilanCredentialEnvVarName,
    credentialId: SilanCredentialId,
  }),
  Schema.Struct({
    kind: Schema.Literal("header"),
    header: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/u)),
    prefix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
    credentialId: SilanCredentialId,
  }),
]);
export type SilanMcpCredentialBinding = typeof SilanMcpCredentialBinding.Type;

export const SilanMcpTransportConfig = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("stdio"),
    command: text(512),
    args: Schema.Array(Schema.String.check(Schema.isMaxLength(1024))).check(Schema.isMaxLength(24)),
    secretEnv: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u)),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("http"), url: text(2048) }),
]);
export type SilanMcpTransportConfig = typeof SilanMcpTransportConfig.Type;

export const SilanMcpOperation = Schema.Struct({
  tool: modelName,
  label: text(220),
  arguments: Schema.JsonObject,
});
export type SilanMcpOperation = typeof SilanMcpOperation.Type;

export const SilanConfigureMcpInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("add"),
    permission: Schema.optionalKey(Schema.Literals(["readOnly", "approveWrites"])),
    name: text(80),
    transport: SilanMcpTransportConfig,
    secret: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    ),
    credentialId: Schema.optionalKey(SilanCredentialId),
    credentialBindings: Schema.optionalKey(
      Schema.Array(SilanMcpCredentialBinding).check(Schema.isMaxLength(8)),
    ),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({ action: Schema.Literal("remove"), serverId }),
  Schema.Struct({ action: Schema.Literal("refresh"), serverId }),
  Schema.Struct({
    action: Schema.Literal("setCredentials"),
    serverId,
    credentialBindings: Schema.Array(SilanMcpCredentialBinding).check(Schema.isMaxLength(8)),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({
    action: Schema.Literal("setTool"),
    serverId,
    tool: toolName,
    enabled: Schema.Boolean,
    category: SilanMcpCategory,
  }),
]);
export type SilanConfigureMcpInput = typeof SilanConfigureMcpInput.Type;

const SilanMcpTool = Schema.Struct({
  name: toolName,
  enabled: Schema.Boolean,
  category: SilanMcpCategory,
  requiresWrite: Schema.Boolean,
});
const SilanMcpServer = Schema.Struct({
  id: serverId,
  name: text(80),
  transport: Schema.Literals(["stdio", "http"]),
  status: Schema.Literals(["ready", "unavailable"]),
  tools: Schema.Array(SilanMcpTool),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  credentialBindings: Schema.optionalKey(Schema.Array(SilanMcpCredentialBinding)),
});
export const SilanConfigureMcpResult = Schema.Struct({ servers: Schema.Array(SilanMcpServer) });
export type SilanConfigureMcpResult = typeof SilanConfigureMcpResult.Type;

export class SilanMcpError extends Schema.TaggedError<SilanMcpError>()("SilanMcpError", {
  reason: Schema.Literals([
    "unavailable",
    "invalidConfig",
    "notFound",
    "limit",
    "denied",
    "failed",
  ]),
}) {
  override get message() {
    return "Silan could not complete the MCP operation.";
  }
}

export type SilanConfigureMcpError = SilanMcpError | SilanAccessDeniedError;
