import type { ResolvedKeybindingsConfig, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanWork, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { T, useGT, useMessages } from "gt-react";
import { TerminalSquareIcon } from "lucide-react";
import { memo, useState } from "react";

import type { TerminalContextSelection } from "../../../lib/terminalContext";
import { cn } from "../../../lib/utils";
import type { RightPanelSurface } from "../../../rightPanelStore";
import { useKnownTerminalSessions } from "../../../state/terminalSessions";
import ThreadTerminalDrawer from "../../ThreadTerminalDrawer";
import { Button, InlineButton } from "../../ui/button";
import type { SilanPanelTerminalLocation } from "../SilanRightPanelHost.logic";
import type { WorkGateStatus } from "../SilanWorkGitHandoffPanel.logic";
import { extractTerminalErrorSnippets } from "./workTelemetry.logic";

export const SilanPanelTerminal = memo(function SilanPanelTerminal({
  visible,
  threadRef,
  surface,
  location,
  keybindings,
  onSplitTerminal,
  onSplitTerminalVertical,
  onNewTerminal,
  onActiveTerminalChange,
  onCloseTerminal,
}: {
  readonly visible: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly surface: Extract<RightPanelSurface, { kind: "terminal" }>;
  readonly location: SilanPanelTerminalLocation;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSplitTerminal: () => void;
  readonly onSplitTerminalVertical: () => void;
  readonly onNewTerminal: () => void;
  readonly onActiveTerminalChange: (terminalId: string) => void;
  readonly onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
}) {
  const messages = useMessages();
  const knownSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const runtimeEnv = projectScriptRuntimeEnv({
    project: { cwd: location.workspaceRoot },
    worktreePath: location.worktreePath,
  });
  const terminalLabelsById = new Map<string, string>();
  const terminalLaunchLocationsById = new Map<
    string,
    {
      readonly cwd: string;
      readonly worktreePath: string | null;
      readonly runtimeEnv: Record<string, string>;
    }
  >();
  for (const terminalId of surface.terminalIds) {
    const summary =
      knownSessions?.find((session) => session.target.terminalId === terminalId)?.state.summary ??
      null;
    terminalLabelsById.set(terminalId, resolveTerminalSessionLabel(terminalId, summary, messages));
    terminalLaunchLocationsById.set(terminalId, {
      cwd: location.cwd,
      worktreePath: location.worktreePath,
      runtimeEnv,
    });
  }

  const handleAddTerminalContext = (_selection: TerminalContextSelection) => {};

  return (
    <ThreadTerminalDrawer
      mode="panel"
      visible={visible}
      threadRef={threadRef}
      threadId={threadRef.threadId}
      cwd={location.cwd}
      worktreePath={location.worktreePath}
      runtimeEnv={runtimeEnv}
      height={0}
      terminalIds={surface.terminalIds}
      activeTerminalId={surface.activeTerminalId}
      terminalGroups={[
        {
          id: surface.id,
          terminalIds: surface.terminalIds,
          ...(surface.splitDirection === "vertical" ? { splitDirection: "vertical" as const } : {}),
        },
      ]}
      activeTerminalGroupId={surface.id}
      onSplitTerminal={onSplitTerminal}
      onSplitTerminalVertical={onSplitTerminalVertical}
      onNewTerminal={onNewTerminal}
      onActiveTerminalChange={onActiveTerminalChange}
      onCloseTerminal={onCloseTerminal}
      onHeightChange={() => undefined}
      onAddTerminalContext={handleAddTerminalContext}
      terminalLabelsById={terminalLabelsById}
      terminalLaunchLocationsById={terminalLaunchLocationsById}
      keybindings={keybindings}
    />
  );
});

export function WorkTerminalSection({
  work,
  progress,
  gateStatus,
  terminalLocation,
  canOpenTerminalTab,
  onOpenTerminalTab,
  onQuoteErrorToComposer,
}: {
  readonly work: SilanWork | null;
  readonly progress: SilanWorkProgress | undefined;
  readonly gateStatus: WorkGateStatus;
  readonly terminalLocation: SilanPanelTerminalLocation | null;
  readonly canOpenTerminalTab: boolean;
  readonly onOpenTerminalTab: () => void;
  readonly onQuoteErrorToComposer: (text: string) => void;
}) {
  const gt = useGT();
  const errorSnippets = extractTerminalErrorSnippets({ progress, gateStatus });
  const [selectedErrorId, setSelectedErrorId] = useState<string | null>(
    errorSnippets[0]?.id ?? null,
  );
  const pickedSnippet =
    errorSnippets.find((item) => item.id === selectedErrorId) ?? errorSnippets[0] ?? null;

  const commandActivities = (progress?.recentActivities ?? []).filter(
    (act) => act.kind === "command" || act.outputTail !== undefined,
  );

  const labelTarget =
    terminalLocation?.branch ??
    (work?.resource.kind === "projectWorktree" ? work.resource.branch : null) ??
    terminalLocation?.cwd ??
    (work ? work.resource.directory : gt("Workspace"));

  return (
    <div data-testid="silan-work-terminal-section" className="flex flex-col px-6 py-5">
      <div className="rounded-lg border border-border/75 bg-silan-mist p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 pb-2.5 text-xs text-muted-foreground">
          <div className="min-w-0">
            <span data-silan-mono="" className="truncate">
              {gt("Worktree console")} ·{" "}
              <strong className="font-medium text-foreground">{labelTarget}</strong>
            </span>
            {terminalLocation ? (
              <div data-silan-mono="" className="mt-0.5 truncate text-2xs text-muted-foreground/80">
                {terminalLocation.cwd}
                {!terminalLocation.isIsolatedWorktree && work?.resource.kind === "projectWorktree"
                  ? ` · ${gt("fallback to mounted root")}`
                  : ""}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {pickedSnippet ? (
              <InlineButton
                tone="muted"
                onClick={() =>
                  onQuoteErrorToComposer(
                    pickedSnippet.text.split("\n").slice(0, 4).join(" ").trim(),
                  )
                }
              >
                <T>Quote error to input</T>
              </InlineButton>
            ) : null}
            {canOpenTerminalTab ? (
              <Button type="button" size="xs" variant="secondary" onClick={onOpenTerminalTab}>
                <TerminalSquareIcon aria-hidden="true" className="size-3.5" />
                <span>
                  <T>Open terminal tab</T>
                </span>
              </Button>
            ) : null}
          </div>
        </div>

        <div data-silan-mono="" className="flex flex-col gap-2.5 text-xs leading-relaxed">
          {errorSnippets.map((snippet) => {
            const picked = pickedSnippet?.id === snippet.id;
            return (
              <div key={snippet.id} className="flex flex-col gap-1">
                {snippet.command ? (
                  <div className="text-muted-foreground">$ {snippet.command}</div>
                ) : null}
                <button
                  type="button"
                  data-picked={picked ? "true" : "false"}
                  onClick={() => setSelectedErrorId(picked ? null : snippet.id)}
                  className={cn(
                    "w-full cursor-pointer rounded-md border-s-2 bg-background px-2.5 py-2 text-start text-2xs leading-relaxed whitespace-pre-wrap transition-opacity",
                    picked
                      ? "border-s-silan-danger text-foreground opacity-100"
                      : "border-s-border text-muted-foreground opacity-70",
                  )}
                >
                  {snippet.text}
                </button>
              </div>
            );
          })}

          {commandActivities.map((act) => (
            <div key={act.id} className="text-foreground">
              <div className="text-muted-foreground">$ {act.command ?? act.title}</div>
              {act.outputTail ? (
                <pre className="mt-1 max-h-44 overflow-auto text-2xs text-muted-foreground whitespace-pre-wrap">
                  {act.outputTail}
                </pre>
              ) : null}
            </div>
          ))}

          {errorSnippets.length === 0 && commandActivities.length === 0 ? (
            <div className="text-muted-foreground">
              {canOpenTerminalTab ? (
                <T>
                  No recorded command output yet. Open a terminal tab to run commands directly in
                  this worktree.
                </T>
              ) : (
                <T>No command output recorded for this task yet.</T>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
