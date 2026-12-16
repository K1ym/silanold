import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { SilanCredentialError, SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SilanMcpCredentialBinding,
  SilanMcpError,
  SilanMcpTransportConfig,
  type SilanConfigureMcpInput,
  type SilanConfigureMcpResult,
  type SilanMcpCategory,
  type SilanMcpOperation,
} from "@t3tools/contracts/silan/mcp";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSecretStore } from "../ports/HostPort.ts";
import {
  SilanCredentials,
  redactCredentialValues,
  type RedactableSecret,
} from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";

const MAX_SERVERS = 8;
const MAX_DISCOVERED_TOOLS = 64;
const MAX_ENABLED_TOOLS = 8;
const MAX_CREDENTIAL_BINDINGS = 8;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toolCodec = Schema.Struct({
  original: Schema.String,
  name: Schema.String,
  description: Schema.String,
  parameters: Schema.JsonObject,
  requiresWrite: Schema.Boolean,
  enabled: Schema.Boolean,
  category: Schema.Literals(["read", "write"]),
});
const storedCodec = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    transport: SilanMcpTransportConfig,
    hasSecret: Schema.Boolean,
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    credentialBindings: Schema.optionalKey(Schema.Array(SilanMcpCredentialBinding)),
    status: Schema.Literals(["ready", "unavailable"]),
    tools: Schema.Array(toolCodec),
  }),
);
type Stored = typeof storedCodec.Type;
type Tool = typeof toolCodec.Type;
type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
type ApprovedWrite = SilanMcpOperation;
const encode = Schema.encodeSync(storedCodec);
const decode = Schema.decodeUnknownSync(storedCodec);
const decodeParameters = Schema.decodeUnknownOption(Schema.JsonObject);
const fail = (reason: SilanMcpError["reason"]) => new SilanMcpError({ reason });
const secretKey = (id: string) => `silan-mcp-${id}`;

export interface SilanMcpResolvedBindings {
  readonly env: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

export class SilanMcpConnector extends Context.Service<
  SilanMcpConnector,
  {
    readonly connect: (
      transport: SilanMcpTransportConfig,
      secret: string | undefined,
      resolvedBindings?: SilanMcpResolvedBindings,
    ) => Transport | Promise<Transport>;
  }
>()("t3/silan/execution/SilanMcp/SilanMcpConnector") {}

export const layerConnector = Layer.succeed(SilanMcpConnector, {
  connect: (config, secret, resolvedBindings) => {
    if (config.kind === "stdio") {
      const env: Record<string, string> = {
        ...resolvedBindings?.env,
        ...(config.secretEnv && secret ? { [config.secretEnv]: secret } : {}),
      };
      return new StdioClientTransport({
        command: config.command,
        args: [...config.args],
        ...(Object.keys(env).length > 0 ? { env } : {}),
        stderr: "ignore",
      });
    }
    const headers: Record<string, string> = {
      ...resolvedBindings?.headers,
      ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
    };
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: {
        redirect: "error",
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      },
    });
  },
});

function validTransport(transport: SilanMcpTransportConfig, secret: string | undefined) {
  if (secret?.includes("\0")) return false;
  if (transport.kind === "stdio") {
    return (
      !transport.command.includes("\0") &&
      !transport.args.some((arg) => arg.includes("\0")) &&
      (secret === undefined || transport.secretEnv !== undefined)
    );
  }
  const url = URL.parse(transport.url);
  return (
    url !== null &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !/[\r\n]/u.test(secret ?? "")
  );
}

