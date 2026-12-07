import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button, InlineButton } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  resolveCredentialRequestDisplayStatus,
  resolveDefaultRequestSaveOption,
  resolveRequestSavePayload,
  selectEligibleCredentialsForRequest,
} from "../../chat/credentials/silanChatCredentials.logic";
import { isValidLocalSecretValue } from "../../settings/silanCredentials.logic";

const noPermissionAtom = Atom.make(false);
const RING_CIRCUMFERENCE = 53.4;
const DEFAULT_WINDOW_MS = 15 * 60_000;

function formatCountdownClock(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1_000));
  const hours = Math.floor(totalSec / 3_600);
  const mins = Math.floor((totalSec % 3_600) / 60);
  const secs = totalSec % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function SilanSpacePendingRequestRing({
  createdAt,
  expiresAt,
  nowMs,
}: {
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly nowMs: number;
}) {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  const createdMs = Date.parse(createdAt);
  const totalWindowMs =
    Number.isFinite(createdMs) && expiresMs > createdMs ? expiresMs - createdMs : DEFAULT_WINDOW_MS;
  const remainingMs = Math.max(0, expiresMs - nowMs);
  const ratio = Math.max(0, Math.min(1, remainingMs / Math.max(1_000, totalWindowMs)));
  const dashOffset = (RING_CIRCUMFERENCE * (1 - ratio)).toFixed(2);

  return (
    <span
      data-silan-credential-countdown-ring=""
      className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-silan-ochre-foreground tabular-nums"
    >
      <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <circle
          cx="11"
          cy="11"
          r="8.5"
          className="text-foreground/15"
          stroke="currentColor"
          strokeWidth="2"
        />
        <circle
          cx="11"
          cy="11"
          r="8.5"
          stroke="var(--color-silan-ochre)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={String(RING_CIRCUMFERENCE)}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 11 11)"
        />
      </svg>
      <span data-silan-mono="">{formatCountdownClock(remainingMs)}</span>
    </span>
  );
}

