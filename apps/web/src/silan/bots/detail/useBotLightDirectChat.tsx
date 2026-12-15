import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  emptySilanState,
  hasSilanErrorTag,
  type SilanState,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import { randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { extractBotCommandErrorMessage, silanBots } from "../botOperations";
import { deriveBotAvatarRingState } from "../botState.logic";
import { SilanBotAvatar } from "../SilanBotAvatar";

const emptySilanStateAtom = Atom.make<SilanState>(emptySilanState);
const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyRunTextAtom = Atom.make<string>("");

export function useBotLightDirectChat({
  environmentId,
  bot,
  enabled,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly bot: SilanBotRosterEntry | null;
  readonly enabled?: boolean;
}) {
  const gt = useGT();
  const isLightBot =
    environmentId !== null && bot !== null && (enabled ?? bot.defaultRunner.kind === "silanModel");
  const [ensuredConvByBot, setEnsuredConvByBot] = useState<{
    readonly botId: string;
    readonly conversationId: SilanConversationId;
  } | null>(null);

  const directConversationId: SilanConversationId | null = isLightBot
    ? (bot.directConversationId ??
      (ensuredConvByBot?.botId === bot.id ? ensuredConvByBot.conversationId : null))
    : null;

  const silanState = useAtomValue(
    isLightBot ? silan.stateAtom(environmentId) : emptySilanStateAtom,
  );
  useEnvironmentQuery(
    isLightBot && directConversationId
      ? silan.detailAtom(environmentId, directConversationId)
      : null,
  );
  const runs = useAtomValue(
    isLightBot && directConversationId
      ? silan.runs(environmentId)(directConversationId)
      : emptyRunsAtom,
  );

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const stopRun = useAtomCommand(silan.stopRun, { reportFailure: false });

  const detail = directConversationId ? silanState.details.get(directConversationId) : undefined;
  const messages: ReadonlyArray<SilanConversationMessage> = detail?.messages ?? [];

  let activeRun: SilanRunSummary | null = null;
  for (const run of runs.values()) {
    if (run.status === "queued" || run.status === "running") {
      activeRun = run;
    }
  }

  const sendMessage = async (trimmedText: string): Promise<string | null> => {
    if (!environmentId || !bot || !isLightBot) return null;
    let targetConversationId = directConversationId;
    let expectedRevision = detail?.conversation?.revision ?? SilanRevision.make(1);

    if (!targetConversationId) {
      const ensured = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "ensureDirectConversation",
            botId: bot.id,
            expectedRevision: bot.revision,
          },
        },
      });
      const ensureErr = extractBotCommandErrorMessage(ensured, gt);
      if (ensureErr !== null) return ensureErr;
      if (!AsyncResult.isSuccess(ensured) || !ensured.value.bot.directConversationId) {
        return gt("Could not open a direct conversation with this Bot.");
      }
      targetConversationId = ensured.value.bot.directConversationId;
      expectedRevision = SilanRevision.make(1);
      setEnsuredConvByBot({ botId: bot.id, conversationId: targetConversationId });
    }

    const res = await appendUserMessage({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: targetConversationId,
        expectedRevision,
        content: trimmedText,
        runRequest: { materials: [] },
      },
    });
    if (AsyncResult.isSuccess(res)) {
      return null;
    }
    const failure = squashAtomCommandFailure(res);
    if (
      hasSilanErrorTag(failure, "SilanRunRequestError") &&
      typeof failure === "object" &&
      failure !== null &&
      "reason" in failure &&
      failure.reason === "unconfigured"
    ) {
      return gt("Silan model is not configured yet. Configure it in Settings first.");
    }
    return gt("Could not send the message to this Bot.");
  };

  const stopActiveRun = async (): Promise<void> => {
    if (!environmentId || !directConversationId || !activeRun) return;
    await stopRun({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: directConversationId,
        runId: activeRun.id,
      },
    });
  };

  return {
    isLightBot,
    directConversationId,
    messages,
    runs,
    activeRun,
    sendMessage,
    stopActiveRun,
  };
}

function BotLightDirectReplyRow({
  environmentId,
  conversationId,
  bot,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly bot: SilanBotRosterEntry;
  readonly run: SilanRunSummary;
}) {
  const gt = useGT();
  const isStreaming = run.status === "queued" || run.status === "running";
  const text = useAtomValue(
    conversationId ? silan.runText(environmentId)(conversationId)(run.id) : emptyRunTextAtom,
  );
  return (
    <div className="flex max-w-160 items-start gap-2.5">
      <SilanBotAvatar
        seed={bot.avatar.seed}
        state={isStreaming ? "thinking" : deriveBotAvatarRingState(bot)}
        size={24}
        alt={bot.name}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        {text ? (
          <div data-silan-prose="" className="text-foreground">
            <ChatMarkdown text={text} cwd={undefined} />
          </div>
        ) : isStreaming ? (
          <p className="text-xs text-muted-foreground">{gt("Thinking…")}</p>
        ) : run.status === "failed" ? (
          <p className="text-xs text-destructive">{gt("Could not finish this reply.")}</p>
        ) : null}
      </div>
    </div>
  );
}

export function BotLightDirectMessagesView({
  environmentId,
  conversationId,
  bot,
  messages,
  runs,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly bot: SilanBotRosterEntry;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly runs: ReadonlyMap<SilanMessageId, SilanRunSummary>;
}) {
  const gt = useGT();
  if (messages.length === 0) {
    return (
      <p className="py-2 text-xs text-muted-foreground">
        {gt("Send a message below to chat directly with {name}.", { name: bot.name })}
      </p>
    );
  }

  return (
    <div data-testid="bot-light-direct-messages" className="flex flex-col gap-5">
      {messages.map((message) => {
        const run = runs.get(message.id);
        return (
          <div key={message.id} className="flex flex-col gap-4">
            <div
              data-silan-bot-mist=""
              data-silan-prose=""
              className="ml-auto max-w-130 rounded-xl px-3.5 py-2 text-foreground"
            >
              <p className="whitespace-pre-wrap">{message.content}</p>
            </div>
            {run ? (
              <BotLightDirectReplyRow
                environmentId={environmentId}
                conversationId={conversationId}
                bot={bot}
                run={run}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