function normalizeCredentialBindings(
  transport: SilanMcpTransportConfig,
  hasLegacySecret: boolean,
  credentialId: SilanCredentialId | undefined,
  rawBindings: ReadonlyArray<SilanMcpCredentialBinding> | undefined,
): ReadonlyArray<SilanMcpCredentialBinding> | undefined {
  if (hasLegacySecret && credentialId !== undefined) return undefined;
  const bindings: Array<SilanMcpCredentialBinding> = [];
  if (credentialId !== undefined) {
    if (transport.kind === "stdio") {
      if (!transport.secretEnv) return undefined;
      bindings.push({ kind: "env", envVar: transport.secretEnv, credentialId });
    } else {
      bindings.push({
        kind: "header",
        header: "Authorization",
        prefix: "Bearer ",
        credentialId,
      });
    }
  }
  if (rawBindings) bindings.push(...rawBindings);
  if (bindings.length > MAX_CREDENTIAL_BINDINGS) return undefined;

  const seenTargets = new Set<string>();
  for (const binding of bindings) {
    if (transport.kind === "stdio") {
      if (binding.kind !== "env") return undefined;
      if (hasLegacySecret && transport.secretEnv === binding.envVar) return undefined;
      if (seenTargets.has(binding.envVar)) return undefined;
      seenTargets.add(binding.envVar);
    } else {
      if (binding.kind !== "header") return undefined;
      if (/[\r\n\0]/u.test(binding.header) || /[\r\n\0]/u.test(binding.prefix ?? "")) {
        return undefined;
      }
      const key = binding.header.toLowerCase();
      if (hasLegacySecret && key === "authorization") return undefined;
      if (seenTargets.has(key)) return undefined;
      seenTargets.add(key);
    }
  }
  return bindings;
}

