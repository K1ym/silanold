// @effect-diagnostics globalDate:off -- Browser editor events use native dates and timers.
import { EyeOff, ExternalLink, Globe, MoreHorizontal, Play } from "lucide-react";
import { useEffect, useState } from "react";
import {
  cardSource,
  postPictureAddress,
  videoPictureAddress,
  videoPlayerAddress,
} from "../../core/embeds.ts";
import type { Embed, PageEmbed, PostEmbed, PostMedia, VideoEmbed } from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesLocale, useNotesT } from "../../i18n/NotesLocale.tsx";
import type { NotesLocale, NotesT } from "../../i18n/notes-i18n.ts";
import { publicPicture } from "./embed-details.ts";

export const SIZES = {
  video: { least: 200, natural: (column: number) => column },
  short: { least: 160, most: 560, natural: () => 320 },
  post: { least: 250, natural: () => 550 },
  page: { least: 220, natural: () => 320 },
} as const;

/** X's mark, as its posts wear it. */
function XMark() {
  return (
    <svg className="embed__x" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
      />
    </svg>
  );
}

/** YouTube's play button. */
function PlayButton() {
  return (
    <svg className="embed__play" viewBox="0 0 68 48" aria-hidden="true">
      <path
        className="embed__play-shape"
        d="M66.52 7.74c-.78-2.93-2.49-5.41-5.42-6.19C55.79.13 34 0 34 0S12.21.13 6.9 1.55c-2.93.78-4.63 3.26-5.42 6.19C.06 13.05 0 24 0 24s.06 10.95 1.48 16.26c.78 2.93 2.49 5.41 5.42 6.19C12.21 47.87 34 48 34 48s21.79-.13 27.1-1.55c2.93-.78 4.64-3.26 5.42-6.19C67.94 34.95 68 24 68 24s-.06-10.95-1.48-16.26z"
      />
      <path fill="#fff" d="M45 24 27 14v20" />
    </svg>
  );
}

/** What a card's own menu is opened from: its ··· button. */
type OpenMenu = (anchor: AnchorRect) => void;

/** A card's tools, on approach, as an image's are: the original, and — for
 *  someone who may change the page — the card's menu. */
function EmbedTools({
  embed,
  readOnly,
  onMenu,
}: {
  embed: Embed;
  readOnly: boolean;
  onMenu: OpenMenu;
}) {
  const t = useNotesT();
  const where = t("Open on {site}", { site: cardSource(embed) });
  return (
    <div className="embed__tools">
      <a
        className="block__image-tool"
        href={embed.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={where}
      >
        <ExternalLink size={14} />
      </a>
      {readOnly ? null : (
        <button
          type="button"
          className="block__image-tool"
          aria-label={t("Card actions")}
          onClick={(event) => onMenu(rectOf(event.currentTarget))}
        >
          <MoreHorizontal size={14} />
        </button>
      )}
    </div>
  );
}

/** Notion's two bars on a card's sides, as a picture has them, for someone
 *  who may change the page: drawn here, lit and dragged by the token's
 *  (pictures.ts). */
function EdgeBars() {
  return (
    <>
      <span className="block__resize block__resize--left" aria-hidden="true" />
      <span className="block__resize block__resize--right" aria-hidden="true" />
    </>
  );
}

/** A video: its still with YouTube's play button until it is pressed, then
 *  YouTube's privacy-enhanced player in its place, playing — nothing of
 *  YouTube's is loaded for a video nobody plays. */
function VideoCard({
  embed,
  readOnly,
  onMenu,
}: {
  embed: VideoEmbed;
  readOnly: boolean;
  onMenu: OpenMenu;
}) {
  const [playing, setPlaying] = useState(false);
  const still = usePublicPicture(videoPictureAddress(embed));
  const t = useNotesT();
  const title = embed.title || t("YouTube video");
  return (
    <figure className={`embed embed--video ${embed.vertical ? "is-vertical" : ""}`}>
      <div className="embed__frame">
        {playing ? (
          <iframe
            src={videoPlayerAddress(embed)}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            sandbox="allow-scripts allow-presentation"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button
            type="button"
            className="embed__still"
            aria-label={t("Play {title}", { title })}
            onClick={() => setPlaying(true)}
          >
            {still ? <img src={still} alt="" draggable={false} /> : null}
            {embed.title ? (
              <span className="embed__heading">
                <span className="embed__title">{embed.title}</span>
                {embed.author ? <span className="embed__author">{embed.author}</span> : null}
              </span>
            ) : null}
            <PlayButton />
          </button>
        )}
        {readOnly ? null : <EdgeBars />}
        <EmbedTools embed={embed} readOnly={readOnly} onMenu={onMenu} />
      </div>
    </figure>
  );
}

/** A picture from the web — a video's still, a post's picture — through the
 *  web service: null until it has come, or when it cannot. */
export function usePublicPicture(url: string | undefined): string | null {
  const [shown, setShown] = useState<{ url?: string | undefined; src: string | null }>({
    src: null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    if (!url) return;
    let live = true;
    void publicPicture(url).then((src) => {
      if (live) setShown({ url, src });
    });
    return () => {
      live = false;
    };
  }, [url]);
  return url && shown.url === url ? shown.src : null;
}

/** When a post was made, as the reader's own calendar says: "Sep 28, 2026". */
function postedDay(posted: string, locale: NotesLocale): string {
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(posted));
}

