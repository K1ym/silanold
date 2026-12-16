import type {
  SilanCreateCredentialInput,
  SilanCredentialServiceKind,
  SilanCredentialSummary,
  SilanCredentialUsagePolicy,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { ExternalLinkIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  CREDENTIAL_SERVICE_TEMPLATES,
  formatCredentialDigest,
  isValidLocalSecretValue,
  normalizeOptionalEnvVarName,
  type CredentialScopeFilter,
  type CredentialSpaceOption,
  type CredentialUsageRef,
} from "./silanCredentials.logic";

const GLOBAL_SCOPE_VALUE = "__global__";

const SECRET_INPUT_SECURITY_PROPS = {
  type: "password" as const,
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
};

function clearSecretDomInput(input: HTMLInputElement | null): void {
  if (!input) return;
  input.value = "";
}

function resolveDefaultScopeValue(
  initialScopeFilter: CredentialScopeFilter,
  spaces: ReadonlyArray<CredentialSpaceOption>,
): string {
  if (initialScopeFilter === "all" || initialScopeFilter === "global") {
    return GLOBAL_SCOPE_VALUE;
  }
  return spaces.some((space) => space.id === initialScopeFilter)
    ? initialScopeFilter
    : GLOBAL_SCOPE_VALUE;
}

export interface CreateCredentialInitialDraft {
  readonly name: string;
  readonly envVarName: string | null;
  readonly serviceKind: SilanCredentialServiceKind;
  readonly usagePolicy: SilanCredentialUsagePolicy;
}

export function CreateCredentialDialog({
  open,
  onOpenChange,
  spaces,
  initialScopeFilter,
  initialDraft,
  pending,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: ReadonlyArray<CredentialSpaceOption>;
  readonly initialScopeFilter: CredentialScopeFilter;
  readonly initialDraft?: CreateCredentialInitialDraft | null | undefined;
  readonly pending: boolean;
  readonly onSubmit: (input: SilanCreateCredentialInput) => Promise<boolean>;
}) {
  const gt = useGT();
  const id = useId();
  const secretInputRef = useRef<HTMLInputElement>(null);
  const defaultTemplate = CREDENTIAL_SERVICE_TEMPLATES[0]!;

  const [prevOpen, setPrevOpen] = useState(open);
  const [serviceKind, setServiceKind] = useState<SilanCredentialServiceKind>(
    initialDraft?.serviceKind ?? defaultTemplate.kind,
  );
  const [name, setName] = useState(initialDraft?.name ?? defaultTemplate.defaultName);
  const [envVarName, setEnvVarName] = useState(
    initialDraft ? (initialDraft.envVarName ?? "") : defaultTemplate.defaultEnvVar,
  );
  const [secretValue, setSecretValue] = useState("");
  const [scopeValue, setScopeValue] = useState<string>(() =>
    resolveDefaultScopeValue(initialScopeFilter, spaces),
  );
  const [usagePolicy, setUsagePolicy] = useState<SilanCredentialUsagePolicy>(
    initialDraft?.usagePolicy ?? "askBeforeUse",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setServiceKind(initialDraft?.serviceKind ?? defaultTemplate.kind);
      setName(initialDraft?.name ?? defaultTemplate.defaultName);
      setEnvVarName(initialDraft ? (initialDraft.envVarName ?? "") : defaultTemplate.defaultEnvVar);
      setSecretValue("");
      setScopeValue(resolveDefaultScopeValue(initialScopeFilter, spaces));
      setUsagePolicy(initialDraft?.usagePolicy ?? "askBeforeUse");
      setErrorMessage(null);
    } else {
      setSecretValue("");
      setErrorMessage(null);
    }
  }

  // Wipe secret bytes from the DOM input whenever the dialog closes or unmounts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative DOM value wipe for write-only password field on close/unmount
  useEffect(() => {
    if (!open) {
      clearSecretDomInput(secretInputRef.current);
    }
    return () => {
      clearSecretDomInput(secretInputRef.current);
    };
  }, [open]);

  const activeTemplate =
    CREDENTIAL_SERVICE_TEMPLATES.find((template) => template.kind === serviceKind) ??
    defaultTemplate;

  const scopeLabels: Record<string, string> = {
    [GLOBAL_SCOPE_VALUE]: gt("Global (all spaces)"),
    ...Object.fromEntries(
      spaces.map((space) => [space.id, gt("Space · {title}", { title: space.title })]),
    ),
  };

  const policyLabels: Record<SilanCredentialUsagePolicy, string> = {
    askBeforeUse: gt("Ask before use (recommended)"),
    autoInScope: gt("Auto-use within space"),
  };

  const clearSecret = () => {
    setSecretValue("");
    clearSecretDomInput(secretInputRef.current);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && pending) return;
    if (!nextOpen) {
      clearSecret();
      setErrorMessage(null);
    }
    onOpenChange(nextOpen);
  };

  const handleTemplateSelect = (kind: SilanCredentialServiceKind) => {
    const next = CREDENTIAL_SERVICE_TEMPLATES.find((template) => template.kind === kind);
    if (!next) return;
    setServiceKind(next.kind);
    setName(next.defaultName);
    setEnvVarName(next.defaultEnvVar);
    setErrorMessage(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setErrorMessage(gt("Enter a name for this credential."));
      return;
    }

    const parsedEnv = normalizeOptionalEnvVarName(envVarName);
    if (!parsedEnv.ok) {
      setErrorMessage(
        gt(
          "Environment variable names must start with a letter or underscore and use only letters, numbers, and underscores.",
        ),
      );
      return;
    }

    const rawSecret = secretInputRef.current?.value ?? secretValue;
    if (!isValidLocalSecretValue(rawSecret)) {
      setErrorMessage(gt("Paste a valid secret value before saving."));
      secretInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    const spaceId: SilanSpaceId | null =
      scopeValue === GLOBAL_SCOPE_VALUE ? null : (scopeValue as SilanSpaceId);

    // Clear write-only input from React state and DOM synchronously on submit.
    clearSecret();

    const saved = await onSubmit({
      name: trimmedName,
      spaceId,
      serviceKind,
      envVarName: parsedEnv.value,
      source: { kind: "local", value: rawSecret },
      usagePolicy,
      allowedTargets: ["silanMcp", "work", "bot"],
    });

    if (saved) {
      onOpenChange(false);
    } else {
      setErrorMessage(
        gt("Could not save credential. Check the connection and paste the value again."),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-115">
        <DialogHeader>
          <DialogTitle>
            {initialDraft ? <T>Re-add credential</T> : <T>Add credential</T>}
          </DialogTitle>
          <DialogDescription>
            <T>Saved through a dedicated write-only channel. The raw value is never shown again.</T>
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <DialogPanel>
            {!initialDraft ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  <T>Service template</T>
                </span>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="group"
                  aria-label={gt("Service template")}
                >
                  {CREDENTIAL_SERVICE_TEMPLATES.map((template) => {
                    const selected = template.kind === serviceKind;
                    return (
                      <button
                        key={template.kind}
                        type="button"
                        aria-pressed={selected}
                        disabled={pending}
                        onClick={() => handleTemplateSelect(template.kind)}
                        className={cn(
                          "h-6 cursor-pointer rounded-md px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50",
                          selected
                            ? "bg-primary/12 font-medium text-primary"
                            : "bg-silan-mist text-muted-foreground hover:bg-silan-row hover:text-foreground",
                        )}
                      >
                        {template.kind === "generic" ? gt("Generic") : template.vendor}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>
                  <T>Name</T>
                </Label>
                <Input
                  id={`${id}-name`}
                  size="sm"
                  maxLength={120}
                  disabled={pending}
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  placeholder={gt("e.g. GitHub Deploy Token")}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${id}-env`}>
                  <T>Suggested env var</T>
                </Label>
                <Input
                  id={`${id}-env`}
                  size="sm"
                  font="mono"
                  maxLength={128}
                  disabled={pending}
                  value={envVarName}
                  onChange={(event) => setEnvVarName(event.currentTarget.value)}
                  placeholder={defaultTemplate.defaultEnvVar}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor={`${id}-secret`}>
                  <T>Secret value</T>
                </Label>
                {activeTemplate.url && activeTemplate.urlHost ? (
                  <a
                    href={activeTemplate.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-2xs font-medium text-primary hover:underline"
                  >
                    <T>
                      Open <Var>{activeTemplate.urlHost}</Var>
                    </T>
                    <ExternalLinkIcon className="size-3" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
              <Input
                ref={secretInputRef}
                id={`${id}-secret`}
                name="silan-credential-secret"
                nativeInput
                size="sm"
                font="mono"
                disabled={pending}
                value={secretValue}
                onChange={(event) => setSecretValue(event.currentTarget.value)}
                placeholder={activeTemplate.tokenPattern || gt("Paste token or key")}
                {...SECRET_INPUT_SECURITY_PROPS}
              />
              <p className="text-2xs leading-relaxed text-muted-foreground">
                <T>
                  Stored only in a restricted file on this computer. Never synced or sent to model
                  context.
                </T>
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-scope`}>
                  <T>Scope</T>
                </Label>
                <Select
                  items={scopeLabels}
                  value={scopeValue}
                  disabled={pending}
                  onValueChange={(next) => {
                    if (typeof next === "string") setScopeValue(next);
                  }}
                >
                  <SelectTrigger id={`${id}-scope`} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={GLOBAL_SCOPE_VALUE}>
                      {scopeLabels[GLOBAL_SCOPE_VALUE]}
                    </SelectItem>
                    {spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        {scopeLabels[space.id]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${id}-policy`}>
                  <T>Usage confirmation</T>
                </Label>
                <Select
                  items={policyLabels}
                  value={usagePolicy}
                  disabled={pending}
                  onValueChange={(next) => {
                    if (next === "askBeforeUse" || next === "autoInScope") {
                      setUsagePolicy(next);
                    }
                  }}
                >
                  <SelectTrigger id={`${id}-policy`} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="askBeforeUse">{policyLabels.askBeforeUse}</SelectItem>
                    <SelectItem value="autoInScope">{policyLabels.autoInScope}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            {errorMessage ? (
              <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
                {errorMessage}
              </p>
            ) : null}
          </DialogPanel>

          <DialogFooter variant="bare">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pending}
              onClick={() => handleOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" variant="default" size="sm" disabled={pending}>
              {pending ? <T>Saving…</T> : <T>Save credential</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function RotateCredentialDialog({
  credential,
  onOpenChange,
  pending,
  onSubmit,
}: {
  readonly credential: SilanCredentialSummary | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly pending: boolean;
  readonly onSubmit: (value: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const id = useId();
  const secretInputRef = useRef<HTMLInputElement>(null);
  const open = credential !== null;

  const [prevCredId, setPrevCredId] = useState<string | null>(credential?.id ?? null);
  const [secretValue, setSecretValue] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (prevCredId !== (credential?.id ?? null)) {
    setPrevCredId(credential?.id ?? null);
    setSecretValue("");
    setErrorMessage(null);
  }

  // Wipe secret bytes from the DOM input whenever the dialog closes or unmounts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative DOM value wipe for write-only rotate password field
  useEffect(() => {
    if (!open) {
      clearSecretDomInput(secretInputRef.current);
    }
    return () => {
      clearSecretDomInput(secretInputRef.current);
    };
  }, [open]);

  const clearSecret = () => {
    setSecretValue("");
    clearSecretDomInput(secretInputRef.current);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && pending) return;
    if (!nextOpen) {
      clearSecret();
      setErrorMessage(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !credential) return;

    const rawSecret = secretInputRef.current?.value ?? secretValue;
    if (!isValidLocalSecretValue(rawSecret)) {
      setErrorMessage(gt("Paste a new secret value before rotating."));
      secretInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    // Clear write-only input from React state and DOM synchronously on submit.
    clearSecret();

    const saved = await onSubmit(rawSecret);
    if (saved) {
      onOpenChange(false);
    } else {
      setErrorMessage(
        gt("Could not rotate credential. Check the connection and paste the new value again."),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            {credential ? (
              <T>
                Rotate “<Var>{credential.name}</Var>”
              </T>
            ) : (
              <T>Rotate credential</T>
            )}
          </DialogTitle>
          <DialogDescription>
            <T>Bound MCP servers and spaces automatically use the new value without re-binding.</T>
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <DialogPanel>
            {credential ? (
              <div className="flex items-start gap-2 rounded-lg bg-silan-mist px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-silan-ochre"
                />
                <span>
                  <T>
                    Current digest:{" "}
                    <span data-silan-settings-mono="" className="text-foreground">
                      <Var>{formatCredentialDigest(credential)}</Var>
                    </span>
                    . Submitting a new value immediately overwrites the previous encrypted file.
                  </T>
                </span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-rotate-secret`}>
                <T>New secret value</T>
              </Label>
              <Input
                ref={secretInputRef}
                id={`${id}-rotate-secret`}
                name="silan-credential-rotate-secret"
                nativeInput
                size="sm"
                font="mono"
                disabled={pending}
                value={secretValue}
                onChange={(event) => setSecretValue(event.currentTarget.value)}
                placeholder={gt("Paste newly generated secret")}
                {...SECRET_INPUT_SECURITY_PROPS}
              />
            </div>

            {errorMessage ? (
              <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
                {errorMessage}
              </p>
            ) : null}
          </DialogPanel>

          <DialogFooter variant="bare">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pending}
              onClick={() => handleOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" variant="default" size="sm" disabled={pending}>
              {pending ? <T>Rotating…</T> : <T>Confirm rotation</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ChangeCredentialScopeDialog({
  credential,
  spaces,
  onOpenChange,
  pending,
  onSave,
}: {
  readonly credential: SilanCredentialSummary | null;
  readonly spaces: ReadonlyArray<CredentialSpaceOption>;
  readonly onOpenChange: (open: boolean) => void;
  readonly pending: boolean;
  readonly onSave: (nextSpaceId: SilanSpaceId | null) => Promise<boolean>;
}) {
  const gt = useGT();
  const open = credential !== null;
  const initialValue = credential?.spaceId ?? GLOBAL_SCOPE_VALUE;
  const [prevCredId, setPrevCredId] = useState<string | null>(credential?.id ?? null);
  const [selectedScope, setSelectedScope] = useState<string>(initialValue);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (prevCredId !== (credential?.id ?? null)) {
    setPrevCredId(credential?.id ?? null);
    setSelectedScope(initialValue);
    setErrorMessage(null);
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && pending) return;
    if (!nextOpen) setErrorMessage(null);
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    if (!credential || pending) return;
    const nextSpaceId =
      selectedScope === GLOBAL_SCOPE_VALUE ? null : (selectedScope as SilanSpaceId);
    if (nextSpaceId === credential.spaceId) {
      onOpenChange(false);
      return;
    }
    setErrorMessage(null);
    const saved = await onSave(nextSpaceId);
    if (saved) {
      onOpenChange(false);
    } else {
      setErrorMessage(gt("Could not update scope. Try again."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            <T>Change scope</T>
          </DialogTitle>
          <DialogDescription>
            {credential ? (
              <T>
                Choose which spaces can see and reference “<Var>{credential.name}</Var>”.
              </T>
            ) : (
              <T>Choose which spaces can see and reference this credential.</T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <RadioGroup
            value={selectedScope}
            onValueChange={(value) => {
              if (typeof value === "string") setSelectedScope(value);
            }}
          >
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs">
              <Radio value={GLOBAL_SCOPE_VALUE} disabled={pending} className="mt-0.5" />
              <div className="min-w-0">
                <div className="font-medium text-foreground">
                  <T>Global</T>
                </div>
                <div className="mt-0.5 text-2xs text-muted-foreground">
                  <T>Available across all spaces and unscoped topics</T>
                </div>
              </div>
            </label>

            {spaces.map((space) => (
              <label
                key={space.id}
                className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs"
              >
                <Radio value={space.id} disabled={pending} className="mt-0.5" />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    {gt("Space · {title}", { title: space.title })}
                  </div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">
                    {gt("Only topics, MCP servers, and Bots in “{title}” can use it", {
                      title: space.title,
                    })}
                  </div>
                </div>
              </label>
            ))}
          </RadioGroup>

          <div className="flex items-start gap-2 rounded-lg bg-silan-mist px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <span
              aria-hidden="true"
              className="mt-1.5 size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
            <span>
              <T>
                Narrowing the scope prevents MCP servers and Bots in other spaces from resolving
                this credential.
              </T>
            </span>
          </div>

          {errorMessage ? (
            <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
              {errorMessage}
            </p>
          ) : null}
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => handleOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={pending}
            onClick={() => void handleConfirm()}
          >
            {pending ? <T>Saving…</T> : <T>Save changes</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function RevokeCredentialDialog({
  credential,
  usages,
  initialMode = "keepAudit",
  onOpenChange,
  pending,
  onConfirm,
}: {
  readonly credential: SilanCredentialSummary | null;
  readonly usages: ReadonlyArray<CredentialUsageRef>;
  readonly initialMode?: "keepAudit" | "purge";
  readonly onOpenChange: (open: boolean) => void;
  readonly pending: boolean;
  readonly onConfirm: (purge: boolean) => Promise<boolean>;
}) {
  const gt = useGT();
  const open = credential !== null;
  const alreadyRevoked = credential?.revokedAt !== null;
  const resolvedInitialMode = alreadyRevoked ? "purge" : initialMode;

  const [prevKey, setPrevKey] = useState<string | null>(
    credential ? `${credential.id}:${resolvedInitialMode}` : null,
  );
  const [mode, setMode] = useState<"keepAudit" | "purge">(resolvedInitialMode);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const nextKey = credential ? `${credential.id}:${resolvedInitialMode}` : null;
  if (prevKey !== nextKey) {
    setPrevKey(nextKey);
    setMode(resolvedInitialMode);
    setErrorMessage(null);
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && pending) return;
    if (!nextOpen) setErrorMessage(null);
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    if (!credential || pending) return;
    setErrorMessage(null);
    const ok = await onConfirm(mode === "purge");
    if (ok) {
      onOpenChange(false);
    } else {
      setErrorMessage(gt("Could not revoke credential. Try again."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-110" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {credential ? (
              alreadyRevoked ? (
                <T>
                  Delete “<Var>{credential.name}</Var>” permanently
                </T>
              ) : (
                <T>
                  Revoke “<Var>{credential.name}</Var>”
                </T>
              )
            ) : (
              <T>Revoke credential</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {alreadyRevoked ? (
              <T>
                This removes the credential metadata and all audit history permanently. It cannot be
                undone.
              </T>
            ) : (
              <T>This action cannot be undone. The stored value will be erased immediately.</T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-1.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs leading-relaxed">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-danger" />
              <T>What happens next</T>
            </div>
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              {alreadyRevoked ? (
                <li>
                  <T>Deletes the remaining metadata row and all audit log entries for this key.</T>
                </li>
              ) : (
                <>
                  <li>
                    {credential?.storageKind === "external_ref" ? (
                      <T>
                        Disconnects the external reference binding (the item in your external vault
                        is untouched).
                      </T>
                    ) : (
                      <T>
                        Immediately deletes the encrypted secret file on this computer and releases
                        active memory leases.
                      </T>
                    )}
                  </li>
                  {usages.length > 0 ? (
                    usages.map((usage) => (
                      <li key={`${usage.kind}:${usage.id}`}>
                        {usage.kind === "mcp"
                          ? gt("{name}: loses authentication immediately until rebound.", {
                              name: usage.name,
                            })
                          : gt("{name}: cannot inject {envVar} on its next run.", {
                              name: usage.name,
                              envVar: usage.envVar,
                            })}
                      </li>
                    ))
                  ) : (
                    <li>
                      <T>
                        No MCP servers or active Bots are bound to this credential, so no running
                        tools will be interrupted.
                      </T>
                    </li>
                  )}
                </>
              )}
            </ul>
          </div>

          {!alreadyRevoked ? (
            <RadioGroup
              value={mode}
              onValueChange={(value) => {
                if (value === "keepAudit" || value === "purge") setMode(value);
              }}
            >
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs">
                <Radio value="keepAudit" disabled={pending} className="mt-0.5" />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    <T>Revoke and keep audit history (recommended)</T>
                  </div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">
                    <T>
                      Erases the secret value immediately while keeping the name and audit entries
                      for traceability.
                    </T>
                  </div>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs">
                <Radio value="purge" disabled={pending} className="mt-0.5" />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    <T>Delete permanently</T>
                  </div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">
                    <T>Erases the secret value, metadata, and all historical audit entries.</T>
                  </div>
                </div>
              </label>
            </RadioGroup>
          ) : null}

          {errorMessage ? (
            <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
              {errorMessage}
            </p>
          ) : null}
        </DialogPanel>

        <DialogFooter variant="bare">
          {/* Cancel receives initial focus via DialogAction so Enter never triggers an accidental revoke. */}
          <DialogAction
            type="button"
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => handleOpenChange(false)}
          >
            <T>Cancel</T>
          </DialogAction>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() => void handleConfirm()}
          >
            {pending ? (
              <T>Revoking…</T>
            ) : mode === "purge" || alreadyRevoked ? (
              <T>Delete permanently</T>
            ) : (
              <T>Confirm revoke</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
