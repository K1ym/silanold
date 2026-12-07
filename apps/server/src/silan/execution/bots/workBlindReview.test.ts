import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import { runHostGit } from "../workHostGateRunner.ts";
import {
  formatFindingsAsReworkPrompt,
  isBlindReviewReceiptFresh,
  makeWorkBlindReview,
  type ReviewSeatExecutor,
  type WorkReviewCandidate,
  type WorkBlindReviewReceipt,
} from "./workBlindReview.ts";

const makeCandidate = Effect.fn("WorkBlindReviewTest.makeCandidate")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "work-review-test-" });
  const git = (...args: string[]) => runHostGit(workspaceRoot, args);
  const commit = (message: string) =>
    git(
      "-c",
      "user.name=Reviewer",
      "-c",
      "user.email=review@example.test",
      "commit",
      "-qm",
      message,
    );
  yield* git("init", "-q");
  const file = path.join(workspaceRoot, "fee.ts");
  yield* fs.writeFileString(file, "export const fee = 1;\n");
  yield* git("add", ".");
  yield* commit("base");
  const baseCommit = (yield* git("rev-parse", "HEAD")).trim();
  yield* fs.writeFileString(file, "export const fee = -1; // candidateSecret\n");
  yield* git("add", ".");
  yield* commit("candidate");
  const headCommit = (yield* git("rev-parse", "HEAD")).trim();
  yield* fs.writeFileString(file, "export const fee = 99; // next commit\n");
  yield* git("add", ".");
  yield* commit("later");
  const latest = (yield* git("rev-parse", "HEAD")).trim();
  return {
    candidate: {
      workId: "verify-fee",
      attempt: 2,
      workspaceRoot,
      mountId: "app",
      targetBranch: "main",
      baseCommit,
      headCommit,
      goal: "Change the fee safely",
      acceptanceCriteria: ["Charges must be positive"],
    } satisfies WorkReviewCandidate,
    latest,
  };
});

const call = (
  toolCallId: string,
  toolName: string,
  args: Record<string, string | number>,
): SilanModelStreamEvent => ({
  type: "toolCallCompleted",
  index: 0,
  toolCallId,
  toolName,
  arguments: args,
});

const negativeFee = {
  severity: "blocking",
  file: "fee.ts",
  lineStart: 1,
  lineEnd: 1,
  claim: "The amount can be negative",
  evidence: "The exported fee is -1",
};

function reviewer(
  seatId: string,
  process: (request: SilanModelRequest) => Stream.Stream<SilanModelStreamEvent, SilanModelError>,
): ReviewSeatExecutor {
  return {
    seatId,
    model: `model-${seatId}`,
    reasoningEffort: "high",
    options: { maxTokens: 1_200 },
    binding: {
      selection: { instanceId: ProviderInstanceId.make(seatId), model: "fallback" },
      stream: process,
    },
  };
}

