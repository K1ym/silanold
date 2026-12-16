import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBlindReview,
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { AsyncResult } from "effect/reactivity";
import { useLocale } from "gt-react";
import { GitCommitHorizontalIcon, LockIcon, XIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import { SilanDeltaRangePlot } from "../../../components/silan/viz";
import { Button } from "../../../components/ui/button";
import { cn, randomUUID } from "../../../lib/utils";
import { useAtomCommand } from "../../../state/use-atom-command";
import { silanBots } from "../botOperations";
import { SilanBotAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";
import {
  buildBlindReviewMatrixRows,
  buildBlindReviewPipelineSteps,
  seatOrdinalLabel,
  type BlindReviewTone,
} from "./blindReview.logic";
import { StartBlindReviewDialog } from "./StartBlindReviewDialog";

export { StartBlindReviewDialog };

const BLIND_CARD_COPY = {
  moderatorSilan: { zh: "Silan", en: "Silan" },
  statusRound1: { zh: "第 1 轮 · 各自先看", en: "Round 1 · Sealed independent review" },
  statusRound2: { zh: "第 2 轮 · 互相核对", en: "Round 2 · Unsealed cross-critique" },
  statusSynthesizing: { zh: "正在汇总各方意见", en: "Moderator synthesizing verdict" },
  statusConcluded: { zh: "交叉审阅已完成", en: "2-round blind review concluded" },
  statusCancelled: { zh: "已取消", en: "Cancelled" },
  cancelReview: { zh: "取消审阅", en: "Cancel" },
  cancelError: { zh: "取消审阅失败，请重试。", en: "Could not cancel blind review." },
  decideError: { zh: "保存决定失败，请重试。", en: "Could not record owner decision." },
  linkedWorkPrefix: { zh: "关联任务", en: "Linked work" },
  step1Active: { zh: "第 1 轮各自独立看", en: "Round 1 sealed submit" },
  step1Done: { zh: "第 1 轮全部交卷", en: "Round 1 sealed" },
  step2Wait: { zh: "等大家看完后一起公开", en: "Unseals once all submit" },
  step2Active: { zh: "第 2 轮互相核对分歧", en: "Round 2 cross-critique" },
  step3Wait: { zh: "等待汇总结论", en: "Verdict pending" },
  step3Active: { zh: "汇总结论", en: "Synthesis & verdict" },
  specialistsHeading: { zh: "参与审阅的成员", en: "Specialist seats & review details" },
  specialistsHint: { zh: "点击任一成员查看两轮意见", en: "Click a seat to inspect evaluations" },
  seatPrefix: { zh: "成员 ", en: "Seat " },
  r1SubmittedSealed: { zh: "已交卷（暂不公开）", en: "Sealed" },
  r1SubmittedUnsealed: { zh: "已公开", en: "Unsealed" },
  abstained: { zh: "未发表意见", en: "Abstained" },
  r1Evaluating: { zh: "正在看…", en: "Evaluating…" },
  r1SealedHint: {
    zh: "已交卷，等所有成员看完后一起公开，避免互相跟风。",
    en: "Opinion sealed until all seats submit.",
  },
  r1IsolatingHint: {
    zh: "正在独立查看内容，提交前彼此看不到对方的意见…",
    en: "Reviewing independently in isolation…",
  },
  r2Label: { zh: "第 2 轮互相核对", en: "Round 2 cross-critique" },
  r1Label: { zh: "第 1 轮各自判断", en: "Round 1 evaluation" },
  r2Submitted: { zh: "已核对", en: "Critiqued" },
  r2Critiquing: { zh: "互相核对中…", en: "Critiquing…" },
  r2PendingHint: {
    zh: "正在对照大家的第 1 轮意见核对事实与遗漏…",
    en: "Cross-checking all unsealed Round 1 evaluations…",
  },
  expandOpen: { zh: "收起", en: "Hide details" },
  expandClosed: { zh: "查看意见", en: "Details" },
  matrixHeading: { zh: "两轮意见对比", en: "Stance convergence matrix" },
  colFacet: { zh: "关注点", en: "Review facet" },
  colR1: { zh: "第 1 轮各自判断", en: "Round 1 sealed stance" },
  colR2: { zh: "第 2 轮核对变化", en: "Round 2 cross-critique" },
  colVerdict: { zh: "结论", en: "Verdict" },
  sealedFacetTitle: { zh: "审阅内容", en: "Review subject" },
  sealedR1Hint: {
    zh: "大家交齐前暂不公开",
    en: "Sealed hash locked · hidden across seats",
  },
  sealedR2Hint: { zh: "交齐后开始互相核对", en: "Unseals after all seats submit" },
  sealedVerdict: { zh: "等待交齐", en: "Sealed" },
  stanceAligned: { zh: "没问题", en: "Aligned" },
  stanceConcern: { zh: "留意", en: "Concern" },
  stanceBlocking: { zh: "要改", en: "Must fix" },
  stanceAbstained: { zh: "跳过", en: "Abstained" },
  stancePending: { zh: "在看", en: "Reviewing" },
  r2ConsensusNote: { zh: "互相核对后意见一致", en: "Confirmed across cross-critique" },
  r2ResolvedNote: { zh: "第 2 轮确认后已无问题", en: "Concern resolved in Round 2" },
  r2CritiquePending: { zh: "正在互相核对", en: "Cross-critique in progress" },
  verdictConsensus: { zh: "意见一致", en: "Consensus" },
  verdictResolved: { zh: "核对通过", en: "Resolved" },
  verdictNeedsDecision: { zh: "等你决定", en: "Needs decision" },
  verdictDecided: { zh: "已决定", en: "Decided" },
  verdictCritiqued: { zh: "已核对", en: "Critiqued" },
  verdictInProgress: { zh: "核对中", en: "In progress" },
  verdictSuffix: { zh: "汇总结论", en: "synthesis & verdict" },
  consensusHeading: { zh: "大家都同意的地方", en: "Consensus" },
  resolvedHeading: { zh: "核对后无需担心的点", en: "Resolved false risks" },
  ownerDecisionHeading: {
    zh: "需要你定一下的地方",
    en: "Trade-off awaiting your decision",
  },
  ownerDecidedBadge: { zh: "已决定", en: "Decided" },
  chosenBtn: { zh: "已选这项", en: "Chosen" },
  chooseBtn: { zh: "选这一项", en: "Choose this option" },
  abstainPrefix: { zh: "未发表意见", en: "Abstained" },
} as const;

type BlindCardCopyKey = keyof typeof BLIND_CARD_COPY;
type BlindCardCopy = { readonly [K in BlindCardCopyKey]: string };

function useBlindCardCopy(): { readonly isZh: boolean; readonly copy: BlindCardCopy } {
  const isZh = useLocale()?.toLowerCase().startsWith("zh") ?? false;
  const copy = Object.fromEntries(
    (Object.keys(BLIND_CARD_COPY) as Array<BlindCardCopyKey>).map((key) => [
      key,
      isZh ? BLIND_CARD_COPY[key].zh : BLIND_CARD_COPY[key].en,
    ]),
  ) as BlindCardCopy;
  return { isZh, copy };
}

function formatAbstainText(copy: BlindCardCopy, isZh: boolean, reason: string | undefined): string {
  if (!reason) return copy.abstainPrefix;
  return isZh ? `${copy.abstainPrefix}：${reason}` : `${copy.abstainPrefix}: ${reason}`;
}

function formatStatusLabel(status: SilanBlindReview["status"], copy: BlindCardCopy): string {
  switch (status) {
    case "round1_sealed":
      return copy.statusRound1;
    case "round2_critique":
      return copy.statusRound2;
    case "synthesizing":
      return copy.statusSynthesizing;
    case "concluded":
      return copy.statusConcluded;
    case "cancelled":
      return copy.statusCancelled;
  }
}

const DOT_TONE_CLASSES: Record<BlindReviewTone, string> = {
  moss: "bg-silan-ok",
  amber: "bg-silan-ochre",
  brick: "bg-silan-danger",
  ink: "bg-foreground",
  slate: "bg-muted-foreground",
  silver: "bg-muted-foreground/35",
};

const TEXT_TONE_CLASSES: Record<BlindReviewTone, string> = {
  moss: "text-silan-ok",
  amber: "text-foreground",
  brick: "text-silan-danger",
  ink: "text-foreground",
  slate: "text-muted-foreground",
  silver: "text-muted-foreground/80",
};

function formatSeatRunnerMono(bot: SilanBotRosterEntry | undefined): string | null {
  if (!bot) return null;
  const runner = bot.defaultRunner;
  if (runner.kind === "silanModel") {
    return runner.model?.trim() || "Silan";
  }
  return runner.model;
}

export function GroupBlindReviewCard({
  environmentId,
  group,
  botsById,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly cwd: string | undefined;
}) {
  const { isZh, copy } = useBlindCardCopy();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [collapsedSeats, setCollapsedSeats] = useState<ReadonlySet<SilanBotId>>(() => new Set());

  const review = group.activeBlindReview ?? group.blindReviews?.[0] ?? null;
  if (!review) return null;

  const inFlight =
    review.status === "round1_sealed" ||
    review.status === "round2_critique" ||
    review.status === "synthesizing";

  const moderatorName =
    review.moderator.kind === "silan"
      ? copy.moderatorSilan
      : (botsById.get(review.moderator.botId)?.name ?? String(review.moderator.botId));

  const pipelineSteps = buildBlindReviewPipelineSteps(review);
  const resolveBotName = (botId: SilanBotId) => botsById.get(botId)?.name ?? String(botId);

  const matrixRows = buildBlindReviewMatrixRows({
    review,
    isZh,
    resolveBotName,
    copy: {
      sealedFacetTitle: copy.sealedFacetTitle,
      sealedR1Hint: copy.sealedR1Hint,
      sealedR2Hint: copy.sealedR2Hint,
      sealedVerdict: copy.sealedVerdict,
      stanceAligned: copy.stanceAligned,
      stanceConcern: copy.stanceConcern,
      stanceBlocking: copy.stanceBlocking,
      stanceAbstained: copy.stanceAbstained,
      stancePending: copy.stancePending,
      r2ConsensusNote: copy.r2ConsensusNote,
      r2ResolvedNote: copy.r2ResolvedNote,
      r2CritiquePending: copy.r2CritiquePending,
      verdictConsensus: copy.verdictConsensus,
      verdictResolved: copy.verdictResolved,
      verdictNeedsDecision: copy.verdictNeedsDecision,
      verdictDecided: copy.verdictDecided,
      verdictCritiqued: copy.verdictCritiqued,
      verdictInProgress: copy.verdictInProgress,
    },
  });

  const toggleSeatDrawer = (botId: SilanBotId) => {
    setCollapsedSeats((prev) => {
      const next = new Set(prev);
      if (next.has(botId)) next.delete(botId);
      else next.add(botId);
      return next;
    });
  };

  const handleCancel = async () => {
    if (busyAction !== null) return;
    setBusyAction("cancel");
    setErrorMsg(null);
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "cancelBlindReview",
          groupId: group.id,
          expectedRevision: group.revision,
          reviewId: review.id,
        },
      },
    });
    setBusyAction(null);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMsg(copy.cancelError);
    }
  };

  const handleChooseOwnerOption = async (optionId: string) => {
    if (busyAction !== null) return;
    setBusyAction(`decide:${optionId}`);
    setErrorMsg(null);
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "decideBlindReviewOwnerChoice",
          groupId: group.id,
          expectedRevision: group.revision,
          reviewId: review.id,
          optionId,
        },
      },
    });
    setBusyAction(null);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMsg(copy.decideError);
    }
  };

  const consensusItems = review.synthesis ? [...new Set(review.synthesis.consensusItems)] : [];
  const resolvedItems = review.synthesis ? [...new Set(review.synthesis.resolvedItems)] : [];
  const r1ByBot = new Map(review.round1.map((entry) => [entry.botId, entry]));
  const r2ByBot = new Map(review.round2.map((entry) => [entry.botId, entry]));

  return (
    <section
      data-testid="group-blind-review-card"
      data-status={review.status}
      className="flex flex-col gap-4 rounded-xl border border-border/70 bg-(--silan-paper) p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              {review.status === "round1_sealed" ? (
                <LockIcon className="size-3 text-muted-foreground" />
              ) : (
                <span className="size-1.5 rounded-full bg-foreground" />
              )}
              <span>{formatStatusLabel(review.status, copy)}</span>
            </span>
            {review.subject.workId ? (
              <>
                <span className="text-muted-foreground/50 select-none">·</span>
                <span
                  data-testid="blind-review-work-badge"
                  data-silan-mono=""
                  className="text-2xs text-muted-foreground"
                >
                  {copy.linkedWorkPrefix} {review.subject.workId.slice(0, 12)}
                </span>
              </>
            ) : null}
            {review.subject.headCommit ? (
              <>
                <span className="text-muted-foreground/50 select-none">·</span>
                <span
                  data-silan-mono=""
                  className="inline-flex items-center gap-1 text-2xs text-muted-foreground"
                >
                  <GitCommitHorizontalIcon className="size-3" />
                  {review.subject.headCommit.slice(0, 12)}
                </span>
              </>
            ) : null}
          </div>
          <h3 className="text-sm leading-5 font-medium text-foreground">
            {review.subject.summary}
          </h3>
        </div>

        {inFlight ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busyAction !== null}
            onClick={() => void handleCancel()}
          >
            <XIcon className="size-3.5" />
            {copy.cancelReview}
          </Button>
        ) : null}
      </div>

      {errorMsg ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMsg}
        </p>
      ) : null}

      <div
        data-testid="blind-review-pipeline-bar"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs"
      >
        <span
          data-current={pipelineSteps[0].active ? "true" : "false"}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap",
            pipelineSteps[0].active ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          <span data-silan-mono="" className="text-2xs text-muted-foreground/75 tabular-nums">
            01
          </span>
          <span>
            {pipelineSteps[0].active ? copy.step1Active : copy.step1Done} (
            {pipelineSteps[0].round1Submitted}/{pipelineSteps[0].seatTotal})
          </span>
        </span>

        <span className="text-2xs text-muted-foreground/60 select-none">→</span>

        <span
          data-current={pipelineSteps[1].active ? "true" : "false"}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap",
            pipelineSteps[1].active ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          <span data-silan-mono="" className="text-2xs text-muted-foreground/75 tabular-nums">
            02
          </span>
          <span>
            {review.status === "round1_sealed"
              ? copy.step2Wait
              : `${copy.step2Active} (${pipelineSteps[1].round2Submitted}/${pipelineSteps[1].seatTotal})`}
          </span>
        </span>

        <span className="text-2xs text-muted-foreground/60 select-none">→</span>

        <span
          data-current={pipelineSteps[2].active ? "true" : "false"}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap",
            pipelineSteps[2].active ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          <span data-silan-mono="" className="text-2xs text-muted-foreground/75 tabular-nums">
            03
          </span>
          <span>{pipelineSteps[2].active ? copy.step3Active : copy.step3Wait}</span>
        </span>
      </div>

      <div className="border-t border-border/60 pt-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-2">
          <span className="text-xs font-medium text-foreground">{copy.specialistsHeading}</span>
          <span className="text-2xs text-muted-foreground whitespace-nowrap">
            {copy.specialistsHint}
          </span>
        </div>

        <div className="divide-y divide-border/60">
          {review.seatBotIds.map((botId, seatIdx) => {
            const bot = botsById.get(botId);
            const name = bot?.name ?? String(botId);
            const ordinal = seatOrdinalLabel(seatIdx, isZh);
            const runnerMono = formatSeatRunnerMono(bot);
            const r1 = r1ByBot.get(botId);
            const r2 = r2ByBot.get(botId);
            const isOpen = !collapsedSeats.has(botId);

            const seatStateText =
              review.round2.length > 0 && r2
                ? r2.status === "submitted"
                  ? copy.r2Submitted
                  : r2.status === "abstained"
                    ? copy.abstained
                    : copy.r2Critiquing
                : r1?.status === "submitted"
                  ? r1.sealed
                    ? copy.r1SubmittedSealed
                    : copy.r1SubmittedUnsealed
                  : r1?.status === "abstained"
                    ? copy.abstained
                    : copy.r1Evaluating;

            const sealedMessage =
              r1?.status === "submitted"
                ? copy.r1SealedHint
                : r1?.status === "abstained"
                  ? formatAbstainText(copy, isZh, r1.abstainReason)
                  : copy.r1IsolatingHint;

            return (
              <div key={botId}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggleSeatDrawer(botId)}
                  className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2.5 rounded-md py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="size-1.5 shrink-0 rounded-full bg-foreground" />
                    <SilanBotAvatar seed={bot?.avatar.seed ?? "eng"} state="idle" size={18} />
                    <span className="text-xs font-medium text-foreground whitespace-nowrap">
                      {`${copy.seatPrefix}${ordinal} · ${name}`}
                    </span>
                    {bot?.summary ? (
                      <span className="truncate text-xs text-muted-foreground">{bot.summary}</span>
                    ) : null}
                    {runnerMono ? (
                      <>
                        <span className="text-muted-foreground/50 select-none">·</span>
                        <span
                          data-silan-mono=""
                          className="text-2xs text-muted-foreground/85 whitespace-nowrap"
                        >
                          {runnerMono}
                        </span>
                      </>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground whitespace-nowrap">
                    <span>{seatStateText}</span>
                    <span className="text-2xs text-muted-foreground/70">
                      {isOpen ? copy.expandOpen : copy.expandClosed}
                    </span>
                  </div>
                </button>

                <div
                  data-open={isOpen ? "true" : "false"}
                  className={cn(
                    "grid transition-[grid-template-rows] duration-150 ease-drawer",
                    isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="mb-2.5 flex flex-col gap-2 border-t border-border/60 ps-4 pt-2.5 text-xs">
                      <div data-testid={`blind-review-r1-${botId}`} className="flex flex-col gap-1">
                        <div className="text-2xs font-medium text-muted-foreground">
                          {copy.r1Label}
                        </div>
                        {!r1 || r1.sealed ? (
                          <p className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <LockIcon className="size-3 shrink-0" />
                            <span>{sealedMessage}</span>
                          </p>
                        ) : r1.status === "abstained" ? (
                          <p className="text-muted-foreground">
                            {formatAbstainText(copy, isZh, r1.abstainReason)}
                          </p>
                        ) : (
                          <div className="text-foreground">
                            <ChatMarkdown text={r1.content ?? ""} cwd={cwd} />
                          </div>
                        )}
                      </div>

                      {r2 ? (
                        <div
                          data-testid={`blind-review-r2-${botId}`}
                          className="flex flex-col gap-1 border-t border-border/60 pt-2"
                        >
                          <div className="text-2xs font-medium text-muted-foreground">
                            {copy.r2Label}
                          </div>
                          {r2.status === "submitted" ? (
                            <div className="text-foreground">
                              <ChatMarkdown text={r2.critique ?? ""} cwd={cwd} />
                            </div>
                          ) : r2.status === "abstained" ? (
                            <p className="text-muted-foreground">
                              {formatAbstainText(copy, isZh, r2.abstainReason)}
                            </p>
                          ) : (
                            <p className="text-muted-foreground">{copy.r2PendingHint}</p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div
        data-testid="blind-review-convergence-matrix"
        className="border-t border-border/60 pt-3.5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1.5">
          <span className="text-xs font-medium text-foreground">{copy.matrixHeading}</span>
          <span className="text-2xs text-muted-foreground whitespace-nowrap">
            {review.seatBotIds
              .map((botId, idx) => `${seatOrdinalLabel(idx, isZh)} ${resolveBotName(botId)}`)
              .join(" · ")}
          </span>
        </div>

        {matrixRows.some((r) => !r.isSealed) ? (
          <div className="mb-3 border-b border-border/60 py-2.5">
            <SilanDeltaRangePlot
              rows={matrixRows
                .filter((r) => !r.isSealed)
                .map((r) => {
                  const r1PassCount = r.r1Stances.filter((c) => c.tone === "moss").length;
                  const totalSeats = Math.max(1, r.r1Stances.length);
                  const fromRatio = Math.max(0.18, r1PassCount / totalSeats);
                  const toRatio =
                    r.verdictTone === "moss" ? 0.92 : r.verdictTone === "amber" ? 0.64 : 0.32;
                  return {
                    id: r.key,
                    label: r.facet,
                    fromRatio,
                    toRatio,
                    fromLabel: isZh ? "第 1 轮" : "R1",
                    toLabel: r.verdictLabel,
                    positive: r.verdictTone !== "brick",
                  };
                })}
            />
          </div>
        ) : null}

        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-130 border-collapse text-xs">
            <thead>
              <tr className="border-b border-border/60 text-left text-2xs text-muted-foreground/85">
                <th className="py-2 pr-3 font-medium whitespace-nowrap">{copy.colFacet}</th>
                <th className="py-2 pr-3 font-medium whitespace-nowrap">{copy.colR1}</th>
                <th className="py-2 pr-3 font-medium whitespace-nowrap">{copy.colR2}</th>
                <th className="py-2 text-right font-medium whitespace-nowrap">{copy.colVerdict}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {matrixRows.map((row) => (
                <tr key={row.key}>
                  <td className="py-2.5 pr-3 font-medium text-foreground whitespace-nowrap">
                    {row.facet}
                  </td>
                  <td className="py-2.5 pr-3">
                    {row.isSealed ? (
                      <span className="text-muted-foreground/80 whitespace-nowrap">
                        {copy.sealedR1Hint}
                      </span>
                    ) : (
                      <div className="inline-flex flex-wrap items-center gap-2.5">
                        {row.r1Stances.map((chip) => (
                          <span
                            key={`${row.key}-${chip.seatShortLabel}`}
                            className="inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                DOT_TONE_CLASSES[chip.tone],
                              )}
                            />
                            <span className="text-foreground">
                              {chip.seatShortLabel} {chip.text}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 text-muted-foreground">{row.r2Evolution}</td>
                  <td className="py-2.5 text-right whitespace-nowrap">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 font-medium",
                        TEXT_TONE_CLASSES[row.verdictTone],
                      )}
                    >
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          DOT_TONE_CLASSES[row.verdictTone],
                        )}
                      />
                      <span>{row.verdictLabel}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {review.synthesis ? (
        <div
          data-testid="blind-review-synthesis"
          className="flex flex-col gap-3.5 border-t border-border/60 pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              {review.moderator.kind === "silan" ? (
                <SilanMonogramAvatar size={18} label={copy.moderatorSilan} />
              ) : (
                <SilanBotAvatar
                  seed={botsById.get(review.moderator.botId)?.avatar.seed ?? "eng"}
                  state="idle"
                  size={18}
                />
              )}
              <span>{`${moderatorName} · ${copy.verdictSuffix}`}</span>
            </div>
          </div>

          <div className="text-xs leading-5 text-foreground">
            <ChatMarkdown text={review.synthesis.summary} cwd={cwd} />
          </div>

          {consensusItems.length > 0 ? (
            <div className="flex flex-col gap-1">
              <div className="text-xs font-medium text-foreground">{copy.consensusHeading}</div>
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {consensusItems.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-foreground" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {resolvedItems.length > 0 ? (
            <div className="flex flex-col gap-1">
              <div className="text-xs font-medium text-foreground">{copy.resolvedHeading}</div>
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {resolvedItems.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-silan-ok" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {review.synthesis.needsOwnerDecision ? (
            <div data-testid="blind-review-owner-decision" className="flex flex-col gap-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
                  />
                  <span>
                    {copy.ownerDecisionHeading} · {review.synthesis.needsOwnerDecision.summary}
                  </span>
                </span>
                {review.synthesis.needsOwnerDecision.chosenOptionId ? (
                  <span className="text-2xs font-medium text-silan-ok">
                    {copy.ownerDecidedBadge}
                  </span>
                ) : null}
              </div>

              <div className="divide-y divide-border/60 border-t border-border/60">
                {review.synthesis.needsOwnerDecision.options.map((opt) => {
                  const chosen = review.synthesis?.needsOwnerDecision?.chosenOptionId === opt.id;
                  return (
                    <div
                      key={opt.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-3 px-2.5 py-2.5 transition-colors",
                        chosen ? "bg-silan-row-on" : "hover:bg-silan-row",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border",
                            chosen ? "border-foreground" : "border-muted-foreground/60",
                          )}
                        >
                          {chosen ? <span className="size-1.5 rounded-full bg-foreground" /> : null}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-foreground">{opt.label}</div>
                          {opt.rationale ? (
                            <p className="mt-0.5 text-2xs text-muted-foreground">{opt.rationale}</p>
                          ) : null}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={busyAction !== null || chosen}
                        onClick={() => void handleChooseOwnerOption(opt.id)}
                        className={cn(
                          "inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-[opacity,transform] duration-150 ease-drawer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-97 disabled:pointer-events-none",
                          chosen
                            ? "bg-silan-row text-foreground opacity-80"
                            : "bg-foreground text-background hover:opacity-90",
                        )}
                      >
                        {chosen ? copy.chosenBtn : copy.chooseBtn}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
