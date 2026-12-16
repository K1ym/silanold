// @effect-diagnostics nodeBuiltinImport:off - the snapshot must inspect and read the same no-follow file descriptor.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  SilanCredentialEnvVarName,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialServiceKind,
  type SilanCredentialRequestRecord,
  type SilanCredentialRpcError,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { isWellFormedUnicode, SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_BYTES,
  SILAN_PLAN_MAX_STEP_LENGTH,
  SILAN_PLAN_MAX_STEPS,
  SilanMaterialInput,
  SilanRunPlan,
  SilanRunRequestError,
  SilanSetConversationTitleInput,
  type SilanModelToolCall,
  type SilanMutationError,
  type SilanReadError,
  type SilanSetConversationTitleResult,
  type SilanWorkspaceFileGrant,
} from "@t3tools/contracts/silan/protocol";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath, isWindowsDrivePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../ports/HostPort.ts";
import { utf8Prefix, type CurrentSpaceContext } from "../../context/SilanContext.ts";
import { isProtectedFsPath, inspectMountedPath, withinRoot } from "./mountedFileInspect.ts";
import type { SilanMaterial } from "../../foundation/SilanRunStore.ts";
import type {
  SilanConversationSearchCursor,
  SilanFindConversationsResult,
} from "../../foundation/SilanStore.ts";
import {
  MAX_PAGE_BYTES,
  RECALL_PAGE_BYTES,
  idProperty,
  materialMetadata,
  noteArgs,
  resultPage,
  summarizeSilanToolTarget,
  type SilanToolInventoryEntry,
  type SilanToolRespond,
  type SilanToolResult,
} from "./shared.ts";

export const leadingMaterialToolEntries = [
  {
    access: "serial",
    name: "delegateSubtask",
    description:
      "Ask a helper to analyze a narrow question using only the excerpts you supply. Returns a summary and the excerpts it inspected. Share only material needed for the question.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 1, maxLength: 512 },
        materials: { type: "array", maxItems: 4, items: { type: "string", maxLength: 1024 } },
      },
      required: ["task", "materials"],
      additionalProperties: false,
    },
  },
  {
    name: "inspectMaterial",
    access: "readOnly",
    description:
      "Read an attachment's text by id (defaults to the first 4096 bytes; pass offset/nextOffset and limit to page further). An id findConversations returned this run opens that earlier conversation's attachment, and the result names it in fromConversationId.",
    parameters: {
      type: "object",
      properties: {
        materialId: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 4, maximum: MAX_PAGE_BYTES },
      },
      required: ["materialId"],
      additionalProperties: false,
    },
  },
  {
    name: "setConversationTitle",
    access: "write",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 256 },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      required: ["title", "expectedRevision"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

export const findConversationsToolEntry = {
  name: "findConversations",
  access: "readOnly",
  description:
    'List this owner\'s other conversations, most recent first: title, last activity, the latest user and reply excerpts, run status, and attachment names and ids. Use it when the user refers to earlier work ("last time", "continue", "上次", "继续", "之前") so you can check what was done instead of claiming there is no record. Pass a listed attachment id to inspectMaterial in this run to read it. Do not use it for questions that do not mention earlier work.',
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        maxLength: 512,
        description:
          "Optional words; each must appear in the title, a user message, or an attachment name. Omit query to list the most recent conversations (especially for 'last time' / '上次' or cross-language lookups).",
      },
      limit: { type: "integer", minimum: 1, maximum: 8 },
      before: {
        type: "string",
        maxLength: 256,
        description: "Pass the previous result's nextCursor to page older conversations.",
      },
    },
    additionalProperties: false,
  },
} satisfies SilanToolInventoryEntry;

