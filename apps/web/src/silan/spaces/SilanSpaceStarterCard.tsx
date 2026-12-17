import { useGT } from "gt-react";
import { FileTextIcon, FolderOpenIcon, MessageSquareIcon } from "lucide-react";
import type { ComponentType } from "react";

/** A brand-new space has no topics, notes, folders, Bots, or tasks yet. */
export function isFreshSilanSpace(input: {
  readonly topicCount: number;
  readonly noteCount: number;
  readonly mountCount: number;
  readonly botCount: number;
  readonly workCount: number;
}): boolean {
  return (
    input.topicCount === 0 &&
    input.noteCount === 0 &&
    input.mountCount === 0 &&
    input.botCount === 0 &&
    input.workCount === 0
  );
}

/**
 * One calm card with three ways to start, shown instead of the empty overview sections;
 * the regular sections appear once the space holds anything.
 */
export function SilanSpaceStarterCard({
  onStartTopic,
  onCreateNote,
  onMountFolder,
}: {
  readonly onStartTopic: () => void;
  readonly onCreateNote: () => void;
  readonly onMountFolder: (() => void) | null;
}) {
  const gt = useGT();
  const choices: ReadonlyArray<{
    readonly id: string;
    readonly icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
    readonly title: string;
    readonly detail: string;
    readonly onClick: () => void;
  }> = [
    {
      id: "topic",
      icon: MessageSquareIcon,
      title: gt("Start a conversation", { $context: "silan space starter" }),
      detail: gt("Talk it through with Silan. The topic stays in this space."),
      onClick: onStartTopic,
    },
    {
      id: "note",
      icon: FileTextIcon,
      title: gt("Write the first note", { $context: "silan space starter" }),
      detail: gt("Plans, references, or drafts that belong to this space."),
      onClick: onCreateNote,
    },
    ...(onMountFolder
      ? [
          {
            id: "folder",
            icon: FolderOpenIcon,
            title: gt("Add a local folder", { $context: "silan space starter" }),
            detail: gt("Let Silan and Bots read and work on files in one folder."),
            onClick: onMountFolder,
          },
        ]
      : []),
  ];

  return (
    <section
      aria-label={gt("Get started with this space")}
      data-silan-space-starter=""
      className="rounded-xl border border-border/70 px-4 py-3.5"
    >
      <h2 className="text-silan-heading font-medium text-foreground">
        {gt("Get started", { $context: "silan space starter" })}
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {gt("Pick one. The rest of this page fills in as you go.")}
      </p>
      <ul className="mt-2.5 flex flex-col">
        {choices.map((choice) => {
          const Icon = choice.icon;
          return (
            <li key={choice.id} className="border-t border-border/60 first:border-t-0">
              <button
                type="button"
                data-silan-space-starter-choice={choice.id}
                onClick={choice.onClick}
                className="flex w-full cursor-pointer items-start gap-3 rounded-md px-1 py-2.5 text-start outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block text-silan-nav font-medium text-foreground">
                    {choice.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">{choice.detail}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
