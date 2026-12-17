import * as NodeModule from "node:module";

import { DEFAULT_NETWORK_NO_PROXY, validateNetworkProxyUrl } from "@t3tools/contracts";
import type * as Undici from "undici";

const requireUndici = NodeModule.createRequire(import.meta.url);
const MAX_CACHED_DISPATCHERS = 8;
/** Bounded TCP/TLS connect timeout so offline / unreachable endpoints fail in <= 8s (NEW-05). */
export const SILAN_MODEL_CONNECT_TIMEOUT_MS = 8_000;

export interface ModelProxySettings {
  readonly networkProxyUrl?: string | null | undefined;
  readonly networkNoProxy?: string | null | undefined;
}

export interface ResolvedModelProxy {
  readonly proxyUrl: string | null;
  readonly source: "settings" | "env" | "bypassed" | "none";
}

function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase();
  const unwrapped =
    trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  return unwrapped.endsWith(".") ? unwrapped.slice(0, -1) : unwrapped;
}

export function isLoopbackHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return false;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized === "0.0.0.0" ||
    normalized === "::"
  ) {
    return true;
  }
  return /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "";
}

function parseNoProxyEntry(
  entry: string,
): { readonly host: string; readonly port?: string } | null {
  const trimmed = entry.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "*") return { host: "*" };

  // Bracketed IPv6 with optional port: `[::1]` or `[::1]:11434`.
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(trimmed);
  if (bracketed) {
    return {
      host: normalizeHostname(bracketed[1]!),
      ...(bracketed[2] ? { port: bracketed[2] } : {}),
    };
  }

  // Unbracketed IPv6 literal (contains multiple colons) has no port suffix.
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    const maybePort = trimmed.slice(lastColon + 1);
    if (/^\d+$/.test(maybePort)) {
      return {
        host: normalizeHostname(trimmed.slice(0, lastColon)),
        port: maybePort,
      };
    }
  }

  return { host: normalizeHostname(trimmed) };
}

export function matchesNoProxy(targetUrl: URL, noProxyRaw: string | null | undefined): boolean {
  if (!noProxyRaw) return false;
  const targetHost = normalizeHostname(targetUrl.hostname);
  if (!targetHost) return false;
  const targetPort = effectivePort(targetUrl);

  for (const rawEntry of noProxyRaw.split(/[\s,]+/)) {
    const parsed = parseNoProxyEntry(rawEntry);
    if (!parsed) continue;
    if (parsed.host === "*") return true;
    if (parsed.port !== undefined && parsed.port !== targetPort) continue;

    const pattern = parsed.host.startsWith("*.")
      ? parsed.host.slice(2)
      : parsed.host.startsWith(".")
        ? parsed.host.slice(1)
        : parsed.host;
    if (!pattern) continue;
    if (targetHost === pattern || targetHost.endsWith(`.${pattern}`)) {
      return true;
    }
  }
  return false;
}

function resolveEnvProxyCandidate(
  protocol: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (protocol === "https:") {
    return env.https_proxy ?? env.HTTPS_PROXY ?? env.all_proxy ?? env.ALL_PROXY;
  }
  if (protocol === "http:") {
    return env.http_proxy ?? env.HTTP_PROXY ?? env.all_proxy ?? env.ALL_PROXY;
  }
  return undefined;
}

