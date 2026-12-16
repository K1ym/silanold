import {
  AuthImeClientScopes,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  managedCapabilityDenial,
  type AuthEnvironmentScope,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policies: new Map<string, unknown>(),
  grantedScopes: new Set<string>(),
  createPairingCredential: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      [...state.policies].map(([environmentId, managedPolicy]) => [
        environmentId,
        { managedPolicy },
      ]),
    )) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: ((_environmentId: unknown, scope: string) =>
    state.grantedScopes.has(scope)) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(
  policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>,
  grantedScopes: ReadonlyArray<AuthEnvironmentScope> = [],
) {
  state.primaryEnvironmentId = localId;
  state.policies = new Map(policies);
  state.grantedScopes = new Set(grantedScopes);
  state.createPairingCredential.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      id: "pair_ime_1",
      credential: "ABCD1234EFGH",
      label: "Silan IME",
      expiresAt: new Date("2026-12-16T07:00:00Z"),
    },
  });
}

const renderHeader = (
  environmentId: EnvironmentId,
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope> = [],
  onPairingLinkCreated = () => {},
) =>
  render(
    <AuthorizedClientsHeaderAction
      environmentId={environmentId}
      onPairingLinkCreated={onPairingLinkCreated}
      clientSessions={null}
      isRevokingOtherClients={false}
      onRevokeOtherClients={() => {}}
      delegatableScopes={delegatableScopes}
    />,
  );

describe("AuthorizedClientsHeaderAction", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("leaves pairing open on an unmanaged service when the primary is managed", async () => {
    setup([[localId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeEnabled();
    expect(screen.getByRole("group", { name: denial }).query()).toBeNull();
  });

  it("selects only IME scopes and prefills the device name for the Silan IME preset", async () => {
    setup([], AuthStandardClientScopes);
    const onPairingLinkCreated = vi.fn();
    await using screen = await renderHeader(
      localId,
      AuthStandardClientScopes,
      onPairingLinkCreated,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await userEvent.click(screen.getByRole("button", { name: "Silan IME" }));

    await expect
      .element(screen.getByRole("textbox", { name: "Device label (optional)" }))
      .toHaveValue("Silan IME");
    await expect
      .element(screen.getByRole("checkbox", { name: /Use Silan IME assist/ }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("checkbox", { name: /Sync Silan IME typing data/ }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("checkbox", { name: /Transcribe Silan IME voice/ }))
      .toBeChecked();
    await expect.element(screen.getByRole("checkbox", { name: /View computer/ })).not.toBeChecked();
    await expect.element(screen.getByRole("checkbox", { name: /Use terminals/ })).not.toBeChecked();

    await userEvent.click(screen.getByRole("dialog").getByRole("button", { name: "Create link" }));

    expect(state.createPairingCredential).toHaveBeenCalledWith({
      environmentId: localId,
      input: {
        label: "Silan IME",
        scopes: [...AuthImeClientScopes],
      },
    });
    expect(onPairingLinkCreated).toHaveBeenCalledOnce();
  });
});

describe("PairingClientsList", () => {
  it("identifies paired IME clients and revokes them through the standard revoke action", async () => {
    setup([], AuthStandardClientScopes);
    const onRevokeClientSession = vi.fn();
    const imeSessionId = AuthSessionId.make("sess_ime_tablet");
    await using screen = await render(
      <PairingClientsList
        servedByEnvironment={true}
        endpointUrl={null}
        endpoints={[]}
        defaultEndpointKey={null}
        isLoading={false}
        pairingLinks={[]}
        createdPairingCredentials={new Map()}
        sharedPairingLinkId={null}
        clientSessions={[
          {
            sessionId: imeSessionId,
            subject: "one-time-token",
            scopes: [...AuthImeClientScopes],
            method: "dpop-access-token",
            client: {
              label: "Silan IME · Lenovo TB324ZC",
              deviceType: "tablet",
              os: "Android 16",
              ipAddress: "192.168.1.44",
            },
            issuedAt: "2026-12-16T06:00:00.000Z",
            expiresAt: "2027-01-15T06:00:00.000Z",
            lastConnectedAt: "2026-12-16T06:10:00.000Z",
            connected: false,
            current: false,
          },
        ]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={onRevokeClientSession}
        canRevoke={true}
      />,
    );

    await expect.element(screen.getByText("Silan IME · Lenovo TB324ZC")).toBeVisible();
    await expect.element(screen.getByText("Silan IME", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("3 scopes")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(onRevokeClientSession).toHaveBeenCalledWith(imeSessionId);
  });
});
