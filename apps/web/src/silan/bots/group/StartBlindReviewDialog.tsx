import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { useLocale } from "gt-react";
import { CheckIcon, LockIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { cn, randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { silanSpaceWorksQueryAtom } from "../../spaces/silanSpaceWorksQuery";
import { silanBots } from "../botOperations";
import { SilanBotAvatar } from "../SilanBotAvatar";
import {
  selectBlindReviewCandidateWorks,
  type BlindReviewCandidateWorkItem,
} from "./blindReview.logic";

const START_DIALOG_COPY = {
  startError: {
    zh: "无法发起双轮盲评，请确认 Silan 模型已配置且群内至少有 2 位活跃席位。",
    en: "Could not start blind review. Check that Silan model is configured and at least 2 active seats are selected.",
  },
  dialogTitle: { zh: "发起双轮密封盲评", en: "Start 2-round blind review" },
  dialogDescription: {
    zh: "第 1 轮各席位密封独立初评（彼此不可见），齐交后同步解封进入第 2 轮交叉质询，最后由主持人一次性收口裁决。",
    en: "Round 1 runs sealed independent evaluations in isolation, then unseals for Round 2 cross-critique and a single moderator verdict.",
  },
  workPickerLabel: {
    zh: "关联当前空间任务（一键带入）",
    en: "Link space work (one-click fill)",
  },
  workStatusInProgress: { zh: "进行中", en: "In progress" },
  workStatusNeedsAttention: { zh: "待确认", en: "Pending" },
  workStatusDone: { zh: "已完成", en: "Completed" },
  workStatusQueued: { zh: "排队中", en: "Queued" },
  subjectLabel: { zh: "待审标的 / 方案摘要", en: "Subject / proposal summary" },
  subjectPlaceholder: {
    zh: "描述要盲评的架构方案、改动摘要或关键权衡点…",
    en: "Describe the design, diff summary, or trade-off to evaluate…",
  },
  commitLabel: { zh: "关联 Commit（可选）", en: "Head commit (optional)" },
  commitPlaceholder: { zh: "如 4176507b", en: "e.g. 4176507b" },
  seatsLabel: { zh: "参评席位（选择 2–5 位）", en: "Reviewer seats (choose 2–5)" },
  notEnoughSeats: {
    zh: "当前群内活跃成员不足 2 位，请先添加成员后再发起盲评。",
    en: "At least 2 active group members are required to start a blind review.",
  },
  moderatorLabel: { zh: "收口主持人", en: "Moderator" },
  moderatorSilan: { zh: "Silan", en: "Silan" },
  moderatorFallbackLead: { zh: "群主理 Bot", en: "Group lead" },
  cancel: { zh: "取消", en: "Cancel" },
  starting: { zh: "正在启动盲评…", en: "Starting review…" },
  startRound1: { zh: "开始第 1 轮密封盲评", en: "Start Round 1 (Sealed)" },
} as const;

type StartDialogCopyKey = keyof typeof START_DIALOG_COPY;
type StartDialogCopy = { readonly [K in StartDialogCopyKey]: string };

function useStartDialogCopy(): StartDialogCopy {
  const isZh = useLocale()?.toLowerCase().startsWith("zh") ?? false;
  return Object.fromEntries(
    (Object.keys(START_DIALOG_COPY) as Array<StartDialogCopyKey>).map((key) => [
      key,
      isZh ? START_DIALOG_COPY[key].zh : START_DIALOG_COPY[key].en,
    ]),
  ) as StartDialogCopy;
}

function formatWorkStatusLabel(item: BlindReviewCandidateWorkItem, copy: StartDialogCopy): string {
  if (item.delegationStatus === "starting" || item.delegationStatus === "running") {
    return copy.workStatusInProgress;
  }
  if (
    item.delegationStatus === "clarification" ||
    item.delegationStatus === "needsVerification" ||
    item.status === "proposed"
  ) {
    return copy.workStatusNeedsAttention;
  }
  if (item.status === "approved" && item.delegationStatus === null) {
    return copy.workStatusQueued;
  }
  return copy.workStatusDone;
}

export function StartBlindReviewDialog({
  open,
  onOpenChange,
  environmentId,
  group,
  botsById,
  initialSubject,
  availableWorks,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly initialSubject?: string | undefined;
  readonly availableWorks?: ReadonlyArray<SilanWork> | undefined;
}) {
  const copy = useStartDialogCopy();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const spaceWorksQuery = useEnvironmentQuery(
    open && availableWorks === undefined && group.spaceId
      ? silanSpaceWorksQueryAtom({
          environmentId,
          input: { environmentId, spaceId: group.spaceId, limit: 30 },
        })
      : null,
  );

  const candidateWorks = selectBlindReviewCandidateWorks(
    availableWorks ?? spaceWorksQuery.data?.works ?? [],
  );

  const candidateBots: ReadonlyArray<SilanBotRosterEntry> = (() => {
    const ids = new Set<SilanBotId>(group.members.map((m) => m.botId));
    if (group.lead.kind === "bot") ids.add(group.lead.botId);
    const list: Array<SilanBotRosterEntry> = [];
    for (const id of ids) {
      const bot = botsById.get(id);
      if (bot && bot.lifecycle === "active" && bot.holds.length === 0) {
        list.push(bot);
      }
    }
    return list;
  })();

  const [selectedWorkId, setSelectedWorkId] = useState<SilanWorkId | null>(null);
  const [subjectSummary, setSubjectSummary] = useState(
    () => initialSubject?.trim() || group.goal?.trim() || "",
  );
  const [headCommit, setHeadCommit] = useState("");
  const [selectedSeats, setSelectedSeats] = useState<ReadonlyArray<SilanBotId>>(() =>
    candidateBots.slice(0, 5).map((b) => b.id),
  );
  const [moderatorMode, setModeratorMode] = useState<"silan" | "lead">("silan");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSelectCandidateWork = (item: BlindReviewCandidateWorkItem) => {
    if (selectedWorkId === item.workId) {
      setSelectedWorkId(null);
      return;
    }
    setSelectedWorkId(item.workId);
    setSubjectSummary(item.suggestedSummary);
    if (item.headCommit) {
      setHeadCommit(item.headCommit);
    }
  };

  const toggleSeat = (botId: SilanBotId) => {
    setSelectedSeats((prev) => {
      if (prev.includes(botId)) {
        return prev.filter((id) => id !== botId);
      }
      if (prev.length >= 5) return prev;
      return [...prev, botId];
    });
  };

  const canStart =
    !submitting &&
    subjectSummary.trim().length > 0 &&
    selectedSeats.length >= 2 &&
    selectedSeats.length <= 5;

  const handleSubmit = async () => {
    if (!canStart) return;
    setSubmitting(true);
    setErrorMessage(null);
    const moderator: SilanProjectLead = moderatorMode === "lead" ? group.lead : { kind: "silan" };
    const trimmedCommit = headCommit.trim();
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "startBlindReview",
          groupId: group.id,
          expectedRevision: group.revision,
          subject: {
            summary: subjectSummary.trim(),
            ...(selectedWorkId ? { workId: selectedWorkId } : {}),
            ...(trimmedCommit.length > 0 ? { headCommit: trimmedCommit } : {}),
          },
          seatBotIds: selectedSeats,
          moderator,
        },
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMessage(copy.startError);
      return;
    }
    onOpenChange(false);
  };

  const leadBotName =
    group.lead.kind === "bot"
      ? (botsById.get(group.lead.botId)?.name ?? copy.moderatorFallbackLead)
      : copy.moderatorSilan;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{copy.dialogTitle}</span>
          </DialogTitle>
          <DialogDescription>{copy.dialogDescription}</DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {candidateWorks.length > 0 ? (
              <div className="flex flex-col gap-1.5" data-testid="blind-review-work-picker">
                <span className="text-xs font-medium text-foreground">{copy.workPickerLabel}</span>
                <div className="max-h-36 overflow-y-auto rounded-xl bg-silan-mist p-1.5">
                  <div className="flex flex-col gap-1">
                    {candidateWorks.map((item) => {
                      const active = selectedWorkId === item.workId;
                      return (
                        <button
                          key={item.workId}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`blind-review-work-option-${item.workId}`}
                          onClick={() => handleSelectCandidateWork(item)}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active
                              ? "bg-(--silan-paper) font-medium text-foreground shadow-2xs ring-1 ring-inset ring-border/70"
                              : "bg-transparent text-muted-foreground hover:bg-silan-row hover:text-foreground",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-foreground">{item.title}</div>
                            {item.branchName || item.headCommit ? (
                              <div
                                data-silan-mono=""
                                className="mt-0.5 truncate text-2xs text-muted-foreground"
                              >
                                {[item.branchName, item.headCommit?.slice(0, 10)]
                                  .filter(Boolean)
                                  .join(" @ ")}
                              </div>
                            ) : null}
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground whitespace-nowrap">
                            <span>{formatWorkStatusLabel(item, copy)}</span>
                            {active ? <CheckIcon className="size-3 text-foreground" /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{copy.subjectLabel}</span>
              <textarea
                value={subjectSummary}
                onChange={(e) => setSubjectSummary(e.target.value)}
                rows={3}
                maxLength={4000}
                placeholder={copy.subjectPlaceholder}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm font-normal text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{copy.commitLabel}</span>
              <Input
                value={headCommit}
                onChange={(e) => setHeadCommit(e.target.value)}
                maxLength={128}
                placeholder={copy.commitPlaceholder}
              />
            </label>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">{copy.seatsLabel}</span>
                <span className="text-muted-foreground tabular-nums">
                  {selectedSeats.length} / {Math.min(5, candidateBots.length)}
                </span>
              </div>
              {candidateBots.length < 2 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {copy.notEnoughSeats}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {candidateBots.map((bot) => {
                    const checked = selectedSeats.includes(bot.id);
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleSeat(bot.id)}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                          checked
                            ? "border-foreground/40 bg-silan-mist font-medium text-foreground"
                            : "border-border bg-background text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <SilanBotAvatar seed={bot.avatar.seed} state="idle" size={16} />
                        <span>{bot.name}</span>
                        {checked ? <CheckIcon className="size-3 text-foreground" /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {group.lead.kind === "bot" ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-foreground">{copy.moderatorLabel}</span>
                <button
                  type="button"
                  onClick={() => setModeratorMode("silan")}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-0.5",
                    moderatorMode === "silan"
                      ? "border-foreground/40 bg-silan-mist font-medium text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                >
                  {copy.moderatorSilan}
                </button>
                <button
                  type="button"
                  onClick={() => setModeratorMode("lead")}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-0.5",
                    moderatorMode === "lead"
                      ? "border-foreground/40 bg-silan-mist font-medium text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                >
                  {leadBotName}
                </button>
              </div>
            ) : null}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
            {copy.cancel}
          </Button>
          <Button variant="default" disabled={!canStart} onClick={() => void handleSubmit()}>
            <LockIcon className="size-3.5" />
            {submitting ? copy.starting : copy.startRound1}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
