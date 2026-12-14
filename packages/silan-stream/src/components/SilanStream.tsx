import "../runtime/openuiEnv.ts";

import { Renderer, type OpenUIError } from "@openuidev/react-lang";
import { useEffect, useRef, useState, type ReactElement, type UIEvent } from "react";
import { flushSync } from "react-dom";

import { compileTurnToOpenUILang, parseOpenUILangSafely } from "../compiler/index.ts";
import {
  HighlightedText,
  SilanBookmarkCard,
  SilanPetalIcon,
  SilanStreamInteractionContext,
  silanOpenUILibrary,
  type SilanStreamInteractionContextValue,
} from "../library/index.ts";
import { extractBareUrlBookmark } from "../state/transitions.ts";
import type { SilanStreamTurnItem, SilanToneMode } from "../types.ts";
import { SilanComposer } from "./SilanComposer.tsx";
import {
  ChevronDownIcon,
  CloseCrossIcon,
  FindMagnifierIcon,
  SplitCanvasIcon,
} from "./SilanIcons.tsx";

function ignoreOpenUIRendererErrors(_errors: OpenUIError[]): void {
  // Handled gracefully via parseOpenUILangSafely fallback prose.
}

function toKeyedParagraphs(
  prefix: string,
  raw: string,
): ReadonlyArray<{ key: string; text: string }> {
  const result: Array<{ key: string; text: string }> = [];
  let offset = 0;
  for (const chunk of raw.split(/\n{2,}/u)) {
    const trimmed = chunk.trim();
    if (trimmed.length > 0) {
      result.push({ key: `${prefix}:${offset}`, text: trimmed });
    }
    offset += chunk.length + 2;
  }
  return result;
}

function SilanTurnBody({
  turn,
  showOpenUILang,
}: {
  readonly turn: SilanStreamTurnItem;
  readonly showOpenUILang: boolean;
}): ReactElement {
  const rawLang =
    turn.openuiLang ?? (turn.turnInput ? compileTurnToOpenUILang(turn.turnInput) : "");
  const isStreaming = turn.isStreaming === true;
  const safety = parseOpenUILangSafely(rawLang, { isStreaming });

  return (
    <>
      {safety.canRenderOpenUI ? (
        <Renderer
          response={rawLang}
          library={silanOpenUILibrary}
          isStreaming={isStreaming}
          publishObservability={false}
          onError={ignoreOpenUIRendererErrors}
        />
      ) : safety.fallbackPlainText.length > 0 ? (
        <div className="her-prose" data-openui-fallback="plain-text">
          {toKeyedParagraphs(turn.id, safety.fallbackPlainText).map((para) => (
            <p key={para.key}>
              <HighlightedText text={para.text} />
            </p>
          ))}
        </div>
      ) : isStreaming ? (
        <div className="her-prose">
          <p className="her-streaming-line">
            <SilanPetalIcon size={13} spinning />
            <span>{turn.streamingStatus ?? "正在核对材料与上下文…"}</span>
          </p>
        </div>
      ) : null}
      {showOpenUILang && rawLang.trim().length > 0 ? (
        <div className="dsl-peek mono">{rawLang}</div>
      ) : null}
    </>
  );
}

export interface SilanStreamProps {
  readonly topicTitle?: string | undefined;
  readonly turns: readonly SilanStreamTurnItem[];
  readonly canvasOpen?: boolean | undefined;
  readonly activeFolioId?: string | null | undefined;
  readonly revertedFolioIds?: ReadonlySet<string> | undefined;
  readonly sentSlipIds?: ReadonlySet<string> | undefined;
  readonly toneOverrides?: Readonly<Record<string, SilanToneMode>> | undefined;
  readonly openAuditIds?: ReadonlySet<string> | undefined;
  readonly showOpenUILang?: boolean | undefined;
  readonly defaultFindOpen?: boolean | undefined;
  readonly defaultSearchQuery?: string | undefined;
  readonly models?: readonly string[] | undefined;
  readonly selectedModel?: string | undefined;
  readonly composerPlaceholder?: string | undefined;
  readonly onTopicClick?: (() => void) | undefined;
  readonly onToggleCanvas?: ((folioId?: string) => void) | undefined;
  readonly onToneChange?: ((slipId: string, tone: SilanToneMode) => void) | undefined;
  readonly onSendSlip?:
    | ((slipId: string, draftText: string, tone: SilanToneMode) => void)
    | undefined;
  readonly onUndoSendSlip?: ((slipId: string) => void) | undefined;
  readonly onToggleAudit?: ((sourceGroupId: string) => void) | undefined;
  readonly onSubmitMessage?: ((text: string, model: string) => void) | undefined;
  readonly onModelChange?: ((model: string) => void) | undefined;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_TONE_RECORD: Readonly<Record<string, SilanToneMode>> = {};

export function SilanStream({
  topicTitle = "A 品牌与随手精读",
  turns,
  canvasOpen = false,
  activeFolioId = null,
  revertedFolioIds = EMPTY_STRING_SET,
  sentSlipIds = EMPTY_STRING_SET,
  toneOverrides = EMPTY_TONE_RECORD,
  openAuditIds = EMPTY_STRING_SET,
  showOpenUILang = false,
  defaultFindOpen = false,
  defaultSearchQuery = "",
  models,
  selectedModel,
  composerPlaceholder,
  onTopicClick,
  onToggleCanvas,
  onToneChange,
  onSendSlip,
  onUndoSendSlip,
  onToggleAudit,
  onSubmitMessage,
  onModelChange,
}: SilanStreamProps): ReactElement {
  const [findOpen, setFindOpen] = useState(defaultFindOpen || defaultSearchQuery.length > 0);
  const [searchQuery, setSearchQuery] = useState(defaultSearchQuery);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastSyncedTurnSignatureRef = useRef("");

  const anyStreaming = turns.some((turn) => turn.isStreaming === true);
  const lastTurnSignature = (() => {
    const tail = turns.at(-1);
    if (!tail) return "empty";
    return `${turns.length}:${tail.id}:${tail.openuiLang?.length ?? 0}:${tail.isStreaming ? "1" : "0"}`;
  })();

  const openAndFocusFind = () => {
    flushSync(() => {
      setFindOpen(true);
    });
    findInputRef.current?.focus();
  };

  const closeFind = () => {
    setFindOpen(false);
    setSearchQuery("");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds global Cmd/Ctrl+F and Escape keyboard shortcuts while SilanStream is mounted
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        flushSync(() => {
          setFindOpen(true);
        });
        findInputRef.current?.focus();
      } else if (event.key === "Escape" && findOpen) {
        setFindOpen(false);
        setSearchQuery("");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [findOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scrollable DOM container pinned to the bottom during streaming when the user has not scrolled away
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || lastSyncedTurnSignatureRef.current === lastTurnSignature) return;
    lastSyncedTurnSignatureRef.current = lastTurnSignature;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastTurnSignature]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom <= 48;
  };

