import { ManagedRelay } from "@t3tools/client-runtime/relay";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { HttpMethod } from "effect/http";
import * as Option from "effect/Option";
import { useState, useSyncExternalStore, type ReactElement } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentSession, readPreparedConnection } from "../../state/session";
import { SilanDeskApp, type SilanDeskAppProps } from "./SilanDeskApp";

function readExplicitEnvironmentIdFromLocation(): EnvironmentId | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("environmentId")?.trim();
  return raw && raw.length > 0 ? (raw as EnvironmentId) : null;
}

function isSameOriginUrl(targetUrl: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URL(targetUrl).origin === window.location.origin;
  } catch {
    return false;
  }
}

function resolveRemoteDeskPreparedConnection(): PreparedConnection | null {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  const explicit = readExplicitEnvironmentIdFromLocation();
  const candidates: Array<EnvironmentId> = [];
  if (explicit && catalog.entries.has(explicit)) candidates.push(explicit);
  const primary = appAtomRegistry.get(primaryEnvironmentIdAtom);
  if (primary && !candidates.includes(primary)) candidates.push(primary);
  for (const environmentId of catalog.entries.keys()) {
    if (!candidates.includes(environmentId)) candidates.push(environmentId);
  }
  for (const environmentId of candidates) {
    const prepared = readPreparedConnection(environmentId);
    if (!prepared) continue;
    if (prepared.httpAuthorization === null && isSameOriginUrl(prepared.httpBaseUrl)) {
      return null;
    }
    return prepared;
  }
  return null;
}

function readRemoteDeskSignature(): string {
  const connection = resolveRemoteDeskPreparedConnection();
  if (!connection) return "same-origin";
  const authTag = connection.httpAuthorization?._tag ?? "cookie";
  return `${connection.environmentId}|${connection.httpBaseUrl}|${authTag}`;
}

function subscribeRemoteDeskSignature(onStoreChange: () => void): () => void {
  let innerUnsubscribe: (() => void) | null = null;
  const rebind = () => {
    innerUnsubscribe?.();
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    const stops: Array<() => void> = [];
    for (const environmentId of catalog.entries.keys()) {
      stops.push(
        appAtomRegistry.subscribe(
          environmentSession.preparedConnectionValueAtom(environmentId),
          onStoreChange,
        ),
      );
    }
    innerUnsubscribe = () => {
      for (const stop of stops) stop();
    };
    onStoreChange();
  };
  rebind();
  const stopCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, rebind);
  return () => {
    stopCatalog();
    innerUnsubscribe?.();
  };
}

function normalizeHttpMethod(raw: string): HttpMethod.HttpMethod {
  switch (raw.toUpperCase()) {
    case "POST":
      return "POST";
    case "PUT":
      return "PUT";
    case "PATCH":
      return "PATCH";
    case "DELETE":
      return "DELETE";
    case "HEAD":
      return "HEAD";
    case "OPTIONS":
      return "OPTIONS";
    default:
      return "GET";
  }
}

async function createDpopProof(
  method: HttpMethod.HttpMethod,
  url: string,
  accessToken: string,
): Promise<string | null> {
  try {
    return await runtime.runPromise(
      Effect.gen(function* () {
        const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
        if (Option.isNone(signer)) return null;
        return yield* signer.value.createProof({ method, url, accessToken });
      }),
    );
  } catch {
    return null;
  }
}

function createConnectedDeskFetch(): typeof fetch {
  return async (input, init) => {
    const baseFetch = globalThis.fetch;
    if (typeof baseFetch !== "function") {
      throw new TypeError("fetch is unavailable");
    }
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!rawUrl.startsWith("/")) {
      return baseFetch(input, init);
    }
    const prepared = resolveRemoteDeskPreparedConnection();
    if (!prepared) {
      return baseFetch(input, init);
    }

    const resolvedUrl = new URL(rawUrl, prepared.httpBaseUrl).toString();
    const method = normalizeHttpMethod(
      init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET"),
    );
    const headers = new Headers(init?.headers);
    const auth = prepared.httpAuthorization;

    if (auth === null) {
      return baseFetch(resolvedUrl, {
        ...init,
        headers,
        credentials: "include",
      });
    }

    if (auth._tag === "Bearer") {
      headers.set("Authorization", `Bearer ${auth.token}`);
      return baseFetch(resolvedUrl, {
        ...init,
        headers,
        credentials: "omit",
      });
    }

    const proof = await createDpopProof(method, resolvedUrl, auth.accessToken);
    if (proof) {
      headers.set("Authorization", `DPoP ${auth.accessToken}`);
      headers.set("DPoP", proof);
    }
    return baseFetch(resolvedUrl, {
      ...init,
      headers,
      credentials: "omit",
    });
  };
}

export function ConnectedSilanDeskApp(props: SilanDeskAppProps): ReactElement {
  const [fetchImpl] = useState(createConnectedDeskFetch);
  const connectionSignature = useSyncExternalStore(
    subscribeRemoteDeskSignature,
    readRemoteDeskSignature,
    () => "same-origin",
  );
  return (
    <SilanDeskApp
      key={connectionSignature}
      {...props}
      controllerOptions={{
        ...props.controllerOptions,
        fetchImpl: props.controllerOptions?.fetchImpl ?? fetchImpl,
      }}
    />
  );
}
