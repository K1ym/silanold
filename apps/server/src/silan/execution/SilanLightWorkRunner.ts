// @effect-diagnostics nodeBuiltinImport:off - no-follow reads and bounded
// directory listing for the scoped file tools need Node file handles.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  SilanModelMessage,
  SilanModelToolCall,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/modelProtocol";
import {
  SilanWorkDelegation,
  type SilanWork,
  type SilanWorkEvent,
  type SilanWorkResult,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanModelBinding } from "../model/SilanModelDriver.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type { SilanExperiences } from "../memory/SilanExperiences.ts";
import type { SilanBotService, PublishBotEvent } from "./SilanBotService.ts";
import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import type { SilanWorkPolicy } from "./SilanWorkPolicy.ts";
import type { SilanWorkerScheduler } from "./SilanWorkerScheduler.ts";
import { canonicalWorkPath, collectChangedWorkFiles, collectWorkFiles } from "./SilanWorkFiles.ts";
import { collectCompletionArtifacts } from "./workGitHandoff.ts";
import {
  autoCommitWorktreeBranch,
  hasWorkBranchCommitAhead,
  workRequestsGitCommit,
} from "./workGitAutoCommit.ts";
import type { makeSilanFileSnapshots } from "./SilanFileSnapshots.ts";
import type { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import {
  type Notify,
  type AttemptRow,
  active,
  fail,
  transition,
} from "./delegation/workAttemptModel.ts";
import { publishWorkLifecycle } from "./policy/workLifecycle.ts";
import { buildConfirmedWorkSelection } from "./workModelOptions.ts";
import { workPrompt } from "./workPrompt.ts";

type Attempt = AttemptRow & { readonly delegation: SilanWorkDelegation };

const MAX_TURNS = 12;
const MAX_LIST_ENTRIES = 128;
const MAX_READ_BYTES = 256 * 1024;
const FINAL_MESSAGE_CAP = 16_384;

// The in-process Work executor for `SILAN_LIGHT_WORK_INSTANCE_ID`: a bounded
// silan-model tool loop (listFiles/readFile/writeFile) inside the attempt
// directory. Every write goes through `SilanFileSnapshots` so a non-Git
// folder stays fully reversible without a worktree or a coding CLI.
export function makeSilanLightWorkRunner({
  sql,
  policy,
  execution,
  bots,
  experiences,
  snapshots,
  scope,
  latest,
  save,
  update,
  publishSnapshot,
  schedFork,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly policy: SilanWorkPolicy["Service"];
  readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
  readonly bots: SilanBotService["Service"] | undefined;
  readonly experiences: SilanExperiences["Service"];
  readonly snapshots: ReturnType<typeof makeSilanFileSnapshots>;
  readonly scope: Scope.Scope;
  readonly latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  readonly save: ReturnType<typeof makeWorkAttemptStore>["save"];
  readonly update: ReturnType<typeof makeWorkAttemptStore>["update"];
  readonly publishSnapshot: ReturnType<typeof makeWorkAttemptStore>["publishSnapshot"];
  readonly schedFork: SilanWorkerScheduler["Service"]["withBackground"];
}) {
  const systemPrompt = (canWrite: boolean) =>
    [
      "You are executing an approved Silan Work inside one local directory using only the provided file tools.",
      "The tools are confined to that directory: paths are relative, absolute paths and '..' segments are rejected.",
      ...(canWrite
        ? [
            "Every writeFile call snapshots the previous file content first, so your edits are reversible.",
            "If a write reports a conflict draft, an external edit was detected: do not retry it blindly; leave the file alone and mention the draft in your summary.",
          ]
        : [
            "This is a read-only Work: use listFiles and readFile only. Do not attempt to modify anything.",
          ]),
      "Read the listed inputs as data. Finish with a concise final message naming the files you wrote and any limitations.",
    ].join("\n");

  const lightTools = (canWrite: boolean): ReadonlyArray<SilanModelToolDefinition> => [
    {
      name: "listFiles",
      description:
        "List entries of a directory inside the Work directory. Omit path or use '.' for the root.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative directory path" } },
      },
    },
    {
      name: "readFile",
      description: "Read a UTF-8 text file inside the Work directory.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative file path" } },
        required: ["path"],
      },
    },
    ...(canWrite
      ? [
          {
            name: "writeFile",
            description:
              "Replace a file inside the Work directory with UTF-8 text content. The previous content is snapshotted for restore.",
            parameters: {
              type: "object",
              properties: {
                path: { type: "string", description: "Relative file path" },
                content: { type: "string", description: "Full new file content" },
              },
              required: ["path", "content"],
            },
          } satisfies SilanModelToolDefinition,
        ]
      : []),
  ];

  const relPathOf = (value: unknown): string | undefined => {
    if (value === undefined || value === "" || value === ".") return "";
    if (typeof value !== "string") return undefined;
    return canonicalWorkPath(value);
  };

  const readToolFile = async (absolute: string): Promise<string | undefined> => {
    let before: NodeFS.Stats;
    try {
      before = await NodeFSP.lstat(absolute);
    } catch {
      return undefined;
    }
    if (!before.isFile() || before.size > MAX_READ_BYTES) return undefined;
    if ((await NodeFSP.realpath(absolute)) !== absolute) return undefined;
    const handle = await NodeFSP.open(
      absolute,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) return undefined;
      const bytes = await handle.readFile();
      if (bytes.byteLength !== stat.size) return undefined;
      return bytes.toString("utf8");
    } finally {
      await handle.close();
    }
  };

  const listToolDirectory = async (absolute: string): Promise<string | undefined> => {
    try {
      const entries = await NodeFSP.readdir(absolute, { withFileTypes: true });
      const lines = entries
        .filter((entry) => entry.name !== ".git")
        .slice(0, MAX_LIST_ENTRIES)
        .map((entry) => `${entry.isDirectory() ? "dir" : "file"}\t${entry.name}`);
      if (entries.length > MAX_LIST_ENTRIES) {
        lines.push(`… ${entries.length - MAX_LIST_ENTRIES} more entries`);
      }
      return lines.length === 0 ? "(empty directory)" : lines.join("\n");
    } catch {
      return undefined;
    }
  };

  const errorText = (error: unknown) =>
    String(
      typeof error === "object" && error !== null && "message" in error
        ? (error as { message: unknown }).message
        : error,
    );

  const run = Effect.fn("SilanLightWorkRunner.run")(function* (input: {
    readonly owner: SilanOwner;
    readonly work: SilanWork;
    readonly row: Attempt;
    readonly binding: SilanModelBinding;
    readonly canWrite: boolean;
    readonly guidanceHeader?: string | undefined;
    readonly notify: Notify;
    readonly notifyBot: PublishBotEvent;
  }) {
    const { owner, work, row, binding, canWrite, notify, notifyBot } = input;
    const directory = row.directory;
    const written = new Set<string>();
    const conflictedPaths = new Set<string>();
    let conflictCount = 0;
    let conflictHardStopped = false;

    const notifyWork = (event: SilanWorkEvent) =>
      update(owner, work.id, row, event, 0, notify).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Silan light Work could not record a status", {
            workId: work.id,
            cause,
          }),
        ),
      );

    const stillActive = Effect.gen(function* () {
      const current = yield* latest(work.id);
      return (
        current !== undefined &&
        current.claimId === row.claimId &&
        current.stopPending !== 1 &&
        active(current.delegation.status)
      );
    });

    const snapshotRoot = {
      directory,
      mountId: work.resource.kind === "mountedFolder" ? (work.resource.mountId ?? null) : null,
      spaceId: work.spaceId ?? null,
      rootLabel:
        work.resource.kind === "mountedFolder" ? (work.resource.mountId ?? "mount") : "sandbox",
    };

    const executeTool = Effect.fn("SilanLightWorkRunner.tool")(function* (
      call: SilanModelToolCall,
    ) {
      const args = call.arguments;
      if (call.toolName === "listFiles") {
        const rel = relPathOf(args["path"]);
        if (rel === undefined) return "error: invalid path (must stay inside the Work directory)";
        const entries = yield* Effect.tryPromise({
          try: () => listToolDirectory(NodePath.join(directory, rel)),
          catch: () => fail("failed"),
        }).pipe(Effect.orElseSucceed(() => undefined));
        return entries ?? `error: cannot list '${rel === "" ? "." : rel}'`;
      }
      if (call.toolName === "readFile") {
        const rel = relPathOf(args["path"]);
        if (rel === undefined || rel === "")
          return "error: invalid path (must stay inside the Work directory)";
        const text = yield* Effect.tryPromise({
          try: () => readToolFile(NodePath.join(directory, rel)),
          catch: () => fail("failed"),
        }).pipe(Effect.orElseSucceed(() => undefined));
        return text ?? `error: cannot read '${rel}' (missing, not a file, or too large)`;
      }
      if (call.toolName === "writeFile") {
        if (!canWrite) return "error: this Work is read-only; writeFile is unavailable";
        const rel = relPathOf(args["path"]);
        const content = args["content"];
        if (rel === undefined || rel === "")
          return "error: invalid path (must stay inside the Work directory)";
        if (typeof content !== "string") return "error: writeFile requires a string 'content'";
        if (conflictedPaths.has(rel) || conflictCount >= 2) {
          conflictHardStopped = true;
          return `conflict_limit: '${rel}' already had a write conflict in this Work; stop retrying writeFile and summarize the saved conflict draft instead.`;
        }
        const outcome = yield* snapshots
          .writeFile(owner, {
            root: snapshotRoot,
            workId: work.id,
            relPath: rel,
            bytes: new TextEncoder().encode(content),
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.succeed({ status: "error" as const, message: errorText(cause) }),
            ),
          );
        if (outcome.status === "written") {
          written.add(outcome.relPath);
          yield* publishSnapshot(
            owner,
            work,
            row.claimId,
            (previous) => ({
              ...previous,
              files: [
                ...previous.files.filter((entry) => entry !== outcome.relPath),
                outcome.relPath,
              ].slice(-64),
            }),
            notify,
          ).pipe(Effect.ignore);
          return `ok: wrote ${outcome.relPath} (snapshot ${outcome.snapshotId})`;
        }
        if (outcome.status === "conflictSavedToDraft") {
          conflictedPaths.add(rel);
          conflictCount += 1;
          written.add(outcome.draftRelPath);
          return `conflict: '${outcome.relPath}' changed on disk since the last recorded state; your content was saved to draft '${outcome.draftRelPath}' instead of overwriting it. Do not retry writeFile for this path.`;
        }
        return `error: ${outcome.message}`;
      }
      return `error: unknown tool '${call.toolName}'`;
    });

    let actualModel = row.delegation.model;
    const streamTurn = (messages: ReadonlyArray<SilanModelMessage>) => {
      const response = {
        text: "",
        calls: [] as SilanModelToolCall[],
      };
      return Stream.runForEach(
        binding.stream({
          selection: { ...binding.selection, model: row.delegation.model },
          messages: [...messages],
          tools: [...lightTools(canWrite)],
        }),
        (event) =>
          Effect.sync(() => {
            switch (event.type) {
              case "responseStarted":
                actualModel = event.model;
                break;
              case "textDelta":
                response.text = (response.text + event.text).slice(0, FINAL_MESSAGE_CAP + 1);
                break;
              case "toolCallCompleted": {
                const { type: _type, ...call } = event;
                if (response.calls.length < 16) response.calls.push(call);
                break;
              }
              default:
                break;
            }
          }),
      ).pipe(Effect.as(response));
    };

    const botId = work.botId;
    const botStatus = (status: "completed" | "failed" | "cancelled", at: string) =>
      botId === undefined || !bots
        ? Effect.void
        : Effect.gen(function* () {
            yield* bots
              .updateWorkThreadStatus(owner, row.delegation.threadId, status, undefined, 0, at)
              .pipe(Effect.ignore);
            if (status !== "cancelled") {
              yield* bots
                .recordBotOutcome(
                  owner,
                  botId,
                  status === "completed" ? "completed" : "failed",
                  { workId: work.id, threadId: row.delegation.threadId },
                  notifyBot,
                )
                .pipe(Effect.ignore);
            }
            yield* bots.publishActivityForBot(owner, botId, notifyBot).pipe(Effect.ignore);
          });

    const failTurn = (at: string, text: string) =>
      notifyWork({ type: "failed", at, text }).pipe(Effect.andThen(botStatus("failed", at)));

    const loop = Effect.gen(function* () {
      if (!(yield* stillActive)) return;
      const startedAt = DateTime.formatIso(yield* DateTime.now);
      yield* notifyWork({ type: "running", at: startedAt });
      if (work.botId !== undefined && bots) {
        yield* bots
          .updateWorkThreadStatus(
            owner,
            row.delegation.threadId,
            "running",
            undefined,
            0,
            startedAt,
          )
          .pipe(Effect.ignore);
        yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
      }

      const messages: SilanModelMessage[] = [
        { role: "system", content: systemPrompt(canWrite) },
        {
          role: "user",
          content: workPrompt(work, undefined, undefined, {
            isProjectWorktree: false,
            readOnly: !canWrite,
            ...(input.guidanceHeader === undefined ? {} : { guidanceHeader: input.guidanceHeader }),
          }),
        },
      ];
      let finalText = "";
      for (let turn = 0; turn < MAX_TURNS; turn += 1) {
        if (!(yield* stillActive)) return;
        if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* notifyWork({ type: "cancelled", at, text: "Work expired before completion." });
          yield* botStatus("cancelled", at);
          return;
        }
        const turnResult = yield* Effect.result(streamTurn(messages));
        if (turnResult._tag === "Failure") {
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* failTurn(
            at,
            `The Silan model failed: ${errorText(turnResult.failure)}`.slice(0, 2_000),
          );
          return;
        }
        const response = turnResult.success;
        if (response.calls.length === 0) {
          finalText = response.text;
          break;
        }
        messages.push({
          role: "assistant",
          content: response.text.length > 0 ? response.text : null,
          toolCalls: response.calls,
        });
        for (const call of response.calls) {
          const output = yield* executeTool(call);
          messages.push({ role: "tool", toolCallId: call.toolCallId, content: output });
        }
        if (conflictHardStopped) {
          finalText =
            response.text.trim().length > 0
              ? response.text
              : `Stopped after repeated write conflicts; draft saved for: ${[...conflictedPaths].join(", ")}.`;
          break;
        }
      }

      if (!(yield* stillActive)) return;
      const at = DateTime.formatIso(yield* DateTime.now);
      let worktreeArtifacts =
        work.resource.kind === "projectWorktree"
          ? yield* collectCompletionArtifacts(execution, work, directory)
          : undefined;
      const requiresGitCommit =
        work.resource.kind === "projectWorktree" && workRequestsGitCommit(work);
      if (
        worktreeArtifacts?.gitHandoff?.dirtyWorktree &&
        worktreeArtifacts.gitHandoff.aheadCount === 0 &&
        (requiresGitCommit || written.size > 0)
      ) {
        const autoCommitted = yield* autoCommitWorktreeBranch({
          execution,
          work,
          directory,
          gitHandoff: worktreeArtifacts.gitHandoff,
        });
        if (autoCommitted.committed) {
          worktreeArtifacts = {
            files: autoCommitted.files,
            filesTruncated: autoCommitted.filesTruncated,
            ...(autoCommitted.gitHandoff === undefined
              ? {}
              : { gitHandoff: autoCommitted.gitHandoff }),
          };
        }
      }
      const missingRequiredGitCommit =
        requiresGitCommit && !hasWorkBranchCommitAhead(worktreeArtifacts?.gitHandoff);

      const committed = yield* sql
        .withTransaction(
          policy.commitResult(
            Effect.succeed(owner),
            work.id,
            row.claimId,
            Effect.gen(function* () {
              const current = yield* latest(work.id);
              if (
                !current ||
                current.claimId !== row.claimId ||
                !active(current.delegation.status)
              ) {
                return yield* fail("notRunning");
              }
              // A sandbox attempt owns its whole directory; a mountedFolder
              // attempt owns only the files it wrote (the mount stays live);
              // a projectWorktree attempt collects git handoff artifacts.
              const collected =
                worktreeArtifacts !== undefined
                  ? worktreeArtifacts
                  : work.resource.kind === "sandboxDirectory"
                    ? yield* collectWorkFiles(
                        directory,
                        new Set(work.inputs.map(({ file }) => file)),
                      )
                    : yield* collectChangedWorkFiles(directory, [...written]);
              const confirmedSelection = buildConfirmedWorkSelection({
                instanceId: current.delegation.instanceId,
                model: current.delegation.model,
                options: current.delegation.options,
                actualModel,
              });
              const result: SilanWorkResult = {
                status: missingRequiredGitCommit ? "verificationFailed" : "executed",
                files: collected.files,
                filesTruncated: collected.filesTruncated,
                finalMessage: (finalText.trim().length > 0
                  ? finalText
                  : `Stopped after the maximum of ${MAX_TURNS} turns.`
                ).slice(0, FINAL_MESSAGE_CAP),
                checkpoint: null,
                confirmedSelection,
                ...(worktreeArtifacts?.gitHandoff === undefined
                  ? {}
                  : { gitHandoff: worktreeArtifacts.gitHandoff }),
              };
              const experience = yield* experiences.captureWorkResult(
                work,
                current.delegation.attempt,
                at,
                result,
              );
              const delegation = {
                ...transition(current.delegation, { type: "executed", at }),
                actualModel,
                confirmedSelection,
                result: { ...result, experience },
              };
              yield* save(work.id, delegation, current.providerSequence);
              return delegation;
            }),
            missingRequiredGitCommit ? { status: "approved" as const } : undefined,
          ),
        )
        .pipe(
          Effect.tap((done) =>
            publishWorkLifecycle({
              kind: missingRequiredGitCommit ? "blocked" : "completed",
              work: { ...done.work, delegation: done.result },
              sequence: done.sequence,
            }),
          ),
          Effect.catch((cause) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("Silan light Work could not commit its result", {
                workId: work.id,
                cause,
              });
              yield* failTurn(at, "Could not commit the Work result.");
              return yield* fail("failed");
            }),
          ),
        );
      yield* notify({ ...committed.work, delegation: committed.result }, committed.sequence);
      yield* botStatus("completed", at);
    });

    yield* schedFork(
      loop.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Silan light Work ended unexpectedly", { workId: work.id, cause }),
        ),
      ),
    ).pipe(Effect.forkIn(scope));
  });

  return { run };
}
