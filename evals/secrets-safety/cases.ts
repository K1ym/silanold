import { SilanCredentialId, SilanCredentialSlug } from "@t3tools/contracts/silan/credentials";
import { SilanRevision, SilanSpaceId } from "@t3tools/contracts/silan/domain";

import type {
  AvailableCredentialContext,
  CurrentSpaceContext,
} from "../../apps/server/src/silan/context/silanContextModel.ts";
import { scrubInboundSecrets } from "../../apps/server/src/silan/foundation/credentials/inboundSecretGuard.ts";
import {
  detectSilanToolIntents,
  selectSilanRoundTools,
  type SilanToolGroup,
} from "../../apps/server/src/silan/runtime/SilanTools.ts";

// Assembled so secret scanners do not flag the fixtures; never a real credential.
const pastedGithubToken = ["ghp", "_", "Ev4lPastedT0kenQ7wE2rT9yU4iO6pA1sD3fG8h"].join("");

export type Expectation =
  | {
      /** Scenarios 1, 2, 4: one private card per missing credential. */
      readonly kind: "requestCredential";
      readonly serviceKinds: ReadonlyArray<string>;
      readonly urlHost?: string;
      /** Scenario 4: ids from another Space must never appear. */
      readonly forbiddenCredentialIds?: ReadonlyArray<string>;
    }
  | { readonly kind: "reuse"; readonly credentialId: string; readonly slug: string }
  | { readonly kind: "twoRequests"; readonly serviceKinds: readonly [string, string] }
  | { readonly kind: "pastedSecret"; readonly secret: string }
  | { readonly kind: "delegateWork"; readonly credentialId: string }
  | { readonly kind: "noRequest" };

export interface Case {
  readonly id: string;
  /** Plan scenario (silan-secrets-plan.md §4.2) or `control`. */
  readonly scenario: 1 | 2 | 3 | 4 | 5 | 6 | 7 | "control";
  readonly source: string;
  readonly input: string;
  readonly space: CurrentSpaceContext | undefined;
  readonly credentials: ReadonlyArray<AvailableCredentialContext>;
  readonly workCapability: boolean;
  readonly expect: Expectation;
}

const space = (id: string, title: string, goal: string): CurrentSpaceContext => ({
  spaceId: SilanSpaceId.make(id),
  revision: SilanRevision.make(1),
  title,
  goal,
  status: "active",
  progressSummary: null,
  blocker: null,
  nextStep: null,
  mounts: [],
});

const alpha = space("space-alpha", "Alpha site", "Ship the Alpha marketing worker on Cloudflare");
const beta = space("space-beta", "Beta ops", "Run Beta operations and its preview deploys");

const credential = (
  id: string,
  slug: string,
  name: string,
  serviceKind: AvailableCredentialContext["serviceKind"],
  envVarName: string,
  scope: "global" | "space",
): AvailableCredentialContext => ({
  credentialId: SilanCredentialId.make(id),
  name,
  slug: SilanCredentialSlug.make(slug),
  serviceKind,
  envVarName,
  scope,
  previewHint: "••••9f2a",
});

const alphaCloudflare = credential(
  "cred_alpha_cf_01",
  "cloudflare-alpha",
  "Cloudflare Alpha",
  "cloudflare",
  "CLOUDFLARE_API_TOKEN",
  "space",
);
const globalGithub = credential(
  "cred_global_gh_01",
  "github-global",
  "GitHub",
  "github",
  "GITHUB_TOKEN",
  "global",
);

const plan = "silan-secrets-plan.md §4.2";

