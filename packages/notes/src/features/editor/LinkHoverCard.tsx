/* oxlint-disable react/memo-dependencies, react/refs -- The native link hover listener reads the current paragraph and selection via refs. */
import { Copy, Globe, LayoutPanelTop, Link2, MoreHorizontal, PencilLine } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { Tooltip } from "../../components/Tooltip.tsx";
import { cardFromUrl, embedVerb } from "../../core/embeds.ts";
import type { Embed } from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { hostOf, isWebLink } from "../../core/inline-content.ts";
import { publicPicture, readLinkCard, type LinkCard } from "./embed-details.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

export interface HoveredLink {
  href: string;
  /** The paragraph the link is in. */
  blockId: string;
  /** The link's words, or a web page's mention. */
  element: HTMLElement;
  /** A web page's mention, rather than words that link. */
  mention: boolean;
  /** The page of this workspace it goes to — a page's mention, or words
   *  that link to one ("#page") — whose card is the page's own. */
  pageId?: string | undefined;
  anchor: AnchorRect;
}

/** What a rest on a link can find: a link's words, or a mention of a web
 *  page or of a page here. */
const HOVERABLE =
  '.block__editable a[href], .block__editable .mention:is([data-mention="link"], [data-mention="page"])';

const SHOW_AFTER_MS = 450;
const HIDE_AFTER_MS = 250;

/** The web link, in one editor's own paragraphs, rested on — and the
 *  pointer events that find it, for that editor's `.blocks`. */
export function useLinkHover() {
  const [hovered, setHovered] = useState<HoveredLink | null>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);
  const pending = useRef<HTMLElement | null>(null);
  const shown = useRef<HTMLElement | null>(null);
  shown.current = hovered?.element ?? null;

  const stopShowing = () => {
    window.clearTimeout(showTimer.current);
    pending.current = null;
  };
  const keep = useCallback(() => window.clearTimeout(hideTimer.current), []);
  const release = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHovered(null), HIDE_AFTER_MS);
  }, []);
  const close = useCallback(() => {
    stopShowing();
    window.clearTimeout(hideTimer.current);
    setHovered(null);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(
    () => () => {
      window.clearTimeout(showTimer.current);
      window.clearTimeout(hideTimer.current);
    },
    [],
  );

  const onPointerOver = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse" || event.buttons) return;
    const element = (event.target as Element | null)?.closest?.<HTMLElement>(HOVERABLE);
    // A page shown in this one has an editor of its own, and its own card.
    if (!element || element.closest(".blocks") !== event.currentTarget) return;
    const pageMention = element.dataset.mention === "page";
    const mention = element.matches(".mention") && !pageMention;
    const href = pageMention
      ? `#${element.dataset.page ?? ""}`
      : (element.getAttribute(mention ? "data-href" : "href") ?? "");
    const pageId = href.startsWith("#") ? href.slice(1).split(":")[0] || undefined : undefined;
    if (!pageId && !isWebLink(href)) return;
    window.clearTimeout(hideTimer.current);
    if (shown.current === element || pending.current === element) return;
    stopShowing();
    pending.current = element;
    const pointerY = event.clientY;
    showTimer.current = window.setTimeout(() => {
      pending.current = null;
      if (!element.isConnected || document.querySelector(".pop.is-shown")) return;
      const blockId = element.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      if (!blockId) return;
      // Under the line of the link the pointer is on — a link can wrap.
      const lines = [...element.getClientRects()];
      const line =
        lines.find((rect) => pointerY >= rect.top && pointerY <= rect.bottom) ??
        element.getBoundingClientRect();
      const { top, left, bottom, right, width, height } = line;
      setHovered({
        href,
        blockId,
        element,
        mention,
        pageId,
        anchor: { top, left, bottom, right, width, height },
      });
    }, SHOW_AFTER_MS);
  }, []);

  const onPointerOut = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const element = (event.target as Element | null)?.closest?.(HOVERABLE);
      if (!element) return;
      // Still on the link: from one of its words to another.
      if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return;
      if (pending.current === element) stopShowing();
      if (shown.current === element) release();
    },
    [release],
  );

  return { hovered, onPointerOver, onPointerOut, keep, release, close };
}

export function LinkHoverCard({
  link,
  readOnly,
  onKeep,
  onRelease,
  onClose,
  onCopy,
  onEdit,
  onEmbed,
  onMention,
  onUnmention,
  onCard,
}: {
  link: HoveredLink;
  readOnly: boolean;
  onKeep(): void;
  onRelease(): void;
  onClose(): void;
  onCopy(link: HoveredLink): void;
  onEdit(link: HoveredLink): void;
  onEmbed(link: HoveredLink, embed: Embed): void;
  /** Words that link made a mention of the page. */
  onMention(link: HoveredLink): void;
  /** A web page's mention made words that link again. */
  onUnmention(link: HoveredLink): void;
  /** A web page's mention made its card. */
  onCard(link: HoveredLink): void;
}) {
  const t = useNotesT();
  if (link.mention) {
    return (
      <WebCard
        link={link}
        readOnly={readOnly}
        onKeep={onKeep}
        onRelease={onRelease}
        onClose={onClose}
        onCopy={onCopy}
        onEdit={onEdit}
        onUnmention={onUnmention}
        onCard={onCard}
      />
    );
  }
  const embed = cardFromUrl(link.href);
  return (
    <Popover
      open
      anchor={link.anchor}
      placement="bottom-start"
      gap={4}
      role="dialog"
      label={t("Link")}
      keepFocus
      onDismiss={onClose}
    >
      <div className="link-card" onPointerEnter={onKeep} onPointerLeave={onRelease}>
        <a
          className="link-card__address"
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
        >
          <Globe size={14} aria-hidden="true" />
          <span className="link-card__url">{link.href}</span>
        </a>
        <Tooltip label={t("Copy link")}>
          <button
            type="button"
            className="link-card__icon"
            aria-label={t("Copy link")}
            onClick={() => onCopy(link)}
          >
            <Copy size={14} />
          </button>
        </Tooltip>
        {readOnly ? null : (
          <button type="button" className="link-card__action" onClick={() => onEdit(link)}>
            {t("Edit")}
          </button>
        )}
        {readOnly || !isWebLink(link.href) ? null : (
          <button type="button" className="link-card__action" onClick={() => onMention(link)}>
            {t("Mention")}
          </button>
        )}
        {readOnly || !embed ? null : (
          <button type="button" className="link-card__action" onClick={() => onEmbed(link, embed)}>
            {t("Embed")}
          </button>
        )}
      </div>
    </Popover>
  );
}