export function resolveModelProxyForTarget(
  targetUrl: string,
  settings: ModelProxySettings,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedModelProxy {
  const parsedTarget = URL.parse(targetUrl);
  if (!parsedTarget || (parsedTarget.protocol !== "http:" && parsedTarget.protocol !== "https:")) {
    return { proxyUrl: null, source: "none" };
  }

  let candidate: string | null = null;
  let source: "settings" | "env" = "env";

  const settingsCandidate = settings.networkProxyUrl?.trim();
  if (settingsCandidate) {
    const validated = validateNetworkProxyUrl(settingsCandidate);
    if (validated.ok && validated.normalized !== null) {
      candidate = validated.normalized;
      source = "settings";
    }
  }

  if (candidate === null) {
    const envCandidate = resolveEnvProxyCandidate(parsedTarget.protocol, env);
    if (envCandidate) {
      const validated = validateNetworkProxyUrl(envCandidate);
      if (validated.ok && validated.normalized !== null) {
        candidate = validated.normalized;
        source = "env";
      }
    }
  }

  if (candidate === null) {
    return { proxyUrl: null, source: "none" };
  }

  if (isLoopbackHost(parsedTarget.hostname)) {
    return { proxyUrl: null, source: "bypassed" };
  }

  const effectiveNoProxy =
    source === "settings"
      ? (settings.networkNoProxy ?? DEFAULT_NETWORK_NO_PROXY)
      : (settings.networkNoProxy ?? env.no_proxy ?? env.NO_PROXY ?? DEFAULT_NETWORK_NO_PROXY);

  if (matchesNoProxy(parsedTarget, effectiveNoProxy)) {
    return { proxyUrl: null, source: "bypassed" };
  }

  return { proxyUrl: candidate, source };
}

const dispatcherCache = new Map<string, Undici.Dispatcher>();
let directDispatcher: Undici.Dispatcher | undefined;

function loadUndici(): typeof Undici {
  return requireUndici("undici") as typeof Undici;
}

function getCachedDirectDispatcher(): Undici.Dispatcher {
  if (!directDispatcher) {
    const undici = loadUndici();
    directDispatcher = new undici.Agent({
      connectTimeout: SILAN_MODEL_CONNECT_TIMEOUT_MS,
      allowH2: false,
    });
  }
  return directDispatcher;
}

export function createModelProxyDispatcher(
  proxyUrl: string,
  undici: typeof Undici = loadUndici(),
): Undici.Dispatcher {
  const parsed = new URL(proxyUrl);
  if (parsed.protocol === "socks5:") {
    return new undici.Socks5ProxyAgent(proxyUrl, {
      ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
      ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
      connectTimeout: SILAN_MODEL_CONNECT_TIMEOUT_MS,
    });
  }
  return new undici.ProxyAgent({
    uri: proxyUrl,
    allowH2: false,
    connectTimeout: SILAN_MODEL_CONNECT_TIMEOUT_MS,
    clientFactory: (origin) =>
      new undici.Pool(origin, {
        allowH2: false,
        connectTimeout: SILAN_MODEL_CONNECT_TIMEOUT_MS,
      }),
  });
}

function getCachedProxyDispatcher(proxyUrl: string): Undici.Dispatcher {
  const cached = dispatcherCache.get(proxyUrl);
  if (cached) return cached;
  if (dispatcherCache.size >= MAX_CACHED_DISPATCHERS) {
    const oldestKey = dispatcherCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = dispatcherCache.get(oldestKey);
      dispatcherCache.delete(oldestKey);
      void evicted?.close().catch(() => {});
    }
  }
  const created = createModelProxyDispatcher(proxyUrl);
  dispatcherCache.set(proxyUrl, created);
  return created;
}

type ProxyFetchWithDispatcher = (
  input: string | URL | Request,
  init?: Omit<RequestInit, "dispatcher"> & { readonly dispatcher?: Undici.Dispatcher | undefined },
) => Promise<Response>;

function extractRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function createProxyAwareFetch(
  baseFetch: typeof fetch,
  settings: ModelProxySettings,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly getDispatcher?: ((proxyUrl: string) => Undici.Dispatcher) | undefined;
    readonly undiciFetch?: ProxyFetchWithDispatcher | undefined;
  },
): typeof fetch {
  return (input, init) => {
    const targetUrl = extractRequestUrl(input);
    const resolved = resolveModelProxyForTarget(targetUrl, settings, options?.env);
    if (resolved.proxyUrl === null) {
      if (baseFetch === globalThis.fetch && options?.undiciFetch === undefined) {
        const runFetch = loadUndici().fetch as unknown as ProxyFetchWithDispatcher;
        return runFetch(input, { ...init, dispatcher: getCachedDirectDispatcher() });
      }
      return baseFetch(input, init);
    }
    // Preserve mock FetchHttpClient.Fetch overrides in unit tests unless a proxy fetch hook is supplied.
    if (baseFetch !== globalThis.fetch && options?.undiciFetch === undefined) {
      return baseFetch(input, init);
    }
    const dispatcher = (options?.getDispatcher ?? getCachedProxyDispatcher)(resolved.proxyUrl);
    const runFetch =
      options?.undiciFetch ?? (loadUndici().fetch as unknown as ProxyFetchWithDispatcher);
    return runFetch(input, { ...init, dispatcher });
  };
}
