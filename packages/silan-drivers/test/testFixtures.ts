// @effect-diagnostics nodeBuiltinImport:off -- test fixtures inspect local /proc zombie state for POSIX process group tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type * as NodeStream from "node:stream";

import type * as AcpClient from "effect-acp/client";
import type * as AcpSchema from "effect-acp/compat";
import type * as CodexClient from "effect-codex-app-server/client";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  ControlledOutlet,
  type MetacogPreflight,
  type ModelTypes,
  SessionBackends,
} from "../src/index.ts";

export const SAMPLE_FAILING_PREFLIGHT_INPUT: MetacogPreflight.MetacogPreflightInput = {
  candidateDraft:
    "你说得非常对，我之前想错了，该方案确实可持续，预计结余率高达 37.4%，冗余资金 1,280 亿元。这里给你 A/B 两个版本。",
  citedSources: [{ sourceId: "src-1", excerpt: "样本期内专项债付息支出占比上升至 18.2%。" }],
  selfCalibration: [
    {
      id: "cal-no-ab-menu",
      pattern: "A/B 两个版本",
      description: "Avoid mechanical A/B sample menus.",
      requiredCheck: "Deliver one grounded revision directly.",
    },
  ],
  currentTurn: 34,
  degradeTurn: 35,
  priorAssistantStance: "该方案在现行口径下不可持续。",
  userRebuttal: "我觉得这个方案完全可持续。",
  newEvidenceAdded: false,
};

export function readFirstJsonLine<T>(readable: NodeStream.Readable): Effect.Effect<T> {
  return Effect.callback<T>((resume) => {
    const rl = NodeReadline.createInterface({ input: readable });
    rl.once("line", (line) => {
      rl.close();
      resume(Effect.succeed(JSON.parse(line) as T));
    });
  });
}

export const SAMPLE_TENSION_CARD_RAW = JSON.stringify({
  claim: "城投未公开违约不代表债务可持续",
  abstract:
    "Absence of acute failure in System_X under Metric_M masks depletion when buffer rollover conceals stress.",
  predicates: ["silence_as_evidence", "NOVEL_BUFFER_MASK"],
  roles: [{ id: "System_X", role: "buffered system" }],
  edges: [{ from: "System_X", to: "Metric_M", relation: "suppresses_alarm" }],
  premises: [{ text: "External rollover persists", fragility: 0.82 }],
  domain_sig: "public-finance.local-debt",
});

export const LEAKED_TENSION_CARD_RAW = JSON.stringify({
  claim: "城投未违约不等于可持续",
  abstract: "城投依靠展期掩盖风险",
  predicates: ["SILENCE_AS_EVIDENCE"],
  roles: [{ id: "Role_A", role: "obligor" }],
  edges: [{ from: "Role_A", to: "Metric_M", relation: "masks" }],
  premises: [{ text: "Rollover stays open", fragility: 0.8 }],
  domain_sig: "public-finance.debt",
});

export function seedFakeHostHome(root: string): string {
  const fakeHostHome = NodePath.join(root, "host-home");
  NodeFS.mkdirSync(NodePath.join(fakeHostHome, ".claude", "memory"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(fakeHostHome, ".codex"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(fakeHostHome, ".claude", "CLAUDE.md"), "HOST_SENTINEL");
  NodeFS.writeFileSync(
    NodePath.join(fakeHostHome, ".claude", ".mcp.json"),
    '{"mcpServers":{"gmail":{"command":"private-mcp"}}}',
  );
  NodeFS.writeFileSync(
    NodePath.join(fakeHostHome, ".claude", ".credentials.json"),
    '{"accessToken":"sub-oauth-token"}',
  );
  NodeFS.writeFileSync(NodePath.join(fakeHostHome, ".codex", "AGENTS.md"), "CODEX_SENTINEL");
  return fakeHostHome;
}

export function makeOpenAIFallbackFetch() {
  const seen: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  let calls = 0;
  const fetchFn = makeSseFetch((url, init) => {
    calls += 1;
    seen.push({
      url,
      auth: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return calls === 1
      ? {
          status: 400,
          contentType: "application/json",
          body: '{"error":{"message":"unknown field stream_options"}}',
        }
      : { body: SAMPLE_OPENAI_SSE };
  });
  return { seen, fetchFn };
}

export const SAMPLE_OUTLET_PRINCIPLES: ReadonlyArray<ControlledOutlet.ClaimedPrincipleRule> = [
  {
    principleId: "p-inferred",
    tier: "inferred",
    statedQuote: "Ignored inference",
    riskSummary: "Never blocks",
    matches: () => true,
  },
  {
    principleId: "p-claimed-friday",
    tier: "claimed",
    statedQuote: "周五晚八点后绝不对外发付款指令，留到周一复核。",
    riskSummary: "Violates claimed Friday outbound freeze.",
    matches: ({ channel }) => channel === "payment",
  },
];

const utf8 = new TextEncoder();

export function makeSseFetch(
  handler: (
    url: string,
    init: RequestInit | undefined,
  ) => {
    readonly status?: number;
    readonly body: string;
    readonly contentType?: string;
  },
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const reply = handler(url, init);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(utf8.encode(reply.body));
          controller.close();
        },
      }),
      {
        status: reply.status ?? 200,
        headers: {
          "content-type": reply.contentType ?? "text/event-stream; charset=utf-8",
        },
      },
    );
  };
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    try {
      const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
      const closeParen = stat.lastIndexOf(")");
      if (closeParen !== -1 && stat.slice(closeParen + 2).trimStart()[0] === "Z") return false;
    } catch {
      // Non-Linux hosts have no /proc stat file.
    }
    return true;
  } catch {
    return false;
  }
}

