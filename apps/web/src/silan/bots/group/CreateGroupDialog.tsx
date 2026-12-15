import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroupMember,
  type SilanBotRosterEntry,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { Textarea } from "../../../components/ui/textarea";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../../spaces/silanSpacesQuery";
import { extractBotCommandErrorMessage, silanBots } from "../botOperations";
import {
  CREATE_GROUP_FORM_SECTION_ORDER,
  isBotCompatibleWithGroupSpace,
  resolveCreateGroupDialogMode,
  validateCreateGroupDraft,
} from "../groupState.logic";
import { SilanBotAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";

const SILAN_LEAD_VALUE = "__silan_lead__";
const NO_SPACE_SENTINEL = "__no_space__";

interface DraftGroupMemberRow {
  readonly rowKey: string;
  readonly botId: SilanBotId;
  readonly role: "helper" | "reviewer";
}

export function CreateGroupDialog({
  open,
  onOpenChange,
  environmentId,
  bots,
  initialMemberBotId,
  initialSpaceId,
  initialProjectId,
  rosterPending = false,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly initialMemberBotId?: string;
  readonly initialSpaceId?: SilanSpaceId | null;
  readonly initialProjectId?: ProjectId | null;
  readonly rosterPending?: boolean;
  readonly onCreated?: (groupId: SilanBotGroupId) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;

  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });

  const matchedSpaceFromProject = initialProjectId
    ? spaces.find((space) => space.mounts.some((m) => m.projectId === initialProjectId))?.id
    : undefined;

  const initialSelectedSpaceId = initialSpaceId ?? matchedSpaceFromProject ?? null;
  const isBotCompatibleWithSpace = isBotCompatibleWithGroupSpace;

  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [spaceSelection, setSpaceSelection] = useState<string>(
    initialSelectedSpaceId ?? NO_SPACE_SENTINEL,
  );
  const [leadSelection, setLeadSelection] = useState<string>(SILAN_LEAD_VALUE);
  const [draftMembers, setDraftMembers] = useState<ReadonlyArray<DraftGroupMemberRow> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveSpaceSelection =
    spaceSelection === NO_SPACE_SENTINEL
      ? NO_SPACE_SENTINEL
      : spaces.some((s) => s.id === spaceSelection)
        ? spaceSelection
        : initialSelectedSpaceId && spaces.some((s) => s.id === initialSelectedSpaceId)
          ? initialSelectedSpaceId
          : NO_SPACE_SENTINEL;
  const targetSpaceIdForBots =
    effectiveSpaceSelection === NO_SPACE_SENTINEL ? null : effectiveSpaceSelection;
  const selectableBots = bots.filter((bot) => isBotCompatibleWithSpace(bot, targetSpaceIdForBots));

  const defaultPreselectedBot =
    (initialMemberBotId
      ? (selectableBots.find((bot) => bot.id === initialMemberBotId) ??
        bots.find((bot) => bot.id === initialMemberBotId))
      : undefined) ??
    selectableBots.find((bot) => bot.tenancy === "permanent") ??
    selectableBots[0] ??
    bots[0];
  const members: ReadonlyArray<DraftGroupMemberRow> =
    draftMembers ??
    (defaultPreselectedBot
      ? [{ rowKey: "default-0", botId: defaultPreselectedBot.id, role: "helper" }]
      : []);
  const updateMembers = (
    updater: (prev: ReadonlyArray<DraftGroupMemberRow>) => ReadonlyArray<DraftGroupMemberRow>,
  ) => {
    setDraftMembers((prev) => updater(prev ?? members));
  };

  const handleSpaceSelectionChange = (next: string) => {
    setSpaceSelection(next);
    const nextTargetSpaceId = next === NO_SPACE_SENTINEL ? null : next;
    const compatible = bots.filter((bot) => isBotCompatibleWithSpace(bot, nextTargetSpaceId));
    if (leadSelection !== SILAN_LEAD_VALUE) {
      const leadBot = bots.find((bot) => bot.id === leadSelection);
      if (leadBot && !isBotCompatibleWithSpace(leadBot, nextTargetSpaceId)) {
        setLeadSelection(SILAN_LEAD_VALUE);
      }
    }
    updateMembers((prev) => {
      const kept = prev.filter((row) => {
        const found = bots.find((bot) => bot.id === row.botId);
        return found ? isBotCompatibleWithSpace(found, nextTargetSpaceId) : false;
      });
      if (kept.length > 0 || compatible.length === 0) return kept;
      const fallback = compatible.find((bot) => bot.tenancy === "permanent") ?? compatible[0]!;
      return [{ rowKey: randomUUID(), botId: fallback.id, role: "helper" }];
    });
  };

  const handleAddMember = () => {
    const pool = selectableBots.length > 0 ? selectableBots : bots;
    const used = new Set(members.map((item) => item.botId));
    const candidate = pool.find((bot) => !used.has(bot.id)) ?? pool[0];
    if (!candidate) return;
    updateMembers((prev) => [
      ...prev,
      {
        rowKey: randomUUID(),
        botId: candidate.id,
        role: prev.length === 1 ? "reviewer" : "helper",
      },
    ]);
  };

  const handleCreate = async () => {
    if (submitting) return;
    const dedupedMembers = new Map<SilanBotId, "helper" | "reviewer">();
    for (const row of members) {
      dedupedMembers.set(row.botId, row.role);
    }
    const lead: SilanProjectLead =
      leadSelection === SILAN_LEAD_VALUE
        ? { kind: "silan" }
        : { kind: "bot", botId: SilanBotId.make(leadSelection) };

    if (lead.kind === "bot" && !dedupedMembers.has(lead.botId)) {
      dedupedMembers.set(lead.botId, "helper");
    }

    const finalMembers: ReadonlyArray<SilanBotGroupMember> = [...dedupedMembers.entries()].map(
      ([botId, role]) => ({ botId, role }),
    );

    const validation = validateCreateGroupDraft({
      goal,
      memberCount: finalMembers.length,
    });
    if (validation === "missingGoal") {
      setErrorMessage(gt("Describe what this Group is solving together."));
      return;
    }
    if (validation === "missingMembers") {
      setErrorMessage(gt("Select at least one active Bot to start a Group."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    const derivedTitle =
      title.trim().length > 0
        ? title.trim()
        : Array.from(goal.trim().split(/[\r\n]/u, 1)[0] ?? "")
            .slice(0, 48)
            .join("")
            .trim() || gt("Untitled Group");

    const selectedSpace =
      effectiveSpaceSelection === NO_SPACE_SENTINEL
        ? null
        : (spaces.find((s) => s.id === effectiveSpaceSelection) ?? null);
    const defaultMount =
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing && m.isDefault) ??
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing) ??
      selectedSpace?.mounts[0] ??
      null;

    let conversationId = undefined;
    const convRes = await createSilanConversation({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        title: derivedTitle,
        ...(selectedSpace ? { spaceId: selectedSpace.id } : {}),
      },
    });
    if (AsyncResult.isSuccess(convRes)) {
      conversationId = convRes.value.conversation.id;
    }

    const groupId = SilanBotGroupId.make(randomUUID());
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "create",
          groupId,
          title: derivedTitle,
          goal: goal.trim(),
          spaceId: selectedSpace ? selectedSpace.id : null,
          projectId: selectedSpace
            ? defaultMount
              ? defaultMount.projectId
              : null
            : (initialProjectId ?? null),
          ...(conversationId ? { conversationId } : {}),
          lead,
          members: finalMembers,
        },
      },
    });

    setSubmitting(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }

    if (AsyncResult.isSuccess(result)) {
      if (onCreated) {
        onCreated(result.value.group.id);
        onOpenChange(false);
      } else {
        onOpenChange(false);
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: result.value.group.id },
          search: { environmentId, panel: "manage" },
        });
      }
    }
  };

  const selectedSpaceEntry =
    effectiveSpaceSelection === NO_SPACE_SENTINEL
      ? null
      : (spaces.find((s) => s.id === effectiveSpaceSelection) ?? null);
  const hasBoundRepo = Boolean(
    (selectedSpaceEntry && selectedSpaceEntry.mounts.length > 0) ||
    (!selectedSpaceEntry && initialProjectId),
  );
  const selectedLeadBot =
    leadSelection === SILAN_LEAD_VALUE ? null : bots.find((b) => b.id === leadSelection);
  const dialogMode = resolveCreateGroupDialogMode({
    activeBotCount: bots.length,
    rosterPending,
  });

  const handleOpenCreateBotFirst = () => {
    onOpenChange(false);
    void navigate({
      to: "/bots",
      search: {
        environmentId,
        flow: "create",
        ...(selectedSpaceEntry ? { spaceId: selectedSpaceEntry.id } : {}),
      },
    });
  };

  const renderFormSection = (section: (typeof CREATE_GROUP_FORM_SECTION_ORDER)[number]) => {
    if (section === "goal") {
      return (
        <label
          key="goal"
          data-testid="create-group-section-goal"
          className="flex flex-col gap-1.5 text-xs font-medium text-foreground"
        >
          <span>{gt("What are you solving together?")}</span>
          <Textarea
            rows={2}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder={gt(
              "e.g. Organize this week's release plan and double-check the launch checklist",
            )}
            maxLength={1000}
          />
        </label>
      );
    }

    if (section === "members") {
      return (
        <div
          key="members"
          data-testid="create-group-section-members"
          className="flex flex-col gap-2"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">
              {gt("Who to bring in & role split")}
            </span>
            <button type="button" data-silan-txt-act="" onClick={handleAddMember}>
              {gt("+ Add another Bot")}
            </button>
          </div>

          <div data-silan-bot-mist="" className="flex flex-col rounded-xl px-3 py-1">
            <div className="flex items-center gap-2.5 py-2 text-xs">
              {selectedLeadBot ? (
                <SilanBotAvatar seed={selectedLeadBot.avatar.seed} size={24} />
              ) : (
                <SilanMonogramAvatar size={24} />
              )}
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt("Single accountable lead")}
                      className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground outline-none hover:text-primary"
                    />
                  }
                >
                  <span>{selectedLeadBot ? selectedLeadBot.name : "Silan"}</span>
                  <ChevronDownIcon className="size-3 text-muted-foreground" />
                </MenuTrigger>
                <MenuPopup align="start">
                  <MenuItem onClick={() => setLeadSelection(SILAN_LEAD_VALUE)}>
                    <SilanMonogramAvatar size={18} />
                    <span>Silan</span>
                  </MenuItem>
                  {(selectableBots.length > 0 ? selectableBots : bots).map((bot) => (
                    <MenuItem key={bot.id} onClick={() => setLeadSelection(bot.id)}>
                      <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                      <span>{bot.name}</span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <span className="truncate text-2xs text-muted-foreground">
                {gt("Coordinates tasks & merges")}
              </span>
              <span data-silan-grp-role-tag="lead" className="ms-auto">
                {gt("Single lead")}
              </span>
            </div>

            {members.map((row) => {
              const selectedBot = bots.find((b) => b.id === row.botId);
              return (
                <div
                  key={row.rowKey}
                  className="flex items-center gap-2.5 border-t border-border/70 py-2 text-xs"
                >
                  <SilanBotAvatar seed={selectedBot?.avatar.seed ?? "eng"} size={24} />
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          aria-label={gt("Member Bot")}
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground outline-none hover:text-primary"
                        />
                      }
                    >
                      <span>{selectedBot?.name ?? row.botId}</span>
                      <ChevronDownIcon className="size-3 text-muted-foreground" />
                    </MenuTrigger>
                    <MenuPopup align="start">
                      {(selectableBots.length > 0 ? selectableBots : bots).map((bot) => (
                        <MenuItem
                          key={bot.id}
                          onClick={() =>
                            updateMembers((prev) =>
                              prev.map((item) =>
                                item.rowKey === row.rowKey ? { ...item, botId: bot.id } : item,
                              ),
                            )
                          }
                        >
                          <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                          <span>{bot.name}</span>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>

                  <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                    {row.role === "reviewer"
                      ? gt("Strictly read-only, file edits blocked")
                      : hasBoundRepo
                        ? gt("Edits files in an isolated copy")
                        : gt("Member (notes & topics)")}
                  </span>

                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          aria-label={gt("Member role")}
                          data-silan-grp-role-sel=""
                          data-surface="paper"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
                        />
                      }
                    >
                      <span>{row.role === "reviewer" ? gt("Reviewing") : gt("Helping")}</span>
                      <ChevronDownIcon className="size-3 opacity-75" />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem
                        onClick={() =>
                          updateMembers((prev) =>
                            prev.map((item) =>
                              item.rowKey === row.rowKey ? { ...item, role: "helper" } : item,
                            ),
                          )
                        }
                      >
                        {gt("Helping · Can edit files")}
                      </MenuItem>
                      <MenuItem
                        onClick={() =>
                          updateMembers((prev) =>
                            prev.map((item) =>
                              item.rowKey === row.rowKey ? { ...item, role: "reviewer" } : item,
                            ),
                          )
                        }
                      >
                        {gt("Reviewing · Strictly read-only")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>

                  {members.length > 1 ? (
                    <button
                      type="button"
                      aria-label={gt("Remove member")}
                      onClick={() =>
                        updateMembers((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
                      }
                      className="inline-grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div
        key="details"
        data-testid="create-group-section-details"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{gt("Group name (optional)")}</span>
            <span>{gt("Leave blank to auto-name")}</span>
          </span>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={gt("Leave blank to name it after the goal")}
            maxLength={160}
          />
        </label>

        <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{gt("Space (optional)")}</span>
          <Select
            value={effectiveSpaceSelection}
            onValueChange={(next) => {
              if (next) handleSpaceSelectionChange(next);
            }}
          >
            <SelectTrigger aria-label={gt("Space (optional)")}>
              <SelectValue>
                {selectedSpaceEntry ? (
                  <span className="inline-flex items-center gap-2">
                    <SilanSpaceSeal space={selectedSpaceEntry} size="xs" />
                    <span className="truncate">{selectedSpaceEntry.title}</span>
                  </span>
                ) : (
                  gt("No bound space (independent)")
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={NO_SPACE_SENTINEL}>
                {gt("No bound space (independent)")}
              </SelectItem>
              {spaces.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  <span className="inline-flex items-center gap-2">
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-135">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("New group")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt("Group multiple bots in one conversation with a designated lead.")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {dialogMode === "loading" ? (
            <p className="text-sm text-muted-foreground" role="status">
              {gt("Loading Bot roster…")}
            </p>
          ) : dialogMode === "needsBot" ? (
            <div
              data-silan-bot-mist=""
              data-testid="create-group-zero-bots"
              className="flex flex-col gap-3 rounded-xl p-4"
            >
              <p className="text-sm text-foreground">
                {gt("Create your first Bot before starting a Group.")}
              </p>
              <p className="text-xs text-muted-foreground">
                {gt(
                  "Groups bring Silan and your Bots together on one shared goal. Start with a template or blank Bot, then invite it into a Group.",
                )}
              </p>
              <div className="pt-1">
                <Button type="button" variant="default" onClick={handleOpenCreateBotFirst}>
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                  <span>{gt("Create a Bot first")}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              {CREATE_GROUP_FORM_SECTION_ORDER.map((section) => renderFormSection(section))}

              {errorMessage ? (
                <p role="alert" className="text-xs text-destructive">
                  {errorMessage}
                </p>
              ) : null}
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {gt("Cancel")}
          </Button>
          {dialogMode === "form" ? (
            <Button
              type="button"
              variant="default"
              disabled={submitting}
              onClick={() => void handleCreate()}
            >
              {submitting ? gt("Creating…") : gt("New group")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