/** "2 pictures and a video", for a post's pictures. */
function mediaLabel(media: PostMedia[], t: NotesT): string {
  const photos = media.filter((item) => item.kind === "photo").length;
  const moving = media.length - photos;
  const [first = "", second] = [
    photos ? t(photos === 1 ? "{count} picture" : "{count} pictures", { count: photos }) : "",
    moving ? (moving === 1 ? t("a video") : t("{count} videos", { count: moving })) : "",
  ].filter(Boolean);
  return second ? t("{first} and {second}", { first, second }) : first;
}

function PostMediaCell({ item }: { item: PostMedia }) {
  const src = usePublicPicture(postPictureAddress(item.url));
  return (
    <span className="embed__media-cell" data-kind={item.kind}>
      {src ? <img src={src} alt="" draggable={false} /> : null}
      {item.kind === "video" ? (
        <span className="embed__media-play" aria-hidden="true">
          <Play size={12} fill="currentColor" />
        </span>
      ) : null}
      {item.kind === "gif" ? (
        <span className="embed__media-badge" aria-hidden="true">
          GIF
        </span>
      ) : null}
    </span>
  );
}

/** A post's pictures, small, at the card's side — up to four in a square,
 *  as X lays them out; a video's or a GIF's still marked as one. A post X
 *  marks as sensitive shows that instead, and fetches nothing. */
function PostMediaGrid({ embed }: { embed: PostEmbed }) {
  const t = useNotesT();
  if (embed.sensitive) {
    return (
      <span className="embed__media is-sensitive" role="img" aria-label={t("Sensitive media")}>
        <EyeOff size={16} aria-hidden="true" />
        <span>{t("Sensitive")}</span>
      </span>
    );
  }
  const media = embed.media ?? [];
  if (!media.length) return null;
  return (
    <span
      className="embed__media"
      data-count={media.length}
      role="img"
      aria-label={mediaLabel(media, t)}
    >
      {media.map((item) => (
        <PostMediaCell key={item.url} item={item} />
      ))}
    </span>
  );
}

function PostCard({
  embed,
  readOnly,
  onMenu,
}: {
  embed: PostEmbed;
  readOnly: boolean;
  onMenu: OpenMenu;
}) {
  const avatar = usePublicPicture(embed.avatar);
  const t = useNotesT();
  const locale = useNotesLocale();
  const day = embed.posted ? postedDay(embed.posted, locale) : embed.date;
  return (
    <figure className="embed embed--post">
      <a className="embed__post" href={embed.url} target="_blank" rel="noopener noreferrer">
        <span className="embed__post-body">
          <span className="embed__post-head">
            {avatar ? (
              <img className="embed__avatar" src={avatar} alt="" draggable={false} />
            ) : (
              <span className="embed__avatar" aria-hidden="true" />
            )}
            <span className="embed__who">
              {embed.name ? <span className="embed__name">{embed.name}</span> : null}
              <span className="embed__handle">@{embed.handle}</span>
              {day ? <span className="embed__date">{day}</span> : null}
            </span>
            <XMark />
          </span>
          {embed.text ? (
            <span className="embed__text">{embed.text}</span>
          ) : (
            <span className="embed__text is-quiet">
              {embed.read ? t("This post can’t be shown here.") : t("A post on X")}
            </span>
          )}
        </span>
        <PostMediaGrid embed={embed} />
      </a>
      {readOnly ? null : <EdgeBars />}
      <EmbedTools embed={embed} readOnly={readOnly} onMenu={onMenu} />
    </figure>
  );
}

function PageCard({
  embed,
  readOnly,
  onMenu,
}: {
  embed: PageEmbed;
  readOnly: boolean;
  onMenu: OpenMenu;
}) {
  const picture = usePublicPicture(embed.picture);
  const site = cardSource(embed);
  return (
    <figure className="embed embed--page">
      <a className="embed__page" href={embed.url} target="_blank" rel="noopener noreferrer">
        {picture ? (
          <img className="embed__page-picture" src={picture} alt="" draggable={false} />
        ) : null}
        <span className="embed__page-body">
          <span className="embed__page-title">{embed.title || embed.site || site}</span>
          {picture ? null : (
            <span className="embed__page-site">
              <Globe size={13} aria-hidden="true" />
              {site}
            </span>
          )}
        </span>
      </a>
      {readOnly ? null : <EdgeBars />}
      <EmbedTools embed={embed} readOnly={readOnly} onMenu={onMenu} />
    </figure>
  );
}

/** A link shown as a card, as Notion embeds one: a YouTube video, a post on
 *  X, or any other page, as wide as its token among the words is
 *  (cards.tsx). */
export function Card({
  embed,
  readOnly,
  onMenu,
}: {
  embed: Embed;
  readOnly: boolean;
  onMenu: OpenMenu;
}) {
  if (embed.provider === "youtube")
    return <VideoCard embed={embed} readOnly={readOnly} onMenu={onMenu} />;
  if (embed.provider === "x") return <PostCard embed={embed} readOnly={readOnly} onMenu={onMenu} />;
  return <PageCard embed={embed} readOnly={readOnly} onMenu={onMenu} />;
}
