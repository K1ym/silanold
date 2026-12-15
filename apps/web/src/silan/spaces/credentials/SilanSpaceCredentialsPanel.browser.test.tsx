import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialId,
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
  type SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanConfigureMcpResult } from "@t3tools/contracts/silan/mcp";
import { AsyncResult, type Atom } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";

const ENV_ID = EnvironmentId.make("local-machine");
const SCOPE_ID = SilanScopeId.make("personal:owner");
const PRINCIPAL_ID = SilanPrincipalId.make("owner");
const SPACE_RELEASE = SilanSpaceId.make("space_release");
const SPACE_DOCS = SilanSpaceId.make("space_docs");
const BOT_RELEASE = SilanBotId.make("bot_release");
const FIXED_NOW_MS = Date.parse("2026-12-04T12:00:00.000Z");

const state = vi.hoisted(() => ({
  config: null as unknown as Atom.Writable<{ readonly silanConversations?: boolean } | null>,
  credentials: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanListCredentialsResult, Error>
  >,
  mcpCatalog: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>
  >,
  createCredential: vi.fn(),
  rotateCredential: vi.fn(),
  revokeCredential: vi.fn(),
  answerCredentialRequest: vi.fn(),
}));

vi.mock(import("../../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.config = Atom.make<{ readonly silanConversations?: boolean } | null>({
    silanConversations: true,
  }).pipe(Atom.keepAlive);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.config) as never,
    } as never,
  };
});

vi.mock(import("../../../state/silan"), async () => {
  const { Atom, AsyncResult: AR } = await import("effect/reactivity");
  state.credentials = Atom.make<AsyncResult.AsyncResult<SilanListCredentialsResult, Error>>(
    AR.initial(),
  ).pipe(Atom.keepAlive);
  state.mcpCatalog = Atom.make<AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>>(
    AR.success({ servers: [] }),
  ).pipe(Atom.keepAlive);
  const allowAtom = Atom.make(true).pipe(Atom.keepAlive);
  const makeCmd = (label: string) =>
    Object.assign(label, {
      label,
      permissionAtom: () => allowAtom,
    });
  return {
    silan: {
      credentialsAtom: () => state.credentials,
      mcpSettingsAtom: () => state.mcpCatalog,
      listCredentials: makeCmd("silan-list-credentials"),
      createCredential: makeCmd("silan-create-credential"),
      rotateCredential: makeCmd("silan-rotate-credential"),
      revokeCredential: makeCmd("silan-revoke-credential"),
      answerCredentialRequest: makeCmd("silan-answer-credential-request"),
    } as never,
  };
});

vi.mock(import("../../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) => {
    switch (command?.label) {
      case "silan-create-credential":
        return state.createCredential;
      case "silan-rotate-credential":
        return state.rotateCredential;
      case "silan-revoke-credential":
        return state.revokeCredential;
      case "silan-answer-credential-request":
        return state.answerCredentialRequest;
      default:
        return vi.fn();
    }
  }) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { SpaceCredentialsSummaryRow, SpaceNotesSection } from "../SilanSpaceSections";
import {
  SilanSpaceCredentialsPanel,
  SilanSpaceCredentialsTopbarButton,
  useSilanSpaceCredentialsState,
} from "./SilanSpaceCredentialsPanel";

const BOT_ROSTER = {
  bots: [{ id: BOT_RELEASE, name: "Release Bot" }],
  categories: [],
  groups: [],
  projectGovernance: [],
  threadAssignments: [
    {
      threadId: ThreadId.make("thread-release"),
      botId: BOT_RELEASE,
      headline: "Tag release",
      credentialBindings: [],
    },
  ],
  pendingDecisions: [],
  sequence: 1,
} as unknown as SilanGetBotRosterResult;