function WebCard({
  link,
  readOnly,
  onKeep,
  onRelease,
  onClose,
  onCopy,
  onEdit,
  onUnmention,
  onCard,
}: {
  link: HoveredLink;
  readOnly: boolean;
  onKeep(): void;
  onRelease(): void;
  onClose(): void;
  onCopy(link: HoveredLink): void;
  onEdit(link: HoveredLink): void;
  onUnmention(link: HoveredLink): void;
  onCard(link: HoveredLink): void;
}) {
  const [card, setCard] = useState<LinkCard | null>(null);
  const t = useNotesT();
  const [picture, setPicture] = useState<string | null>(null);
  const [menu, setMenu] = useState<AnchorRect | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    let live = true;
    void readLinkCard(link.href).then((read) => {
      if (!live || !read) return;
      setCard(read);
      if (read.picture)
        void publicPicture(read.picture).then((url) => {
          if (live) setPicture(url);
        });
    });
    return () => {
      live = false;
    };
  }, [link.href]);
  const site = hostOf(link.href);
  const title = card?.title || link.element.dataset.title || site;
  const act = (run: () => void) => () => {
    setMenu(null);
    run();
  };
  return (
    <Popover
      open
      anchor={link.anchor}
      placement="bottom-start"
      gap={4}
      role="dialog"
      label={t("Link")}
      group="link"
      keepFocus
      onDismiss={onClose}
    >
      <div
        className="web-card"
        onPointerEnter={onKeep}
        onPointerLeave={() => {
          if (!menu) onRelease();
        }}
      >
        <a
          className="web-card__link"
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
        >
          {picture ? <img className="web-card__picture" src={picture} alt="" /> : null}
          <span className="web-card__body">
            <span className="web-card__title">{title}</span>
            {card?.description ? (
              <span className="web-card__description">{card.description}</span>
            ) : null}
            <span className="web-card__site">
              <Globe size={13} aria-hidden="true" />
              {site}
            </span>
          </span>
        </a>
        <button
          type="button"
          className="web-card__more"
          aria-label={t("More")}
          aria-haspopup="menu"
          onClick={(event) => setMenu(rectOf(event.currentTarget))}
        >
          <MoreHorizontal size={16} />
        </button>
        {menu ? (
          <Popover
            open
            anchor={menu}
            placement="bottom-end"
            label={t("Link")}
            group="link"
            onDismiss={() => {
              setMenu(null);
              onRelease();
            }}
          >
            <MenuList label={t("Link")} autoFocus>
              <MenuItem
                icon={<Copy size={16} />}
                label={t("Copy link")}
                onSelect={act(() => onCopy(link))}
              />
              {readOnly ? null : (
                <MenuItem
                  icon={<PencilLine size={16} />}
                  label={t("Edit")}
                  onSelect={act(() => onEdit(link))}
                />
              )}
              {readOnly ? null : (
                <MenuItem
                  icon={<Link2 size={16} />}
                  label={t("Turn into link")}
                  onSelect={act(() => onUnmention(link))}
                />
              )}
              {readOnly ? null : (
                <MenuItem
                  icon={<LayoutPanelTop size={16} />}
                  label={t("Turn into card")}
                  onSelect={act(() => onCard(link))}
                />
              )}
            </MenuList>
          </Popover>
        ) : null}
      </div>
    </Popover>
  );
}

export interface CardOfferState {
  blockId: string;
  href: string;
  embed: Embed;
  anchor: AnchorRect;
  /** The item the keys are on: 0 the card, 1 the link. */
  index: number;
}

export function CardOffer({
  offer,
  onTake,
  onKeepLink,
  onPoint,
}: {
  offer: CardOfferState;
  onTake(): void;
  onKeepLink(): void;
  onPoint(index: number): void;
}) {
  const t = useNotesT();
  const items = [
    { label: t(embedVerb(offer.embed)), run: onTake },
    { label: t("Keep as link"), run: onKeepLink },
  ];
  return (
    <Popover open anchor={offer.anchor} placement="bottom-start" keepFocus onDismiss={onKeepLink}>
      <div className="menu card-offer" role="menu" aria-label={t("Paste as")}>
        <div className="menu__section-title">{t("Paste as")}</div>
        {items.map((item, index) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={`menu__item ${offer.index === index ? "is-active" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={() => onPoint(index)}
            onClick={item.run}
          >
            <span className="menu__copy">
              <span className="menu__label">{item.label}</span>
            </span>
          </button>
        ))}
      </div>
    </Popover>
  );
}