function mapCredentialError(
  error: SilanCredentialError,
  mode: "validate" | "resolve",
): SilanMcpError {
  switch (error.reason) {
    case "invalidScope":
    case "targetDenied":
    case "revoked":
      return fail("denied");
    case "notFound":
      return mode === "validate" ? fail("invalidConfig") : fail("unavailable");
    case "invalidInput":
    case "slugConflict":
      return fail("invalidConfig");
    case "secretUnavailable":
    case "storageFailed":
    case "requestNotFound":
    case "requestAlreadyResolved":
    case "requestExpired":
    case "requestRateLimited":
    case "messageNotFound":
      return fail("unavailable");
  }
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const connector = yield* SilanMcpConnector;
  const secrets = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const credentials = yield* Effect.serviceOption(SilanCredentials);
  const gate = yield* Semaphore.make(1);

  const list = Effect.fn("SilanMcp.list")(function* (owner: SilanOwner) {
    const rows = yield* sql<{ config: string }>`
      SELECT config_json AS config FROM silan_mcp_servers
      WHERE environment_id = ${owner.environmentId} ORDER BY rowid
    `.pipe(Effect.orDie);
    return rows.map(({ config }) => decode(config));
  });

  const put = Effect.fn("SilanMcp.put")(function* (owner: SilanOwner, entry: Stored) {
    yield* sql`
      INSERT INTO silan_mcp_servers (environment_id, server_id, config_json)
      VALUES (${owner.environmentId}, ${entry.id}, ${encode(entry)})
      ON CONFLICT(environment_id, server_id) DO UPDATE SET config_json = excluded.config_json
    `.pipe(Effect.orDie);
  });

  const validateBindings = Effect.fn("SilanMcp.validateBindings")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null,
    bindings: ReadonlyArray<SilanMcpCredentialBinding>,
  ) {
    if (bindings.length === 0) return;
    if (credentials._tag === "None") return yield* fail("unavailable");
    for (const binding of bindings) {
      yield* credentials.value
        .validateBinding(owner, {
          credentialId: binding.credentialId,
          spaceId,
          target: "silanMcp",
        })
        .pipe(Effect.mapError((error) => mapCredentialError(error, "validate")));
    }
  });

  const withClient = Effect.fn("SilanMcp.withClient")(function* <A, E>(
    owner: SilanOwner,
    entry: Stored,
    spaceId: SilanSpaceId | null,
    actorRef: string,
    use: (client: Client, resolvedSecrets: ReadonlyArray<RedactableSecret>) => Effect.Effect<A, E>,
  ) {
    const secret =
      entry.hasSecret && secrets._tag === "Some"
        ? yield* secrets.value
            .get(secretKey(entry.id))
            .pipe(Effect.mapError(() => fail("unavailable")))
        : undefined;
    if (entry.hasSecret && secret?._tag !== "Some") return yield* fail("unavailable");

    const bindings = entry.credentialBindings ?? [];
    const env: Record<string, string> = {};
    const headers: Record<string, string> = {};
    const resolvedSecrets: Array<RedactableSecret> = [];
    const legacySecret = secret?._tag === "Some" ? decoder.decode(secret.value) : undefined;
    if (legacySecret !== undefined) {
      resolvedSecrets.push({ name: entry.name, value: legacySecret });
    }

    if (bindings.length > 0) {
      if (credentials._tag === "None") return yield* fail("unavailable");
      for (const binding of bindings) {
        const resolved = yield* credentials.value
          .resolveForExecution(owner, {
            credentialId: binding.credentialId,
            spaceId,
            target: "silanMcp",
            actorKind: "silanMcp",
            actorRef,
          })
          .pipe(Effect.mapError((error) => mapCredentialError(error, "resolve")));
        if (binding.kind === "env") {
          if (resolved.value.includes("\0")) return yield* fail("invalidConfig");
          env[binding.envVar] = resolved.value;
        } else {
          if (/[\r\n\0]/u.test(resolved.value)) return yield* fail("invalidConfig");
          headers[binding.header] = `${binding.prefix ?? ""}${resolved.value}`;
        }
        resolvedSecrets.push({ name: resolved.credential.name, value: resolved.value });
      }
    }

    const resolvedBindings: SilanMcpResolvedBindings | undefined =
      bindings.length > 0 ? { env, headers } : undefined;

    const client = yield* Effect.acquireRelease(
      Effect.sync(() => new Client({ name: "Silan", version: "1" })),
      (client) => Effect.promise(() => client.close().catch(() => undefined)),
    );
    yield* Effect.tryPromise({
      try: async (signal) => {
        const transport = await connector.connect(entry.transport, legacySecret, resolvedBindings);
        if (signal.aborted) {
          await transport.close();
          signal.throwIfAborted();
        }
        await client.connect(transport, { signal });
      },
      catch: () => fail("unavailable"),
    });
    return yield* use(client, resolvedSecrets);
  }, Effect.scoped);

  const discover = Effect.fn("SilanMcp.discover")(function* (owner: SilanOwner, entry: Stored) {
    const tools = yield* withClient(
      owner,
      entry,
      entry.spaceId ?? null,
      `mcp:${entry.id}:discover`,
      (client) =>
        Effect.gen(function* () {
          const found = new Map<string, Tool>();
          let cursor: string | undefined;
          for (let page = 0; page < 4; page += 1) {
            const request = cursor ? { cursor } : undefined;
            const result = yield* Effect.tryPromise({
              try: (signal) => client.listTools(request, { signal }),
              catch: () => fail("unavailable"),
            });
            for (const tool of result.tools) {
              if (found.size >= MAX_DISCOVERED_TOOLS) break;
              if (tool.name.trim() !== tool.name || !tool.name || tool.name.length > 128) continue;
              const parameters = decodeParameters(tool.inputSchema);
              if (
                parameters._tag === "None" ||
                encoder.encode(stableStringify(parameters.value)).length > 2048
              )
                continue;
              const description = Array.from(tool.description ?? "")
                .slice(0, 240)
                .join("");
              const requiresWrite = tool.annotations?.readOnlyHint !== true;
              const hash = yield* digest.digestHex(
                Digest.sha256,
                encoder.encode(
                  stableStringify([tool.name, description, parameters.value, requiresWrite]),
                ),
              );
              const name = `mcp_${entry.id}_${hash.slice(0, 24)}`;
              const previous = entry.tools.find((current) => current.name === name);
              found.set(tool.name, {
                original: tool.name,
                name,
                description,
                parameters: parameters.value,
                requiresWrite,
                enabled: previous?.enabled ?? false,
                category: previous?.category ?? (requiresWrite ? "write" : "read"),
              });
            }
            cursor = result.nextCursor;
            if (!cursor || found.size >= MAX_DISCOVERED_TOOLS) break;
          }
          return [...found.values()];
        }),
    ).pipe(
      Effect.timeoutOption("10 seconds"),
      Effect.orElseSucceed(() => ({ _tag: "None" }) as const),
    );
    return tools._tag === "Some"
      ? { ...entry, status: "ready" as const, tools: tools.value }
      : { ...entry, status: "unavailable" as const };
  });

  const configure = Effect.fn("SilanMcp.configure")(function* (
    authorize: Authorize,
    input: SilanConfigureMcpInput,
  ) {
    const owner = yield* authorize;
    const entries = yield* list(owner);
    if (input.action === "add") {
      if (!validTransport(input.transport, input.secret)) return yield* fail("invalidConfig");
      const bindings = normalizeCredentialBindings(
        input.transport,
        input.secret !== undefined,
        input.credentialId,
        input.credentialBindings,
      );
      if (bindings === undefined) return yield* fail("invalidConfig");
      const spaceId = input.spaceId ?? null;
      yield* validateBindings(owner, spaceId, bindings);
      if (entries.length >= MAX_SERVERS) return yield* fail("limit");
      if (entries.some(({ name }) => name === input.name)) return yield* fail("invalidConfig");
      const id = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
      const key = secretKey(id);
      if (input.secret !== undefined) {
        if (secrets._tag === "None") return yield* fail("unavailable");
        yield* secrets.value
          .set(key, encoder.encode(input.secret))
          .pipe(Effect.mapError(() => fail("failed")));
      }
      const initialEntry: Stored = {
        id,
        name: input.name,
        transport: input.transport,
        hasSecret: input.secret !== undefined,
        ...(spaceId !== null ? { spaceId } : {}),
        ...(bindings.length > 0 ? { credentialBindings: bindings } : {}),
        status: "unavailable",
        tools: [],
      };
      yield* discover(owner, initialEntry).pipe(
        Effect.flatMap((entry) => {
          let slots =
            MAX_ENABLED_TOOLS -
            entries.flatMap((item) => item.tools).filter((tool) => tool.enabled).length;
          const tools = entry.tools.map((tool) => {
            if (
              !input.permission ||
              slots <= 0 ||
              (tool.requiresWrite && input.permission !== "approveWrites")
            )
              return tool;
            slots -= 1;
            return { ...tool, enabled: true };
          });
          return authorize.pipe(Effect.andThen(put(owner, { ...entry, tools })));
        }),
        Effect.onError(() =>
          input.secret !== undefined && secrets._tag === "Some"
            ? secrets.value.remove(key).pipe(Effect.ignore)
            : Effect.void,
        ),
      );
    } else if (input.action !== "list") {
      const entry = entries.find(({ id }) => id === input.serverId);
      if (!entry) return yield* fail("notFound");
      if (input.action === "remove") {
        if (entry.hasSecret && secrets._tag === "Some") {
          yield* secrets.value
            .remove(secretKey(entry.id))
            .pipe(Effect.mapError(() => fail("failed")));
        }
        yield* sql`DELETE FROM silan_mcp_servers WHERE environment_id = ${owner.environmentId}
          AND server_id = ${entry.id}`.pipe(Effect.orDie);
      } else if (input.action === "refresh") {
        const refreshed = yield* discover(owner, entry);
        yield* authorize;
        yield* put(owner, refreshed);
      } else if (input.action === "setCredentials") {
        const bindings = normalizeCredentialBindings(
          entry.transport,
          entry.hasSecret,
          undefined,
          input.credentialBindings,
        );
        if (bindings === undefined) return yield* fail("invalidConfig");
        const nextSpaceId = input.spaceId === undefined ? (entry.spaceId ?? null) : input.spaceId;
        yield* validateBindings(owner, nextSpaceId, bindings);
        const { credentialBindings: _prevBindings, spaceId: _prevSpace, ...rest } = entry;
        const updated: Stored = {
          ...rest,
          ...(nextSpaceId !== null ? { spaceId: nextSpaceId } : {}),
          ...(bindings.length > 0 ? { credentialBindings: bindings } : {}),
        };
        const refreshed = yield* discover(owner, updated);
        yield* authorize;
        yield* put(owner, refreshed);
      } else {
        const tool = entry.tools.find(({ original }) => original === input.tool);
        if (!tool) return yield* fail("notFound");
        if (tool.requiresWrite && input.category !== "write") return yield* fail("denied");
        const enabled = entries
          .flatMap(({ tools }) => tools)
          .filter(({ enabled }) => enabled).length;
        if (input.enabled && !tool.enabled && enabled >= MAX_ENABLED_TOOLS)
          return yield* fail("limit");
        yield* put(owner, {
          ...entry,
          tools: entry.tools.map((current) =>
            current === tool
              ? { ...current, enabled: input.enabled, category: input.category }
              : current,
          ),
        });
      }
    }
    const result: SilanConfigureMcpResult = {
      servers: (input.action === "list" ? entries : yield* list(owner)).map((entry) => ({
        id: entry.id,
        name: entry.name,
        transport: entry.transport.kind,
        status: entry.status,
        tools: entry.tools.map((tool) => ({
          name: tool.original,
          enabled: tool.enabled,
          category: tool.category,
          requiresWrite: tool.requiresWrite,
        })),
        ...(entry.spaceId !== undefined && entry.spaceId !== null
          ? { spaceId: entry.spaceId }
          : {}),
        ...(entry.credentialBindings && entry.credentialBindings.length > 0
          ? { credentialBindings: entry.credentialBindings }
          : {}),
      })),
    };
    return result;
  }, gate.withPermit);

  const available = Effect.fn("SilanMcp.available")(function* (
    authorize: Authorize,
    approved: ReadonlyArray<ApprovedWrite> = [],
  ) {
    const owner = yield* authorize;
    const entries = yield* list(owner);
    const ready = entries.filter(({ status }) => status === "ready");
    const tools = ready.flatMap((entry) =>
      entry.tools.flatMap((tool) =>
        tool.enabled
          ? [
              {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
                category: tool.category,
                server: entry.name,
                original: tool.original,
                label: `${entry.name}/${tool.original}`,
                ...(tool.category === "write"
                  ? {
                      approvedArguments: approved
                        .filter(({ tool: name }) => name === tool.name)
                        .map(({ arguments: args }) => args),
                    }
                  : {}),
              },
            ]
          : [],
      ),
    );
    const proposableWrites = ready.flatMap((entry) =>
      entry.tools.flatMap((tool) =>
        tool.enabled && tool.category === "write"
          ? [
              {
                server: entry.name,
                tool: tool.original,
              },
            ]
          : [],
      ),
    );
    return {
      tools,
      proposableWrites,
      canProposeWrite: proposableWrites.length > 0,
    };
  });

  const resolveWrite = Effect.fn("SilanMcp.resolveWrite")(function* (
    authorize: Authorize,
    server: string,
    name: string,
    args: Schema.JsonObject,
  ): Effect.fn.Return<SilanMcpOperation, SilanMcpError | SilanAccessDeniedError> {
    const owner = yield* authorize;
    const entry = (yield* list(owner)).find(
      (entry) => entry.name === server && entry.status === "ready",
    );
    const tool = entry?.tools.find(
      ({ original, enabled, category }) => original === name && enabled && category === "write",
    );
    if (!entry || !tool) return yield* fail("denied");
    return { tool: tool.name, label: `${entry.name}/${tool.original}`, arguments: args };
  });

  const invoke = Effect.fn("SilanMcp.invoke")(function* (
    authorize: Authorize,
    name: string,
    args: Schema.JsonObject,
    category: SilanMcpCategory = "read",
    authorizeWrite?: Effect.Effect<void, SilanMcpError>,
    spaceId: SilanSpaceId | null = null,
  ) {
    const selected = Effect.gen(function* () {
      const owner = yield* authorize;
      const entry = (yield* list(owner)).find(({ id }) => name.startsWith(`mcp_${id}_`));
      const tool = entry?.tools.find(
        (tool) => tool.name === name && tool.enabled && tool.category === category,
      );
      if (!entry || entry.status !== "ready" || !tool) return yield* fail("denied");
      return { owner, entry, tool };
    });
    const { owner, entry, tool } = yield* selected;
    if (category === "write" && !authorizeWrite) return yield* fail("denied");
    return yield* withClient(
      owner,
      entry,
      spaceId,
      `mcp:${entry.id}:${tool.original}`,
      (client, resolvedSecrets) =>
        Effect.gen(function* () {
          yield* selected;
          if (authorizeWrite) yield* authorizeWrite;
          const result = yield* Effect.tryPromise({
            try: (signal) =>
              client.callTool({ name: tool.original, arguments: args }, undefined, { signal }),
            catch: () => fail("failed"),
          });
          return redactCredentialValues(result, resolvedSecrets);
        }),
    );
  });

  return { configure, available, resolveWrite, invoke };
});

export class SilanMcp extends Context.Service<SilanMcp, Effect.Success<typeof make>>()(
  "t3/silan/execution/SilanMcp",
) {}

export const layer = Layer.effect(SilanMcp, make);
