import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

import {
  notesTranslator,
  resolveNotesLocale,
  type NotesLocale,
  type NotesT,
} from "./notes-i18n.ts";

const NotesLocaleContext = createContext<NotesLocale | null>(null);

/** The host's UI language for every editor below it. Without one, the editor
 *  follows `<html lang>`, which the host keeps on its active locale. */
export function NotesLocaleProvider({
  locale,
  children,
}: {
  readonly locale: string | null | undefined;
  readonly children: ReactNode;
}) {
  return (
    <NotesLocaleContext.Provider value={resolveNotesLocale(locale)}>
      {children}
    </NotesLocaleContext.Provider>
  );
}

// One observer for the whole page, however many editors and menus read it.
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function subscribeDocumentLang(listener: () => void): () => void {
  listeners.add(listener);
  if (!observer && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => listeners.forEach((notify) => notify()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
}

const documentLang = () => document.documentElement.lang;
const serverLang = () => "en";

export function useNotesLocale(): NotesLocale {
  const provided = useContext(NotesLocaleContext);
  const lang = useSyncExternalStore(subscribeDocumentLang, documentLang, serverLang);
  return provided ?? resolveNotesLocale(lang);
}

export function useNotesT(): NotesT {
  const locale = useNotesLocale();
  return useMemo(() => notesTranslator(locale), [locale]);
}
