import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCreateCredentialInput,
  SilanCredentialId,
  SilanCredentialSummary,
  SilanCredentialUsagePolicy,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SecretsSettingsPanel } from "../../components/settings/SecretsSettings";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsSearchTarget,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { isSecretsFeatureEnabled } from "../../env";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { CredentialDetailPanel } from "./credentials/CredentialDetailPanel";
import { CredentialListSection } from "./credentials/CredentialListSection";
import { EMPTY_USAGES } from "./credentials/credentialFormatters";
import {
  ChangeCredentialScopeDialog,
  CreateCredentialDialog,
  RevokeCredentialDialog,
  RotateCredentialDialog,
} from "./SilanCredentialsDialogs";
import {
  collectCredentialUsages,
  countCredentialsByScope,
  filterCredentials,
  groupCredentialsByScope,
  type CredentialScopeFilter,
  type CredentialSpaceOption,
} from "./silanCredentials.logic";
import "./silanSettings.css";

export function SilanCredentialsSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to manage its credentials.", { label: scope.label })
            : gt("Connect a computer to manage credentials.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <EnvironmentSilanCredentialsSettings
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function EnvironmentSilanCredentialsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const setting = useSearchableSetting();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanConversations === true,
  );
  const canList = useAtomValue(silan.listCredentials.permissionAtom(environmentId));

  if (!supported) {
    return (
      <SettingsPageContainer>
        <SettingsSearchTarget id={setting("silan-credentials").id}>
          <div className="space-y-2 py-4">
            <h1
              data-silan-settings-display=""
              className="text-xl leading-7 font-medium tracking-tight text-foreground"
            >
              <T>Credentials</T>
            </h1>
            <p className="text-sm text-muted-foreground">
              <T>This computer does not expose the Silan credentials vault yet.</T>
            </p>
          </div>
        </SettingsSearchTarget>
      </SettingsPageContainer>
    );
  }

  if (!canList) {
    return (
      <SettingsPageContainer>
        <SettingsSearchTarget id={setting("silan-credentials").id}>
          <div className="space-y-2 py-4">
            <h1
              data-silan-settings-display=""
              className="text-xl leading-7 font-medium tracking-tight text-foreground"
            >
              <T>Credentials</T>
            </h1>
            <p className="text-sm text-muted-foreground">
              <T>
                This connection does not have permission to manage credentials on this computer.
              </T>
            </p>
          </div>
        </SettingsSearchTarget>
      </SettingsPageContainer>
    );
  }

  return <SilanCredentialsVaultBody environmentId={environmentId} />;
}

function SilanCredentialsVaultBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();

  const credentialsAtom = silan.credentialsAtom(environmentId);
  const credentialsResult = useAtomValue(credentialsAtom);
  const refreshCredentials = useAtomRefresh(credentialsAtom);

  const mcpResult = useAtomValue(silan.mcpSettingsAtom(environmentId));
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const spacesView = useSilanSpaces(environmentId);

  const canCreate = useAtomValue(silan.createCredential.permissionAtom(environmentId));
  const canRotate = useAtomValue(silan.rotateCredential.permissionAtom(environmentId));
  const canUpdateScope = useAtomValue(silan.updateCredentialScope.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeCredential.permissionAtom(environmentId));

  // Secret-bearing RPCs suppress failure/defect reporting so raw payloads never enter diagnostics.
  const runCreate = useAtomCommand(silan.createCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runRotate = useAtomCommand(silan.rotateCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runUpdateScope = useAtomCommand(silan.updateCredentialScope, {
    reportFailure: false,
  });
  const runRevoke = useAtomCommand(silan.revokeCredential, {
    reportFailure: false,
  });

  const [scopeFilter, setScopeFilter] = useState<CredentialScopeFilter>("all");
  const [search, setSearch] = useState("");
  const [showRevoked, setShowRevoked] = useState(false);
  const [selectedId, setSelectedId] = useState<SilanCredentialId | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [rotatingCred, setRotatingCred] = useState<SilanCredentialSummary | null>(null);
  const [scopingCred, setScopingCred] = useState<SilanCredentialSummary | null>(null);
  const [revokingDialog, setRevokingDialog] = useState<{
    readonly credential: SilanCredentialSummary;
    readonly initialMode: "keepAudit" | "purge";
  } | null>(null);
  const [pendingMutation, setPendingMutation] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const credentials: ReadonlyArray<SilanCredentialSummary> = AsyncResult.isSuccess(
    credentialsResult,
  )
    ? credentialsResult.value.credentials
    : [];
  const hasTemporaryCredential = credentials.some(
    (cred) => cred.revokedAt === null && Boolean(cred.expiresAt),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 60s wall-clock ticker for temporary credential expiry countdowns
  useEffect(() => {
    if (!hasTemporaryCredential) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [hasTemporaryCredential]);

  const spaceOptions: ReadonlyArray<CredentialSpaceOption> = spacesView.spaces.map((space) => ({
    id: space.id,
    title: space.title,
  }));
  const spacesById = new Map<SilanSpaceId, CredentialSpaceOption>(
    spaceOptions.map((space) => [space.id, space] as const),
  );

  const usagesByCredentialId = collectCredentialUsages({
    mcpServers: AsyncResult.isSuccess(mcpResult) ? mcpResult.value.servers : [],
    bots: AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [],
    threadAssignments: AsyncResult.isSuccess(botRosterResult)
      ? botRosterResult.value.threadAssignments
      : [],
  });

  const isLoading = AsyncResult.isInitial(credentialsResult);
  const isError = AsyncResult.isFailure(credentialsResult);

  const counts = countCredentialsByScope(credentials, { showRevoked });
  const visibleCredentials = filterCredentials({
    credentials,
    scopeFilter,
    search,
    showRevoked,
    spacesById,
  });
  const grouped = groupCredentialsByScope(visibleCredentials, spaceOptions);

  const selectedCredential =
    selectedId === null ? null : (credentials.find((cred) => cred.id === selectedId) ?? null);

  const formatSpaceLabel = (spaceId: SilanSpaceId | null): string => {
    if (spaceId === null) return gt("Global");
    return spacesById.get(spaceId)?.title ?? gt("Archived space");
  };

  const handleCreate = async (input: SilanCreateCredentialInput): Promise<boolean> => {
    if (pendingMutation || !canCreate) return false;
    setPendingMutation(true);
    const result = await runCreate({ environmentId, input });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    setSelectedId(result.value.credential.id);
    showSilanUndoToast({
      message: gt("Saved “{name}” (raw value cleared)", { name: result.value.credential.name }),
    });
    return true;
  };

  const handleRotate = async (
    credential: SilanCredentialSummary,
    value: string,
  ): Promise<boolean> => {
    if (pendingMutation || !canRotate) return false;
    setPendingMutation(true);
    const result = await runRotate({
      environmentId,
      input: {
        credentialId: credential.id,
        source: { kind: "local", value },
      },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Rotated “{name}”. All bound tools now use the new value.", {
        name: credential.name,
      }),
    });
    return true;
  };

  const handleUpdateScope = async (
    credential: SilanCredentialSummary,
    nextSpaceId: SilanSpaceId | null,
  ): Promise<boolean> => {
    if (pendingMutation || !canUpdateScope) return false;
    const previousSpaceId = credential.spaceId;
    if (nextSpaceId === previousSpaceId) return true;
    setPendingMutation(true);
    const result = await runUpdateScope({
      environmentId,
      input: { credentialId: credential.id, spaceId: nextSpaceId },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Scope changed to “{scope}”", { scope: formatSpaceLabel(nextSpaceId) }),
      onUndo: async () => {
        await runUpdateScope({
          environmentId,
          input: { credentialId: credential.id, spaceId: previousSpaceId },
        });
      },
    });
    return true;
  };

  const handleUpdatePolicy = async (
    credential: SilanCredentialSummary,
    nextPolicy: SilanCredentialUsagePolicy,
  ): Promise<boolean> => {
    if (pendingMutation || !canUpdateScope || nextPolicy === credential.usagePolicy) return false;
    const previousPolicy = credential.usagePolicy;
    setPendingMutation(true);
    const result = await runUpdateScope({
      environmentId,
      input: { credentialId: credential.id, usagePolicy: nextPolicy },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message:
        nextPolicy === "autoInScope"
          ? gt("Allowed automatic use within space")
          : gt("Restored confirmation before each use"),
      onUndo: async () => {
        await runUpdateScope({
          environmentId,
          input: { credentialId: credential.id, usagePolicy: previousPolicy },
        });
      },
    });
    return true;
  };

  const handleRevoke = async (
    credential: SilanCredentialSummary,
    purge: boolean,
  ): Promise<boolean> => {
    if (pendingMutation || !canRevoke) return false;
    setPendingMutation(true);
    const result = await runRevoke({
      environmentId,
      input: { credentialId: credential.id, purge },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    if (purge && selectedId === credential.id) {
      setSelectedId(null);
    }
    showSilanUndoToast({
      message: purge
        ? gt("Deleted “{name}” permanently", { name: credential.name })
        : gt("Revoked “{name}” and erased secret file", { name: credential.name }),
    });
    return true;
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div
        className="topbar-scroll-fade scrollbar-gutter-both min-w-0 flex-1 overflow-y-auto px-4 pt-6 pb-12 sm:px-8 lg:pt-8"
        data-settings-page-scroll=""
      >
        <SettingsSearchTarget
          id={setting("silan-credentials").id}
          className="mx-auto w-full max-w-[720px] space-y-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1
                data-silan-settings-display=""
                className="text-xl leading-7 font-medium tracking-tight text-foreground"
              >
                <T>Credentials</T>
              </h1>
              <p className="mt-1.5 max-w-xl text-sm leading-5 text-muted-foreground">
                <T>
                  Tokens and keys shared with Silan, MCP tools, and Bots. Values stay in a
                  restricted folder on this computer and never enter chat history, model context, or
                  sync.
                </T>
              </p>
            </div>
            {canCreate ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={pendingMutation}
                onClick={() => setCreateOpen(true)}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                <T>Add credential</T>
              </Button>
            ) : null}
          </div>

          {isLoading ? (
            <div className="space-y-4 pt-2" aria-busy="true">
              <p className="text-xs text-muted-foreground">
                <T>Reading credentials on this computer…</T>
              </p>
              <div className="space-y-2 py-2">
                <div className="h-3 w-2/5 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-3/4 rounded-md bg-silan-mist" />
              </div>
              <div className="space-y-2 py-2">
                <div className="h-3 w-1/3 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-2/3 rounded-md bg-silan-mist" />
              </div>
              <div className="space-y-2 py-2">
                <div className="h-3 w-1/2 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-3/5 rounded-md bg-silan-mist" />
              </div>
            </div>
          ) : isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-silan-danger"
                  />
                  <T>Could not reach credentials service on this computer</T>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <T>
                    The credential list failed to load and nothing was written. Check that the
                    service is running and try again.
                  </T>
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => refreshCredentials()}
              >
                <T>Retry</T>
              </Button>
            </div>
          ) : credentials.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-14 text-center">
              <div className="inline-flex size-11 items-center justify-center rounded-xl bg-silan-mist text-muted-foreground">
                <KeyRoundIcon className="size-5" aria-hidden="true" />
              </div>
              <h2 className="text-base font-medium text-foreground">
                <T>No credentials saved yet</T>
              </h2>
              <p className="max-w-sm text-sm leading-5 text-muted-foreground">
                <T>
                  Tokens saved from private cards in chat or added here are organized by space. The
                  model only sees names and references, never the raw secret.
                </T>
              </p>
              {canCreate ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => setCreateOpen(true)}
                >
                  <T>Add first credential</T>
                </Button>
              ) : null}
            </div>
          ) : (
            <CredentialListSection
              scopeFilter={scopeFilter}
              search={search}
              showRevoked={showRevoked}
              counts={counts}
              spaceOptions={spaceOptions}
              grouped={grouped}
              selectedCredentialId={selectedCredential?.id ?? null}
              usagesByCredentialId={usagesByCredentialId}
              nowMs={nowMs}
              canRotate={canRotate}
              canUpdateScope={canUpdateScope}
              canRevoke={canRevoke}
              pendingMutation={pendingMutation}
              onScopeFilterChange={setScopeFilter}
              onSearchChange={setSearch}
              onShowRevokedChange={setShowRevoked}
              onClearFilters={() => {
                setScopeFilter("all");
                setSearch("");
              }}
              onSelectCredential={setSelectedId}
              onRotateCredential={setRotatingCred}
              onScopeCredential={setScopingCred}
              onRevokeCredential={(credential, initialMode) =>
                setRevokingDialog({ credential, initialMode })
              }
            />
          )}

          {/* External secret providers stay hidden while T3CODE_FEATURE_SECRETS is false (Q5). */}
          {isSecretsFeatureEnabled ? (
            <div className="border-t border-(--silan-paper-border) pt-6">
              <SecretsSettingsPanel />
            </div>
          ) : null}
        </SettingsSearchTarget>
      </div>

      {selectedCredential ? (
        <CredentialDetailPanel
          key={selectedCredential.id}
          environmentId={environmentId}
          credential={selectedCredential}
          spaces={spaceOptions}
          usages={usagesByCredentialId.get(selectedCredential.id) ?? EMPTY_USAGES}
          nowMs={nowMs}
          canRotate={canRotate}
          canUpdateScope={canUpdateScope}
          canRevoke={canRevoke}
          pending={pendingMutation}
          onClose={() => setSelectedId(null)}
          onRotate={() => setRotatingCred(selectedCredential)}
          onRevoke={(mode) =>
            setRevokingDialog({ credential: selectedCredential, initialMode: mode })
          }
          onChangeScope={(nextSpaceId) => void handleUpdateScope(selectedCredential, nextSpaceId)}
          onChangePolicy={(nextPolicy) => void handleUpdatePolicy(selectedCredential, nextPolicy)}
        />
      ) : null}

      <CreateCredentialDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        spaces={spaceOptions}
        initialScopeFilter={scopeFilter}
        pending={pendingMutation}
        onSubmit={handleCreate}
      />

      <RotateCredentialDialog
        credential={rotatingCred}
        onOpenChange={(open) => {
          if (!open) setRotatingCred(null);
        }}
        pending={pendingMutation}
        onSubmit={(value) =>
          rotatingCred ? handleRotate(rotatingCred, value) : Promise.resolve(false)
        }
      />

      <ChangeCredentialScopeDialog
        credential={scopingCred}
        spaces={spaceOptions}
        onOpenChange={(open) => {
          if (!open) setScopingCred(null);
        }}
        pending={pendingMutation}
        onSave={(nextSpaceId) =>
          scopingCred ? handleUpdateScope(scopingCred, nextSpaceId) : Promise.resolve(false)
        }
      />

      <RevokeCredentialDialog
        credential={revokingDialog?.credential ?? null}
        usages={
          revokingDialog
            ? (usagesByCredentialId.get(revokingDialog.credential.id) ?? EMPTY_USAGES)
            : EMPTY_USAGES
        }
        initialMode={revokingDialog?.initialMode ?? "keepAudit"}
        onOpenChange={(open) => {
          if (!open) setRevokingDialog(null);
        }}
        pending={pendingMutation}
        onConfirm={(purge) =>
          revokingDialog ? handleRevoke(revokingDialog.credential, purge) : Promise.resolve(false)
        }
      />
    </div>
  );
}
