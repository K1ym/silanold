import { type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotCategory,
  SilanBotProjectRole,
  SilanBotRunner,
  SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { useGT } from "gt-react";
import { RefreshCwIcon, XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { type ProviderInstanceEntry } from "../../providerInstances";
import { SilanCreateSpaceDialog, useSilanSpacesState } from "../spaces";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { BUILTIN_BOT_AVATAR_PRESETS, shuffleBotPortraitSeed } from "./botAssets";
import { resolveAvailableSpacesForRow } from "./botTemplates.logic";
import { formatBotRoleLabel, UNCATEGORIZED_SENTINEL } from "./BotProposalAndKeepDialogs";
import {
  BotRunnerEffortGauges,
  BotRunnerSelect,
  SilanBotAvatar,
  type SilanModelRunnerOptionConfig,
} from "./SilanBotAvatar";

export const NEW_CATEGORY_SENTINEL = "__new_category__";
export const NO_SPACE_SENTINEL = "__no_space__";
export const NEW_SPACE_SENTINEL = "__new_space__";

export interface DraftSpaceMembershipRow {
  readonly rowKey: string;
  readonly spaceId: SilanSpaceId;
  readonly role: SilanBotProjectRole;
}

export function CreateSpaceDialogForBot({
  environmentId,
  onOpenChange,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (created: { readonly spaceId: SilanSpaceId; readonly title: string }) => void;
}) {
  const { createSpace, mountableProjects, mountSharingMap } = useSilanSpacesState(environmentId);
  return (
    <SilanCreateSpaceDialog
      open
      onOpenChange={onOpenChange}
      mountableProjects={mountableProjects}
      mountSharingMap={mountSharingMap}
      onSubmit={async (values) => {
        const result = await createSpace({
          title: values.title,
          goal: values.goal,
          mountProjectIds: values.mountProjectIds,
          localMounts: values.localMounts,
        });
        if (!result.ok) return result;
        onCreated({
          spaceId: result.spaceId,
          title: values.title.trim() || result.spaceId,
        });
        return { ok: true };
      }}
    />
  );
}

export function CreateBotAvatarPicker({
  avatarSeed,
  extraAvatarSeed,
  extraAvatarLabel,
  name,
  isChinese,
  onSelectSeed,
}: {
  readonly avatarSeed: string;
  readonly extraAvatarSeed: string | null;
  readonly extraAvatarLabel: string;
  readonly name: string;
  readonly isChinese: boolean;
  readonly onSelectSeed: (seed: string | ((prev: string) => string)) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SilanBotAvatar seed={avatarSeed} state="idle" size={34} alt={name || gt("Bot")} />
      <div className="flex flex-wrap items-center gap-1.5">
        {extraAvatarSeed ? (
          <button
            type="button"
            onClick={() => onSelectSeed(extraAvatarSeed)}
            aria-label={extraAvatarLabel}
            aria-pressed={avatarSeed === extraAvatarSeed}
            className={cn(
              "cursor-pointer rounded-full p-0.5 outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              avatarSeed === extraAvatarSeed
                ? "ring-2 ring-primary"
                : "opacity-80 hover:opacity-100",
            )}
          >
            <SilanBotAvatar seed={extraAvatarSeed} size={28} />
          </button>
        ) : null}
        {BUILTIN_BOT_AVATAR_PRESETS.map((preset) => {
          const selected = avatarSeed === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectSeed(preset.id)}
              aria-label={isChinese ? preset.labelZh : preset.labelEn}
              aria-pressed={selected}
              className={cn(
                "cursor-pointer rounded-full p-0.5 outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                selected ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100",
              )}
            >
              <SilanBotAvatar seed={preset.id} size={28} />
            </button>
          );
        })}
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => onSelectSeed((prev) => shuffleBotPortraitSeed(prev))}
        >
          <RefreshCwIcon className="size-3" aria-hidden="true" />
          <span>{gt("Shuffle")}</span>
        </Button>
      </div>
    </div>
  );
}

