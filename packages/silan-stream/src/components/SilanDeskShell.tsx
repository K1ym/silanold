import { useRef, useState, type ReactElement } from "react";

import { compileTurnToOpenUILang } from "../compiler/index.ts";
import { SilanPetalIcon } from "../library/index.ts";
import {
  applyHalfStepMarginAction,
  applyReversibleRevisionAction,
  resolveInStreamControlReply,
} from "../state/transitions.ts";
import {
  DEFAULT_SILAN_BASELINE_TURNS,
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  DEFAULT_SILAN_MEMORIES,
  DEFAULT_SILAN_MODELS,
  DEFAULT_SILAN_TOPICS,
  type SilanCanvasDocument,
  type SilanDeskPage,
  type SilanHalfStepMarginNote,
  type SilanMemoryEntry,
  type SilanReversibleRevision,
  type SilanStreamTurnItem,
  type SilanThemePreference,
  type SilanToneMode,
  type SilanTopicItem,
} from "../types.ts";
import { SilanCanvasPane } from "./SilanCanvasPane.tsx";
import { MemoryClockIcon, SettingsGearIcon, SplitCanvasIcon, StreamIcon } from "./SilanIcons.tsx";
import { SilanMemoryView } from "./SilanMemoryView.tsx";
import { SilanStream } from "./SilanStream.tsx";

export { DEFAULT_SILAN_BASELINE_TURNS };

