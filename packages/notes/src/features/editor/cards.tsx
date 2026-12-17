/* oxlint-disable react/exhaustive-effect-dependencies -- A changed card identity triggers a new preview request. */
import { AtSign, ExternalLink, Link, Link2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { cardSource } from "../../core/embeds.ts";
import { mentionFromAttributes } from "../../core/inline-content.ts";
import type { Embed } from "../../core/types.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { Card } from "./EmbedBlock.tsx";
import { readEmbedDetails } from "./embed-details.ts";

const TOKEN = '.mention[data-mention="card"]';

let sheet: CSSStyleSheet | null = null;

/** The page's styles, for a card's shadow, which the page's own do not
 *  reach: made once, from every sheet the page may read. Its custom
 *  properties come in from the page as any inherited value does. */
function pageSheet(): CSSStyleSheet {
  if (sheet) return sheet;
  sheet = new CSSStyleSheet();
  const rules = [...document.styleSheets].flatMap((each) => {
    try {
      return [...each.cssRules].map((rule) => rule.cssText);
    } catch {
      // Another origin's sheet keeps its rules to itself.
      return [];
    }
  });
  sheet.replaceSync(rules.join("\n"));
  return sheet;
}

function embedOf(token: HTMLElement): Embed | null {
  const mention = mentionFromAttributes((name) => token.getAttribute(`data-${name}`) ?? undefined);
  return mention?.kind === "card" ? mention.embed : null;
}

interface Drawn {
  token: HTMLElement;
  shadow: ShadowRoot;
  key: string;
}

let keys = 0;

/** One card among the words. A card nobody has asked its provider about is
 *  asked about by the first person who may change the page to see it, and
 *  shown at once while the answer is written. */
function CardToken({
  token,
  readOnly,
  onRead,
  onMenu,
}: {
  token: HTMLElement;
  readOnly: boolean;
  onRead(blockId: string, read: Embed): void;
  onMenu(token: HTMLElement, embed: Embed, anchor: AnchorRect): void;
}) {
  const t = useNotesT();
  const [embed, setEmbed] = useState(() => embedOf(token));
  const unread = Boolean(embed && !embed.read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    // The line it is on, as it is asked: the words may be drawn again before
    // the answer comes, and the token with them.
    const blockId = token.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
    if (!embed || !unread || readOnly || !blockId) return;
    let live = true;
    void readEmbedDetails(embed).then((found) => {
      if (!found || !live) return;
      setEmbed(found);
      onRead(blockId, found);
    });
    return () => {
      live = false;
    };
    // Asked again only when the card, or whether it has been read, changes.
  }, [embed?.url, unread, readOnly]);
  if (!embed) return <p className="embed embed--broken">{t("This card’s link can’t be shown.")}</p>;
  return (
    <Card embed={embed} readOnly={readOnly} onMenu={(anchor) => onMenu(token, embed, anchor)} />
  );
}

/** Every card drawn under `root` — whenever the words are drawn again,
 *  which replaces the tokens — each into its own shadow root. */
export function CardTokens({
  root,
  readOnly,
  onRead,
  onMenu,
}: {
  root: HTMLElement | null;
  readOnly: boolean;
  /** A card's details read from its provider, for the card of that address
   *  on line `blockId`: the editor writes them into its mention. */
  onRead(blockId: string, read: Embed): void;
  /** Its ··· pressed: the card's own menu. */
  onMenu(token: HTMLElement, embed: Embed, anchor: AnchorRect): void;
}) {
  const [drawn, setDrawn] = useState<Drawn[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    const element = root;
    if (!element) return;
    const held = new Map<HTMLElement, Drawn>();
    const scan = () => {
      // A page shown in place has an editor of its own, which draws its cards.
      const tokens = [...element.querySelectorAll<HTMLElement>(TOKEN)].filter(
        (token) => token.closest(".blocks") === element,
      );
      const live = new Set(tokens);
      let changed = false;
      for (const token of held.keys()) {
        if (live.has(token)) continue;
        held.delete(token);
        changed = true;
      }
      for (const token of tokens) {
        if (held.has(token)) continue;
        const shadow = token.shadowRoot ?? token.attachShadow({ mode: "open" });
        shadow.adoptedStyleSheets = [pageSheet()];
        held.set(token, { token, shadow, key: `card-${++keys}` });
        changed = true;
      }
      if (changed) setDrawn([...held.values()]);
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [root]);
  return (
    <>
      {drawn.map(({ token, shadow, key }) =>
        createPortal(
          <CardToken token={token} readOnly={readOnly} onRead={onRead} onMenu={onMenu} />,
          shadow,
          key,
        ),
      )}
    </>
  );
}

/** A card's own menu, from its ··· or a right-click: the original opened,
 *  its address copied, the card turned back into its link or into a
 *  mention of its page, or gone. */
export function CardMenu({
  anchor,
  embed,
  readOnly,
  onCopyLink,
  onTurnIntoLink,
  onTurnIntoMention,
  onDelete,
  onClose,
}: {
  anchor: AnchorRect;
  embed: Embed;
  readOnly: boolean;
  onCopyLink(): void;
  onTurnIntoLink(): void;
  onTurnIntoMention(): void;
  onDelete(): void;
  onClose(): void;
}) {
  const t = useNotesT();
  return (
    <Popover open anchor={anchor} placement="bottom-start" label={t("Card")} onDismiss={onClose}>
      <MenuList label={t("Card")} autoFocus>
        <MenuItem
          icon={<ExternalLink size={16} />}
          label={t("Open on {site}", { site: cardSource(embed) })}
          onSelect={() => {
            onClose();
            window.open(embed.url, "_blank", "noopener,noreferrer");
          }}
        />
        <MenuItem
          icon={<Link size={16} />}
          label={t("Copy link")}
          onSelect={() => {
            onClose();
            onCopyLink();
          }}
        />
        {readOnly ? null : (
          <>
            <MenuItem
              icon={<Link2 size={16} />}
              label={t("Turn into link")}
              onSelect={() => {
                onClose();
                onTurnIntoLink();
              }}
            />
            <MenuItem
              icon={<AtSign size={16} />}
              label={t("Turn into mention")}
              onSelect={() => {
                onClose();
                onTurnIntoMention();
              }}
            />
            <MenuDivider />
            <MenuItem
              icon={<Trash2 size={16} />}
              label={t("Delete")}
              tone="danger"
              onSelect={() => {
                onClose();
                onDelete();
              }}
            />
          </>
        )}
      </MenuList>
    </Popover>
  );
}