export function CreateBotSpacesSection({
  spaces,
  visibleSpaceRows,
  isProposalSpaceLocked,
  canAddAnotherSpace,
  resolveSpaceTitle,
  onOpenCreateSpace,
  onAddSpaceRow,
  onChangeSpaceRows,
}: {
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly visibleSpaceRows: ReadonlyArray<DraftSpaceMembershipRow>;
  readonly isProposalSpaceLocked: boolean;
  readonly canAddAnotherSpace: boolean;
  readonly resolveSpaceTitle: (spaceId: SilanSpaceId) => string;
  readonly onOpenCreateSpace: () => void;
  readonly onAddSpaceRow: () => void;
  readonly onChangeSpaceRows: (rows: ReadonlyArray<DraftSpaceMembershipRow>) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-1.5" data-testid="create-bot-spaces-section">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{gt("Spaces & permissions")}</span>
        <div className="flex items-center gap-1">
          {!isProposalSpaceLocked ? (
            <Button type="button" size="xs" variant="ghost" onClick={onOpenCreateSpace}>
              {gt("+ New space")}
            </Button>
          ) : null}
          {canAddAnotherSpace ? (
            <Button type="button" size="xs" variant="ghost" onClick={onAddSpaceRow}>
              {gt("+ Join space")}
            </Button>
          ) : null}
        </div>
      </div>

      {visibleSpaceRows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          {spaces.length === 0 ? gt("No spaces yet") : gt("None")}
        </div>
      ) : (
        <div data-silan-bot-mist="" className="flex flex-col gap-1.5 rounded-xl p-2">
          {visibleSpaceRows.map((row, rowIndex) => {
            const availableForRow = resolveAvailableSpacesForRow(
              spaces,
              visibleSpaceRows,
              row.rowKey,
            );
            const selectedSpace = spaces.find((s) => s.id === row.spaceId);
            const isPureResearch = selectedSpace ? selectedSpace.mounts.length === 0 : false;
            const spaceTitle = resolveSpaceTitle(row.spaceId);

            return (
              <div
                key={row.rowKey}
                className={cn(
                  "flex flex-wrap items-center gap-2 py-1",
                  rowIndex > 0 && "border-t border-border pt-2",
                )}
              >
                <SilanSpaceSeal space={{ id: row.spaceId, title: spaceTitle }} size="sm" />

                <div className="min-w-36 flex-1">
                  <Select
                    value={row.spaceId}
                    disabled={isProposalSpaceLocked}
                    onValueChange={(nextId) => {
                      if (!nextId) return;
                      onChangeSpaceRows(
                        visibleSpaceRows.map((item) =>
                          item.rowKey === row.rowKey
                            ? { ...item, spaceId: nextId as SilanSpaceId }
                            : item,
                        ),
                      );
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt("Space")}>
                      <SelectValue>
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <span className="truncate">{spaceTitle}</span>
                          {isPureResearch ? (
                            <span className="text-2xs text-muted-foreground">
                              {gt("· 0 mounts")}
                            </span>
                          ) : null}
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {availableForRow.map((space) => (
                        <SelectItem key={space.id} value={space.id}>
                          <span className="inline-flex items-center gap-2">
                            <SilanSpaceSeal space={space} size="xs" />
                            <span className="truncate">{space.title}</span>
                            {space.mounts.length === 0 ? (
                              <span className="text-2xs text-muted-foreground">
                                {gt("0 mounts · Research")}
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="w-44 shrink-0">
                  <Select
                    value={row.role}
                    onValueChange={(nextRole) => {
                      if (nextRole === "lead" || nextRole === "member" || nextRole === "reviewer") {
                        onChangeSpaceRows(
                          visibleSpaceRows.map((item) =>
                            item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                          ),
                        );
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt("Role")}>
                      <SelectValue>{formatBotRoleLabel(row.role, gt, isPureResearch)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="lead">{gt("Lead")}</SelectItem>
                      <SelectItem value="member">
                        {isPureResearch
                          ? gt("Member (notes & topics)")
                          : gt("Member (can edit files)")}
                      </SelectItem>
                      <SelectItem value="reviewer">
                        {gt("Reviewer (strictly read-only)")}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                {row.role === "reviewer" ? (
                  <span className="text-xs text-muted-foreground">
                    {gt("Read-only", { $context: "silan bot space chip role" })}
                  </span>
                ) : null}

                {!isProposalSpaceLocked ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt("Remove space")}
                    onClick={() =>
                      onChangeSpaceRows(
                        visibleSpaceRows.filter((item) => item.rowKey !== row.rowKey),
                      )
                    }
                  >
                    <XIcon className="size-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function CreateBotTier3Fields({
  includeExecutor,
  hasReadyRunner,
  effectiveRunner,
  providerEntries,
  silanModel,
  tenancy,
  categorySelection,
  categories,
  newCategoryName,
  instructions,
  onChangeRunner,
  onChangeTenancy,
  onChangeCategorySelection,
  onChangeNewCategoryName,
  onChangeInstructions,
}: {
  readonly includeExecutor: boolean;
  readonly hasReadyRunner: boolean;
  readonly effectiveRunner: SilanBotRunner | null;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly tenancy: SilanBotTenancy;
  readonly categorySelection: string;
  readonly categories: ReadonlyArray<SilanBotCategory>;
  readonly newCategoryName: string;
  readonly instructions: string;
  readonly onChangeRunner: (runner: SilanBotRunner | null) => void;
  readonly onChangeTenancy: (tenancy: SilanBotTenancy) => void;
  readonly onChangeCategorySelection: (value: string) => void;
  readonly onChangeNewCategoryName: (value: string) => void;
  readonly onChangeInstructions: (value: string) => void;
}) {
  const gt = useGT();
  const temporaryLabel = gt("Temporary", { $context: "silan bot tenancy" });
  return (
    <div data-silan-tier-box="">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {includeExecutor ? (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>{gt("Executor")}</span>
            {hasReadyRunner ? (
              <BotRunnerSelect
                value={effectiveRunner}
                entries={providerEntries}
                {...(silanModel ? { silanModel } : {})}
                ariaLabel={gt("Executor")}
                showEffortGauges={false}
                onChange={onChangeRunner}
                wrapperClassName="w-full"
              />
            ) : (
              <div className="rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                {gt("Waiting for coding provider")}
              </div>
            )}
          </div>
        ) : null}

        <div
          className={cn(
            "flex flex-col gap-1 text-xs text-muted-foreground",
            !includeExecutor && "sm:col-span-2",
          )}
        >
          <span>{tenancy === "temporary" ? gt("Tenancy") : gt("Tenancy & category")}</span>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <Select
                value={tenancy}
                onValueChange={(next) => {
                  if (next === "permanent" || next === "temporary") {
                    onChangeTenancy(next);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Tenancy")}>
                  <SelectValue>
                    {tenancy === "permanent" ? gt("Permanent Bot") : temporaryLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="permanent">{gt("Permanent Bot")}</SelectItem>
                  <SelectItem value="temporary">{temporaryLabel}</SelectItem>
                </SelectPopup>
              </Select>
            </div>

            {tenancy === "permanent" ? (
              <div className="min-w-0 flex-1">
                <Select
                  value={categorySelection}
                  onValueChange={(next) => {
                    if (next) onChangeCategorySelection(next);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Category")}>
                    <SelectValue>
                      {categorySelection === UNCATEGORIZED_SENTINEL
                        ? gt("Uncategorized")
                        : categorySelection === NEW_CATEGORY_SENTINEL
                          ? gt("+ New category…")
                          : (categories.find((c) => c.id === categorySelection)?.name ??
                            gt("Uncategorized"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={UNCATEGORIZED_SENTINEL}>{gt("Uncategorized")}</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={NEW_CATEGORY_SENTINEL}>{gt("+ New category…")}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </div>

          {tenancy === "permanent" && categorySelection === NEW_CATEGORY_SENTINEL ? (
            <div className="mt-1">
              <Input
                size="sm"
                aria-label={gt("Category name")}
                value={newCategoryName}
                onChange={(event) => onChangeNewCategoryName(event.target.value)}
                maxLength={64}
              />
            </div>
          ) : null}
        </div>
      </div>

      {includeExecutor && hasReadyRunner ? (
        <BotRunnerEffortGauges
          value={effectiveRunner}
          entries={providerEntries}
          {...(silanModel ? { silanModel } : {})}
          compact
          onChange={onChangeRunner}
        />
      ) : null}

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{gt("Working instructions")}</span>
        <Textarea
          rows={2}
          value={instructions}
          onChange={(event) => onChangeInstructions(event.target.value)}
        />
      </label>
    </div>
  );
}
