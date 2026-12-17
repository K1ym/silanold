import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

import { ToastStack, type ToastMessage, type ToastTone } from "../components/Toast.tsx";
import { createId } from "../core/ids.ts";
import { useNotesT } from "../i18n/NotesLocale.tsx";

const FILES_UNAVAILABLE = "File uploads are unavailable in Notes.";

interface UiContextValue {
  toast(message: string, tone?: ToastTone): void;
  peekPageId: string | null;
  openPeek(pageId: string): void;
  closePeek(): void;
  pasteLinkPlaceholder: string;
  filterPlaceholder: string;
}

const UiContext = createContext<UiContextValue | null>(null);

export function UiProvider({
  children,
  dismissLabel,
  fileUnavailable,
  pasteLinkPlaceholder,
  filterPlaceholder,
}: {
  children: ReactNode;
  dismissLabel: string;
  fileUnavailable: string;
  pasteLinkPlaceholder?: string;
  filterPlaceholder?: string;
}) {
  const t = useNotesT();
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [peekPageId, setPeekPageId] = useState<string | null>(null);
  const value = useMemo<UiContextValue>(
    () => ({
      toast(message, tone = "info") {
        setToasts((current) => [
          ...current.slice(-2),
          {
            id: createId("toast"),
            // The host's own words for it, whether the editor said it in English or not.
            message:
              message === FILES_UNAVAILABLE || message === t(FILES_UNAVAILABLE)
                ? fileUnavailable
                : message,
            tone,
          },
        ]);
      },
      peekPageId,
      openPeek: setPeekPageId,
      closePeek: () => setPeekPageId(null),
      pasteLinkPlaceholder: pasteLinkPlaceholder ?? t("Paste link"),
      filterPlaceholder: filterPlaceholder ?? t("Filter"),
    }),
    [fileUnavailable, filterPlaceholder, pasteLinkPlaceholder, peekPageId, t],
  );

  return (
    <UiContext value={value}>
      {children}
      <ToastStack
        toasts={toasts}
        dismissLabel={dismissLabel}
        onDismiss={(id) => setToasts((current) => current.filter((item) => item.id !== id))}
      />
    </UiContext>
  );
}

export function useUi(): UiContextValue {
  const context = useContext(UiContext);
  if (!context) throw new Error("Notes UI requires UiProvider");
  return context;
}

export function useOptionalUi(): UiContextValue | null {
  return useContext(UiContext);
}