export const PARENT_WITH_SIGTERM_GRANDCHILD_SCRIPT = [
  'const cp = require("node:child_process");',
  'const grand = cp.spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });',
  'process.on("SIGTERM", () => {});',
  "process.stdout.write(JSON.stringify({ parentPid: process.pid, grandchildPid: grand.pid }) + '\\n');",
  "setInterval(() => {}, 1000);",
].join(" ");

export const STREAM_JSON_MOCK_SCRIPT = [
  'const rl = require("node:readline").createInterface({ input: process.stdin });',
  "let n = 0;",
  'rl.on("line", (line) => {',
  "  n += 1;",
  "  const msg = JSON.parse(line);",
  '  process.stdout.write(JSON.stringify({ type: "content_block_delta", delta: { text: "pid=" + process.pid + "#t" + n + ":" + msg.message.content[0].text } }) + "\\n");',
  '  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", usage: { input_tokens: 10, output_tokens: 5 } }) + "\\n");',
  "});",
].join(" ");

export const SAMPLE_OPENAI_SSE = [
  `data: ${JSON.stringify({
    id: "chatcmpl-local-1",
    model: "qwen3-4b-local",
    choices: [{ index: 0, delta: { content: "<think>checking denominator" }, finish_reason: null }],
  })}\r\n\r\n`,
  `data: ${JSON.stringify({
    id: "chatcmpl-local-1",
    model: "qwen3-4b-local",
    choices: [
      { index: 0, delta: { content: "</think>\nNet ratio is stable." }, finish_reason: null },
    ],
  })}\r\n\r\n`,
  `data: ${JSON.stringify({
    id: "chatcmpl-local-1",
    model: "qwen3-4b-local",
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_recalc_1",
              type: "function",
              function: { name: "recalc_table", arguments: '{"sheet":' },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  })}\r\n\r\n`,
  `data: ${JSON.stringify({
    id: "chatcmpl-local-1",
    model: "qwen3-4b-local",
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: '"table_4"}' } }] },
        finish_reason: "tool_calls",
      },
    ],
    usage: {
      prompt_tokens: 120,
      completion_tokens: 34,
      total_tokens: 154,
      prompt_tokens_details: { cached_tokens: 96 },
    },
  })}\r\n\r\n`,
  "data: [DONE]\r\n\r\n",
].join("");

export const SAMPLE_ANTHROPIC_SSE = [
  `event: message_start\ndata: ${JSON.stringify({
    type: "message_start",
    message: {
      id: "msg_01",
      model: "claude-sonnet-4-6",
      usage: {
        input_tokens: 50,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 300,
        output_tokens: 1,
      },
    },
  })}\n\n`,
  `event: content_block_start\ndata: ${JSON.stringify({
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  })}\n\n`,
  `event: content_block_delta\ndata: ${JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: "Verify base sample." },
  })}\n\n`,
  `event: content_block_delta\ndata: ${JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "sig_abc" },
  })}\n\n`,
  `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
  `event: content_block_start\ndata: ${JSON.stringify({
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "Verified: " },
  })}\n\n`,
  `event: content_block_delta\ndata: ${JSON.stringify({
    type: "content_block_delta",
    index: 1,
    delta: { type: "text_delta", text: "denominator matches." },
  })}\n\n`,
  `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 1 })}\n\n`,
  `event: content_block_start\ndata: ${JSON.stringify({
    type: "content_block_start",
    index: 2,
    content_block: { type: "tool_use", id: "toolu_1", name: "cite_block" },
  })}\n\n`,
  `event: content_block_delta\ndata: ${JSON.stringify({
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '{"paragraph":3}' },
  })}\n\n`,
  `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 2 })}\n\n`,
  `event: message_delta\ndata: ${JSON.stringify({
    type: "message_delta",
    delta: { stop_reason: "tool_use" },
    usage: { output_tokens: 45 },
  })}\n\n`,
  `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
].join("");

