import { useRef, useState, type ReactElement, type UIEvent } from "react";

import {
  applyHalfStepMarginAction,
  applyReversibleRevisionAction,
  type SilanHalfStepMarginAction,
  type SilanReversibleRevisionAction,
} from "../state/transitions.ts";
import {
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  type SilanCanvasDocument,
  type SilanHalfStepMarginNote,
  type SilanReversibleRevision,
} from "../types.ts";
import { CloseCrossIcon } from "./SilanIcons.tsx";

export interface SilanCanvasPaneProps {
  readonly document?: SilanCanvasDocument | undefined;
  readonly defaultContinuationText?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onRevisionChange?: ((nextRevision: SilanReversibleRevision) => void) | undefined;
  readonly onHalfStepChange?: ((nextNote: SilanHalfStepMarginNote) => void) | undefined;
  readonly onContinuationChange?: ((text: string) => void) | undefined;
}

export function SilanCanvasPane({
  document: controlledDoc,
  defaultContinuationText = "",
  onClose,
  onRevisionChange,
  onHalfStepChange,
  onContinuationChange,
}: SilanCanvasPaneProps): ReactElement {
  const [internalDoc, setInternalDoc] = useState<SilanCanvasDocument>(
    controlledDoc ?? DEFAULT_SILAN_CANVAS_DOCUMENT,
  );
  const [continuationText, setContinuationText] = useState(defaultContinuationText);
  const passedInCurrentSwipeRef = useRef(false);

  const doc = controlledDoc ?? internalDoc;
  const { revision, halfStepNote } = doc;

  const dispatchRevision = (action: SilanReversibleRevisionAction) => {
    const nextRevision = applyReversibleRevisionAction(revision, action);
    if (controlledDoc === undefined) {
      setInternalDoc((prev) => ({ ...prev, revision: nextRevision }));
    }
    onRevisionChange?.(nextRevision);
  };

  const dispatchHalfStep = (action: SilanHalfStepMarginAction) => {
    if (!halfStepNote) return;
    const nextNote = applyHalfStepMarginAction(halfStepNote, action);
    if (controlledDoc === undefined) {
      setInternalDoc((prev) => ({ ...prev, halfStepNote: nextNote }));
    }
    onHalfStepChange?.(nextNote);
  };

  const handleBodyScroll = (event: UIEvent<HTMLDivElement>) => {
    if (!halfStepNote || halfStepNote.status !== "pending") return;
    const scroller = event.currentTarget;
    const ratio =
      scroller.scrollHeight > scroller.clientHeight
        ? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)
        : 0;
    if (ratio > 0.65 && !passedInCurrentSwipeRef.current) {
      passedInCurrentSwipeRef.current = true;
      dispatchHalfStep({ type: "passWithoutClick" });
    } else if (ratio < 0.25) {
      passedInCurrentSwipeRef.current = false;
    }
  };

  const handleContinueTyping = (nextValue: string) => {
    setContinuationText(nextValue);
    onContinuationChange?.(nextValue);
    if (nextValue.trim().length > 0 && revision.status === "applied") {
      dispatchRevision({ type: "continueEditing" });
    }
  };

  return (
    <aside className="canvas-pane" aria-label="实体稿纸画布">
      <header className="c-top">
        <span className="c-title">{doc.headerTitle}</span>
        <button type="button" className="ibtn" aria-label="收起实体稿纸画布" onClick={onClose}>
          <CloseCrossIcon />
        </button>
      </header>

      <div className="c-body" onScroll={handleBodyScroll}>
        <h2 className="c-h serif">{doc.heading}</h2>
        <p className="c-p">{doc.introParagraph}</p>

        <p className="c-p" data-revision-status={revision.status}>
          {revision.leadText}
          {revision.status === "reverted" ? (
            <span>{revision.deletedText}</span>
          ) : revision.status === "retained" ? (
            <span>{revision.insertedText}</span>
          ) : (
            <>
              <span className="her-del">{revision.deletedText}</span>
              <span className="her-ins">{revision.insertedText}</span>
            </>
          )}
          {revision.tailText}
        </p>

        <div className="c-margin-box">
          {revision.status === "reverted" ? (
            <>
              <span>已退回你原本的写法（已记入不采纳偏好） · </span>
              <button
                type="button"
                className="quiet-link cobalt"
                onClick={() => dispatchRevision({ type: "restore" })}
              >
                恢复她的核改
              </button>
            </>
          ) : revision.status === "retained" ? (
            <>
              <span>已随继续写作默认保留 · </span>
              <button
                type="button"
                className="quiet-link cobalt"
                onClick={() => dispatchRevision({ type: "toggleSource" })}
              >
                {revision.showSource ? "收起原表" : "核对原表"}
              </button>
              <span> · </span>
              <button
                type="button"
                className="quiet-link"
                onClick={() => dispatchRevision({ type: "revert" })}
              >
                撤回
              </button>
            </>
          ) : (
            <>
              <span>{revision.provenanceLabel} · </span>
              <button
                type="button"
                className="quiet-link cobalt"
                onClick={() => dispatchRevision({ type: "toggleSource" })}
              >
                {revision.showSource ? "收起原表" : "核对原表"}
              </button>
              <span> · </span>
              <button
                type="button"
                className="quiet-link"
                onClick={() => dispatchRevision({ type: "revert" })}
              >
                撤回
              </button>
            </>
          )}

          {revision.showSource && revision.status !== "reverted" ? (
            <div className="c-src-excerpt">{revision.sourceExcerpt}</div>
          ) : null}
        </div>

        <p className="c-p">
          {doc.closingParagraph}
          {halfStepNote?.status === "kept" ? ` ${halfStepNote.detail}` : ""}
        </p>

        {halfStepNote && halfStepNote.status !== "reverted" ? (
          <div
            className="c-halfstep-box"
            data-halfstep-status={halfStepNote.status}
            data-archived={halfStepNote.status === "archived" ? "true" : "false"}
          >
            {halfStepNote.status === "archived" ? (
              <div>
                <span>{halfStepNote.summary} · 已静默归档 · </span>
                <button
                  type="button"
                  className="quiet-link cobalt"
                  onClick={() => dispatchHalfStep({ type: "reopen" })}
                >
                  展开
                </button>
              </div>
            ) : halfStepNote.status === "kept" ? (
              <div>
                <span>已留入正文段落 · </span>
                <button
                  type="button"
                  className="quiet-link"
                  onClick={() => dispatchHalfStep({ type: "revert" })}
                >
                  撤回
                </button>
              </div>
            ) : (
              <>
                <div>{halfStepNote.summary}</div>
                <div style={{ color: "var(--fg)" }}>{halfStepNote.detail}</div>
                <div className="c-halfstep-actions">
                  <button
                    type="button"
                    className="quiet-link cobalt"
                    onClick={() => dispatchHalfStep({ type: "keep" })}
                  >
                    留着
                  </button>
                  <button
                    type="button"
                    className="quiet-link"
                    onClick={() => dispatchHalfStep({ type: "revert" })}
                  >
                    撤回
                  </button>
                  <button
                    type="button"
                    className="quiet-link"
                    onClick={() => dispatchHalfStep({ type: "passWithoutClick" })}
                  >
                    略过
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}

        <textarea
          className="c-continue-editor"
          value={continuationText}
          onChange={(event) => handleContinueTyping(event.target.value)}
          placeholder="接着往下写即默认保留上方核改…"
          aria-label="继续撰写稿纸正文"
        />
      </div>
    </aside>
  );
}
