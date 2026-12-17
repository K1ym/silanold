/* oxlint-disable react/exhaustive-effect-dependencies -- The file key describes the source and the requested preview size. */
import { ChevronLeft, ChevronRight, Download, Paperclip, Replace, RotateCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatFileSize, normalizeStoredFile } from "../../core/files.ts";
import type { Block, StoredFile } from "../../core/types.ts";
import { Modal } from "../../components/Modal.tsx";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { peekFileUrl, type ShownFile } from "./file-store.ts";

export type UploadState = "uploading" | "failed";

/** What a file block asks of its editor. */
export interface MediaActions {
  /** The file's bytes on screen, held for the view until it lets go. */
  showFile(file: StoredFile, which: "page" | "original"): ShownFile;
  pickFile(block: Block): void;
  downloadFile(block: Block): void;
  retryUpload(block: Block): void;
}

/** The picture's bytes as a URL: at once when this session has them, else
 *  once they are read. `failed` after the reads have given up. */
export function useFileUrl(
  file: StoredFile | undefined,
  which: "page" | "original",
  actions: Pick<MediaActions, "showFile">,
) {
  const [state, setState] = useState<{ key: string; url: string | null; failed: boolean }>({
    key: "",
    url: null,
    failed: false,
  });
  const [attempt, setAttempt] = useState(0);
  const key = file
    ? `${file.space ?? ""}:${file.owner}:${file.path}:${which === "page" ? (file.preview ?? "") : ""}:${attempt}`
    : "";
  const peeked = file ? peekFileUrl(file, which) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    if (!file) return;
    const shown = actions.showFile(file, which);
    let live = true;
    shown.ready
      .then((url) => {
        if (live) setState({ key, url, failed: false });
      })
      .catch(() => {
        if (live) setState({ key, url: null, failed: true });
      });
    return () => {
      live = false;
      shown.release();
    };
    // `key` names everything about the file that decides what is read.
  }, [key]);
  const current = state.key === key ? state : { url: null, failed: false };
  return {
    url: current.url ?? peeked,
    failed: current.failed && !peeked,
    retry: () => setAttempt((count) => count + 1),
  };
}

/** Notion's empty file block: a grey bar that asks for the file. */
function EmptyMedia({
  block,
  readOnly,
  actions,
}: {
  block: Block;
  readOnly: boolean;
  actions: MediaActions;
}) {
  const t = useNotesT();
  return (
    <button
      type="button"
      className="block__media-empty"
      disabled={readOnly}
      onClick={() => actions.pickFile(block)}
    >
      <Paperclip size={18} />
      <span>{t("Add a file")}</span>
    </button>
  );
}

/** A file block: its name and size on one quiet row; clicking saves it. */
export function FileBlock({
  block,
  readOnly,
  upload,
  progress,
  actions,
}: {
  block: Block;
  readOnly: boolean;
  upload?: UploadState | undefined;
  /** The fraction sent of the upload in flight, 0..1, if it reports any. */
  progress?: number | undefined;
  actions: MediaActions;
}) {
  const t = useNotesT();
  const file = normalizeStoredFile(block.file);
  if (!file) return <EmptyMedia block={block} readOnly={readOnly} actions={actions} />;
  return (
    <div className="block__file" contentEditable={false}>
      <button
        type="button"
        className="block__file-open"
        onClick={() => actions.downloadFile(block)}
      >
        <Paperclip size={16} className="block__file-icon" />
        <span className="block__file-name">{file.name}</span>
        <span className="block__file-size">{formatFileSize(file.size)}</span>
      </button>
      {readOnly || upload ? null : (
        <button
          type="button"
          className="icon-btn block__file-replace"
          aria-label={t("Replace file")}
          onClick={() => actions.pickFile(block)}
        >
          <Replace size={14} />
        </button>
      )}
      {upload === "uploading" ? (
        <span className="block__file-status" role="status">
          <span
            className="block__file-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={progress ?? 0}
          >
            <span
              className="block__file-progress-fill"
              style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress ?? 0))})` }}
            />
          </span>
          {t("Uploading…")}
        </span>
      ) : null}
      {upload === "failed" ? (
        <span className="block__file-status is-failed" role="alert">
          {t("Upload failed")}
          <button type="button" className="btn" onClick={() => actions.retryUpload(block)}>
            <RotateCw size={13} />
            {t("Try again")}
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** A picture at full size over the page — the original, not the page copy. */
/** Pictures looked through in turn — a cell's: where this one stands among
 *  them, and a step to the one before or after. */
export interface ViewerBrowse {
  index: number;
  count: number;
  onStep(delta: -1 | 1): void;
}

export function ImageViewer({
  file,
  actions,
  browse,
  onDownload,
  onClose,
}: {
  file: StoredFile;
  actions: Pick<MediaActions, "showFile">;
  browse?: ViewerBrowse | undefined;
  onDownload(): void;
  onClose(): void;
}) {
  const t = useNotesT();
  const { url, failed } = useFileUrl(file, "original", actions);
  const first = !browse || browse.index <= 0;
  const last = !browse || browse.index >= browse.count - 1;
  /* ← and → step through them, as Notion's viewer does; at either end there
     is nowhere further to go. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    if (!browse) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const back = event.key === "ArrowLeft";
      if (back ? browse.index > 0 : browse.index < browse.count - 1) browse.onStep(back ? -1 : 1);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [browse]);
  return (
    <Modal open label={file.name} className="viewer" onClose={onClose}>
      <div className="viewer__bar">
        <span className="viewer__name">{file.name}</span>
        {browse && browse.count > 1 ? (
          <span className="viewer__count">
            {t("{index} of {count}", { index: browse.index + 1, count: browse.count })}
          </span>
        ) : null}
        <button type="button" className="icon-btn" aria-label={t("Download")} onClick={onDownload}>
          <Download size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label={t("Close")} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="viewer__stage" onClick={onClose}>
        {url && /^video\//i.test(file.type) ? (
          // A gallery's video plays here, as its pictures are shown.
          <video
            key={url}
            src={url}
            controls
            autoPlay
            playsInline
            onClick={(event) => event.stopPropagation()}
          />
        ) : url ? (
          <img src={url} alt={file.name} onClick={(event) => event.stopPropagation()} />
        ) : failed ? (
          <p className="viewer__missing">
            {/^video\//i.test(file.type)
              ? t("This video could not be loaded.")
              : t("This image could not be loaded.")}
          </p>
        ) : (
          <span className="spinner" aria-label={t("Loading")} />
        )}
        {browse && browse.count > 1 ? (
          <>
            <button
              type="button"
              className="viewer__step viewer__step--back"
              aria-label={t("Previous")}
              disabled={first}
              onClick={(event) => {
                event.stopPropagation();
                browse.onStep(-1);
              }}
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              className="viewer__step viewer__step--next"
              aria-label={t("Next")}
              disabled={last}
              onClick={(event) => {
                event.stopPropagation();
                browse.onStep(1);
              }}
            >
              <ChevronRight size={20} />
            </button>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