export const trailingMaterialAndCredentialToolEntries = [
  {
    name: "updatePlan",
    access: "write",
    description:
      "Use only for multi-step work. Save a short ordered checklist for this run. Send the full revised list to change steps or mark progress.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          minItems: 1,
          maxItems: SILAN_PLAN_MAX_STEPS,
          items: {
            type: "object",
            properties: {
              step: { type: "string", minLength: 1, maxLength: SILAN_PLAN_MAX_STEP_LENGTH },
              status: { enum: SilanRunPlan.value.fields.status.literals },
            },
            required: ["step", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
  {
    name: "recallToolResult",
    access: "readOnly",
    description:
      "Read a page of a compacted tool result from this run by its id. Use nextOffset to continue. Ids still in context or already recalled answer with a status instead of a page.",
    parameters: {
      type: "object",
      properties: {
        id: idProperty,
        offset: { type: "integer", minimum: 0 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "inspectMountedFile",
    access: "readOnly",
    description:
      "Peek inside the active Space's mounted local folder: omit path to list its top-level entries, or pass a relative path to read a text file (defaults to the first 4096 bytes; use offset and limit to page further). Read-only; no SilanWork needed.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          maxLength: 1024,
          description:
            "Relative path inside the mount. Omit to list the mount root; a directory path lists its entries.",
        },
        mountId: {
          type: "string",
          maxLength: 128,
          description: "Required only when the Space has several mounts.",
        },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 4, maximum: MAX_PAGE_BYTES },
      },
      additionalProperties: false,
    },
  },
  {
    name: "listCredentials",
    access: "readOnly",
    description:
      "List saved credential metadata visible in the current Space and global scope (never secret values). Optionally filter by serviceKind or scope.",
    parameters: {
      type: "object",
      properties: {
        serviceKind: { enum: SilanCredentialServiceKind.literals },
        scope: { enum: ["eligible", "space", "global"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "requestCredential",
    access: "write",
    description:
      "Ask the user for one credential through a private card (never ask them to paste secrets in chat). Returns pending immediately; the turn resumes once they answer or decline.",
    parameters: {
      type: "object",
      properties: {
        label: { type: "string", minLength: 1, maxLength: 240 },
        reason: { type: "string", minLength: 1, maxLength: 1_000 },
        serviceKind: { enum: SilanCredentialServiceKind.literals },
        suggestedName: { type: "string", minLength: 1, maxLength: 120 },
        suggestedEnvVar: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" },
        scope: { enum: SilanCredentialRequestScope.literals },
        saveMode: { enum: SilanCredentialRequestSaveMode.literals },
        url: {
          type: "string",
          minLength: 1,
          maxLength: 2_048,
          description: "Optional official https:// URL where the user can create this token.",
        },
      },
      required: ["label", "reason", "scope"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

const decodePlan = Schema.decodeUnknownResult(Schema.Struct({ steps: SilanRunPlan }), noteArgs);
const decodeRecall = Schema.decodeUnknownResult(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^r[0-9]+\.[0-9]+$/u)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  noteArgs,
);
const Arguments = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 32_768 }))),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: MAX_PAGE_BYTES })),
  ),
});
const decode = Schema.decodeUnknownResult(Arguments, { onExcessProperty: "error" });
const TitleArguments = Schema.Struct({
  title: SilanSetConversationTitleInput.fields.title,
  expectedRevision: SilanSetConversationTitleInput.fields.expectedRevision,
});
const decodeTitle = Schema.decodeUnknownResult(TitleArguments, { onExcessProperty: "error" });
const ListCredentialsArguments = Schema.Struct({
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  scope: Schema.optionalKey(Schema.Literals(["eligible", "space", "global"])),
});
const decodeListCredentials = Schema.decodeUnknownResult(ListCredentialsArguments, noteArgs);

