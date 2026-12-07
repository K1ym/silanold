import {
  ProjectId,
  type ChatAttachment,
  type CheckpointRef,
  type CommandId,
  type MessageId,
  type ModelSelection,
  type OrchestrationGetTurnDiffInput,
  type OrchestrationGetTurnDiffResult,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type Project,
  type ProjectCreatePayload,
  type ProjectUpdatePayload,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
  type RuntimeRequestId,
  type SecretRequestAnswerInput,
  type ServerProvider,
  type ThreadId,
  type VcsStatusLocalResult,
} from "@t3tools/contracts";
import type { SilanReadWorkDiffResult, SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { RedactableSecret } from "../../../secrets/credentialRedaction.ts";
import type { RuntimeCredentialLeaseEntry } from "../../../secrets/RuntimeCredentialLease.ts";

export class SilanExecutionError extends Schema.TaggedError<SilanExecutionError>()(
  "SilanExecutionError",
  {
    operation: Schema.String,
    reason: Schema.Literals([
      "unavailable",
      "failed",
      "runtimeCredentialsUnsupported",
      "threadNotFound",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.reason === "runtimeCredentialsUnsupported") {
      return `Silan execution operation '${this.operation}' refused because the provider adapter does not support runtime credential injection.`;
    }
    return `Silan execution operation '${this.operation}' is ${this.reason === "unavailable" ? "unavailable" : "unsuccessful"}.`;
  }
}

export class SilanExecutionProjectConflictError extends Schema.TaggedError<SilanExecutionProjectConflictError>()(
  "SilanExecutionProjectConflictError",
  {
    conflictingProjectId: ProjectId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `The workspace already belongs to project ${this.conflictingProjectId}.`;
  }
}

export type SilanThreadWorkspaceStrategy =
  | { readonly type: "root"; readonly branch?: string | undefined }
  | {
      readonly type: "existing_worktree";
      readonly worktreePath: string;
      readonly branch?: string | undefined;
    }
  | {
      readonly type: "worktree";
      readonly baseRef: string;
      readonly branch?: string | undefined;
      readonly startFromOrigin?: boolean | undefined;
    };

type ProjectCommand = { readonly commandId: CommandId; readonly projectId: ProjectId };

export interface SilanExecutionLaunchInput extends ProjectCommand {
  readonly threadId?: ThreadId;
  readonly reuseExistingThread?: boolean;
  readonly resumeSilanWork?: true;
  readonly controlledWorktreeSetup?: true;
  readonly workRuntimeCredentialLease?: true;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly workspaceStrategy: SilanThreadWorkspaceStrategy;
  readonly initialMessage?: {
    readonly messageId?: MessageId;
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
  };
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
  /** Short-lived runtime credentials resolved at launch time; never persisted. */
  readonly runtimeCredentials?: ReadonlyArray<RuntimeCredentialLeaseEntry>;
}

export interface SilanExecutionDispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  readonly replayed?: true;
}

export type SilanThreadRecordField = "runs" | "turnItems" | "checkpoints" | "providerTurns";

export interface SilanThreadRecordFilter {
  readonly runIds?: ReadonlyArray<RunId>;
  readonly turnItemRunIds?: ReadonlyArray<RunId | null>;
  readonly turnItemRequestIds?: ReadonlyArray<RuntimeRequestId>;
  readonly turnItemTypes?: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
}

export class SilanExecutionPort extends Context.Service<
  SilanExecutionPort,
  {
    readonly available: {
      readonly providerAdapters: boolean;
      readonly providerRegistry: boolean;
      readonly attachments: boolean;
      readonly projects: boolean;
      readonly gitWorktrees: boolean;
      readonly gitWorkflow: boolean;
      readonly threadLaunch: boolean;
      readonly orchestration: boolean;
    };
    readonly getProviderDriver: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ProviderDriverKind, SilanExecutionError>;
    readonly getProviderCapabilities: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<OrchestrationV2ProviderCapabilities, SilanExecutionError>;
    readonly listProviderAdapterIds: () => Effect.Effect<
      ReadonlyArray<ProviderInstanceId> | undefined
    >;
    readonly listProviders: () => Effect.Effect<ReadonlyArray<ServerProvider> | undefined>;
    readonly extractDocumentText: (path: string) => Effect.Effect<string | undefined>;
    readonly claimAttachments: (input: {
      readonly threadId: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<
      {
        readonly attachments: ReadonlyArray<ChatAttachment>;
        readonly claimedPaths: ReadonlyArray<string>;
      },
      SilanExecutionError
    >;
    readonly releaseAttachments: (claimedPaths: ReadonlyArray<string>) => Effect.Effect<void>;

    readonly getProject: (
      projectId: ProjectId,
      options?: { readonly includeDeleted?: boolean },
    ) => Effect.Effect<Option.Option<Project>, SilanExecutionError>;
    readonly bootstrapProject: (
      input: ProjectCreatePayload & ProjectCommand,
    ) => Effect.Effect<
      { readonly project: Project; readonly created: boolean },
      SilanExecutionError | SilanExecutionProjectConflictError
    >;
    readonly updateProject: (
      input: ProjectUpdatePayload & ProjectCommand,
    ) => Effect.Effect<Project, SilanExecutionError>;
    readonly listProjects: () => Effect.Effect<ReadonlyArray<Project>, SilanExecutionError>;
    readonly ensureExecutionProject?: (input: {
      readonly commandId: CommandId;
      readonly projectId?: ProjectId | undefined;
      readonly workspaceRoot: string;
      readonly title: string;
    }) => Effect.Effect<ProjectId, SilanExecutionError>;
    readonly inspectGitDirectory?: (cwd: string) => Effect.Effect<
      {
        readonly repoRoot: string | null;
        readonly currentBranch: string | null;
        readonly defaultBranch: string | null;
      },
      SilanExecutionError
    >;
    readonly getRepositoryRoot: (cwd: string) => Effect.Effect<string | null, SilanExecutionError>;
    readonly getCurrentBranch: (cwd: string) => Effect.Effect<string | null, SilanExecutionError>;
    readonly getGitStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusLocalResult, SilanExecutionError>;
    readonly initRepository: (cwd: string) => Effect.Effect<void, SilanExecutionError>;
    readonly listChangedPaths: (
      cwd: string,
      baseCommit: string,
    ) => Effect.Effect<ReadonlyArray<string>, SilanExecutionError>;
    readonly createWorktree: (input: {
      readonly cwd: string;
      readonly directory: string;
      readonly branch: string;
      readonly baseRef?: string | undefined;
    }) => Effect.Effect<
      { readonly branch: string | null; readonly baseCommit?: string },
      SilanExecutionError
    >;
    readonly removeWorktree: (
      cwd: string,
      directory: string,
      force?: boolean,
    ) => Effect.Effect<void, SilanExecutionError>;
    readonly readHeadCommit: (cwd: string) => Effect.Effect<string, SilanExecutionError>;
    readonly getGitExcludePath: (cwd: string) => Effect.Effect<string, SilanExecutionError>;
    readonly collectWorkGitHandoff: (input: {
      readonly cwd: string;
      readonly baseCommit: string;
      readonly ignoredPrefixes?: ReadonlyArray<string>;
    }) => Effect.Effect<SilanWorkGitHandoff, SilanExecutionError>;
    readonly readWorkDiff: (input: {
      readonly cwd: string;
      readonly baseCommit: string;
      readonly headCommit: string;
      readonly pathPrefix?: string | undefined;
      readonly byteOffset: number;
      readonly maxBytes: number;
      readonly redact?: (diff: string) => string;
      readonly ignoredPrefixes?: ReadonlyArray<string>;
    }) => Effect.Effect<SilanReadWorkDiffResult, SilanExecutionError>;
    readonly inspectRepoTargetState: (input: {
      readonly repoRoot: string;
      readonly targetBranch?: string | undefined;
    }) => Effect.Effect<
      {
        readonly targetBranch: string;
        readonly targetCommit: string;
        readonly currentBranch: string | null;
        readonly dirtyWorktree: boolean;
        readonly uncommittedCount: number;
      },
      SilanExecutionError
    >;
    readonly rebaseWorktree: (input: {
      readonly cwd: string;
      readonly targetCommit: string;
    }) => Effect.Effect<
      | { readonly status: "rebased"; readonly headCommit: string }
      | {
          readonly status: "conflict";
          readonly conflictFiles: ReadonlyArray<string>;
          readonly abortedCleanly: boolean;
        },
      SilanExecutionError
    >;
    readonly scanWorkGitHistory?: (input: {
      readonly cwd: string;
      readonly baseCommit: string;
      readonly headCommit: string;
      readonly protectedMountNames: ReadonlyArray<string>;
    }) => Effect.Effect<{ readonly violation?: string }, SilanExecutionError>;
    readonly reconcileWorkFastForward?: (input: {
      readonly repoRoot: string;
      readonly targetBranch: string;
      readonly expectedBaseCommit: string;
      readonly commitSha: string;
    }) => Effect.Effect<"pending" | "applied" | "stale", SilanExecutionError>;
    readonly mergeWorkFastForward: (input: {
      readonly repoRoot: string;
      readonly targetBranch: string;
      readonly expectedBaseCommit: string;
      readonly commitSha: string;
    }) => Effect.Effect<{ readonly mergedCommit: string }, SilanExecutionError>;

    readonly launchThread: (input: SilanExecutionLaunchInput) => Effect.Effect<
      {
        readonly threadId: ThreadId;
        readonly projection: OrchestrationV2ThreadProjection;
        readonly resumed: boolean;
        readonly runId?: RunId;
        readonly sequence?: number;
      },
      SilanExecutionError
    >;
    readonly releaseRuntimeCredentials?: (threadId: ThreadId) => Effect.Effect<void>;
    readonly getRuntimeCredentialSecrets?: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<RedactableSecret>>;
    readonly answerSecretRequest?: (
      input: SecretRequestAnswerInput,
    ) => Effect.Effect<void, SilanExecutionError>;
    readonly dispatch: (
      command: OrchestrationV2ServerCommand,
    ) => Effect.Effect<SilanExecutionDispatchResult, SilanExecutionError>;
    readonly sendMessage: (
      command: Omit<Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>, "type">,
    ) => Effect.Effect<SilanExecutionDispatchResult, SilanExecutionError>;
    readonly interruptRun: (input: {
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }) => Effect.Effect<void, SilanExecutionError>;
    readonly getThreadRecords: <K extends SilanThreadRecordField>(
      threadId: ThreadId,
      fields: ReadonlyArray<K>,
      filter?: SilanThreadRecordFilter,
    ) => Effect.Effect<Pick<OrchestrationV2ThreadProjection, "thread" | K>, SilanExecutionError>;
    readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
      {
        readonly schemaVersion: number;
        readonly snapshotSequence: number;
        readonly projection: OrchestrationV2ThreadProjection;
      },
      SilanExecutionError
    >;
    readonly streamStoredEventsFrom: (input: {
      readonly threadId: ThreadId;
      readonly afterSequence?: number;
      readonly eventType?: OrchestrationV2DomainEvent["type"];
    }) => Stream.Stream<OrchestrationV2StoredEvent, SilanExecutionError>;
    readonly hasCheckpointRef: (input: {
      readonly cwd: string;
      readonly checkpointRef: CheckpointRef;
    }) => Effect.Effect<boolean, SilanExecutionError>;
    readonly diffCheckpoints: (input: {
      readonly cwd: string;
      readonly fromCheckpointRef: CheckpointRef;
      readonly toCheckpointRef: CheckpointRef;
      readonly fallbackFromToHead?: boolean;
      readonly ignoreWhitespace: boolean;
      readonly format?: "patch" | "numstat";
      readonly maxOutputBytes?: number;
      readonly filePaths?: ReadonlyArray<string>;
    }) => Effect.Effect<string, SilanExecutionError>;
    readonly getTurnDiff: (
      input: OrchestrationGetTurnDiffInput,
    ) => Effect.Effect<OrchestrationGetTurnDiffResult, SilanExecutionError>;
  }
>()("t3/silan/execution/port/SilanExecutionPort") {}