export interface SilanDeskShellProps {
  readonly defaultPage?: SilanDeskPage | undefined;
  readonly defaultCanvasOpen?: boolean | undefined;
  readonly defaultDrawerOpen?: boolean | undefined;
  readonly narrow?: boolean | undefined;
  readonly theme?: SilanThemePreference | undefined;
  readonly showOpenUILang?: boolean | undefined;
  readonly userBadgeLabel?: string | undefined;
  readonly topicTitle?: string | undefined;
  readonly topics?: readonly SilanTopicItem[] | undefined;
  readonly turns?: readonly SilanStreamTurnItem[] | undefined;
  readonly canvasDocument?: SilanCanvasDocument | undefined;
  readonly memories?: readonly SilanMemoryEntry[] | undefined;
  readonly models?: readonly string[] | undefined;
  readonly defaultFindOpen?: boolean | undefined;
  readonly defaultSearchQuery?: string | undefined;
  readonly onSubmitStreamMessage?: ((text: string, model: string) => void) | undefined;
  readonly onRevisionChange?: ((revision: SilanReversibleRevision) => void) | undefined;
  readonly onHalfStepChange?: ((note: SilanHalfStepMarginNote) => void) | undefined;
  readonly onDeleteMemory?: ((memoryId: string) => void) | undefined;
  readonly onSubmitMemorySentence?: ((sentence: string) => void) | undefined;
  readonly onSelectTopic?: ((topic: SilanTopicItem) => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onSlipAction?:
    | ((
        slipId: string,
        action: "send" | "undo" | "tone",
        tone?: SilanToneMode,
      ) => void | boolean | Promise<void | boolean>)
    | undefined;
}

export function SilanDeskShell({
  defaultPage = "stream",
  defaultCanvasOpen = false,
  defaultDrawerOpen = false,
  narrow = false,
  theme = "auto",
  showOpenUILang = false,
  userBadgeLabel = "林",
  topicTitle,
  topics = DEFAULT_SILAN_TOPICS,
  turns: controlledTurns,
  canvasDocument: controlledCanvasDoc,
  memories: controlledMemories,
  models = DEFAULT_SILAN_MODELS,
  defaultFindOpen = false,
  defaultSearchQuery = "",
  onSubmitStreamMessage,
  onRevisionChange,
  onHalfStepChange,
  onDeleteMemory,
  onSubmitMemorySentence,
  onSelectTopic,
  onOpenSettings,
  onSlipAction,
}: SilanDeskShellProps): ReactElement {
  const [page, setPage] = useState<SilanDeskPage>(defaultPage);
  const [canvasOpen, setCanvasOpen] = useState(defaultCanvasOpen);
  const [drawerOpen, setDrawerOpen] = useState(defaultDrawerOpen);
  const [activeTopicTitle, setActiveTopicTitle] = useState(
    topicTitle ?? topics[0]?.title ?? "A 品牌与随手精读",
  );
  const [activeFolioId, setActiveFolioId] = useState<string | null>("folio-fiscal-3");
  const [selectedModel, setSelectedModel] = useState(models[0] ?? "Opus 5.5");

  const [internalTurns, setInternalTurns] = useState<readonly SilanStreamTurnItem[]>(
    DEFAULT_SILAN_BASELINE_TURNS,
  );
  const [internalDoc, setInternalDoc] = useState<SilanCanvasDocument>(
    controlledCanvasDoc ?? DEFAULT_SILAN_CANVAS_DOCUMENT,
  );
  const [internalMemories, setInternalMemories] =
    useState<readonly SilanMemoryEntry[]>(DEFAULT_SILAN_MEMORIES);

  const [sentSlipIds, setSentSlipIds] = useState<ReadonlySet<string>>(() => new Set());
  const [toneOverrides, setToneOverrides] = useState<Readonly<Record<string, SilanToneMode>>>({});
  const [openAuditIds, setOpenAuditIds] = useState<ReadonlySet<string>>(() => new Set());
  const nextTurnSeqRef = useRef(1);
  const nextMemSeqRef = useRef(1);

  const turns = controlledTurns ?? internalTurns;
  const doc = controlledCanvasDoc ?? internalDoc;
  const memories = controlledMemories ?? internalMemories;

  const revertedFolioIds: ReadonlySet<string> =
    doc.revision.status === "reverted" && doc.revision.folioId
      ? new Set([doc.revision.folioId])
      : new Set();

  const hasPendingPulseSlip = sentSlipIds.size === 0;
  const isSplit = canvasOpen && page === "stream";
  const rootClassName =
    theme === "dark" ? "silan-desk dark" : theme === "light" ? "silan-desk light" : "silan-desk";

  const handleToggleCanvas = (folioId?: string) => {
    setPage("stream");
    if (folioId) {
      setActiveFolioId(folioId);
      setCanvasOpen((prev) => (activeFolioId === folioId ? !prev : true));
    } else {
      setCanvasOpen((prev) => !prev);
    }
  };

  const handleStreamSubmit = (text: string, model: string) => {
    if (controlledTurns === undefined) {
      const reply = resolveInStreamControlReply(text);
      const turnId = `turn-extra-${nextTurnSeqRef.current}`;
      nextTurnSeqRef.current += 1;
      setInternalTurns((prev) => [
        ...prev,
        {
          id: turnId,
          userText: text,
          openuiLang: compileTurnToOpenUILang({ prose: reply }),
        },
      ]);
    }
    onSubmitStreamMessage?.(text, model);
  };

  return (
    <div
      className={rootClassName}
      data-narrow={narrow ? "true" : "false"}
      data-split={isSplit ? "true" : "false"}
      data-theme={theme === "auto" ? undefined : theme}
    >
      <nav className="rail" data-silan-rail="" aria-label="案头侧轨导航">
        <button
          type="button"
          className="ric logo"
          aria-label="切换手头话题抽屉"
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((prev) => !prev)}
        >
          <SilanPetalIcon size={19} />
        </button>
        <button
          type="button"
          className="ric"
          aria-label="对话流"
          aria-current={page === "stream" ? "true" : "false"}
          onClick={() => {
            setPage("stream");
            setDrawerOpen(false);
          }}
        >
          <StreamIcon />
          {hasPendingPulseSlip ? <span className="dot-b" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="ric"
          aria-label="并排实体稿纸"
          aria-current={canvasOpen ? "true" : "false"}
          onClick={() => {
            setPage("stream");
            setCanvasOpen((prev) => !prev);
            setDrawerOpen(false);
          }}
        >
          <SplitCanvasIcon />
        </button>
        <button
          type="button"
          className="ric"
          aria-label="记忆"
          aria-current={page === "memory" ? "true" : "false"}
          onClick={() => {
            setPage("memory");
            setCanvasOpen(false);
            setDrawerOpen(false);
          }}
        >
          <MemoryClockIcon />
        </button>
        <span className="rail-gap" />
        {onOpenSettings ? (
          <button
            type="button"
            className="ric"
            aria-label="设置"
            onClick={() => {
              setDrawerOpen(false);
              onOpenSettings();
            }}
          >
            <SettingsGearIcon />
          </button>
        ) : null}
        <span className="me-badge" aria-label={`本机主理人 ${userBadgeLabel}`}>
          {userBadgeLabel}
        </span>
      </nav>

      {drawerOpen ? (
        <>
          <button
            type="button"
            className="drawer-mask"
            aria-label="收起话题抽屉"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="drawer" aria-label="话题折叠抽屉">
            <div className="d-sec">手头在忙</div>
            {topics.map((topic) => {
              const isCurrent =
                page === "stream" &&
                (topic.opensCanvas ? canvasOpen : !canvasOpen && activeTopicTitle === topic.title);
              return (
                <button
                  key={topic.id}
                  type="button"
                  className="d-it"
                  aria-current={isCurrent ? "true" : "false"}
                  onClick={() => {
                    setPage("stream");
                    setActiveTopicTitle(topic.title);
                    setCanvasOpen(Boolean(topic.opensCanvas));
                    setDrawerOpen(false);
                    onSelectTopic?.(topic);
                  }}
                >
                  <span className="t">{topic.title}</span>
                </button>
              );
            })}
            <div className="d-sec">长期留存</div>
            <button
              type="button"
              className="d-it"
              aria-current={page === "memory" ? "true" : "false"}
              onClick={() => {
                setPage("memory");
                setCanvasOpen(false);
                setDrawerOpen(false);
              }}
            >
              <span className="t">记忆</span>
            </button>
          </aside>
        </>
      ) : null}

      <main className="stream-pane">
        {page === "memory" ? (
          <SilanMemoryView
            memories={memories}
            models={models}
            selectedModel={selectedModel}
            onModelChange={setSelectedModel}
            onTopicClick={() => setDrawerOpen((prev) => !prev)}
            onDeleteMemory={(memoryId) => {
              if (controlledMemories === undefined) {
                setInternalMemories((prev) => prev.filter((item) => item.id !== memoryId));
              }
              onDeleteMemory?.(memoryId);
            }}
            onSubmitMemorySentence={(sentence) => {
              if (controlledMemories === undefined) {
                const id = `mem-shell-${nextMemSeqRef.current}`;
                nextMemSeqRef.current += 1;
                setInternalMemories((prev) => [{ id, text: sentence, from: "刚刚" }, ...prev]);
              }
              onSubmitMemorySentence?.(sentence);
            }}
          />
        ) : (
          <SilanStream
            topicTitle={topicTitle ?? activeTopicTitle}
            turns={turns}
            canvasOpen={canvasOpen}
            activeFolioId={activeFolioId}
            revertedFolioIds={revertedFolioIds}
            sentSlipIds={sentSlipIds}
            toneOverrides={toneOverrides}
            openAuditIds={openAuditIds}
            showOpenUILang={showOpenUILang}
            defaultFindOpen={defaultFindOpen}
            defaultSearchQuery={defaultSearchQuery}
            models={models}
            selectedModel={selectedModel}
            onModelChange={setSelectedModel}
            onTopicClick={() => setDrawerOpen((prev) => !prev)}
            onToggleCanvas={handleToggleCanvas}
            onToneChange={(slipId, nextTone) => {
              setToneOverrides((prev) => ({ ...prev, [slipId]: nextTone }));
              void onSlipAction?.(slipId, "tone", nextTone);
            }}
            onSendSlip={(slipId, _draftText, tone) => {
              setSentSlipIds((prev) => new Set([...prev, slipId]));
              const outcome = onSlipAction?.(slipId, "send", tone);
              if (outcome === false) {
                setSentSlipIds((prev) => {
                  const copy = new Set(prev);
                  copy.delete(slipId);
                  return copy;
                });
              } else if (outcome && typeof outcome === "object" && "then" in outcome) {
                void outcome.then((accepted) => {
                  if (accepted === false) {
                    setSentSlipIds((prev) => {
                      const copy = new Set(prev);
                      copy.delete(slipId);
                      return copy;
                    });
                  }
                });
              }
            }}
            onUndoSendSlip={(slipId) => {
              setSentSlipIds((prev) => {
                const copy = new Set(prev);
                copy.delete(slipId);
                return copy;
              });
              void onSlipAction?.(slipId, "undo", toneOverrides[slipId]);
            }}
            onToggleAudit={(groupId) => {
              setOpenAuditIds((prev) => {
                const copy = new Set(prev);
                if (copy.has(groupId)) copy.delete(groupId);
                else copy.add(groupId);
                return copy;
              });
            }}
            onSubmitMessage={handleStreamSubmit}
          />
        )}
      </main>

      {isSplit ? (
        <SilanCanvasPane
          document={doc}
          onClose={() => setCanvasOpen(false)}
          onRevisionChange={(nextRevision) => {
            if (controlledCanvasDoc === undefined) {
              setInternalDoc((prev) => ({
                ...prev,
                revision: applyReversibleRevisionAction(prev.revision, {
                  type:
                    nextRevision.status === "reverted"
                      ? "revert"
                      : nextRevision.status === "retained"
                        ? "continueEditing"
                        : nextRevision.showSource !== prev.revision.showSource
                          ? "toggleSource"
                          : "restore",
                }),
              }));
            }
            onRevisionChange?.(nextRevision);
          }}
          onHalfStepChange={(nextNote) => {
            if (controlledCanvasDoc === undefined) {
              setInternalDoc((prev) => ({
                ...prev,
                halfStepNote: prev.halfStepNote
                  ? applyHalfStepMarginAction(prev.halfStepNote, {
                      type:
                        nextNote.status === "kept"
                          ? "keep"
                          : nextNote.status === "reverted"
                            ? "revert"
                            : nextNote.status === "pending" &&
                                prev.halfStepNote.status !== "pending"
                              ? "reopen"
                              : "passWithoutClick",
                    })
                  : nextNote,
              }));
            }
            onHalfStepChange?.(nextNote);
          }}
        />
      ) : null}
    </div>
  );
}
