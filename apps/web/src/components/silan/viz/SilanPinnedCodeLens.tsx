import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SilanChurnSpark } from "./SilanTrendSpark";

interface SilanCodeLensLine {
  readonly oldLine?: number | null | undefined;
  readonly newLine?: number | null | undefined;
  readonly kind: "context" | "add" | "del" | "highlight";
  readonly text: string;
}

interface SilanPinnedCodeLensProps {
  readonly filePath: string;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly lines: ReadonlyArray<SilanCodeLensLine>;
  readonly noteTitle?: ReactNode | undefined;
  readonly noteBody?: ReactNode | undefined;
  readonly noteTone?: "ochre" | "ok" | "danger" | undefined;
  readonly actionSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
}

const LINE_ROW_CLASS: Record<SilanCodeLensLine["kind"], string> = {
  context: "",
  add: "bg-silan-ok/8",
  del: "bg-silan-danger/8",
  highlight: "bg-silan-ochre/10",
};

const LINE_PREFIX: Record<SilanCodeLensLine["kind"], string> = {
  context: " ",
  add: "+",
  del: "−",
  highlight: "·",
};

const NOTE_BORDER_CLASS: Record<NonNullable<SilanPinnedCodeLensProps["noteTone"]>, string> = {
  ochre: "border-l-2 border-silan-ochre",
  ok: "border-l-2 border-silan-ok",
  danger: "border-l-2 border-silan-danger",
};

export function SilanPinnedCodeLens({
  filePath,
  additions,
  deletions,
  lines,
  noteTitle,
  noteBody,
  noteTone = "ochre",
  actionSlot,
  className,
}: SilanPinnedCodeLensProps) {
  return (
    <div className={cn("overflow-hidden rounded-lg bg-silan-mist", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2 text-xs">
        <span className="truncate font-mono text-xs text-foreground">{filePath}</span>
        {additions != null && deletions != null ? (
          <SilanChurnSpark additions={additions} deletions={deletions} />
        ) : null}
      </div>

      {lines.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse font-mono text-xs leading-4.75 tabular-nums">
            <tbody>
              {lines.map((line, idx) => (
                <tr
                  key={`${String(idx)}-${String(line.oldLine ?? "")}-${String(line.newLine ?? "")}`}
                  className={LINE_ROW_CLASS[line.kind]}
                >
                  <td className="w-9 px-2 text-right text-muted-foreground/70 select-none">
                    {line.oldLine ?? ""}
                  </td>
                  <td className="w-9 px-2 text-right text-muted-foreground/70 select-none">
                    {line.newLine ?? ""}
                  </td>
                  <td className="px-3 whitespace-pre-wrap break-all text-foreground">
                    {LINE_PREFIX[line.kind]} {line.text}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {noteTitle || noteBody || actionSlot ? (
        <div className="flex flex-wrap items-start justify-between gap-3 border-t border-border/60 px-3 py-2.5">
          <div className={cn("min-w-48 flex-1 pl-2.5", NOTE_BORDER_CLASS[noteTone])}>
            {noteTitle ? (
              <div className="text-xs font-medium text-foreground">{noteTitle}</div>
            ) : null}
            {noteBody ? (
              <div className="mt-0.5 text-xs text-muted-foreground">{noteBody}</div>
            ) : null}
          </div>
          {actionSlot ? <div className="shrink-0">{actionSlot}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
