import { replyToPlainMarkdown } from "@silan/stream/headless";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import {
  runWriteReplyToNote,
  type WriteReplyToNoteState,
} from "../../../components/silan/SilanConversation.logic";
import { ModelVendorIcon } from "../../../components/silan/ModelVendorIcon";
import { Button } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";
import type { silanTopicPanelRef } from "../../../rightPanelStore";
import { SILAN_CREDENTIAL_REMARK_PLUGINS } from "../credentials/remarkCredentialReferences";
import { SilanCredentialRefChip } from "../credentials/SilanCredentialRefChip";
import { SilanReplyBody } from "../inlineBlocks/SilanOpenUiBlocks";
import { CopyMessageButton } from "./CopyMessageButton";

export function SilanResponseText({
  text,
  fullText,
  cwd,
  hostRef,
  environmentId,
  streaming,
  interrupted = false,
  showFooter = true,
  credentials,
  spacesById,
  onWriteReplyToNote,
  modelId,
  modelBadge,
  fork,
  pinActions = false,
}: {
  readonly text: string;
  readonly fullText?: string | undefined;
  readonly cwd?: string | undefined;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly environmentId: EnvironmentId;
  readonly streaming: boolean;
  readonly interrupted?: boolean | undefined;
  readonly showFooter?: boolean | undefined;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly modelId?: string | undefined;
  readonly modelBadge?: string | undefined;
  readonly fork?: ReactNode;
  /** Keep the action row visible (latest reply) instead of revealing it only on hover. */
  readonly pinActions?: boolean | undefined;
}) {
  const gt = useGT();
  const [writeState, setWriteState] = useState<WriteReplyToNoteState>("idle");
  const isWriteDisabled = writeState === "writing" || writeState === "written";
  const rawPayload = fullText ?? text;
  // Copy and write-to-note carry the card as prose, never the OpenUI source.
  const replyPayload = showFooter && !streaming ? replyToPlainMarkdown(rawPayload) : rawPayload;

  return (
    <div data-silan-reply="" data-interrupted={interrupted ? "true" : undefined}>
      <SilanReplyBody
        text={text}
        streaming={streaming}
        renderMarkdown={(markdown, markdownStreaming) => (
          <ChatMarkdown
            text={markdown}
            cwd={cwd}
            threadRef={hostRef}
            environmentId={environmentId}
            isStreaming={markdownStreaming}
            parseRawHtml={false}
            embedMedia={false}
            headingLevelOffset={3}
            extraRemarkPlugins={SILAN_CREDENTIAL_REMARK_PLUGINS}
            renderContextReference={(reference) =>
              reference.kind === "credential" ? (
                <SilanCredentialRefChip
                  slug={reference.contextId}
                  credentials={credentials}
                  spacesById={spacesById}
                />
              ) : (
                <span>{reference.label}</span>
              )
            }
          />
        )}
      />
      {showFooter && onWriteReplyToNote && !streaming && replyPayload.trim().length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant={writeState === "written" ? "secondary" : "default"}
            disabled={isWriteDisabled}
            aria-busy={writeState === "writing" || undefined}
            data-silan-write-to-note=""
            onClick={() => {
              void runWriteReplyToNote({
                currentState: writeState,
                markdown: replyPayload,
                write: onWriteReplyToNote,
                setState: setWriteState,
              });
            }}
          >
            {writeState === "writing"
              ? gt("Writing…", { $context: "silan side chat writing reply to note" })
              : writeState === "written"
                ? gt("Written to note", {
                    $context: "silan side chat written to note confirmation",
                  })
                : writeState === "failed"
                  ? gt("Write failed · Try again", {
                      $context: "silan side chat write reply to note failed retry",
                    })
                  : gt("Write to this note", { $context: "silan side chat write reply to note" })}
          </Button>
        </div>
      ) : null}
      {showFooter && (modelBadge || fork || replyPayload.trim().length > 0) ? (
        <div className="mt-1 flex min-h-7 items-center gap-2">
          {modelBadge ? (
            <span
              data-silan-mono=""
              className="inline-flex items-center gap-1 text-2xs text-muted-foreground/80"
            >
              {modelId ? <ModelVendorIcon modelId={modelId} className="size-3" /> : null}
              <span>{modelBadge}</span>
            </span>
          ) : null}
          {replyPayload.trim().length > 0 || fork ? (
            <div
              className={cn(
                "inline-flex items-center gap-0.5",
                !pinActions &&
                  "opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none group-hover/silan-reply:opacity-100 group-focus-within/silan-reply:opacity-100",
              )}
            >
              {replyPayload.trim().length > 0 ? <CopyMessageButton text={replyPayload} /> : null}
              {fork}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
