import { File, FileText, Film, Globe, GripVertical, Link2, Plus, RotateCw } from "lucide-react";
import { memo, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { Tooltip } from "../../components/Tooltip.tsx";
import { groupLabel, orderedBlocks } from "../../core/block-tree.ts";
import { cardLabel, cardSource, videoPictureAddress } from "../../core/embeds.ts";
import { normalizeStoredFile, isImageType } from "../../core/files.ts";
import {
  hostOf,
  inlinePlainText,
  inlineReadableText,
  linkLabel,
  type DescribeMention,
} from "../../core/inline-content.ts";
import type { Block, BlockTree, StoredFile } from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { GroupIcon, PageIcon } from "./block-registry.tsx";
import { usePublicPicture } from "./EmbedBlock.tsx";
import { useFileUrl, type MediaActions, type UploadState } from "./MediaBlocks.tsx";

/** What a card shows of its paragraph. */
export type CardShape =
  /** A picture among a line's words, or a picture's file: its words name it. */
  | { kind: "picture"; file: StoredFile; name: string }
  /** A file paragraph: a video, a PDF, anything — its picture made when it
   *  was uploaded, if one was (`file.preview`). */
  | { kind: "file"; file: StoredFile; name: string }
  /** A card or a link to a web page. */
  | { kind: "web"; url: string; picture?: string | undefined; name: string; site: string }
  /** A line that is nothing but a link to a page: its row. */
  | { kind: "page"; pageId: string; name: string; icon?: string | undefined }
  /** Any other line: its words. */
  | { kind: "note"; text: string }
  /** A line with nothing in it: no card. */
  | { kind: "empty" };

/** A video file: the viewer plays it, as it shows a picture. */
export const isVideoType = (type: string): boolean => /^video\//i.test(type);

/** What a paragraph shows as a card. */
export function cardShape(block: Block, describe: DescribeMention): CardShape {
  if (block.kind === "file") {
    const file = normalizeStoredFile(block.file);
    if (!file) return { kind: "empty" };
    const name = inlinePlainText(block.content).trim() || file.name;
    return isImageType(file.type) ? { kind: "picture", file, name } : { kind: "file", file, name };
  }
  const words = block.content
    .filter((run) => !run.mention)
    .map((run) => run.text)
    .join("")
    .trim();
  const mentions = block.content.flatMap((run) => (run.mention ? [run.mention] : []));
  const picture = mentions.find((mention) => mention.kind === "image");
  if (picture?.kind === "image")
    return { kind: "picture", file: picture.file, name: words || picture.file.name };
  const card = mentions.find((mention) => mention.kind === "card");
  if (card?.kind === "card") {
    const { embed } = card;
    const still =
      embed.provider === "youtube"
        ? videoPictureAddress(embed)
        : embed.provider === "x"
          ? embed.sensitive
            ? undefined
            : (embed.media?.[0]?.url ?? embed.avatar)
          : embed.picture;
    // Before its provider has answered, a card says only its address: it
    // goes by its site until then.
    const label = cardLabel(embed);
    return {
      kind: "web",
      url: embed.url,
      ...(still ? { picture: still } : {}),
      name: words || (label === embed.url ? "" : label),
      site: cardSource(embed),
    };
  }
  const link = mentions.find((mention) => mention.kind === "link");
  if (link?.kind === "link")
    return {
      kind: "web",
      url: link.url,
      name: words || linkLabel(link),
      site: link.site || hostOf(link.url),
    };
  const first = mentions[0];
  const page =
    mentions.length === 1 && !words && first?.kind === "page" && !first.block_id ? first : null;
  if (page?.kind === "page") {
    const view = describe(page);
    return {
      kind: "page",
      pageId: page.page_id,
      name: view.label,
      ...(view.icon ? { icon: view.icon } : {}),
    };
  }
  // A line that is nothing but a web address, linked: the page it links.
  const linked = block.content.filter((run) => run.text.trim());
  const href = linked.length === 1 ? linked[0]!.marks?.link : undefined;
  // Its own address for words names nothing: the card goes by its site.
  if (href && /^https?:/i.test(href))
    return { kind: "web", url: href, name: words === href ? "" : words, site: hostOf(href) };
  const text = inlineReadableText(block.content, describe).trim();
  return text ? { kind: "note", text } : { kind: "empty" };
}

/** The pictures and videos of a gallery, in its order — what the viewer
 *  steps through from any of them. */
export function galleryMedia(
  tree: BlockTree,
  galleryId: string | null,
  describe: DescribeMention,
): Array<{ blockId: string; file: StoredFile }> {
  return orderedBlocks(tree, galleryId).flatMap((block) => {
    const shape = cardShape(block, describe);
    if (shape.kind === "picture" || (shape.kind === "file" && isVideoType(shape.file.type)))
      return [{ blockId: block.id, file: shape.file }];
    return [];
  });
}

/** The first picture anywhere in a block — a block inside a gallery is a
 *  card by it. */
function firstPicture(
  tree: BlockTree,
  blockId: string,
  describe: DescribeMention,
): StoredFile | null {
  for (const block of orderedBlocks(tree, blockId)) {
    const shape = cardShape(block, describe);
    if (shape.kind === "picture") return shape.file;
    if (shape.kind === "file" && shape.file.preview) return shape.file;
    const inner = firstPicture(tree, block.id, describe);
    if (inner) return inner;
  }
  return null;
}

/** What a card asks its editor to do. */
export interface GalleryActions extends Pick<MediaActions, "showFile" | "retryUpload"> {
  describeMention: DescribeMention;
  /** Pressed: the picture or the video in the viewer, a file saved, a link
   *  or a page opened. */
  openCard(block: Block): void;
  /** A block inside, pressed: what it holds, as a gallery of its own. */
  openGroup(group: Block): void;
  /** Its ⋮⋮ pressed, to carry it as it moves (carry.ts)… */
  rowPress(block: Block, event: PointerEvent<HTMLButtonElement>): void;
  /** …and let go where it was: it selected, its menu open. */
  openBlockMenu(block: Block, anchor: AnchorRect): void;
  dragOver(block: Block, event: DragEvent<HTMLDivElement>): void;
  drop(event: DragEvent<HTMLDivElement>): void;
}

/** The picture a file shows on a card: its page copy, which for a video or
 *  a PDF is the picture made of it; none for a file without one. */
function FilePicture({
  file,
  actions,
}: {
  file: StoredFile;
  actions: Pick<MediaActions, "showFile">;
}) {
  const drawn = isImageType(file.type) || Boolean(file.preview);
  const { url } = useFileUrl(drawn ? file : undefined, "page", actions);
  return url ? <img src={url} alt="" draggable={false} /> : null;
}

function WebPicture({ url }: { url: string }) {
  const src = usePublicPicture(url);
  return src ? <img src={src} alt="" draggable={false} /> : null;
}

/** A file's mark, where it has no picture: a film, a page of words, a sheet. */
function FileMark({ type }: { type: string }) {
  if (isVideoType(type)) return <Film size={24} />;
  if (type === "application/pdf" || type.startsWith("text/")) return <FileText size={24} />;
  return <File size={24} />;
}

/** What a tile with no picture shows in its place: its mark, and its name
 *  under it, cut to two lines. */
function TileFace({ mark, name }: { mark: ReactNode; name: string }) {
  return (
    <span className="gallery__face">
      <span className="gallery__mark" aria-hidden="true">
        {mark}
      </span>
      {name ? <span className="gallery__label">{name}</span> : null}
    </span>
  );
}

function shapeLabel(shape: CardShape): string {
  switch (shape.kind) {
    case "picture":
    case "file":
    case "web":
    case "page":
      return shape.name;
    case "note":
      return shape.text;
    default:
      return "";
  }
}

/** One card: a paragraph of the gallery. */
export const GalleryCard = memo(function GalleryCard({
  block,
  readOnly,
  selected,
  dragging,
  dropEdge,
  upload,
  actions,
}: {
  block: Block;
  readOnly: boolean;
  selected: boolean;
  dragging: boolean;
  dropEdge: "above" | "below" | "inside" | null;
  upload?: UploadState | undefined;
  actions: GalleryActions;
}) {
  const t = useNotesT();
  const shape = cardShape(block, actions.describeMention);
  if (shape.kind === "empty") return null;
  const label = shapeLabel(shape);
  // A picture fills the tile, as an album's does; what has none shows its
  // mark and its name in its place. Its name is never a caption: it is said
  // on hover, and to a screen reader.
  let picture: ReactNode = null;
  let face: ReactNode = null;
  let badge: ReactNode = null;
  switch (shape.kind) {
    case "picture":
      picture = <FilePicture file={shape.file} actions={actions} />;
      break;
    case "file":
      if (shape.file.preview) {
        picture = <FilePicture file={shape.file} actions={actions} />;
        badge = isVideoType(shape.file.type) ? (
          <Film size={13} />
        ) : shape.file.type === "application/pdf" ? (
          "PDF"
        ) : null;
      } else {
        face = <TileFace mark={<FileMark type={shape.file.type} />} name={label} />;
      }
      break;
    case "web":
      if (shape.picture) {
        picture = <WebPicture url={shape.picture} />;
        badge = <Link2 size={13} />;
      } else {
        face = <TileFace mark={<Globe size={24} />} name={label || shape.site} />;
      }
      break;
    case "page":
      face = (
        <TileFace
          mark={
            shape.icon ? (
              <span className="gallery__emoji">{shape.icon}</span>
            ) : (
              <PageIcon size={24} />
            )
          }
          name={label}
        />
      );
      break;
    case "note":
      picture = <span className="gallery__note">{shape.text}</span>;
      break;
  }
  return (
    <div
      className={[
        "block",
        "gallery__card",
        `gallery__card--${shape.kind}`,
        selected ? "is-selected" : "",
        dragging ? "is-dragging" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-block-id={block.id}
      data-drop={dropEdge ?? undefined}
      onDragOver={(event) => actions.dragOver(block, event)}
      onDrop={actions.drop}
    >
      <button
        type="button"
        className="gallery__open"
        aria-label={label || t("Open")}
        onClick={() => actions.openCard(block)}
      >
        <span className="gallery__picture">
          {picture}
          {face}
          {badge ? (
            <span className="gallery__badge" aria-hidden="true">
              {badge}
            </span>
          ) : null}
        </span>
      </button>
      {upload === "uploading" ? (
        <span className="gallery__status" role="status">
          <span className="spinner" aria-label={t("Uploading")} />
        </span>
      ) : null}
      {upload === "failed" ? (
        <button
          type="button"
          className="gallery__status is-failed"
          aria-label={t("Upload failed. Try again")}
          onClick={() => actions.retryUpload(block)}
        >
          <RotateCw size={14} />
        </button>
      ) : null}
      {readOnly ? null : (
        <Tooltip label={t("Drag to move")} hint={t("Click to open menu")}>
          <button
            type="button"
            className="gallery__handle"
            tabIndex={-1}
            aria-label={t("Card options")}
            aria-haspopup="menu"
            onPointerDown={(event) => actions.rowPress(block, event)}
            onClick={(event) => actions.openBlockMenu(block, rectOf(event.currentTarget))}
            onContextMenu={(event) => {
              event.preventDefault();
              actions.openBlockMenu(block, rectOf(event.currentTarget));
            }}
          >
            <GripVertical size={14} />
          </button>
        </Tooltip>
      )}
    </div>
  );
});

/** A block inside a gallery: a card by its first picture and its name,
 *  opening what it holds; carried and given its menu by its ⋮⋮, as a
 *  block's own handle does. */
export function GroupCard({
  tree,
  group,
  readOnly,
  dragging,
  dropEdge,
  actions,
  onMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  tree: BlockTree;
  group: Block;
  readOnly: boolean;
  dragging: boolean;
  dropEdge: "above" | "below" | "inside" | null;
  actions: GalleryActions;
  onMenu(anchor: AnchorRect): void;
  onDragStart(event: DragEvent<HTMLButtonElement>): void;
  onDragEnd(): void;
  onDragOver?: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
  onDrop?: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
}) {
  const t = useNotesT();
  const name = groupLabel(tree, group, actions.describeMention) || t("Untitled");
  const cover = firstPicture(tree, group.id, actions.describeMention);
  const count = orderedBlocks(tree, group.id).length;
  return (
    <div
      className={["gallery__card", "gallery__card--group", dragging ? "is-dragging" : ""]
        .filter(Boolean)
        .join(" ")}
      data-frame-of={group.id}
      data-drop={dropEdge ?? undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <button
        type="button"
        className="gallery__open"
        aria-label={name}
        onClick={() => actions.openGroup(group)}
      >
        <span className="gallery__picture">
          {cover ? (
            <FilePicture file={cover} actions={actions} />
          ) : (
            <TileFace
              mark={
                group.icon ? (
                  <span className="gallery__emoji">{group.icon}</span>
                ) : (
                  <GroupIcon size={24} />
                )
              }
              name={name}
            />
          )}
          <span className="gallery__badge">{count}</span>
        </span>
      </button>
      {readOnly ? null : (
        <Tooltip label={t("Drag to move")} hint={t("Click to open menu")}>
          <button
            type="button"
            className="gallery__handle"
            tabIndex={-1}
            aria-label={t("Options for {name}", { name })}
            aria-haspopup="menu"
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onClick={(event) => onMenu(rectOf(event.currentTarget))}
            onContextMenu={(event) => {
              event.preventDefault();
              onMenu(rectOf(event.currentTarget));
            }}
          >
            <GripVertical size={14} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** The grid itself, and at its end the "+" that adds to it. Files and
 *  cards dragged over it, even between its cards, land in it. */
export function GalleryGrid({
  galleryId,
  children,
  onAdd,
  onDragOver,
  onDrop,
}: {
  galleryId?: string | undefined;
  children: ReactNode;
  onAdd?: (() => void) | undefined;
  onDragOver?: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
  onDrop?: ((event: DragEvent<HTMLDivElement>) => void) | undefined;
}) {
  const t = useNotesT();
  return (
    <div
      className="gallery"
      contentEditable={false}
      data-gallery={galleryId}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {children}
      {onAdd ? (
        <button
          type="button"
          className="gallery__add"
          aria-label={t("Add to gallery")}
          onClick={onAdd}
        >
          <Plus size={20} />
        </button>
      ) : null}
    </div>
  );
}
