import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanMessageId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { DetectedSecretMatch } from "@t3tools/shared/secretDetector";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button, InlineButton } from "../../../components/ui/button";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { findCredentialServiceRotationLink } from "./silanChatCredentials.logic";
import "./silanChatCredentials.css";

export interface SilanPostSendSecretTarget {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly messageId: SilanMessageId;
  readonly spaceId?: SilanSpaceId | null | undefined;
}

type ScrubOutcome =
  | { readonly kind: "idle" }
  | { readonly kind: "done"; readonly savedSlug: string | null }
  | { readonly kind: "failed"; readonly message: string };

interface NoticeProps {
  readonly matches: ReadonlyArray<DetectedSecretMatch>;
  readonly onDismiss?: (() => void) | undefined;
}

export function SilanPostSendSecretNotice({
  target,
  ...props
}: NoticeProps & {
  /** Enables one-click save-and-scrub; without it the notice links to Settings. */
  readonly target?: SilanPostSendSecretTarget | undefined;
}) {
  if (!props.matches[0]) return null;
  return target ? <ScrubNotice {...props} target={target} /> : <NoticeFrame {...props} />;
}

function ScrubNotice({
  target,
  ...props
}: NoticeProps & { readonly target: SilanPostSendSecretTarget }) {
  const gt = useGT();
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState<"save" | "scrub" | null>(null);
  const [outcome, setOutcome] = useState<ScrubOutcome>({ kind: "idle" });
  const canScrub = useAtomValue(silan.absorbAndScrubMessage.permissionAtom(target.environmentId));
  // The input never carries the secret; reportFailure: false still keeps failures out of telemetry.
  const absorbAndScrub = useAtomCommand(silan.absorbAndScrubMessage, {
    label: "silan-absorb-and-scrub-message",
    reportFailure: false,
    reportDefect: false,
  });
  const primary = props.matches[0]!;

  const run = async (mode: "save" | "scrub") => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPending(mode);
    const result = await absorbAndScrub({
      environmentId: target.environmentId,
      input: {
        conversationId: target.conversationId,
        messageId: target.messageId,
        ...(mode === "save"
          ? { saveToVault: { name: primary.label, spaceId: target.spaceId ?? null } }
          : {}),
      },
    }).finally(() => {
      inFlightRef.current = false;
      setPending(null);
    });
    if (result._tag === "Success") {
      setOutcome({ kind: "done", savedSlug: result.value.credential?.slug ?? null });
      return;
    }
    const failure = squashAtomCommandFailure(result);
    const tag = failure && typeof failure === "object" && "_tag" in failure ? failure._tag : null;
    const reason =
      failure && typeof failure === "object" && "reason" in failure ? failure.reason : null;
    setOutcome({
      kind: "failed",
      message:
        tag === "SilanAccessDeniedError"
          ? gt("This connection does not have permission to scrub messages.")
          : reason === "slugConflict"
            ? gt("A credential with this name already exists. Scrub without saving instead.")
            : gt("Could not scrub this message. Try again."),
    });
  };

  if (!canScrub) return <NoticeFrame {...props} />;
  return (
    <NoticeFrame
      {...props}
      body={
        outcome.kind === "done" ? (
          outcome.savedSlug !== null ? (
            gt(
              "Saved to Credentials as {slug}, and Silan's local copies are scrubbed. The model provider already received it, so rotate it at the provider too.",
              { slug: `[cred:${outcome.savedSlug}]` },
            )
          ) : (
            <T>
              Silan's local copies are scrubbed. The model provider already received it, so rotate
              it at the provider.
            </T>
          )
        ) : (
          <T>
            This message already reached the model provider and cannot be recalled. Save it to
            Credentials and scrub every copy Silan stored, then rotate it at the provider.
          </T>
        )
      }
      error={outcome.kind === "failed" ? outcome.message : null}
      actions={
        outcome.kind === "done" ? null : (
          <>
            <Button
              variant="default"
              size="xs"
              disabled={pending !== null}
              onClick={() => void run("save")}
            >
              {pending === "save" ? (
                <T>Saving…</T>
              ) : (
                <T>Save to Credentials &amp; scrub local copies</T>
              )}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              disabled={pending !== null}
              onClick={() => void run("scrub")}
            >
              {pending === "scrub" ? <T>Scrubbing…</T> : <T>Scrub without saving</T>}
            </Button>
          </>
        )
      }
    />
  );
}

function NoticeFrame({
  matches,
  onDismiss,
  body,
  error = null,
  actions,
}: NoticeProps & {
  readonly body?: ReactNode;
  readonly error?: string | null;
  readonly actions?: ReactNode;
}) {
  const gt = useGT();
  const primary = matches[0]!;
  const rotationLink = findCredentialServiceRotationLink(primary.serviceKind);
  return (
    <div
      role="status"
      data-silan-post-send-secret-notice=""
      className="flex w-full flex-col gap-2.5 px-3.5 py-3 text-xs leading-5 text-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {matches.length > 1
            ? gt("Sent message contains possible secrets ({count})", { count: matches.length })
            : gt("Sent message contains a possible {kind}", { kind: primary.label })}
        </span>
        <span className="inline-flex items-center gap-2 text-muted-foreground">
          <span data-silan-mono="" className="text-2xs">
            {primary.previewHint}
          </span>
          <span>·</span>
          <span>
            <T>Sent · cannot be recalled</T>
          </span>
        </span>
      </div>
      <p className="text-muted-foreground">
        {body ?? (
          <T>
            This message has already been sent to the model provider and cannot be recalled. Rotate
            this secret at the provider right away, then save the new value in Credentials settings.
          </T>
        )}
      </p>
      {error !== null ? (
        <p role="alert" className="text-muted-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {actions}
        {rotationLink ? (
          <Button
            variant="secondary"
            size="xs"
            render={<a href={rotationLink.url} target="_blank" rel="noopener noreferrer" />}
          >
            <T>
              Rotate on <Var>{rotationLink.vendor}</Var>
            </T>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </Button>
        ) : null}
        {actions === undefined ? (
          <Button variant="default" size="xs" render={<Link to="/settings/secrets" />}>
            <T>Save new value in Settings</T>
          </Button>
        ) : null}
        {onDismiss ? (
          <InlineButton tone="muted" onClick={onDismiss}>
            <T>Dismiss</T>
          </InlineButton>
        ) : null}
      </div>
    </div>
  );
}
