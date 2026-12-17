import { useState, type CSSProperties } from "react";
import type { Person } from "../core/types.ts";
import { useNotesT } from "../i18n/NotesLocale.tsx";
import { Avatar } from "./Avatar.tsx";

/** A member's own profile picture, from Terminus — `src` is the person's
 *  `avatarUrl`, which changes when their picture does — or, when they have
 *  none (or it cannot be loaded), their initials in a colour of their own. */
export function ProfileAvatar({
  src,
  name,
  size = 20,
  online,
}: {
  src?: string | null | undefined;
  name: string;
  size?: number | undefined;
  /** Draws the green dot of someone here now. */
  online?: boolean | undefined;
}) {
  /* The address that could not be loaded: a new picture (a new address)
     is tried again. */
  const [failed, setFailed] = useState<string | null>(null);
  const t = useNotesT();
  if (!src || failed === src) return <Avatar name={name} size={size} online={online} />;
  if (online) {
    return (
      <span
        className="avatar avatar--framed"
        style={{ "--avatar-size": `${size}px` } as CSSProperties}
      >
        <ProfileAvatar src={src} name={name} size={size} />
        <span className="avatar__presence" aria-label={t("Online")} />
      </span>
    );
  }
  return (
    <img
      className="avatar avatar--photo"
      src={src}
      width={size}
      height={size}
      alt={name}
      draggable={false}
      style={{ "--avatar-size": `${size}px` } as CSSProperties}
      onError={() => setFailed(src)}
    />
  );
}

/** How a member is named when all Terminus gives is their handle. */
export function memberName(handle: string): string {
  return (
    handle
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part[0]?.toUpperCase() + part.slice(1))
      .join(" ") || handle
  );
}

/** What to call someone: the name they go by — or, when Terminus has none
 *  for them, their handle dressed as one. */
export function personName(person: Pick<Person, "handle" | "displayName">): string {
  return person.displayName.trim() || memberName(person.handle);
}
