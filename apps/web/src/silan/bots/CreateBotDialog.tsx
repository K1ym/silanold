import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  silanBotRunnerEqual,
  type SilanBotCategory,
  type SilanBotGroupId,
  type SilanBotId,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanBotTemplate,
  type SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversation, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { BotIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { randomUUID } from "../../lib/utils";
import { type ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { BotEnableRecap } from "./BotEnableRecap";
import { BUILTIN_BOT_AVATAR_PRESETS, normalizeBotAvatarSeed } from "./botAssets";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  applyPrimaryBotSpaceSelection,
  switchCreateBotTabDrafts,
  validateCreateBotDraft,
  type BotsCreateTab,
  type CreateBotTabDraftMap,
} from "./botState.logic";
import {
  FALLBACK_SILAN_BOT_TEMPLATES,
  findBotTemplateById,
  localizeBotTemplate,
  pickNextUnusedSpaceId,
  pickPreferredRunnerForTemplate,
  type SilanBotTemplateFilterCategory,
} from "./botTemplates.logic";
import { UNCATEGORIZED_SENTINEL } from "./BotProposalAndKeepDialogs";
import {
  CreateBotAvatarPicker,
  CreateBotSpacesSection,
  CreateBotTier3Fields,
  CreateSpaceDialogForBot,
  NEW_CATEGORY_SENTINEL,
  NEW_SPACE_SENTINEL,
  NO_SPACE_SENTINEL,
  type DraftSpaceMembershipRow,
} from "./CreateBotFormFields";
import {
  buildInitialBotSpaceRows,
  buildSpaceMembershipPatches,
  pickDefaultBotRunner,
} from "./createBotHelpers";
import { CreateBotBlankTab, CreateBotSilanDraftTab, CreateBotTemplateTab } from "./CreateBotTabs";
import { buildRunnerOptions } from "./SilanBotAvatar";
import { useSilanBotDraftFlow } from "./useSilanBotDraftFlow";

export function CreateBotDialog({
  open,
  onOpenChange,
  environmentId,
  categories,
  providerEntries,
  proposalBot,
  initialTab,
  initialTemplateId,
  initialSpaceId,
  autoJoinGroupId,
  activeConversation,
  onCreated,
  onNavigateAway,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly categories: ReadonlyArray<SilanBotCategory>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly proposalBot?: SilanBotRosterEntry | null;
  readonly initialTab?: BotsCreateTab;
  readonly initialTemplateId?: string | null;
  readonly initialSpaceId?: SilanSpaceId | null;
  readonly autoJoinGroupId?: SilanBotGroupId | null;
  readonly activeConversation?: SilanConversation | null;
  readonly onCreated?: (botId: SilanBotId) => void;
  readonly onNavigateAway?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const navigate = useNavigate();
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const botWorkspace = useSilanBotWorkspace(environmentId);
  const templatesQuery = useEnvironmentQuery(
    silanBots.templatesQueryAtom({ environmentId, input: environmentId }),
  );
  const templates: ReadonlyArray<SilanBotTemplate> =
    templatesQuery.data?.templates && templatesQuery.data.templates.length > 0
      ? templatesQuery.data.templates
      : FALLBACK_SILAN_BOT_TEMPLATES;

  const createBotFromTemplate = useAtomCommand(silanBots.createBotFromTemplate, {
    reportFailure: false,
  });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateCategory = useAtomCommand(silanBots.mutateBotCategory, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedSilanModelName = serverConfig?.settings.silanModel?.model?.trim() || undefined;
  const silanModelConfig = {
    ready: Boolean(savedSilanModelName),
    modelLabel: savedSilanModelName,
    providerLabel: gt("Silan model (no CLI needed)"),
  };
  const readyRunnerOptions = buildRunnerOptions(providerEntries, silanModelConfig);
  const resolvedDefaultTemplate: SilanBotTemplate =
    findBotTemplateById(initialTemplateId, templates) ?? templates[0]!;
  const initialMode: BotsCreateTab = proposalBot
    ? "blank"
    : initialTemplateId
      ? "template"
      : (initialTab ?? "template");

  const [mode, setMode] = useState<BotsCreateTab>(initialMode);
  const [tabDrafts, setTabDrafts] = useState<CreateBotTabDraftMap>({});
  const [templateCategory, setTemplateCategory] = useState<SilanBotTemplateFilterCategory>("all");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(resolvedDefaultTemplate.id);
  const [tier2Open, setTier2Open] = useState<boolean>(Boolean(proposalBot));
  const [tier3Open, setTier3Open] = useState<boolean>(false);

  const selectedTemplateRaw = findBotTemplateById(selectedTemplateId, templates) ?? templates[0]!;
  const selectedTemplate = localizeBotTemplate(selectedTemplateRaw, isChinese, gt);

  const preferredTemplateRunner = (() => {
    const picked = pickPreferredRunnerForTemplate(resolvedDefaultTemplate, readyRunnerOptions);
    return picked ? picked.runner : pickDefaultBotRunner(providerEntries, silanModelConfig);
  })();

  const initialRunner = proposalBot
    ? readyRunnerOptions.some((opt) => silanBotRunnerEqual(opt.runner, proposalBot.defaultRunner))
      ? proposalBot.defaultRunner
      : pickDefaultBotRunner(providerEntries, silanModelConfig)
    : initialMode === "template"
      ? preferredTemplateRunner
      : pickDefaultBotRunner(providerEntries, silanModelConfig);

  const [avatarSeed, setAvatarSeed] = useState<string>(
    proposalBot?.avatar.seed ??
      (initialMode === "template" ? resolvedDefaultTemplate.avatarPresetId : "eng"),
  );
  const [name, setName] = useState<string>(
    proposalBot?.name ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.name.zh
          : resolvedDefaultTemplate.name.en
        : ""),
  );
  const [summary, setSummary] = useState<string>(
    proposalBot?.summary ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.summary.zh
          : resolvedDefaultTemplate.summary.en
        : ""),
  );
  const [instructions, setInstructions] = useState<string>(
    proposalBot?.instructions ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.instructions.zh
          : resolvedDefaultTemplate.instructions.en
        : ""),
  );
  const [runner, setRunner] = useState<SilanBotRunner | null>(initialRunner);
  const effectiveRunner: SilanBotRunner | null =
    runner === null && readyRunnerOptions[0] ? readyRunnerOptions[0].runner : runner;
  const [tenancy, setTenancy] = useState<SilanBotTenancy>(
    proposalBot?.tenancy ??
      (initialMode === "template" ? resolvedDefaultTemplate.defaultTenancy : "permanent"),
  );
  const [categorySelection, setCategorySelection] = useState<string>(
    proposalBot?.categoryId ?? UNCATEGORIZED_SENTINEL,
  );
  const [newCategoryName, setNewCategoryName] = useState<string>("");
  const [spaceRowsState, setSpaceRowsState] =
    useState<ReadonlyArray<DraftSpaceMembershipRow> | null>(null);
  const [createSpaceOpen, setCreateSpaceOpen] = useState<boolean>(false);
  const [createdSpaceTitles, setCreatedSpaceTitles] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hasReadyRunner = readyRunnerOptions.length > 0;
  const draftFlow = useSilanBotDraftFlow({
    environmentId,
    rosterBots: botWorkspace.roster?.bots ?? [],
    spaces,
    initialSpaceId,
    activeConversation,
    submitting,
    onOpenChange,
    onSetError: setErrorMessage,
  });

  const displayedErrorMessage = errorMessage ?? draftFlow.draftOutcomeError;

  const defaultSpaceRows = buildInitialBotSpaceRows({
    proposalBot,
    spaces,
    initialSpaceId,
    defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
  });

  const allSpaceRows = spaceRowsState ?? defaultSpaceRows;
  const visibleSpaceRows = tenancy === "temporary" ? allSpaceRows.slice(0, 1) : allSpaceRows;
  const isProposalSpaceLocked =
    proposalBot !== undefined &&
    proposalBot !== null &&
    proposalBot.tenancy === "temporary" &&
    proposalBot.spaceId !== undefined &&
    proposalBot.spaceId !== null;

  const applyTemplateToForm = (template: SilanBotTemplate) => {
    const localized = localizeBotTemplate(template, isChinese, gt);
    const preferred = pickPreferredRunnerForTemplate(template, readyRunnerOptions);
    setSelectedTemplateId(template.id);
    setAvatarSeed(template.avatarPresetId);
    setName(localized.name);
    setSummary(localized.summary);
    setInstructions(localized.instructions);
    setTenancy(template.defaultTenancy);
    if (preferred) {
      setRunner(preferred.runner);
    }
    setErrorMessage(null);
    if (spaceRowsState === null && initialSpaceId) {
      setSpaceRowsState(null);
    }
  };

  const handleModeChange = (nextMode: BotsCreateTab) => {
    if (nextMode === mode) return;
    const { nextSavedDrafts, restoredDraft } = switchCreateBotTabDrafts({
      currentMode: mode,
      nextMode,
      currentDraft: {
        avatarSeed,
        name,
        summary,
        instructions,
        runner,
        tenancy,
        tier2Open,
        tier3Open,
      },
      savedDrafts: tabDrafts,
    });
    setTabDrafts(nextSavedDrafts);
    setMode(nextMode);
    setErrorMessage(null);
    if (restoredDraft !== null) {
      setAvatarSeed(restoredDraft.avatarSeed);
      setName(restoredDraft.name);
      setSummary(restoredDraft.summary);
      setInstructions(restoredDraft.instructions);
      setRunner(restoredDraft.runner);
      setTenancy(restoredDraft.tenancy);
      setTier2Open(restoredDraft.tier2Open);
      setTier3Open(restoredDraft.tier3Open);
      return;
    }
    if (nextMode === "template") {
      applyTemplateToForm(selectedTemplateRaw);
      setTier2Open(false);
      setTier3Open(false);
    } else if (nextMode === "blank") {
      setAvatarSeed("eng");
      setName("");
      setSummary("");
      setInstructions("");
      setTenancy("permanent");
      setTier2Open(false);
      setTier3Open(false);
    } else if (nextMode === "silan") {
      if (!draftFlow.silanDraftNeed.trim() && (name.trim() || summary.trim())) {
        draftFlow.setSilanDraftNeed([name.trim(), summary.trim()].filter(Boolean).join(": "));
      }
    }
  };

  const nextUnusedSpaceId = pickNextUnusedSpaceId(
    spaces,
    visibleSpaceRows.map((row) => row.spaceId),
  );

  const handleAddSpaceRow = () => {
    if (isProposalSpaceLocked) return;
    if (tenancy === "temporary" && visibleSpaceRows.length >= 1) return;
    if (!nextUnusedSpaceId) return;
    setSpaceRowsState([
      ...visibleSpaceRows,
      {
        rowKey: randomUUID(),
        spaceId: nextUnusedSpaceId,
        role: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
      },
    ]);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!hasReadyRunner || !effectiveRunner) {
      setTier3Open(true);
      setErrorMessage(gt("Install and sign in to a coding provider first."));
      return;
    }
    const validation = validateCreateBotDraft({
      name,
      summary,
      runner: effectiveRunner,
    });
    if (validation === "missingName") {
      if (mode === "template") setTier2Open(true);
      setErrorMessage(gt("Enter a name for this Bot."));
      return;
    }
    if (validation === "missingSummary") {
      if (mode === "template") setTier2Open(true);
      setErrorMessage(gt("Enter a one-line specialty."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    let resolvedCategoryId: SilanBotCategoryId | null = null;
    if (tenancy === "permanent") {
      if (categorySelection === NEW_CATEGORY_SENTINEL) {
        const trimmedCategory = newCategoryName.trim();
        if (trimmedCategory.length === 0) {
          setSubmitting(false);
          setTier3Open(true);
          setErrorMessage(gt("Enter a category name or choose Uncategorized."));
          return;
        }
        const createdCategoryId = SilanBotCategoryId.make(randomUUID());
        const categoryRes = await mutateCategory({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "create",
              categoryId: createdCategoryId,
              name: trimmedCategory,
            },
          },
        });
        const catErr = extractBotCommandErrorMessage(categoryRes, gt);
        if (catErr !== null) {
          setSubmitting(false);
          setErrorMessage(catErr);
          return;
        }
        resolvedCategoryId = createdCategoryId;
      } else if (categorySelection !== UNCATEGORIZED_SENTINEL) {
        resolvedCategoryId = SilanBotCategoryId.make(categorySelection);
      }
    }

    const { spaceMembershipPatches, boundSpaceId } = buildSpaceMembershipPatches(
      visibleSpaceRows,
      tenancy,
    );
    const normalizedSeed = normalizeBotAvatarSeed(avatarSeed);
    const trimmedInstructions = instructions.trim();
    const sharedBotPayload = {
      name: name.trim(),
      avatar: { seed: normalizedSeed },
      summary: summary.trim(),
      ...(trimmedInstructions.length > 0 ? { instructions: trimmedInstructions } : {}),
      defaultRunner: effectiveRunner,
      tenancy,
      spaceId: boundSpaceId,
      categoryId: resolvedCategoryId,
      spaceMemberships: spaceMembershipPatches,
    };

    const result = proposalBot
      ? await mutateBot({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "acceptProposal",
              botId: proposalBot.id,
              expectedRevision: proposalBot.revision,
              ...sharedBotPayload,
            },
          },
        })
      : mode === "template"
        ? await createBotFromTemplate({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              templateId: selectedTemplateRaw.id,
              locale: isChinese ? "zh" : "en",
              createSkillNote: true,
              ...sharedBotPayload,
            },
          })
        : await mutateBot({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "create",
                createSkillNote: true,
                ...sharedBotPayload,
              },
            },
          });

    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setSubmitting(false);
      setErrorMessage(err);
      return;
    }

    if (AsyncResult.isSuccess(result)) {
      const createdBot = result.value.bot;

      if (autoJoinGroupId) {
        const targetGroup = (botWorkspace.roster?.groups ?? []).find(
          (g) => g.id === autoJoinGroupId,
        );
        if (targetGroup && !targetGroup.members.some((m) => m.botId === createdBot.id)) {
          const groupMemberRole =
            mode === "template" && selectedTemplateRaw.defaultRole === "reviewer"
              ? ("reviewer" as const)
              : ("helper" as const);
          await mutateBotGroup({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "update",
                groupId: targetGroup.id,
                expectedRevision: targetGroup.revision,
                members: [...targetGroup.members, { botId: createdBot.id, role: groupMemberRole }],
              },
            },
          });
        }
      }

      setSubmitting(false);
      if (onCreated) {
        onCreated(createdBot.id);
        onOpenChange(false);
      } else {
        onOpenChange(false);
        if (!autoJoinGroupId) {
          void navigate({
            to: "/bots/$botId",
            params: { botId: createdBot.id },
            search: { environmentId },
          });
        }
      }
      return;
    }

    setSubmitting(false);
  };

  const canAddAnotherSpace =
    spaces.length > 0 &&
    !isProposalSpaceLocked &&
    nextUnusedSpaceId !== null &&
    !(tenancy === "temporary" && visibleSpaceRows.length >= 1);

  const templateAvatarSeed = mode === "template" ? selectedTemplateRaw.avatarPresetId : null;
  const extraAvatarSeed =
    templateAvatarSeed && !BUILTIN_BOT_AVATAR_PRESETS.some((p) => p.id === templateAvatarSeed)
      ? templateAvatarSeed
      : proposalBot && !BUILTIN_BOT_AVATAR_PRESETS.some((p) => p.id === proposalBot.avatar.seed)
        ? proposalBot.avatar.seed
        : null;

  const resolveSpaceTitle = (spaceId: SilanSpaceId): string =>
    spaces.find((s) => s.id === spaceId)?.title ?? createdSpaceTitles[spaceId] ?? spaceId;

  const handlePrimarySpaceSelect = (nextValue: string) => {
    if (nextValue === NEW_SPACE_SENTINEL) {
      setCreateSpaceOpen(true);
      return;
    }
    const nextSpaceId = nextValue === NO_SPACE_SENTINEL ? null : (nextValue as SilanSpaceId);
    setSpaceRowsState(
      applyPrimaryBotSpaceSelection({
        rows: visibleSpaceRows,
        nextSpaceId,
        defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
        makeRowKey: randomUUID,
      }),
    );
  };

  const handleSpaceCreated = (created: {
    readonly spaceId: SilanSpaceId;
    readonly title: string;
  }) => {
    setCreatedSpaceTitles((prev) => ({ ...prev, [created.spaceId]: created.title }));
    spacesQuery.refresh();
    setSpaceRowsState(
      applyPrimaryBotSpaceSelection({
        rows: visibleSpaceRows,
        nextSpaceId: created.spaceId,
        defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
        makeRowKey: randomUUID,
      }),
    );
  };

  const temporaryLabel = gt("Temporary", { $context: "silan bot tenancy" });
  const showTemplateGrid = mode === "template" && !proposalBot && !tier2Open && !tier3Open;
  const tier3SummaryLabel =
    tenancy === "temporary" ? temporaryLabel : gt("Permanent · Default executor");

  const avatarPickerNode = (
    <CreateBotAvatarPicker
      avatarSeed={avatarSeed}
      extraAvatarSeed={extraAvatarSeed}
      extraAvatarLabel={
        mode === "template" ? selectedTemplate.name : (proposalBot?.name ?? gt("Bot"))
      }
      name={name}
      isChinese={isChinese}
      onSelectSeed={setAvatarSeed}
    />
  );

  const spacesSectionNode = (
    <CreateBotSpacesSection
      spaces={spaces}
      visibleSpaceRows={visibleSpaceRows}
      isProposalSpaceLocked={isProposalSpaceLocked}
      canAddAnotherSpace={canAddAnotherSpace}
      resolveSpaceTitle={resolveSpaceTitle}
      onOpenCreateSpace={() => setCreateSpaceOpen(true)}
      onAddSpaceRow={handleAddSpaceRow}
      onChangeSpaceRows={setSpaceRowsState}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-185">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-3 pe-8">
            <DialogTitle>
              <span data-silan-display="">
                {proposalBot ? gt("Customize Bot draft") : gt("New Bot")}
              </span>
            </DialogTitle>
            {!proposalBot ? (
              <div role="tablist" aria-label={gt("Creation mode")} data-silan-create-mode-tabs="">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "template"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "template" ? "true" : "false"}
                  onClick={() => handleModeChange("template")}
                >
                  {gt("From template")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "blank"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "blank" ? "true" : "false"}
                  onClick={() => handleModeChange("blank")}
                >
                  {gt("Blank")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "silan"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "silan" ? "true" : "false"}
                  onClick={() => handleModeChange("silan")}
                >
                  <BotIcon className="size-3.5" aria-hidden="true" />
                  <span>{gt("Ask Silan")}</span>
                </button>
              </div>
            ) : null}
          </div>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3.5">
            {mode === "template" && !proposalBot ? (
              <CreateBotTemplateTab
                environmentId={environmentId}
                isChinese={isChinese}
                templates={templates}
                templateCategory={templateCategory}
                selectedTemplateRaw={selectedTemplateRaw}
                selectedTemplate={selectedTemplate}
                showTemplateGrid={showTemplateGrid}
                avatarSeed={avatarSeed}
                name={name}
                summary={summary}
                effectiveRunner={effectiveRunner}
                hasReadyRunner={hasReadyRunner}
                providerEntries={providerEntries}
                silanModel={silanModelConfig}
                spaces={spaces}
                visibleSpaceRows={visibleSpaceRows}
                tier2Open={tier2Open}
                tier3Open={tier3Open}
                tier3SummaryLabel={tier3SummaryLabel}
                resolveSpaceTitle={resolveSpaceTitle}
                onSelectTemplateCategory={setTemplateCategory}
                onApplyTemplate={applyTemplateToForm}
                onCollapseTiers={() => {
                  setTier2Open(false);
                  setTier3Open(false);
                }}
                onChangeName={setName}
                onChangeSummary={setSummary}
                onPrimarySpaceSelect={handlePrimarySpaceSelect}
                onToggleTier2={() => setTier2Open((prev) => !prev)}
                onToggleTier3={() => setTier3Open((prev) => !prev)}
                onClearError={() => setErrorMessage(null)}
                avatarPickerNode={avatarPickerNode}
                spacesSectionNode={spacesSectionNode}
                tier3FieldsNode={
                  <CreateBotTier3Fields
                    includeExecutor
                    hasReadyRunner={hasReadyRunner}
                    effectiveRunner={effectiveRunner}
                    providerEntries={providerEntries}
                    silanModel={silanModelConfig}
                    tenancy={tenancy}
                    categorySelection={categorySelection}
                    categories={categories}
                    newCategoryName={newCategoryName}
                    instructions={instructions}
                    onChangeRunner={setRunner}
                    onChangeTenancy={setTenancy}
                    onChangeCategorySelection={setCategorySelection}
                    onChangeNewCategoryName={setNewCategoryName}
                    onChangeInstructions={setInstructions}
                  />
                }
              />
            ) : mode === "silan" && !proposalBot ? (
              <CreateBotSilanDraftTab
                environmentId={environmentId}
                generatedProposalBot={draftFlow.generatedProposalBot}
                silanDraftNeed={draftFlow.silanDraftNeed}
                pendingDraftConversationId={draftFlow.pendingDraftConversationId}
                waitingForDraft={draftFlow.waitingForDraft}
                draftCompletedWithoutProposal={draftFlow.draftCompletedWithoutProposal}
                onChangeSilanDraftNeed={draftFlow.setSilanDraftNeed}
                {...(onNavigateAway ? { onNavigateAway } : {})}
                onCloseDialog={() => onOpenChange(false)}
              />
            ) : (
              <CreateBotBlankTab
                environmentId={environmentId}
                name={name}
                summary={summary}
                effectiveRunner={effectiveRunner}
                hasReadyRunner={hasReadyRunner}
                providerEntries={providerEntries}
                silanModel={silanModelConfig}
                tier2Open={tier2Open}
                tier3Open={tier3Open}
                onChangeName={setName}
                onChangeSummary={setSummary}
                onChangeRunner={setRunner}
                onToggleTier2={() => setTier2Open((prev) => !prev)}
                onToggleTier3={() => setTier3Open((prev) => !prev)}
                onClearError={() => setErrorMessage(null)}
                avatarPickerNode={avatarPickerNode}
                spacesSectionNode={spacesSectionNode}
                tier3FieldsNode={
                  <CreateBotTier3Fields
                    includeExecutor={false}
                    hasReadyRunner={hasReadyRunner}
                    effectiveRunner={effectiveRunner}
                    providerEntries={providerEntries}
                    silanModel={silanModelConfig}
                    tenancy={tenancy}
                    categorySelection={categorySelection}
                    categories={categories}
                    newCategoryName={newCategoryName}
                    instructions={instructions}
                    onChangeRunner={setRunner}
                    onChangeTenancy={setTenancy}
                    onChangeCategorySelection={setCategorySelection}
                    onChangeNewCategoryName={setNewCategoryName}
                    onChangeInstructions={setInstructions}
                  />
                }
              />
            )}

            {mode !== "silan" || proposalBot ? (
              <BotEnableRecap
                name={name}
                role={visibleSpaceRows[0]?.role ?? "member"}
                spaceTitles={visibleSpaceRows.flatMap((row) => {
                  const title = spaces.find((space) => space.id === row.spaceId)?.title;
                  return title ? [title] : [];
                })}
                temporary={tenancy === "temporary"}
              />
            ) : null}

            {displayedErrorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {displayedErrorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {mode === "template" && !proposalBot
                ? gt("Template: {name}", { name: selectedTemplate.name })
                : autoJoinGroupId
                  ? gt("Joins this Group once enabled")
                  : null}
            </span>
            <div className="ms-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={submitting || draftFlow.drafting}
                onClick={() => onOpenChange(false)}
              >
                {gt("Cancel")}
              </Button>
              {mode === "silan" && !proposalBot ? (
                draftFlow.generatedProposalBot ? null : (
                  <Button
                    type="button"
                    variant="default"
                    disabled={draftFlow.drafting || draftFlow.waitingForDraft}
                    onClick={() => void draftFlow.handleAskSilanDraft()}
                  >
                    <BotIcon className="size-3.5" aria-hidden="true" />
                    <span>
                      {draftFlow.drafting || draftFlow.waitingForDraft
                        ? gt("Drafting…")
                        : gt("Draft with Silan")}
                    </span>
                  </Button>
                )
              ) : (
                <Button
                  type="button"
                  variant="default"
                  disabled={submitting}
                  onClick={() => void handleSubmit()}
                >
                  {mode === "template" && !proposalBot ? (
                    <CheckIcon className="size-3.5" aria-hidden="true" />
                  ) : null}
                  <span>
                    {submitting
                      ? gt("Saving…")
                      : proposalBot
                        ? gt("Enable this Bot")
                        : mode === "template"
                          ? gt("Enable this Bot")
                          : gt("Create Bot")}
                  </span>
                </Button>
              )}
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
      {createSpaceOpen ? (
        <CreateSpaceDialogForBot
          environmentId={environmentId}
          onOpenChange={setCreateSpaceOpen}
          onCreated={handleSpaceCreated}
        />
      ) : null}
    </Dialog>
  );
}
