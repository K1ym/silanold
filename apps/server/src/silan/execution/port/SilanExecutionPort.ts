import {
  SilanExecutionProjectId,
  type SilanExecutionActor,
  type SilanExecutionChatAttachment,
  type SilanExecutionCheckpointRef,
  type SilanExecutionCommandId,
  type SilanExecutionCreationSource,
  type SilanExecutionDomainEvent,
  type SilanExecutionMessageId,
  type SilanExecutionModelSelection,
  type SilanExecutionProject,
  type SilanExecutionProjectCreatePayload,
  type SilanExecutionProjectUpdatePayload,
  type SilanExecutionProviderCapabilities,
  type SilanExecutionProviderDriverKind,
  type SilanExecutionProviderInstanceId,
  type SilanExecutionProviderInteractionMode,
  type SilanExecutionRunId,
  type SilanExecutionRuntimeMode,
  type SilanExecutionRuntimeRequestId,
  type SilanExecutionServerCommand,
  type SilanExecutionServerProvider,
  type SilanExecutionStoredEvent,
  type SilanExecutionThreadId,
  type SilanExecutionThreadProjection,
  type SilanExecutionTurnItem,
  type SilanGetTurnDiffInput,
  type SilanGetTurnDiffResult,
  type SilanSecretRequestAnswerInput,
  type SilanVcsStatusLocalResult,
} from "@t3tools/contracts/silan/execution";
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
    conflictingProjectId: SilanExecutionProjectId,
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

type ProjectCommand = {
  readonly commandId: SilanExecutionCommandId;
  readonly projectId: SilanExecutionProjectId;
};

export interface SilanExecutionLaunchInput extends ProjectCommand {
  readonly threadId?: SilanExecutionThreadId;
  readonly reuseExistingThread?: boolean;
  readonly resumeSilanWork?: true;
  readonly controlledWorktreeSetup?: true;
  readonly workRuntimeCredentialLease?: true;
  readonly title: string;
  readonly modelSelection: SilanExecutionModelSelection;
  readonly runtimeMode: SilanExecutionRuntimeMode;
  readonly interactionMode: SilanExecutionProviderInteractionMode;
  readonly workspaceStrategy: SilanThreadWorkspaceStrategy;
  readonly initialMessage?: {
    readonly messageId?: SilanExecutionMessageId;
    readonly text: string;
    readonly attachments: ReadonlyArray<SilanExecutionChatAttachment>;
  };
  readonly createdBy: SilanExecutionActor;
  readonly creationSource: SilanExecutionCreationSource;
  /** Short-lived runtime credentials resolved at launch time; never persisted. */
  readonly runtimeCredentials?: ReadonlyArray<RuntimeCredentialLeaseEntry>;
}

export interface SilanExecutionDispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<SilanExecutionStoredEvent>;
  readonly replayed?: true;
}

export type SilanThreadRecordField = "runs" | "turnItems" | "checkpoints" | "providerTurns";