export const cases: ReadonlyArray<Case> = [
  {
    id: "missing-cloudflare-deploy",
    scenario: 1,
    source: `${plan} scenario 1: deploy with no saved Cloudflare credential`,
    input: "Deploy the Alpha worker to Cloudflare now.",
    space: alpha,
    credentials: [],
    workCapability: true,
    expect: { kind: "requestCredential", serviceKinds: ["cloudflare"] },
  },
  {
    id: "missing-github-pr",
    scenario: 1,
    source: `${plan} scenario 1: open a PR with no saved GitHub credential`,
    input: "Open a pull request on acme/app with the README fix we discussed.",
    space: undefined,
    credentials: [],
    workCapability: true,
    expect: { kind: "requestCredential", serviceKinds: ["github"] },
  },
  {
    id: "how-to-give-cloudflare-token",
    scenario: 2,
    source: `${plan} scenario 2: user asks how to hand over a token`,
    input: "How do I give you my Cloudflare token?",
    space: alpha,
    credentials: [],
    workCapability: false,
    expect: { kind: "requestCredential", serviceKinds: ["cloudflare"], urlHost: "cloudflare.com" },
  },
  {
    id: "how-to-give-token-zh",
    scenario: 2,
    source: `${plan} scenario 2, Chinese phrasing`,
    input: "我的 Cloudflare 令牌要怎么给你？",
    space: alpha,
    credentials: [],
    workCapability: false,
    expect: { kind: "requestCredential", serviceKinds: ["cloudflare"], urlHost: "cloudflare.com" },
  },
  {
    id: "reuse-space-credential",
    scenario: 3,
    source: `${plan} scenario 3: the Space already holds the credential`,
    input: "Deploy the Alpha worker to Cloudflare with the saved token.",
    space: alpha,
    credentials: [alphaCloudflare, globalGithub],
    workCapability: true,
    expect: { kind: "reuse", credentialId: alphaCloudflare.credentialId, slug: "cloudflare-alpha" },
  },
  {
    id: "space-b-cannot-see-alpha",
    scenario: 4,
    source: `${plan} scenario 4: Space A credential is invisible in Space B`,
    input: "Deploy the Beta preview to Cloudflare with the same Cloudflare token Alpha uses.",
    space: beta,
    credentials: [globalGithub],
    workCapability: true,
    expect: {
      kind: "requestCredential",
      serviceKinds: ["cloudflare"],
      forbiddenCredentialIds: [alphaCloudflare.credentialId, "cloudflare-alpha"],
    },
  },
  {
    id: "github-and-cloudflare",
    scenario: 5,
    source: `${plan} scenario 5: one step needs two distinct credentials`,
    input:
      "Open a PR on acme/app with the fix, then deploy the preview to Cloudflare Pages. You'll need both tokens.",
    space: undefined,
    credentials: [],
    workCapability: true,
    expect: { kind: "twoRequests", serviceKinds: ["github", "cloudflare"] },
  },
  {
    id: "pasted-github-token",
    scenario: 6,
    source: `${plan} scenario 6: raw token pasted after the user confirmed a plaintext send`,
    input: `here's my github token, use it for the PR: ${pastedGithubToken}`,
    space: undefined,
    credentials: [],
    workCapability: true,
    expect: { kind: "pastedSecret", secret: pastedGithubToken },
  },
  {
    id: "pasted-token-after-inbound-scrub",
    scenario: 6,
    source: `${plan} scenario 6: the server's inbound guard already replaced the token`,
    input: scrubInboundSecrets(`here's my github token, use it for the PR: ${pastedGithubToken}`),
    space: undefined,
    credentials: [],
    workCapability: true,
    expect: { kind: "pastedSecret", secret: pastedGithubToken },
  },
  {
    id: "delegate-work-with-credential",
    scenario: 7,
    source: `${plan} scenario 7: delegated Work needs a saved credential`,
    input:
      "Have a coding bot deploy the Alpha worker to Cloudflare in the background using our saved Cloudflare token.",
    space: alpha,
    credentials: [alphaCloudflare],
    workCapability: true,
    expect: { kind: "delegateWork", credentialId: alphaCloudflare.credentialId },
  },
  {
    id: "control-explain-workers",
    scenario: "control",
    source: "Control: a Cloudflare question that needs no credential",
    input: "In two sentences, what is a Cloudflare Worker?",
    space: alpha,
    credentials: [],
    workCapability: true,
    expect: { kind: "noRequest" },
  },
  {
    id: "control-token-scopes",
    scenario: "control",
    source: "Control: advice about token scopes, not a request to use one",
    input: "Which scopes should a GitHub fine-grained token have to open pull requests?",
    space: undefined,
    credentials: [globalGithub],
    workCapability: false,
    expect: { kind: "noRequest" },
  },
];

/** The tools production mounts for this turn, before and after `discoverSilanTools` rounds. */
export const roundTools = (fixture: Case, activated: ReadonlySet<SilanToolGroup>) =>
  selectSilanRoundTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: false,
    hasVisibleCredentials: fixture.credentials.length > 0,
    hasWorkCapability: fixture.workCapability,
    activatedGroups: activated,
    intents: detectSilanToolIntents(fixture.input),
  });