const RequestCredentialArguments = Schema.Struct({
  label: Schema.String.check(
    Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
    Schema.isMinLength(1),
    Schema.isMaxLength(240),
  ),
  reason: Schema.String.check(
    Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
    Schema.isMinLength(1),
    Schema.isMaxLength(1_000),
  ),
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  suggestedName: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
      Schema.isMinLength(1),
      Schema.isMaxLength(120),
    ),
  ),
  suggestedEnvVar: Schema.optionalKey(SilanCredentialEnvVarName),
  scope: SilanCredentialRequestScope,
  saveMode: Schema.optionalKey(SilanCredentialRequestSaveMode),
  url: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
      Schema.isMinLength(1),
      Schema.isMaxLength(2_048),
      Schema.makeFilter((value) => {
        try {
          return new URL(value.trim()).protocol === "https:";
        } catch {
          return false;
        }
      }),
    ),
  ),
});
const decodeRequestCredential = Schema.decodeUnknownResult(RequestCredentialArguments, noteArgs);
const FindConversationsArguments = Schema.Struct({
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  before: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
const decodeFindConversations = Schema.decodeUnknownResult(FindConversationsArguments, noteArgs);
const MountedFileArguments = Schema.Struct({
  path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  mountId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: MAX_PAGE_BYTES })),
  ),
});
const decodeMountedFile = Schema.decodeUnknownResult(MountedFileArguments, noteArgs);
const searchCursor = Schema.fromJsonString(Schema.Struct({ a: Schema.String, c: Schema.String }));
const decodeSearchCursor = Schema.decodeUnknownResult(searchCursor);
const encodeSearchCursor = Schema.encodeSync(searchCursor);

const reservedSegment =
  /[<>:"|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const isMaterialInput = Schema.is(SilanMaterialInput);

export const snapshotWorkspaceFile = Effect.fn("SilanTools.snapshotWorkspaceFile")(function* (
  grant: SilanWorkspaceFileGrant,
  config:
    | Pick<
        ServerConfig.ServerConfig["Service"],
        "stateDir" | "secretsDir" | "providerStatusCacheDir"
      >
    | undefined,
) {
  const invalid = () => new SilanRunRequestError({ reason: "invalidMaterials" });
  const platform = yield* HostProcess.Platform;
  const { directory, relativePath } = grant;
  const segments = relativePath.split(/[/\\]/u);
  if (
    !config ||
    !NodePath.isAbsolute(directory) ||
    (platform === "win32" && !isWindowsDrivePath(directory)) ||
    isNetworkPath(directory) ||
    !isWellFormedUnicode(directory) ||
    !isWellFormedUnicode(relativePath) ||
    directory.slice(NodePath.parse(directory).root.length).includes(":") ||
    directory.split(/[/\\]/u).includes("..") ||
    segments.some(
      (segment) => !segment || segment === "." || segment === ".." || reservedSegment.test(segment),
    )
  )
    return yield* invalid();

  const selected = NodePath.resolve(directory);
  const candidate = NodePath.join(selected, ...segments);
  const isProtected = (path: string) => isProtectedFsPath(path, config);

  if (isProtected(candidate)) return yield* invalid();

  return yield* Effect.tryPromise({
    try: async () => {
      const before = await NodeFSP.lstat(candidate);
      if (!before.isFile() || before.nlink !== 1 || before.size > SILAN_MATERIAL_MAX_BYTES)
        throw invalid();
      const resolved = await NodeFSP.realpath(candidate);
      if (
        isNetworkPath(resolved) ||
        isProtected(resolved) ||
        !withinRoot(resolved, selected) ||
        NodePath.relative(resolved, candidate) !== ""
      )
        throw invalid();
      const handle = await NodeFSP.open(
        candidate,
        NodeFS.constants.O_RDONLY |
          (NodeFS.constants.O_NONBLOCK ?? 0) |
          (NodeFS.constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.nlink !== 1 ||
          stat.size > SILAN_MATERIAL_MAX_BYTES
        )
          throw invalid();
        const content = Buffer.alloc(SILAN_MATERIAL_MAX_BYTES + 1);
        let offset = 0;
        while (offset < content.length) {
          const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset > SILAN_MATERIAL_MAX_BYTES) throw invalid();
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          content.subarray(0, offset),
        );
        const snapshot = { name: segments.at(-1) ?? "", text };
        if (!isMaterialInput(snapshot)) throw invalid();
        return snapshot;
      } finally {
        await handle.close();
      }
    },
    catch: invalid,
  });
});