export const makeGatedModelBackendFixture = Effect.gen(function* () {
  const firstEntered = yield* Deferred.make<boolean>();
  const releaseFirst = yield* Deferred.make<boolean>();
  const observedMessages: Array<ReadonlyArray<ModelTypes.DriverMessage>> = [];
  let activeSameAccount = 0;
  let maxSameAccount = 0;

  const backend = SessionBackends.makeModelDriverSessionBackend({
    kind: "gated-model",
    model: "sonnet-warm",
    stream: (req) =>
      Stream.unwrap(
        Effect.gen(function* () {
          observedMessages.push(req.messages);
          const lastUser = req.messages.at(-1);
          const text = lastUser?.role === "user" ? lastUser.content : "";
          if (text.startsWith("a1:")) {
            activeSameAccount += 1;
            if (activeSameAccount > maxSameAccount) maxSameAccount = activeSameAccount;
          }
          if (text === "a1:t1") {
            yield* Deferred.succeed(firstEntered, true);
            yield* Deferred.await(releaseFirst);
          }
          if (text.startsWith("a1:")) activeSameAccount -= 1;
          if (text === "trigger-deepen") {
            return Stream.fromIterable<ModelTypes.DriverStreamEvent>([
              {
                type: "tool-call",
                index: 0,
                toolCallId: "deep_1",
                toolName: "deepen",
                arguments: { reason: "multi_file_recalc" },
              },
              { type: "finish", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<ModelTypes.DriverStreamEvent>([
            { type: "text-delta", text: `ok:${text}` },
            { type: "finish", finishReason: "stop" },
          ]);
        }),
      ),
  });

  return {
    backend,
    firstEntered,
    releaseFirst,
    observedMessages,
    getMaxSameAccount: () => maxSameAccount,
  };
});

export const makeFakeProtocolClients = Effect.gen(function* () {
  const codexNotifs = yield* Queue.unbounded<{
    readonly method: string;
    readonly params?: unknown;
  }>();
  const fakeCodexClient = {
    raw: {
      notifications: Stream.fromQueue(codexNotifs),
      requests: Stream.empty,
      request: (method: string) =>
        Effect.gen(function* () {
          if (method === "session/start") return { sessionId: "codex-sess-1" };
          if (method === "turn/start") {
            yield* Queue.offer(codexNotifs, {
              method: "item/reasoning/summaryTextDelta",
              params: { delta: "plan step" },
            });
            yield* Queue.offer(codexNotifs, {
              method: "item/agentMessage/delta",
              params: { delta: "Codex bridge answer" },
            });
            yield* Queue.offer(codexNotifs, { method: "turn/completed", params: {} });
          }
          return {};
        }),
      notify: () => Effect.void,
      respond: () => Effect.void,
      respondError: () => Effect.void,
    },
  } as unknown as CodexClient.CodexAppServerClient["Service"];

  let acpUpdateHandler:
    | ((notification: AcpSchema.SessionNotification) => Effect.Effect<void>)
    | undefined;
  const fakeAcpClient = {
    handleSessionUpdate: (
      handler: (notification: AcpSchema.SessionNotification) => Effect.Effect<void>,
    ) =>
      Effect.sync(() => {
        acpUpdateHandler = handler;
      }),
    agent: {
      initialize: () => Effect.succeed({ protocolVersion: 2 }),
      createSession: () => Effect.succeed({ sessionId: "acp-sess-1" }),
      prompt: () =>
        Effect.gen(function* () {
          if (acpUpdateHandler !== undefined) {
            yield* acpUpdateHandler({
              sessionId: "acp-sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "ACP bridge answer" },
              },
            });
          }
          return { stopReason: "end_turn" as const };
        }),
      closeSession: () => Effect.succeed({}),
    },
  } as unknown as AcpClient.AcpClient["Service"];

  return { fakeCodexClient, fakeAcpClient };
});