export function SilanSpacePendingRequestCard({
  environmentId,
  request,
  allCredentials,
  botName,
  onResolved,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: SilanCredentialRequestRecord;
  readonly allCredentials: ReadonlyArray<SilanCredentialSummary>;
  readonly botName?: string | null | undefined;
  readonly onResolved: () => void;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const secretInputRef = useRef<HTMLInputElement>(null);

  const canAnswer = useAtomValue(
    typeof silan.answerCredentialRequest?.permissionAtom === "function"
      ? silan.answerCredentialRequest.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const answerRequest = useAtomCommand(silan.answerCredentialRequest, {
    label: "silan-answer-credential-request",
    reportFailure: false,
    reportDefect: false,
  });

  const eligibleCredentials = selectEligibleCredentialsForRequest(allCredentials, request, nowMs);
  const [enterNewValue, setEnterNewValue] = useState(false);
  const [selectedCredentialId, setSelectedCredentialId] = useState(
    () => eligibleCredentials[0]?.id ?? "",
  );
  const [secretValue, setSecretValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears write-only DOM password field when pending request card unmounts
  useEffect(
    () => () => {
      if (secretInputRef.current) {
        secretInputRef.current.value = "";
      }
    },
    [],
  );

  const displayStatus = resolveCredentialRequestDisplayStatus(request, nowMs);
  if (displayStatus !== "pending") return null;

  const matchedCredential =
    eligibleCredentials.find((cred) => cred.id === selectedCredentialId) ??
    eligibleCredentials[0] ??
    null;
  const useExistingMode = matchedCredential !== null && !enterNewValue;
  const keyHeadline = request.suggestedEnvVar ?? request.suggestedName ?? request.label;

  const clearSecret = () => {
    setSecretValue("");
    if (secretInputRef.current) {
      secretInputRef.current.value = "";
    }
  };

  const handleAuthorize = async () => {
    if (!canAnswer || submitting) return;
    setErrorMessage(null);

    if (useExistingMode && matchedCredential) {
      setSubmitting(true);
      const outcome = await answerRequest({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          requestId: request.id,
          reply: {
            action: "useExisting",
            credentialId: matchedCredential.id,
          },
        },
      });
      setSubmitting(false);
      if (outcome._tag === "Success") {
        onResolved();
        return;
      }
      const err = squashAtomCommandFailure(outcome);
      setErrorMessage(
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : gt("Could not authorize this credential request. Try again."),
      );
      return;
    }

    if (!isValidLocalSecretValue(secretValue)) {
      setErrorMessage(gt("Enter a secret value before authorizing."));
      return;
    }

    const saveOption = resolveDefaultRequestSaveOption(request);
    const { scope, saveMode } = resolveRequestSavePayload(saveOption, request);
    const trimmedName = (request.suggestedName ?? request.label).trim() || keyHeadline;
    setSubmitting(true);
    const outcome = await answerRequest({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        requestId: request.id,
        reply: {
          action: "saveNew",
          secret: secretValue,
          name: trimmedName,
          ...(request.serviceKind !== null ? { serviceKind: request.serviceKind } : {}),
          ...(request.suggestedEnvVar !== null ? { envVarName: request.suggestedEnvVar } : {}),
          scope,
          saveMode,
        },
      },
    });
    setSubmitting(false);
    if (outcome._tag === "Success") {
      clearSecret();
      onResolved();
      return;
    }
    const err = squashAtomCommandFailure(outcome);
    setErrorMessage(
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : gt("Could not save and authorize this credential. Try again."),
    );
  };

  const handleDecline = async () => {
    if (!canAnswer || submitting) return;
    clearSecret();
    setSubmitting(true);
    setErrorMessage(null);
    const outcome = await answerRequest({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        requestId: request.id,
        reply: { action: "decline" },
      },
    });
    setSubmitting(false);
    if (outcome._tag === "Success") {
      onResolved();
      return;
    }
    setErrorMessage(gt("Could not decline this credential request. Try again."));
  };

  return (
    <div
      data-silan-space-pending-request={request.id}
      className="space-y-2.5 rounded-xl bg-silan-mist px-3.5 py-3 text-xs"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
            <span data-silan-mono="" className="truncate font-medium text-foreground">
              {keyHeadline}
            </span>
            {useExistingMode && matchedCredential?.previewHint ? (
              <span data-silan-mono="" className="text-xs text-muted-foreground">
                {matchedCredential.previewHint}
              </span>
            ) : null}
          </div>
          <p className="leading-4.5 text-muted-foreground">
            {botName ? `${botName} · ` : null}
            {request.reason.trim() || request.label}
          </p>
        </div>

        <SilanSpacePendingRequestRing
          createdAt={request.createdAt}
          expiresAt={request.expiresAt}
          nowMs={nowMs}
        />
      </div>

      {useExistingMode && eligibleCredentials.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {eligibleCredentials.map((cred) => (
            <button
              key={cred.id}
              type="button"
              onClick={() => setSelectedCredentialId(cred.id)}
              className={
                cred.id === matchedCredential?.id
                  ? "cursor-pointer rounded-md bg-background px-2 py-1 text-xs font-medium text-foreground"
                  : "cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              }
            >
              {cred.name}
            </button>
          ))}
        </div>
      ) : null}

      {!useExistingMode ? (
        <div className="space-y-1.5">
          <Input
            ref={secretInputRef}
            size="sm"
            type="password"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
            data-bwignore="true"
            aria-label={gt("Secret value for {name}", { name: keyHeadline })}
            placeholder={gt("Paste secret value (0600 runtime-only)")}
            value={secretValue}
            onChange={(event) => setSecretValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleAuthorize();
              }
            }}
          />
          {matchedCredential ? (
            <InlineButton tone="muted" onClick={() => setEnterNewValue(false)}>
              {gt("Use saved {name}", { name: matchedCredential.name })}
            </InlineButton>
          ) : null}
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-xs text-silan-danger">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        {useExistingMode ? (
          <InlineButton tone="muted" onClick={() => setEnterNewValue(true)}>
            <T>Enter new value</T>
          </InlineButton>
        ) : (
          <span className="text-2xs text-muted-foreground">
            <T>0600 file injection · Never written to chat</T>
          </span>
        )}

        <div className="ms-auto flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!canAnswer || submitting}
            onClick={() => void handleDecline()}
          >
            <T context="silan credential request action">Decline</T>
          </Button>
          <button
            type="button"
            data-silan-ink-btn="sm"
            data-silan-space-authorize-request=""
            disabled={
              !canAnswer ||
              submitting ||
              (!useExistingMode && !isValidLocalSecretValue(secretValue))
            }
            onClick={() => void handleAuthorize()}
          >
            {useExistingMode ? (
              <T context="silan credential request action">Authorize</T>
            ) : (
              <T context="silan credential request action">Save & authorize</T>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
