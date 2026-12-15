import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { silan } from "../../state/silan";
import { countSilanRemotePendingItems } from "./silanInbox.logic";

const emptyRosterAtom = Atom.make(
  AsyncResult.initial<import("@t3tools/contracts/silan/bots").SilanGetBotRosterResult, never>(),
);
const emptyWorksAtom = Atom.make<ReadonlyArray<SilanWork>>([]);
const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);

export function SilanInboxCalmEmptyState({
  completedTodayCount,
  onOpenCompletedToday,
  onOpenDecidedForYou,
}: {
  readonly completedTodayCount: number;
  readonly onOpenCompletedToday: () => void;
  readonly onOpenDecidedForYou: () => void;
}) {
  const gt = useGT();
  return (
    <div data-silan-inb-calm="" data-testid="silan-inbox-calm-empty">
      <h1 className="text-lg leading-7 font-medium tracking-tight text-foreground sm:text-xl">
        {gt("Nothing pending")}
      </h1>
      <p className="max-w-115 text-sm leading-6 text-muted-foreground">
        {completedTodayCount > 0
          ? gt(
              "All {count} items from today are handled. New approvals, proposals, or reviews will appear here and in Now.",
              { count: completedTodayCount },
            )
          : gt(
              "Nothing awaits your decision. New approvals, proposals, or reviews will appear here and in Now.",
            )}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-4">
        <button
          type="button"
          data-silan-inb-txt-btn=""
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={onOpenCompletedToday}
        >
          {gt("View completed today")}
        </button>
        <button
          type="button"
          data-silan-inb-txt-btn="muted"
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={onOpenDecidedForYou}
        >
          {gt("View Decided for you")}
        </button>
      </div>
    </div>
  );
}

function RemoteEnvironmentPendingNotice({
  environmentId,
  label,
  now,
  onSwitchEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly now: Date;
  readonly onSwitchEnvironment: (targetId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const rosterResult = useAtomValue(
    typeof silan.botRosterAtom === "function"
      ? silan.botRosterAtom(environmentId)
      : emptyRosterAtom,
  );
  const works = useAtomValue(
    typeof silan.environmentWorksAtom === "function"
      ? silan.environmentWorksAtom(environmentId)
      : emptyWorksAtom,
  );
  const credentialRequests = useAtomValue(
    typeof silan.pendingCredentialRequestsAtom === "function"
      ? silan.pendingCredentialRequestsAtom(environmentId)
      : emptyCredentialRequestsAtom,
  );
  const roster = AsyncResult.isSuccess(rosterResult) ? rosterResult.value : null;
  const count = countSilanRemotePendingItems({
    now,
    bots: roster?.bots,
    botDecisions: roster?.pendingDecisions,
    works,
    credentialRequests,
  });
  if (count === 0) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        aria-hidden="true"
        className="inline-block size-1.75 shrink-0 rounded-full bg-silan-ochre"
      />
      <span>
        {gt("{machine} has {count} pending", {
          machine: label,
          count,
        })}
      </span>
      <button
        type="button"
        data-silan-inb-txt-btn=""
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onSwitchEnvironment(environmentId)}
      >
        <span>{gt("Switch device")}</span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    </span>
  );
}

export function SilanInboxFooterStrip({
  remoteEnvironments,
  now,
  candidateGuessCount,
  onSwitchEnvironment,
  onOpenMemory,
}: {
  readonly remoteEnvironments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly now: Date;
  readonly candidateGuessCount: number;
  readonly onSwitchEnvironment: (targetId: EnvironmentId) => void;
  readonly onOpenMemory: () => void;
}) {
  const gt = useGT();
  if (remoteEnvironments.length === 0 && candidateGuessCount === 0) return null;

  return (
    <footer
      data-testid="silan-inbox-footer"
      className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-3">
        {remoteEnvironments.map((env) => (
          <RemoteEnvironmentPendingNotice
            key={env.environmentId}
            environmentId={env.environmentId}
            label={env.label}
            now={now}
            onSwitchEnvironment={onSwitchEnvironment}
          />
        ))}
      </div>

      {candidateGuessCount > 0 ? (
        <span className="inline-flex flex-wrap items-center gap-1">
          <span>
            {gt(
              "{count, plural, one {Silan noted # item to review ·} other {Silan noted # items to review ·}}",
              { count: candidateGuessCount },
            )}
          </span>
          <button
            type="button"
            data-silan-inb-txt-btn=""
            className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
            onClick={onOpenMemory}
          >
            {gt("Open Memory")}
          </button>
        </span>
      ) : null}
    </footer>
  );
}