describe("Work blind review", () => {
  it.live("seals parallel seats, reads a pinned Git tree, and resumes either checkpoint", () =>
    Effect.gen(function* () {
      const { candidate: original, latest } = yield* makeCandidate();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "review-checkout-" });
      const candidate = { ...original, workspaceRoot: path.join(temp, "checkout") };
      const moved = path.join(temp, "moved");
      const git = (...args: string[]) => runHostGit(original.workspaceRoot, args);
      yield* git("worktree", "add", "--detach", candidate.workspaceRoot, latest);
      const sealed: string[] = [];
      let round2Calls = 0;
      const seats = ["codex", "gemini"].map((seatId) =>
        reviewer(seatId, (request) => {
          expect(request.selection).toEqual({ instanceId: seatId, model: `model-${seatId}` });
          expect(request).toMatchObject({ reasoningEffort: "high", maxTokens: 1_200 });
          const prompt = request.messages[1]?.content ?? "";
          const tools = request.messages.filter((message) => message.role === "tool");
          if (prompt.includes('"peers"')) {
            expect(sealed).toEqual(expect.arrayContaining(["codex", "gemini"]));
            expect(prompt).toContain('"id":"1:codex:1"');
            if (tools.length === 0) {
              round2Calls++;
              return Stream.make(
                call("cross", "readCandidateFile", { path: "fee.ts", startLine: 1, endLine: 1 }),
              );
            }
            expect(tools[0]?.content).toContain("1: export const fee = -1;");
            return Stream.make({
              type: "textDelta",
              text: JSON.stringify({
                summary: "Confirmed the candidate value",
                findings: [],
                critiques:
                  seatId === "gemini"
                    ? [{ findingId: "1:codex:1", stance: "agree", evidence: "fee.ts:1 exports -1" }]
                    : [],
              }),
            });
          }

          expect(prompt).not.toContain("The amount can be negative");
          expect(request.tools?.map((tool) => tool.name)).toEqual([
            "readCandidateDiff",
            "readCandidateFile",
            "searchCandidateCode",
          ]);
          if (tools.length === 0)
            return Stream.make(call("patch", "readCandidateDiff", { path: "fee.ts" }));
          if (tools.length === 1) {
            expect(tools[0]?.content).toContain("@@ -1 +1 @@");
            expect(tools[0]?.content).toContain("+export const fee = -1;");
            return Stream.make(
              call("file", "readCandidateFile", { path: "fee.ts", startLine: 1, endLine: 1 }),
            );
          }
          if (tools.length === 2)
            return Stream.make(
              call("search", "searchCandidateCode", { pattern: "export const fee" }),
            );
          expect(tools[1]?.content).toContain("1: export const fee = -1;");
          expect(tools[2]?.content).toContain(
            `${candidate.headCommit}:fee.ts:1:export const fee = -1;`,
          );
          expect(JSON.stringify(tools)).not.toContain("candidateSecret");
          expect(JSON.stringify(tools)).not.toContain("next commit");
          sealed.push(seatId);
          return Stream.make(
            { type: "responseStarted", model: `actual-${seatId}` },
            {
              type: "textDelta",
              text: JSON.stringify({
                summary: `${seatId} review`,
                findings: seatId === "codex" ? [negativeFee] : [],
              }),
            },
          );
        }),
      );

      const review = makeWorkBlindReview().review;
      const checkpoints: Parameters<
        NonNullable<Parameters<typeof review>[0]["saveCheckpoint"]>
      >[0][] = [];
      const input = {
        candidate,
        seats,
        redactText: (text: string) => text.replaceAll("candidateSecret", "[redacted]"),
      };
      const receipt: WorkBlindReviewReceipt = yield* review({
        ...input,
        saveCheckpoint: (state) =>
          Effect.gen(function* () {
            checkpoints.push(state);
            if (!state.round2) yield* git("worktree", "move", candidate.workspaceRoot, moved);
          }),
      });
      expect(receipt).toMatchObject({
        workId: candidate.workId,
        attempt: candidate.attempt,
        baseCommit: candidate.baseCommit,
        headCommit: candidate.headCommit,
        verdict: "changes_requested",
        blockingFindings: [{ ...negativeFee, id: "1:codex:1" }],
      });
      expect(
        receipt.round1.map((seat) => [
          seat.coverageStatus,
          seat.toolCalls,
          seat.reportedModels.at(-1),
        ]),
      ).toEqual([
        ["complete", 3, "actual-codex"],
        ["complete", 3, "actual-gemini"],
      ]);
      expect(receipt.round2[1]?.critiques).toMatchObject([
        { stance: "agree", findingId: "1:codex:1" },
      ]);
      expect(formatFindingsAsReworkPrompt(receipt)).toContain(
        "fee.ts:1-1 The amount can be negative",
      );
      expect(isBlindReviewReceiptFresh(receipt, candidate.headCommit)).toBe(true);
      expect(isBlindReviewReceiptFresh(receipt, latest)).toBe(false);

      yield* git("worktree", "move", moved, candidate.workspaceRoot);
      const [afterRound1, afterRound2] = checkpoints;
      expect(afterRound1?.round2).toBeUndefined();
      expect(yield* review({ ...input, resume: afterRound1! })).toEqual(receipt);
      expect(yield* review({ ...input, resume: afterRound2! })).toEqual(receipt);
      expect(sealed).toHaveLength(2);
      expect(round2Calls).toBe(4);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("withholds approval when coverage is partial or every seat abstains", () =>
    Effect.gen(function* () {
      const { candidate } = yield* makeCandidate();
      const available = reviewer("available", () =>
        Stream.make({
          type: "textDelta",
          text: '{"summary":"Looks fine","findings":[]}',
        }),
      );
      const unavailable = reviewer("unavailable", () =>
        Stream.fail(new SilanModelError({ reason: "unconfigured" })),
      );
      const invalid = reviewer("invalid", () => Stream.make({ type: "textDelta", text: "{}" }));
      const review = makeWorkBlindReview().review;
      const partial = yield* review({ candidate, seats: [available, unavailable] });
      expect(partial.verdict).toBe("needs_owner_decision");
      expect(partial.round1.map((seat) => seat.coverageStatus)).toEqual([
        "partial_diff",
        "seat_abstained",
      ]);
      expect(partial.round2.map((seat) => seat.seatId)).toEqual(["available"]);
      const empty = yield* review({ candidate, seats: [unavailable, invalid] });
      expect(empty.verdict).toBe("needs_owner_decision");
      expect(empty.round2).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live("paginates the patch with exact line offsets and stops at the per-seat read limit", () =>
    Effect.gen(function* () {
      const { candidate } = yield* makeCandidate();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = (...args: string[]) => runHostGit(candidate.workspaceRoot, args);
      const lines = Array.from(
        { length: 25 },
        (_, index) => `// row ${index + 1} ${"a".repeat(5_000)}`,
      );
      yield* fs.writeFileString(
        path.join(candidate.workspaceRoot, "long.ts"),
        lines.join("\n") + "\n",
      );
      yield* git("add", ".");
      yield* git(
        "-c",
        "user.name=Reviewer",
        "-c",
        "user.email=review@example.test",
        "commit",
        "-qm",
        "long patch",
      );
      const headCommit = (yield* git("rev-parse", "HEAD")).trim();
      const seats = ["first", "second"].map((id) =>
        reviewer(id, (request) => {
          const complete = Stream.make({
            type: "textDelta" as const,
            text: '{"summary":"Reviewed","findings":[]}',
          });
          if (request.messages[1]?.content?.includes('"peers"')) return complete;
          const tools = request.messages.filter((message) => message.role === "tool");
          const last = tools.at(-1);
          if (!last) return Stream.make(call("page-1", "readCandidateDiff", { path: "long.ts" }));
          const page = JSON.parse(last.content) as {
            nextCursor: string;
            newLine: number | null;
            patch: string;
          };
          if (tools.length === 2) {
            expect(page.newLine).toBe(3);
            expect(page.patch).toContain("+// row 3");
          }
          if (tools.length === 6) {
            expect(request.tools).toEqual([]);
            expect(page.nextCursor).toBeTruthy();
            return complete;
          }
          return Stream.make(
            call(`page-${tools.length + 1}`, "readCandidateDiff", {
              path: "long.ts",
              cursor: page.nextCursor,
            }),
          );
        }),
      );
      const receipt = yield* makeWorkBlindReview().review({
        candidate: { ...candidate, headCommit },
        seats,
      });
      expect(receipt.verdict).toBe("needs_owner_decision");
      expect(receipt.round1.map((seat) => [seat.coverageStatus, seat.diffPagesRead])).toEqual([
        ["partial_diff", 6],
        ["partial_diff", 6],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
