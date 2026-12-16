import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId, SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryAccessLogItem } from "@t3tools/contracts/silan/memory";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { formatShortSilanMonthDay } from "../../../components/silan/SilanConversation.logic";
import { useEnvironmentQuery } from "../../../state/query";
import { silanMemoryAccessLogQueryAtom } from "../../her/silanHerQueries";
import { silanEnvironmentSearch } from "../../shell/silanSearch";

const MAX_ROWS = 6;

const accessKindLabel = (item: SilanMemoryAccessLogItem, gt: ReturnType<typeof useGT>): string => {
  if (item.accessKind === "written") return gt("Recorded", { $context: "bot memory read kind" });
  if (item.accessKind === "opened") return gt("Read in full", { $context: "bot memory read kind" });
  if (item.accessKind === "searched") return gt("Matched", { $context: "bot memory read kind" });
  if (item.accessKind === "grantedToBot")
    return gt("Granted", { $context: "bot memory read kind" });
  return gt("Surfaced", { $context: "bot memory read kind" });
};

export function BotMemoriesReadSection({
  environmentId,
  explicitEnvironmentId,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly botId: SilanBotId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const accessLogQuery = useEnvironmentQuery(
    silanMemoryAccessLogQueryAtom({
      environmentId,
      input: { environmentId, botId, limit: 60 },
    }),
  );

  const seen = new Set<string>();
  const reads: SilanMemoryAccessLogItem[] = [];
  for (const item of accessLogQuery.data?.entries ?? []) {
    if (item.memoryId === null || seen.has(item.memoryId)) continue;
    seen.add(item.memoryId);
    reads.push(item);
  }

  if (reads.length === 0) return null;
  const visible = expanded ? reads : reads.slice(0, MAX_ROWS);

  const openMemory = (memoryId: SilanMemoryId) => {
    void navigate({
      to: "/her",
      search: {
        focus: `memory:${memoryId}`,
        ...silanEnvironmentSearch(explicitEnvironmentId),
      },
    });
  };

  return (
    <section
      data-testid="bot-memories-read"
      aria-label={gt("Memories read")}
      className="flex flex-col gap-1.5 border-t border-border/70 pt-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium tracking-tight text-muted-foreground">
          {gt("Memories read")}
        </h3>
        <span className="text-2xs font-normal tabular-nums text-muted-foreground">
          {reads.length}
        </span>
      </div>
      <div className="flex flex-col divide-y divide-border/60">
        {visible.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.memoryId !== null) openMemory(item.memoryId);
            }}
            className="group flex items-center justify-between gap-2 py-1.5 text-left"
          >
            <span className="min-w-0 flex-1 truncate text-xs font-normal text-foreground">
              {item.memorySummary ?? gt("Removed memory", { $context: "bot memory read row" })}
            </span>
            <span className="hidden shrink-0 text-2xs font-normal text-muted-foreground group-hover:inline sm:inline">
              {accessKindLabel(item, gt)}
            </span>
            <span className="shrink-0 text-2xs font-normal tabular-nums text-muted-foreground">
              {formatShortSilanMonthDay(item.createdAt)}
            </span>
          </button>
        ))}
      </div>
      {reads.length > MAX_ROWS ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="self-start text-2xs font-normal text-muted-foreground hover:text-foreground"
        >
          {expanded
            ? gt("Show less", { $context: "bot memories read list" })
            : gt("Show all", { $context: "bot memories read list" })}
        </button>
      ) : null}
    </section>
  );
}