  const interactionValue: SilanStreamInteractionContextValue = {
    searchQuery: findOpen ? searchQuery : "",
    canvasOpen,
    activeFolioId,
    revertedFolioIds,
    sentSlipIds,
    toneOverrides,
    openAuditIds,
    onToggleCanvas,
    onToneChange,
    onSendSlip,
    onUndoSendSlip,
    onToggleAudit,
  };

  return (
    <SilanStreamInteractionContext.Provider value={interactionValue}>
      <header className="topbar">
        <button type="button" className="topic-btn" onClick={onTopicClick}>
          <span>{topicTitle}</span>
          <ChevronDownIcon />
        </button>
        <span className="grow" />
        <button
          type="button"
          className="ibtn"
          aria-label="页内查找"
          aria-pressed={findOpen}
          onClick={() => {
            if (findOpen) closeFind();
            else openAndFocusFind();
          }}
        >
          <FindMagnifierIcon />
        </button>
        <button
          type="button"
          className="ibtn"
          aria-label="切换并排实体稿纸"
          aria-pressed={canvasOpen}
          onClick={() => onToggleCanvas?.()}
        >
          <SplitCanvasIcon />
        </button>
      </header>

      {findOpen ? (
        <div className="find-bar" role="search">
          <input
            ref={findInputRef}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="查找对话…"
            aria-label="查找对话"
          />
          <button
            type="button"
            className="ibtn"
            style={{ width: 22, height: 22 }}
            aria-label="关闭查找"
            onClick={closeFind}
          >
            <CloseCrossIcon />
          </button>
        </div>
      ) : null}

      <div className="stream-body" ref={scrollerRef} onScroll={handleScroll}>
        <div className="stream-col">
          {turns.map((turn) => {
            const autoBookmark =
              turn.userBookmark ?? (turn.userText ? extractBareUrlBookmark(turn.userText) : null);
            const hasUserRow =
              Boolean(autoBookmark) ||
              Boolean(turn.userText && !autoBookmark) ||
              Boolean(turn.userFiles && turn.userFiles.length > 0);

            return (
              <section key={turn.id} className="turn" data-turn-id={turn.id}>
                {hasUserRow ? (
                  <div className="u-row">
                    {autoBookmark ? (
                      <SilanBookmarkCard
                        title={autoBookmark.title}
                        domain={autoBookmark.domain}
                        monogram={autoBookmark.monogram}
                        url={autoBookmark.url}
                      />
                    ) : turn.userText ? (
                      <div className="u-bubble">
                        <HighlightedText text={turn.userText} />
                      </div>
                    ) : null}
                    {turn.userFiles && turn.userFiles.length > 0 ? (
                      <div className="u-files">
                        {turn.userFiles.map((fileName) => (
                          <span key={fileName} className="u-file-pill">
                            {fileName}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <SilanTurnBody turn={turn} showOpenUILang={showOpenUILang} />
              </section>
            );
          })}
        </div>
      </div>

      <SilanComposer
        models={models}
        selectedModel={selectedModel}
        isStreaming={anyStreaming}
        placeholder={composerPlaceholder}
        onModelChange={onModelChange}
        onSubmit={(submittedText, model) => {
          stickToBottomRef.current = true;
          onSubmitMessage?.(submittedText, model);
        }}
      />
    </SilanStreamInteractionContext.Provider>
  );
}
