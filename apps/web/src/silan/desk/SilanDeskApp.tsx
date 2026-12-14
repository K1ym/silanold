import "@silan/stream/styles/silanStream.css";
import "./silanDeskApp.css";

import { SilanDeskShell, type SilanDeskPage } from "@silan/stream";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";

import { observeResize } from "../../lib/observeResize";
import { createSilanDeskController, type SilanDeskControllerOptions } from "./silanDeskController";
import { readDeskHostTheme, subscribeDeskHostTheme } from "./silanDeskStorage";

const RETRY_SYNC_ACTION = "重试同步";
const DISMISS_SUMMARY_ACTION = "知道了";
const NARROW_BREAKPOINT_PX = 620;

export interface SilanDeskAppProps {
  readonly defaultPage?: SilanDeskPage | undefined;
  readonly defaultCanvasOpen?: boolean | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly controllerOptions?: SilanDeskControllerOptions | undefined;
}

export function SilanDeskApp({
  defaultPage = "stream",
  defaultCanvasOpen = false,
  onOpenSettings,
  controllerOptions,
}: SilanDeskAppProps = {}): ReactElement {
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [controller] = useState(() => createSilanDeskController(controllerOptions));
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const hostTheme = useSyncExternalStore(
    subscribeDeskHostTheme,
    readDeskHostTheme,
    () => "light" as const,
  );
  const [isNarrow, setIsNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      window.innerWidth > 0 &&
      window.innerWidth < NARROW_BREAKPOINT_PX,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and disposes the external SSE desk controller and window online/offline listeners
  useEffect(() => {
    controller.start();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes container width (<620px narrow mode) and binds global Cmd/Ctrl+J composer focus
  useEffect(() => {
    const el = rootRef.current;
    const stopResize = el
      ? observeResize(el, (entries) => {
          const width = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
          if (width > 0) {
            setIsNarrow(width < NARROW_BREAKPOINT_PX);
          }
        })
      : undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "j"
      ) {
        const composerInput = rootRef.current?.querySelector<HTMLInputElement>(".composer input");
        if (composerInput) {
          event.preventDefault();
          composerInput.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      stopResize?.();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const activeTopic =
    snapshot.topics.find((item) => item.id === snapshot.activeTopicId) ?? snapshot.topics[0];
  const orderedModels =
    snapshot.models[0] === snapshot.selectedModel ||
    !snapshot.models.includes(snapshot.selectedModel)
      ? snapshot.models
      : [
          snapshot.selectedModel,
          ...snapshot.models.filter((model) => model !== snapshot.selectedModel),
        ];
  const showReconnectButton =
    snapshot.connectionState === "offline" || snapshot.pendingControls.length > 0;
  const showDismissNoticeButton = Boolean(
    snapshot.offlineReturnSummary || snapshot.stalePulseNotice,
  );

  return (
    <div
      ref={rootRef}
      data-slot="sidebar-inset"
      data-silan-desk-app=""
      data-desk-theme={hostTheme}
      data-connection-state={snapshot.connectionState}
    >
      {snapshot.statusBannerText ? (
        <div role="status" data-desk-sync-bar="" data-connection-state={snapshot.connectionState}>
          <span data-desk-sync-info="">
            <span data-desk-sync-dot="" aria-hidden="true" />
            <span>{snapshot.statusBannerText}</span>
          </span>
          <span data-desk-sync-actions="">
            {showReconnectButton ? (
              <button
                type="button"
                data-desk-sync-btn=""
                onClick={() => {
                  void controller.reconnectNow();
                }}
              >
                {RETRY_SYNC_ACTION}
              </button>
            ) : null}
            {showDismissNoticeButton ? (
              <button
                type="button"
                data-desk-sync-btn=""
                onClick={() => controller.dismissOfflineSummary()}
              >
                {DISMISS_SUMMARY_ACTION}
              </button>
            ) : null}
          </span>
        </div>
      ) : null}

      <SilanDeskShell
        key={`${defaultPage}:${defaultCanvasOpen ? "canvas" : "stream"}`}
        defaultPage={defaultPage}
        defaultCanvasOpen={defaultCanvasOpen}
        narrow={isNarrow}
        theme={hostTheme}
        topicTitle={activeTopic?.title}
        topics={snapshot.topics}
        turns={snapshot.turns}
        canvasDocument={snapshot.canvasDocument}
        memories={snapshot.memories}
        models={orderedModels}
        onOpenSettings={() => {
          if (onOpenSettings) {
            onOpenSettings();
            return;
          }
          void navigate({ to: "/settings" });
        }}
        onSelectTopic={(topic) => {
          void controller.selectTopic(topic);
        }}
        onSubmitStreamMessage={(text, model) => {
          void controller.submitMessage(text, model);
        }}
        onRevisionChange={(revision) => {
          void controller.updateCanvasRevision(revision);
        }}
        onHalfStepChange={(note) => {
          void controller.updateCanvasHalfStep(note);
        }}
        onDeleteMemory={(memoryId) => {
          void controller.deleteMemory(memoryId);
        }}
        onSubmitMemorySentence={(sentence) => {
          void controller.amendMemory(sentence);
        }}
        onSlipAction={(slipId, action, tone) => controller.submitSlipAction(slipId, action, tone)}
      />
    </div>
  );
}
