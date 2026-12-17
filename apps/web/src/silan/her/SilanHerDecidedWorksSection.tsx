import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import type { SilanListTruncation } from "../shell/silanListTruncation.logic";
import { SilanListTruncationNotice } from "../shell/SilanListTruncationNotice";
import { resolveSilanWorkTimestamp } from "./silanHer.logic";

export function SilanHerDecidedWorksSection({
  works,
  truncation,
  spacesById,
  conversationTitles,
  globalLabel,
  canRevoke,
  busyKey,
  onOpenTopic,
  onRevoke,
}: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly truncation: SilanListTruncation | null;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly globalLabel: string;
  readonly canRevoke: boolean;
  readonly busyKey: string | null;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onRevoke: (work: SilanWork) => Promise<void>;
}) {
  const gt = useGT();
  if (works.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
        <p>
          <T>No autonomous decisions recorded yet.</T>
        </p>
        <SilanListTruncationNotice truncation={truncation} />
      </div>
    );
  }

  return (
    <section className="mb-7">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
          {gt("Autonomous decisions · {count}", {
            count: works.length,
            $context: "silan her calls heading",
          })}
        </h2>
      </div>
      <div className="flex flex-col gap-0.5">
        {works.map((work) => {
          const spaceTitle = work.spaceId
            ? (spacesById.get(work.spaceId)?.title ?? globalLabel)
            : globalLabel;
          const topicTitle = conversationTitles.get(work.conversationId) ?? null;
          const dateLabel = formatShortSilanMonthDay(resolveSilanWorkTimestamp(work));
          const isRevoked = work.status === "revoked";
          const canUndo = canRevoke && work.status === "approved" && work.delegation === undefined;
          return (
            <div key={work.id} data-silan-her-row="">
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "text-sm leading-5.5 text-foreground",
                    isRevoked && "text-muted-foreground line-through",
                  )}
                >
                  {work.title}
                </div>
                <div className="mt-0.75 flex flex-wrap items-center gap-1.25 text-xs text-muted-foreground tabular-nums">
                  <span>{spaceTitle}</span>
                  <span aria-hidden="true">·</span>
                  <span>{dateLabel}</span>
                  {topicTitle ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{topicTitle}</span>
                    </>
                  ) : null}
                  {isRevoked ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        <T context="silan her call status">Revoked</T>
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {canUndo ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busyKey !== null}
                    onClick={() => void onRevoke(work)}
                  >
                    <T context="silan her call action">Undo</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="primary-text"
                  size="compact"
                  onClick={() => onOpenTopic(work.conversationId)}
                >
                  <span>
                    <T>Open topic</T>
                  </span>
                  <ArrowUpRightIcon aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <SilanListTruncationNotice truncation={truncation} />
    </section>
  );
}