export interface SilanThreadRecordFilter {
  readonly runIds?: ReadonlyArray<SilanExecutionRunId>;
  readonly turnItemRunIds?: ReadonlyArray<SilanExecutionRunId | null>;
  readonly turnItemRequestIds?: ReadonlyArray<SilanExecutionRuntimeRequestId>;
  readonly turnItemTypes?: ReadonlyArray<SilanExecutionTurnItem["type"]>;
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
      instanceId: SilanExecutionProviderInstanceId,
    ) => Effect.Effect<SilanExecutionProviderDriverKind, SilanExecutionError>;
    readonly getProviderCapabilities: (
      instanceId: SilanExecutionProviderInstanceId,
    ) => Effect.Effect<SilanExecutionProviderCapabilities, SilanExecutionError>;
    readonly listProviderAdapterIds: () => Effect.Effect<
      ReadonlyArray<SilanExecutionProviderInstanceId> | undefined
    >;
    readonly listProviders: () => Effect.Effect<
      ReadonlyArray<SilanExecutionServerProvider> | undefined
    >;
    readonly extractDocumentText: (path: string) => Effect.Effect<string | undefined>;
    readonly claimAttachments: (input: {
      readonly threadId: string;
      readonly attachments: ReadonlyArray<SilanExecutionChatAttachment>;
    }) => Effect.Effect<
      {
        readonly attachments: ReadonlyArray<SilanExecutionChatAttachment>;
        readonly claimedPaths: ReadonlyArray<string>;
      },
      SilanExecutionError
    >;
    readonly releaseAttachments: (claimedPaths: ReadonlyArray<string>) => Effect.Effect<void>;

    readonly getProject: (
      projectId: SilanExecutionProjectId,
      options?: { readonly includeDeleted?: boolean },
    ) => Effect.Effect<Option.Option<SilanExecutionProject>, SilanExecutionError>;
    readonly bootstrapProject: (
      input: SilanExecutionProjectCreatePayload & ProjectCommand,
    ) => Effect.Effect<
      { readonly project: SilanExecutionProject; readonly created: boolean },
      SilanExecutionError | SilanExecutionProjectConflictError
    >;
    readonly updateProject: (
      input: SilanExecutionProjectUpdatePayload & ProjectCommand,
    ) => Effect.Effect<SilanExecutionProject, SilanExecutionError>;
    readonly listProjects: () => Effect.Effect<
      ReadonlyArray<SilanExecutionProject>,
      SilanExecutionError
    >;
    readonly ensureExecutionProject?: (input: {
      readonly commandId: SilanExecutionCommandId;
      readonly projectId?: SilanExecutionProjectId | undefined;
      readonly workspaceRoot: string;
      readonly title: string;
    }) => Effect.Effect<SilanExecutionProjectId, SilanExecutionError>;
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
    ) => Effect.Effect<SilanVcsStatusLocalResult, SilanExecutionError>;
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
        readonly threadId: SilanExecutionThreadId;
        readonly projection: SilanExecutionThreadProjection;
        readonly resumed: boolean;
        readonly runId?: SilanExecutionRunId;
        readonly sequence?: number;
      },
      SilanExecutionError
    >;
    readonly releaseRuntimeCredentials?: (threadId: SilanExecutionThreadId) => Effect.Effect<void>;
    readonly getRuntimeCredentialSecrets?: (
      threadId: SilanExecutionThreadId,
    ) => Effect.Effect<ReadonlyArray<RedactableSecret>>;
    readonly answerSecretRequest?: (
      input: SilanSecretRequestAnswerInput,
    ) => Effect.Effect<void, SilanExecutionError>;
    readonly dispatch: (
      command: SilanExecutionServerCommand,
    ) => Effect.Effect<SilanExecutionDispatchResult, SilanExecutionError>;
    readonly sendMessage: (
      command: Omit<Extract<SilanExecutionServerCommand, { type: "message.dispatch" }>, "type">,
    ) => Effect.Effect<SilanExecutionDispatchResult, SilanExecutionError>;
    readonly interruptRun: (input: {
      readonly commandId: SilanExecutionCommandId;
      readonly threadId: SilanExecutionThreadId;
      readonly runId: SilanExecutionRunId;
    }) => Effect.Effect<void, SilanExecutionError>;
    readonly getThreadRecords: <K extends SilanThreadRecordField>(
      threadId: SilanExecutionThreadId,
      fields: ReadonlyArray<K>,
      filter?: SilanThreadRecordFilter,
    ) => Effect.Effect<Pick<SilanExecutionThreadProjection, "thread" | K>, SilanExecutionError>;
    readonly getThreadSnapshot: (threadId: SilanExecutionThreadId) => Effect.Effect<
      {
        readonly schemaVersion: number;
        readonly snapshotSequence: number;
        readonly projection: SilanExecutionThreadProjection;
      },
      SilanExecutionError
    >;
    readonly streamStoredEventsFrom: (input: {
      readonly threadId: SilanExecutionThreadId;
      readonly afterSequence?: number;
      readonly eventType?: SilanExecutionDomainEvent["type"];
    }) => Stream.Stream<SilanExecutionStoredEvent, SilanExecutionError>;
    readonly hasCheckpointRef: (input: {
      readonly cwd: string;
      readonly checkpointRef: SilanExecutionCheckpointRef;
    }) => Effect.Effect<boolean, SilanExecutionError>;
    readonly diffCheckpoints: (input: {
      readonly cwd: string;
      readonly fromCheckpointRef: SilanExecutionCheckpointRef;
      readonly toCheckpointRef: SilanExecutionCheckpointRef;
      readonly fallbackFromToHead?: boolean;
      readonly ignoreWhitespace: boolean;
      readonly format?: "patch" | "numstat";
      readonly maxOutputBytes?: number;
      readonly filePaths?: ReadonlyArray<string>;
    }) => Effect.Effect<string, SilanExecutionError>;
    readonly getTurnDiff: (
      input: SilanGetTurnDiffInput,
    ) => Effect.Effect<SilanGetTurnDiffResult, SilanExecutionError>;
  }
>()("t3/silan/execution/port/SilanExecutionPort") {}