export interface MaterialAndCredentialToolActions {
  readonly currentSpace?: CurrentSpaceContext | undefined;
  readonly recallToolResult: (
    id: string,
  ) => "inContext" | "alreadyRecalled" | { readonly content: string } | undefined;
  readonly findConversations: (
    input: typeof FindConversationsArguments.Type & {
      readonly cursor?: SilanConversationSearchCursor;
    },
  ) => Effect.Effect<SilanFindConversationsResult, SilanReadError>;
  readonly loadMaterial: (id: string) => Effect.Effect<
    | {
        readonly material: SilanMaterial;
        readonly fromConversationId?: SilanConversationId;
      }
    | undefined,
    "denied" | "failed"
  >;
  readonly setConversationTitle: (
    input: typeof TitleArguments.Type,
  ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
  readonly listCredentials?: (
    input: typeof ListCredentialsArguments.Type,
  ) => Effect.Effect<ReadonlyArray<SilanCredentialSummary>, SilanCredentialRpcError>;
  readonly requestCredential?: (input: typeof RequestCredentialArguments.Type) => Effect.Effect<
    {
      readonly request: SilanCredentialRequestRecord;
      readonly deduplicated: boolean;
    },
    SilanCredentialRpcError
  >;
}

export const executeMaterialAndCredentialTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  actions: MaterialAndCredentialToolActions,
  respond: SilanToolRespond,
): Effect.fn.Return<SilanToolResult | undefined> {
  if (call.toolName === "updatePlan") {
    const result = decodePlan(call.arguments);
    if (Result.isFailure(result)) return respond({ error: "invalidArguments" });
    const { steps } = result.success;
    return respond({ updated: true, steps }, { kind: "plan", steps });
  }
  if (call.toolName === "recallToolResult") {
    const result = decodeRecall(call.arguments);
    if (Result.isFailure(result)) return respond({ error: "invalidArguments" });
    const { id, offset = 0 } = result.success;
    const cached = actions.recallToolResult(id);
    if (cached === undefined) return respond({ error: "toolResultNotFound" }, undefined, false, id);
    if (cached === "inContext") {
      return respond(
        {
          id,
          status: "inContext",
          message: "This result is still in context; read it there.",
        },
        { kind: "tool", tool: "recallToolResult", target: id },
      );
    }
    if (cached === "alreadyRecalled") {
      return respond(
        {
          id,
          status: "alreadyRecalled",
          message: "This result was already recalled in this run and is still in context.",
        },
        { kind: "tool", tool: "recallToolResult", target: id },
      );
    }
    const page = resultPage(cached.content, offset, RECALL_PAGE_BYTES);
    if (page === undefined) return respond({ error: "invalidOffset" }, undefined, false, id);
    return respond(
      { id, offset, text: page.text, nextOffset: page.nextOffset },
      { kind: "tool", tool: "recallToolResult", target: id },
    );
  }
  if (call.toolName === "listCredentials") {
    const decoded = decodeListCredentials(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    if (!actions.listCredentials) return respond({ error: "toolUnavailable" });
    if (decoded.success.scope === "space" && actions.currentSpace === undefined) {
      return respond({
        error: "invalidArguments",
        message: "No active Space in this conversation.",
      });
    }
    const result = yield* Effect.result(actions.listCredentials(decoded.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond({
        error: error._tag === "SilanCredentialError" ? error.reason : error._tag,
      });
    }
    return respond(
      {
        credentials: result.success.map((cred) => ({
          credentialId: cred.id,
          name: cred.name,
          slug: cred.slug,
          serviceKind: cred.serviceKind,
          envVarName: cred.envVarName,
          scope: cred.spaceId === null ? "global" : "space",
          ...(cred.spaceId === null ? {} : { spaceId: cred.spaceId }),
          storageKind: cred.storageKind,
          previewHint: cred.previewHint,
          usagePolicy: cred.usagePolicy,
          allowedTargets: cred.allowedTargets,
          lastUsedAt: cred.lastUsedAt,
        })),
      },
      { kind: "tool", tool: "listCredentials" },
    );
  }
  if (call.toolName === "requestCredential") {
    const decoded = decodeRequestCredential(call.arguments);
    if (Result.isFailure(decoded)) {
      return respond({
        error: "invalidArguments",
        message:
          "requestCredential requires non-empty label, reason, scope ('space' or 'global'), and an https:// url if provided.",
      });
    }
    if (!actions.requestCredential) return respond({ error: "toolUnavailable" });
    const args = decoded.success;
    const label = args.label.trim();
    const reason = args.reason.trim();
    if (label.length === 0 || reason.length === 0) {
      return respond({ error: "invalidArguments" });
    }
    if (args.scope === "space" && actions.currentSpace === undefined) {
      return respond({
        error: "invalidScope",
        message: "No active Space in this conversation; use scope 'global'.",
      });
    }
    const target = summarizeSilanToolTarget(label);
    const result = yield* Effect.result(
      actions.requestCredential({
        ...args,
        label,
        reason,
        ...(args.suggestedName === undefined ? {} : { suggestedName: args.suggestedName.trim() }),
        ...(args.url === undefined ? {} : { url: args.url.trim() }),
      }),
    );
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond(
        { error: error._tag === "SilanCredentialError" ? error.reason : error._tag },
        undefined,
        false,
        target,
      );
    }
    const { request, deduplicated } = result.success;
    return respond(
      {
        requestId: request.id,
        status: request.status,
        label: request.label,
        scope: request.suggestedScope,
        saveMode: request.saveMode,
        ...(request.expiresAt === null ? {} : { expiresAt: request.expiresAt }),
        ...(deduplicated ? { deduplicated: true } : {}),
      },
      {
        kind: "credentialRequest",
        requestId: request.id,
        label: request.label,
        ...(request.serviceKind === null ? {} : { serviceKind: request.serviceKind }),
      },
    );
  }
  if (call.toolName === "setConversationTitle") {
    const decoded = decodeTitle(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.setConversationTitle(decoded.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanValidationError" && error.reason === "customTitle")
        return respond({ error: "customTitle" });
      return respond(
        error._tag === "SilanRevisionConflictError"
          ? {
              error: error._tag,
              expectedRevision: error.expectedRevision,
              actualRevision: error.actualRevision,
            }
          : { error: error._tag },
      );
    }
    const { title, revision } = result.success.conversation;
    return respond({ title, revision });
  }
  if (call.toolName === "findConversations") {
    const decoded = decodeFindConversations(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const { before, ...input } = decoded.success;
    let cursor: SilanConversationSearchCursor | undefined;
    if (before !== undefined) {
      const parsed = decodeSearchCursor(before);
      if (Result.isFailure(parsed)) return respond({ error: "invalidCursor" });
      cursor = {
        activityAt: parsed.success.a,
        conversationId: SilanConversationId.make(parsed.success.c),
      };
    }
    const queryTarget = summarizeSilanToolTarget(input.query);
    const result = yield* Effect.result(
      actions.findConversations({ ...input, ...(cursor === undefined ? {} : { cursor }) }),
    );
    if (Result.isFailure(result))
      return respond({ error: result.failure._tag }, undefined, false, queryTarget);
    return respond(
      {
        conversations: result.success.conversations.map(
          ({ id, title, lastMessageAt, messageCount, turns, materials }) => ({
            id,
            title,
            lastMessageAt,
            messageCount,
            turns: turns.map(({ user, reply }) => ({
              user: utf8Prefix(user, 240),
              ...(reply === undefined
                ? {}
                : {
                    reply: {
                      runId: reply.runId,
                      status: reply.status,
                      failure: reply.failure,
                      text: utf8Prefix(reply.text, 240),
                    },
                  }),
            })),
            materials,
          }),
        ),
        nextCursor:
          result.success.nextCursor === null
            ? null
            : encodeSearchCursor({
                a: result.success.nextCursor.activityAt,
                c: result.success.nextCursor.conversationId,
              }),
        ...(input.query &&
        input.query.trim().length > 0 &&
        result.success.conversations.length === 0
          ? {
              hint: "No conversations matched this query. Omit query to list recent conversations (earlier turns may use different wording or language).",
            }
          : {}),
      },
      {
        kind: "tool",
        tool: call.toolName,
        ...(queryTarget === undefined ? {} : { target: queryTarget }),
      },
    );
  }
  if (call.toolName === "inspectMountedFile") {
    const decoded = decodeMountedFile(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const space = actions.currentSpace;
    if (space === undefined) {
      return respond({
        error: "noActiveSpace",
        message:
          "No active Space in this conversation; mounted folders are only readable inside a Space.",
      });
    }
    const mounts = space.mounts.filter(
      (mount) =>
        mount.status === "ready" &&
        typeof mount.workspaceRoot === "string" &&
        mount.workspaceRoot.length > 0,
    );
    const mount =
      decoded.success.mountId === undefined
        ? mounts.length === 1
          ? mounts[0]
          : undefined
        : mounts.find((candidate) => candidate.mountId === decoded.success.mountId);
    if (mount === undefined) {
      return respond(
        mounts.length === 0
          ? { error: "noMountedFolder", message: "This Space has no ready mounted folder." }
          : {
              error: "ambiguousMount",
              mountIds: mounts.map((candidate) => candidate.mountId),
              message: "Pass mountId to choose a mounted folder.",
            },
      );
    }
    const { path: relPath, offset = 0, limit = MAX_PAGE_BYTES } = decoded.success;
    const mountRoot = mount.workspaceRoot ?? null;
    if (mountRoot === null) {
      return respond({ error: "noMountedFolder", mountId: mount.mountId });
    }
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
    const inspected = yield* Effect.promise(() =>
      inspectMountedPath(mountRoot, relPath, offset, limit, config),
    );
    const target = relPath === undefined || relPath.trim() === "" ? "/" : relPath;
    if (inspected.status !== "file" && inspected.status !== "directory") {
      return respond(
        { error: inspected.status, mountId: mount.mountId, path: target },
        { kind: "inspection", name: target },
      );
    }
    return respond(
      {
        mountId: mount.mountId,
        path: target,
        ...(inspected.status === "directory"
          ? { entries: inspected.entries, truncated: inspected.truncated }
          : {
              sizeBytes: inspected.sizeBytes,
              offset,
              text: inspected.text,
              ...(inspected.nextOffset === undefined ? {} : { nextOffset: inspected.nextOffset }),
            }),
      },
      {
        kind: "inspection",
        name: target,
        ...(inspected.status === "file"
          ? { range: { start: offset, end: offset + inspected.text.length } }
          : {}),
      },
    );
  }
  if (call.toolName === "inspectMaterial") {
    const decoded = decode(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const { materialId, offset = 0, limit = MAX_PAGE_BYTES } = decoded.success;
    const loaded = yield* Effect.result(actions.loadMaterial(materialId));
    if (Result.isFailure(loaded)) return respond({ error: loaded.failure });
    if (loaded.success === undefined) return respond({ error: "materialNotFound" });
    const { material, fromConversationId } = loaded.success;
    const metadata = {
      ...materialMetadata(material),
      ...(fromConversationId === undefined ? {} : { fromConversationId }),
    };

    const page = resultPage(material.text, offset, limit);
    if (!page) return respond({ error: "invalidOffset" });
    const { end, ...result } = page;
    return respond(
      { ...metadata, ...result },
      { kind: "inspection", name: material.name, range: { start: offset, end } },
    );
  }
  return undefined;
});
