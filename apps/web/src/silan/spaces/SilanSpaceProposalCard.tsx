import { extractSilanProjectMonogram } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CornerDownLeftIcon,
  FileTextIcon,
  MessageCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Kbd } from "../../components/ui/kbd";
import { cn } from "../../lib/utils";
import { SilanCreateSpaceDialog } from "./SilanSpaceMountDialog";
import { SilanSpaceSeal } from "./SilanSpaceSeal";
import {
  resolveConversationSpaceProposal,
  type SilanLocalMountDraft,
  type SilanMountShareTarget,
  type SilanResolvedSpaceProposal,
  type SilanSpaceCreateOutcome,
} from "./silanSpaces.logic";
import { useSilanSpacesState } from "./silanSpacesState";

export function SilanSpaceProposalSlot({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  conversationSpaceId,
  conversationTitle,
  notes,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversationSpaceId?: SilanSpaceId | null | undefined;
  readonly conversationTitle: string | null;
  readonly notes: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "revision">>;
}) {
  const {
    prefs,
    entries,
    mountableProjects,
    mountSharingMap,
    acceptProposal,
    dismissProposal,
    undoDismissProposal,
  } = useSilanSpacesState(environmentId);

  const proposal = resolveConversationSpaceProposal({
    conversationId,
    conversationSpaceId,
    entries,
    prefs,
  });

  if (!proposal) return null;

  return (
    <SilanSpaceProposalCard
      key={proposal.proposalKey}
      proposal={proposal}
      explicitEnvironmentId={explicitEnvironmentId}
      conversationTitle={conversationTitle}
      notes={notes}
      mountableProjects={mountableProjects}
      mountSharingMap={mountSharingMap}
      onAccept={acceptProposal}
      onDismiss={dismissProposal}
      onUndoDismiss={undoDismissProposal}
    />
  );
}