function makeCredential(
  id: string,
  overrides: Partial<SilanCredentialSummary> = {},
): SilanCredentialSummary {
  return {
    id: SilanCredentialId.make(id),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    principalId: PRINCIPAL_ID,
    spaceId: SPACE_RELEASE,
    name: `Credential ${id}`,
    slug: `cred-${id}`,
    serviceKind: "github",
    envVarName: "GITHUB_TOKEN",
    storageKind: "local",
    externalProviderId: null,
    externalReference: null,
    previewHint: "ghp_••••9f2a",
    allowedTargets: ["silanMcp", "work", "bot"],
    usagePolicy: "askBeforeUse",
    lastUsedAt: null,
    rotatedAt: null,
    revokedAt: null,
    createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

function setup(credentials: ReadonlyArray<SilanCredentialSummary>) {
  state.createCredential.mockReset();
  state.rotateCredential.mockReset();
  state.revokeCredential.mockReset();
  state.answerCredentialRequest.mockReset();
  appAtomRegistry.set(state.config, { silanConversations: true });
  appAtomRegistry.set(state.credentials, AsyncResult.success({ credentials }));
  appAtomRegistry.set(state.mcpCatalog, AsyncResult.success({ servers: [] }));
}

function SpaceCredentialsHarness({
  onOpenVault,
  pendingRequests = [],
}: {
  readonly onOpenVault: () => void;
  readonly pendingRequests?: ReadonlyArray<SilanCredentialRequestRecord>;
}) {
  const [open, setOpen] = useState(false);
  const creds = useSilanSpaceCredentialsState(ENV_ID, SPACE_RELEASE, true);
  return (
    <div data-silan-nested-shell="" className="flex h-screen w-full">
      <div className="flex-1 p-4">
        {creds.available ? (
          <SilanSpaceCredentialsTopbarButton
            open={open}
            panelId="space-creds-panel"
            activeTotal={pendingRequests.length || creds.partition.activeTotal}
            hasAttention={pendingRequests.length > 0 || creds.partition.hasAttention}
            onToggle={() => setOpen((prev) => !prev)}
          />
        ) : null}
      </div>
      {creds.available ? (
        <SilanSpaceCredentialsPanel
          open={open}
          onClose={() => setOpen(false)}
          panelId="space-creds-panel"
          environmentId={ENV_ID}
          spaceId={SPACE_RELEASE}
          spaces={[
            { id: SPACE_RELEASE, title: "Release & Web" },
            { id: SPACE_DOCS, title: "Docs" },
          ]}
          botRoster={BOT_ROSTER}
          environmentWorks={[]}
          pendingRequests={pendingRequests}
          allCredentials={creds.credentials}
          background={false}
          isLoading={creds.isLoading}
          isError={creds.isError}
          partition={creds.partition}
          nowMs={creds.nowMs}
          onRefresh={creds.refresh}
          onOpenVault={onOpenVault}
        />
      ) : null}
    </div>
  );
}

describe("SilanSpaceCredentialsPanel", () => {
  it("starts collapsed without attention dot for healthy keys, keeps global read-only, and collapses inactive credentials by default", async () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW_MS);
    const spaceCred = makeCredential("cred_space_gh", {
      spaceId: SPACE_RELEASE,
      name: "GitHub Deploy Token",
      envVarName: "GITHUB_TOKEN",
      usagePolicy: "autoInScope",
      lastUsedAt: IsoDateTime.make("2026-12-04T11:46:00.000Z"),
      lastUsedBy: { kind: "bot", label: `bot:${BOT_RELEASE}:thread:thread-release` },
    });
    const globalCred = makeCredential("cred_global_openai", {
      spaceId: null,
      name: "OpenAI Shared Key",
      serviceKind: "openai",
      envVarName: "OPENAI_API_KEY",
      previewHint: "sk-proj-••••7d4c",
    });
    const revokedCred = makeCredential("cred_space_old", {
      spaceId: SPACE_RELEASE,
      name: "Legacy GitHub Token",
      revokedAt: IsoDateTime.make("2026-12-02T10:00:00.000Z"),
    });
    setup([spaceCred, globalCred, revokedCred]);

    const onOpenVault = vi.fn();
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SpaceCredentialsHarness onOpenVault={onOpenVault} />
      </RegistryContext.Provider>,
      { router: `/spaces/${SPACE_RELEASE}` },
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-silan-space-credentials-trigger]",
    )!;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).not.toContain("2");
    expect(screen.container.querySelector("[data-silan-space-credentials-dot]")).toBeNull();
    expect(screen.container.querySelector("[data-silan-space-credentials-paper]")).toBeNull();

    await userEvent.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).not.toContain("Values are write-only");
    await expect.element(page.getByText("GitHub Deploy Token")).toBeVisible();
    await expect.element(page.getByText(/Last used: Release Bot/)).toBeVisible();
    await expect.element(page.getByText("OpenAI Shared Key")).toBeVisible();

    const spaceRow = document.querySelector<HTMLElement>(
      `[data-silan-space-credential-row="${spaceCred.id}"]`,
    )!;
    expect(spaceRow.textContent).toContain("ghp_••••9f2a");
    expect(spaceRow.textContent).toContain("Auto in space");
    expect(spaceRow.querySelector("[data-silan-credential-env]")?.textContent).toBe("GITHUB_TOKEN");

    // Global credential row is strictly read-only: only "Manage in vault", never Rotate or menu.
    const globalRow = document.querySelector<HTMLElement>(
      `[data-silan-space-credential-row="${globalCred.id}"]`,
    )!;
    expect(globalRow).not.toBeNull();
    expect(globalRow.textContent).toContain("Manage in vault");
    expect(globalRow.textContent).not.toContain("Rotate");
    expect(globalRow.querySelector('[aria-label^="More actions"]')).toBeNull();

    await userEvent.click(globalRow.querySelector("button")!);
    expect(onOpenVault).toHaveBeenCalledTimes(1);

    // Inactive group starts collapsed by default.
    const inactiveToggle = document.querySelector<HTMLButtonElement>(
      "[data-silan-space-credentials-inactive-toggle]",
    )!;
    expect(inactiveToggle.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(inactiveToggle);
    expect(inactiveToggle.getAttribute("aria-expanded")).toBe("true");
    await expect.element(page.getByText("Legacy GitHub Token")).toBeVisible();
  });

  it("lights the ochre dot for expiring temporary credentials and reuses vault dialogs for space add, rotate, and revoke", async () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW_MS);
    const tempCred = makeCredential("cred_temp_cf", {
      spaceId: SPACE_RELEASE,
      name: "Cloudflare Preview Token",
      serviceKind: "cloudflare",
      envVarName: "CLOUDFLARE_API_TOKEN",
      previewHint: "cfut_••••3b8e",
      expiresAt: IsoDateTime.make("2026-12-04T12:25:00.000Z"),
    });
    setup([tempCred]);

    const createdCred = makeCredential("cred_new_gh", {
      spaceId: SPACE_RELEASE,
      name: "GitHub Personal Token",
      previewHint: "ghp_••••8888",
    });
    state.createCredential.mockImplementation(async () => {
      appAtomRegistry.set(
        state.credentials,
        AsyncResult.success({ credentials: [createdCred, tempCred] }),
      );
      return AsyncResult.success({ credential: createdCred });
    });
    state.rotateCredential.mockResolvedValue(AsyncResult.success({ credential: tempCred }));
    state.revokeCredential.mockResolvedValue(
      AsyncResult.success({
        credentialId: tempCred.id,
        revokedAt: IsoDateTime.make("2026-12-04T12:00:00.000Z"),
        purged: false,
      }),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SpaceCredentialsHarness onOpenVault={vi.fn()} />
      </RegistryContext.Provider>,
      { router: `/spaces/${SPACE_RELEASE}` },
    );

    expect(screen.container.querySelector("[data-silan-space-credentials-dot]")).not.toBeNull();

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>("[data-silan-space-credentials-trigger]")!,
    );
    expect(document.querySelector("[data-silan-space-credentials-issue-strip]")).not.toBeNull();

    // Add credential defaults to this space.
    await userEvent.click(page.getByRole("button", { name: "Add credential" }));
    const secretVal = ["ghp_", "spaceAddTestValue", "8888"].join("");
    await page.getByLabelText("Secret value").fill(secretVal);
    await userEvent.click(page.getByRole("button", { name: "Save credential" }));

    await vi.waitFor(() => {
      expect(state.createCredential).toHaveBeenCalledTimes(1);
    });
    expect(state.createCredential.mock.calls[0]?.[0]).toMatchObject({
      environmentId: ENV_ID,
      input: {
        spaceId: SPACE_RELEASE,
        source: { kind: "local", value: secretVal },
      },
    });

    // Rotate space credential via reused RotateCredentialDialog.
    const tempRow = document.querySelector<HTMLElement>(
      `[data-silan-space-credential-row="${tempCred.id}"]`,
    )!;
    const moreBtn = tempRow.querySelector<HTMLButtonElement>('[aria-label^="More actions"]')!;
    await userEvent.click(moreBtn);
    await userEvent.click(page.getByRole("menuitem", { name: "Rotate value" }));
    const rotatedVal = ["cfut_", "rotatedSecretVal", "7777"].join("");
    await page.getByLabelText("New secret value").fill(rotatedVal);
    await userEvent.click(page.getByRole("button", { name: "Confirm rotation" }));

    await vi.waitFor(() => {
      expect(state.rotateCredential).toHaveBeenCalledTimes(1);
    });
    expect(state.rotateCredential.mock.calls[0]?.[0]).toMatchObject({
      environmentId: ENV_ID,
      input: {
        credentialId: tempCred.id,
        source: { kind: "local", value: rotatedVal },
      },
    });

    // Revoke space credential via reused RevokeCredentialDialog.
    await userEvent.click(moreBtn);
    await userEvent.click(page.getByRole("menuitem", { name: "Revoke early" }));
    await userEvent.click(page.getByRole("button", { name: "Confirm revoke" }));

    await vi.waitFor(() => {
      expect(state.revokeCredential).toHaveBeenCalledTimes(1);
    });
    expect(state.revokeCredential.mock.calls[0]?.[0]).toMatchObject({
      environmentId: ENV_ID,
      input: {
        credentialId: tempCred.id,
        purge: false,
      },
    });
  });

  it("pins pending space credential requests at the top of the drawer with SVG countdown ring and deep-ink authorize action", async () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW_MS);
    const savedEvalKey = makeCredential("cred_eval_openai", {
      spaceId: SPACE_RELEASE,
      name: "Evaluation Key",
      serviceKind: "openai",
      envVarName: "OPENAI_EVAL_KEY",
      previewHint: "sk-eval-••••9c4a",
    });
    setup([savedEvalKey]);

    const pendingReq: SilanCredentialRequestRecord = {
      id: SilanCredentialRequestId.make("req_eval_1"),
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      conversationId: SilanConversationId.make("conv-eval"),
      runId: SilanRunId.make("run-eval"),
      spaceId: SPACE_RELEASE,
      status: "pending",
      label: "Evaluation Key",
      reason: "Regression evaluation runner needs temporary read access",
      serviceKind: "openai",
      suggestedName: "Evaluation Key",
      suggestedEnvVar: "OPENAI_EVAL_KEY",
      suggestedScope: "space",
      saveMode: "oneTime",
      url: null,
      credentialId: null,
      autoContinue: true,
      expiresAt: "2026-12-04T12:14:12.000Z",
      createdAt: IsoDateTime.make("2026-12-04T11:59:12.000Z"),
      resolvedAt: null,
    };

    state.answerCredentialRequest.mockResolvedValue({
      _tag: "Success" as const,
      value: { request: { ...pendingReq, status: "saved" }, outcome: "answered" },
    });

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SpaceCredentialsHarness onOpenVault={vi.fn()} pendingRequests={[pendingReq]} />
      </RegistryContext.Provider>,
      { router: `/spaces/${SPACE_RELEASE}` },
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-silan-space-credentials-trigger]",
    )!;
    expect(screen.container.querySelector("[data-silan-space-credentials-dot]")).not.toBeNull();
    await userEvent.click(trigger);

    const pinnedCard = document.querySelector<HTMLElement>(
      `[data-silan-space-pending-request="${pendingReq.id}"]`,
    )!;
    expect(pinnedCard).not.toBeNull();
    expect(pinnedCard.querySelector("[data-silan-credential-countdown-ring]")).not.toBeNull();

    const authorizeBtn = pinnedCard.querySelector<HTMLButtonElement>(
      '[data-silan-ink-btn="sm"][data-silan-space-authorize-request]',
    )!;
    expect(authorizeBtn).not.toBeNull();
    await userEvent.click(authorizeBtn);

    await vi.waitFor(() => {
      expect(state.answerCredentialRequest).toHaveBeenCalledTimes(1);
    });
    expect(state.answerCredentialRequest.mock.calls[0]?.[0]).toMatchObject({
      environmentId: ENV_ID,
      input: {
        requestId: pendingReq.id,
        reply: {
          action: "useExisting",
          credentialId: savedEvalKey.id,
        },
      },
    });
  });

  it("renders de-boxed space notes with colorful file-type icons and calm overview credential facts", async () => {
    const notes: ReadonlyArray<SilanNotePage> = [
      {
        id: SilanWorkObjectId.make("note-1"),
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        spaceId: SPACE_RELEASE,
        revision: SilanRevision.make(1),
        title: "Release checklist",
        fields: { kind: "document", schema: [], values: {}, views: [] },
        createdBy: { actor: "silan", principalId: PRINCIPAL_ID },
        updatedBy: { actor: "silan", principalId: PRINCIPAL_ID },
        createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-04T00:00:00.000Z"),
        archivedAt: null,
      },
      {
        id: SilanWorkObjectId.make("note-2"),
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        spaceId: SPACE_RELEASE,
        revision: SilanRevision.make(1),
        title: "release-worker.ts",
        fields: { kind: "document", schema: [], values: {}, views: [] },
        createdBy: { actor: "user", principalId: PRINCIPAL_ID },
        updatedBy: { actor: "user", principalId: PRINCIPAL_ID },
        createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-04T00:00:00.000Z"),
        archivedAt: null,
      },
    ] as unknown as ReadonlyArray<SilanNotePage>;

    await using screen = await render(
      <div className="p-4">
        <SpaceNotesSection
          spaceId={SPACE_RELEASE}
          spaceNotes={notes}
          unlinkedNotes={[]}
          onCreateNote={vi.fn()}
          onOpenNote={vi.fn()}
          onLinkNote={vi.fn()}
        />
        <SpaceCredentialsSummaryRow
          spaceDedicatedCount={1}
          spaceCredentialNames={["GitHub Deploy Token"]}
          expiringSoonCount={0}
          pendingRequestCount={0}
          onOpenCredentials={vi.fn()}
          onOpenPendingRequests={vi.fn()}
        />
      </div>,
      { router: `/spaces/${SPACE_RELEASE}` },
    );

    await expect.element(page.getByText("Release checklist")).toBeVisible();
    await expect.element(page.getByText("release-worker.ts")).toBeVisible();
    // Each note row renders a colorful file-type SVG icon.
    const noteButtons = screen.container.querySelectorAll(".group\\/note button");
    expect(noteButtons.length).toBeGreaterThanOrEqual(2);
    expect(noteButtons[0]?.querySelector("svg")).not.toBeNull();

    const summary = screen.container.querySelector("[data-silan-space-credentials-summary]")!;
    expect(summary.textContent).toContain("Dedicated credentials · GitHub Deploy Token");
    expect(summary.querySelector(".bg-silan-ochre")).toBeNull();
  });
});
