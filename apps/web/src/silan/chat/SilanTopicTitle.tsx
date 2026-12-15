import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { type SilanConversationId, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { randomUUID } from "../../lib/utils";
import { rememberSilanRouteSelection } from "../../silan/shell/silanShellState";
import { useSilanSpacesState } from "../../silan/spaces";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { noCapability, noConversation, noTitle } from "./state";

export function SilanTopicTitle({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
  pinned,
  onTogglePin,
  onStartGroup,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | undefined;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly pinned: boolean;
  readonly onTogglePin?: (() => void) | undefined;
  readonly onStartGroup: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const title = useAtomValue(
    environmentId && conversationId
      ? silan.conversationTitle(environmentId, conversationId)
      : noTitle,
  );
  const envState = useAtomValue(
    environmentId === null ? noConversation : silan.stateAtom(environmentId),
  );
  const conversation =
    envState?.details.get(conversationId ?? ("" as SilanConversationId))?.conversation ??
    (conversationId ? envState?.conversations.find((c) => c.id === conversationId) : undefined);
  const { spaces, assignConversationToSpace } = useSilanSpacesState(environmentId);
  const effectiveSpaceId = conversation?.spaceId ?? draftSpaceId ?? null;
  const topicSpace = effectiveSpaceId
    ? (spaces.find((item) => item.id === effectiveSpaceId) ?? null)
    : null;
  const setTitle = useAtomCommand(silan.setConversationTitle);
  const canRename = useAtomValue(
    environmentId === null
      ? noCapability
      : silan.setConversationTitle.permissionAtom(environmentId),
  );
  const [renaming, setRenaming] = useState(false);

  const renderSpaceCrumb = () =>
    topicSpace ? (
      <button
        type="button"
        onClick={() => {
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId,
          });
          void navigate({
            to: "/spaces/$spaceId",
            params: { spaceId: topicSpace.id },
            ...(explicitEnvironmentId ? { search: { environmentId: explicitEnvironmentId } } : {}),
          });
        }}
        data-silan-crumb-space=""
        className="[-webkit-app-region:no-drag]"
      >
        <span className="max-w-44 truncate">{topicSpace.title}</span>
      </button>
    ) : null;

  // Blank New Topic: completely clean top-left when loose; Space crumb when scoped to a Space.
  if (!environmentId || !conversation) {
    return topicSpace ? (
      <div data-silan-crumb="" className="flex min-w-0 items-center gap-1">
        {renderSpaceCrumb()}
      </div>
    ) : (
      <div />
    );
  }

  const shown = title ?? conversation.title ?? gt("Untitled topic");
  if (renaming) {
    const finish = async (next: string) => {
      setRenaming(false);
      const trimmed = next.trim();
      if (!trimmed || trimmed === title) return;
      await setTitle({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          conversationId: conversation.id,
          expectedRevision: conversation.revision,
          title: trimmed,
        },
      });
    };
    return (
      <Input
        autoFocus
        size="sm"
        aria-label={gt("Rename")}
        defaultValue={title ?? conversation.title ?? ""}
        maxLength={256}
        className="max-w-80"
        onBlur={(event) => void finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setRenaming(false);
          }
        }}
      />
    );
  }

  const moveTargets = spaces.filter(
    (sp) =>
      (sp.status === "active" || sp.status === "paused") &&
      sp.id !== (conversation.spaceId ?? null),
  );

  return (
    <div
      data-silan-crumb=""
      className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1"
    >
      {topicSpace ? (
        <>
          {renderSpaceCrumb()}
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
        </>
      ) : null}
      <Menu>
        <MenuTrigger render={<button type="button" data-silan-crumb-title="" />} aria-label={shown}>
          <h1 className="min-w-0 truncate">{shown}</h1>
          <ChevronDownIcon
            aria-hidden="true"
            data-silan-crumb-chev=""
            className="size-3 shrink-0"
          />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuItem disabled={!canRename} onClick={() => setRenaming(true)}>
            {gt("Rename")}
          </MenuItem>
          <MenuItem disabled={!onTogglePin} onClick={() => onTogglePin?.()}>
            {pinned
              ? gt("Unpin", { $context: "silan topic pin" })
              : gt("Pin", { $context: "silan topic pin" })}
          </MenuItem>
          {moveTargets.map((sp) => (
            <MenuItem
              key={sp.id}
              onClick={() => void assignConversationToSpace(conversation.id, sp.id)}
            >
              {gt("Move to “{space}”", { space: sp.title })}
            </MenuItem>
          ))}
          {conversation.spaceId ? (
            <MenuItem onClick={() => void assignConversationToSpace(conversation.id, null)}>
              {gt("Move to Other topics")}
            </MenuItem>
          ) : null}
          <MenuItem onClick={onStartGroup}>{gt("Add to group…")}</MenuItem>
        </MenuPopup>
      </Menu>
      {conversation.lifecycle === "archived" ? (
        <>
          <span
            aria-hidden="true"
            className="shrink-0 text-xs text-muted-foreground/70 select-none"
          >
            ·
          </span>
          <span className="shrink-0 text-xs text-muted-foreground whitespace-nowrap">
            {gt("Archived", { $context: "silan topic title archived suffix" })}
          </span>
        </>
      ) : null}
    </div>
  );
}