function SilanSpaceProposalCard({
  proposal,
  explicitEnvironmentId,
  conversationTitle,
  notes,
  mountableProjects,
  mountSharingMap,
  onAccept,
  onDismiss,
  onUndoDismiss,
}: {
  readonly proposal: SilanResolvedSpaceProposal;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationTitle: string | null;
  readonly notes: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "revision">>;
  readonly mountableProjects: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly mountSharingMap: ReadonlyMap<ProjectId, ReadonlyArray<SilanMountShareTarget>>;
  readonly onAccept: (input: {
    readonly proposalKey: string;
    readonly candidateSpace?: SilanSpaceEntry;
    readonly title: string;
    readonly goal: string;
    readonly includeConversationId?: SilanConversationId;
    readonly notesToLink: ReadonlyArray<{
      readonly id: SilanWorkObjectId;
      readonly revision: SilanRevision;
    }>;
    readonly mountProjectIds: ReadonlyArray<ProjectId>;
    readonly localMounts?: ReadonlyArray<SilanLocalMountDraft>;
  }) => Promise<SilanSpaceCreateOutcome>;
  readonly onDismiss: (proposalKey: string, candidateSpace?: SilanSpaceEntry) => Promise<void>;
  readonly onUndoDismiss: (proposalKey: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  const [title, setTitle] = useState(proposal.suggestedTitle);
  const [goal, setGoal] = useState(proposal.suggestedGoal);
  const [includeTopic, setIncludeTopic] = useState(true);
  const [selectedNoteIds, setSelectedNoteIds] = useState<ReadonlySet<SilanWorkObjectId>>(
    () => new Set(notes.slice(0, 2).map((n) => n.id)),
  );
  const [selectedMounts, setSelectedMounts] = useState<ReadonlySet<ProjectId>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const openSpaceRoute = (spaceId: string) => {
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId },
      ...(explicitEnvironmentId ? { search: { environmentId: explicitEnvironmentId } } : {}),
    });
  };

  if (proposal.state === "accepted") {
    const spaceTitle = proposal.acceptedSpaceTitle || title || gt("Untitled space");
    return (
      <div
        data-silan-space-proposal="accepted"
        className="my-2 flex max-w-123 flex-wrap items-center gap-2 rounded-lg bg-silan-mist px-3 py-2 text-xs text-muted-foreground"
      >
        <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-silan-ok" />
        <SilanSpaceSeal space={{ id: proposal.acceptedSpaceId, title: spaceTitle }} size="xs" />
        <span className="text-foreground">
          {gt("Created space “{title}”", { title: spaceTitle })}
        </span>
        {proposal.acceptedSpaceId ? (
          <span className="ms-auto shrink-0">
            <InlineButton onClick={() => openSpaceRoute(proposal.acceptedSpaceId!)}>
              <span>{gt("Open space")}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </InlineButton>
          </span>
        ) : null}
      </div>
    );
  }

  if (proposal.state === "dismissed") {
    return (
      <div
        data-silan-space-proposal="dismissed"
        className="my-2 flex max-w-123 flex-wrap items-center gap-2 px-1 py-1 text-xs text-muted-foreground"
      >
        <span>
          <T>Kept outside spaces.</T>
        </span>
        <InlineButton tone="muted" onClick={() => onUndoDismiss(proposal.proposalKey)}>
          {gt("Undo")}
        </InlineButton>
      </div>
    );
  }

  const toggleNote = (id: SilanWorkObjectId) => {
    setSelectedNoteIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMount = (id: ProjectId) => {
    setSelectedMounts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resolveNotesToLink = () =>
    notes
      .filter((note) => selectedNoteIds.has(note.id))
      .map((note) => ({ id: note.id, revision: note.revision }));

  const submitAccept = async () => {
    if (submitting) return;
    setSubmitting(true);
    await onAccept({
      proposalKey: proposal.proposalKey,
      ...(proposal.candidateSpace ? { candidateSpace: proposal.candidateSpace } : {}),
      title: title.trim() || proposal.suggestedTitle || gt("Untitled space"),
      goal: goal.trim(),
      ...(includeTopic ? { includeConversationId: proposal.conversationId } : {}),
      notesToLink: resolveNotesToLink(),
      mountProjectIds: [...selectedMounts],
    });
    setSubmitting(false);
  };

  const candidateNotes = notes.slice(0, 3);
  const candidateMounts = mountableProjects.slice(0, 4);

  return (
    <>
      <section
        aria-label={gt("Create a space?")}
        data-silan-space-proposal="pending"
        data-silan-card="ask"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            void onDismiss(proposal.proposalKey, proposal.candidateSpace);
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void submitAccept();
          }
        }}
        className="my-3 w-full max-w-123 overflow-hidden"
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2.5 text-xs">
          <span className="font-medium text-foreground">
            <T>Create a space?</T>
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="truncate text-muted-foreground">
            <T>Group this topic and related notes.</T>
          </span>
        </div>

        <div className="space-y-3 px-3.5 py-3">
          <div className="space-y-2">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                <T>Space name</T>
              </label>
              <div className="flex items-center gap-2">
                <SilanSpaceSeal
                  space={{
                    id: proposal.candidateSpace?.id,
                    title: title || proposal.suggestedTitle,
                  }}
                  size="md"
                />
                <Input
                  size="sm"
                  value={title}
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={gt("Space name")}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                <T>One-line goal</T>
              </label>
              <Input
                size="sm"
                value={goal}
                maxLength={240}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={gt("Optional goal")}
              />
            </div>
          </div>

          <div data-silan-card-inset="" className="space-y-2 p-2.5 text-xs">
            <label className="flex cursor-pointer items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={includeTopic}
                onChange={(event) => setIncludeTopic(event.target.checked)}
                className="accent-primary"
              />
              <MessageCircleIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="shrink-0 text-muted-foreground">
                <T>Include current topic</T>
              </span>
              <span className="min-w-0 truncate font-medium">
                {conversationTitle || gt("Untitled topic")}
              </span>
            </label>

            {candidateNotes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <FileTextIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="text-muted-foreground">
                  <T>Related notes</T>
                </span>
                {candidateNotes.map((note) => {
                  const checked = selectedNoteIds.has(note.id);
                  const cleanTitle = note.title.trim() || gt("Untitled note");
                  return (
                    <button
                      key={note.id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleNote(note.id)}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs transition-colors",
                        checked
                          ? "bg-silan-accent-surface font-medium text-primary"
                          : "bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span>{`《${cleanTitle}》`}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-muted-foreground">
                <T>Mounts (optional)</T>
              </span>
              {candidateMounts.length === 0 ? (
                <span className="text-muted-foreground">
                  <T>None</T>
                </span>
              ) : (
                candidateMounts.map((mount) => {
                  const checked = selectedMounts.has(mount.projectId);
                  const sharedCount = mountSharingMap.get(mount.projectId)?.length ?? 0;
                  return (
                    <button
                      key={mount.projectId}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleMount(mount.projectId)}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
                        checked
                          ? "bg-silan-accent-surface font-medium text-primary"
                          : "bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-grid size-4 place-items-center rounded-xs bg-silan-mist text-3xs text-foreground"
                      >
                        {extractSilanProjectMonogram(mount.title)}
                      </span>
                      <span className="max-w-28 truncate">{mount.title}</span>
                      {sharedCount > 0 ? (
                        <span className="text-2xs text-muted-foreground">+{sharedCount}</span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-3.5 py-2.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => void onDismiss(proposal.proposalKey, proposal.candidateSpace)}
          >
            <span>{gt("Not now")}</span>
            <Kbd>Esc</Kbd>
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={submitting}
              onClick={() => setCustomizeOpen(true)}
            >
              {gt("Edit first…")}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={submitting}
              onClick={() => void submitAccept()}
            >
              <span>{gt("Create space")}</span>
              <CornerDownLeftIcon aria-hidden="true" className="size-3" />
            </Button>
          </div>
        </div>
      </section>

      {customizeOpen ? (
        <SilanCreateSpaceDialog
          open={customizeOpen}
          onOpenChange={setCustomizeOpen}
          initialTitle={title}
          initialGoal={goal}
          initialMountProjectIds={[...selectedMounts]}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={async (values) => {
            const outcome = await onAccept({
              proposalKey: proposal.proposalKey,
              ...(proposal.candidateSpace ? { candidateSpace: proposal.candidateSpace } : {}),
              title: values.title,
              goal: values.goal,
              ...(includeTopic ? { includeConversationId: proposal.conversationId } : {}),
              notesToLink: resolveNotesToLink(),
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
            });
            if (!outcome.ok) return outcome;
            openSpaceRoute(outcome.spaceId);
            return { ok: true };
          }}
        />
      ) : null}
    </>
  );
}
