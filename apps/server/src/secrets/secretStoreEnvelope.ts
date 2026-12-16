// @effect-diagnostics nodeBuiltinImport:off -- AES-GCM with AAD and createRequire for optional SEA keyring.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const requireOptional = NodeModule.createRequire(import.meta.url);

/** 8-byte magic plus a version byte; legacy pre-envelope `.bin` files never start with it. */
const ENVELOPE_MAGIC = Buffer.from("SILANENC\u0001", "latin1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const MASTER_KEY_BYTES = 32;
const HEADER_BYTES = ENVELOPE_MAGIC.byteLength + IV_BYTES + TAG_BYTES;

const KEYRING_SERVICE = "silan-secret-store";
const KEYRING_TIMEOUT = Duration.seconds(3);
const MASTER_KEY_HEX = /^[0-9a-f]{64}$/iu;

export function isSecretEnvelope(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= HEADER_BYTES &&
    Buffer.from(bytes.buffer, bytes.byteOffset, ENVELOPE_MAGIC.byteLength).equals(ENVELOPE_MAGIC)
  );
}

/** AES-256-GCM: magic | IV | tag | ciphertext. The secret name is bound as AAD. */
export function sealSecret(key: Uint8Array, name: string, plaintext: Uint8Array): Uint8Array {
  const iv = NodeCrypto.randomBytes(IV_BYTES);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Uint8Array.from(Buffer.concat([ENVELOPE_MAGIC, iv, cipher.getAuthTag(), ciphertext]));
}

/** Tries each known key; `undefined` when none authenticates the envelope. */
export function openSecret(
  keys: ReadonlyArray<Uint8Array>,
  name: string,
  envelope: Uint8Array,
): Uint8Array | undefined {
  const bytes = Buffer.from(envelope);
  const ivStart = ENVELOPE_MAGIC.byteLength;
  const iv = bytes.subarray(ivStart, ivStart + IV_BYTES);
  const tag = bytes.subarray(ivStart + IV_BYTES, HEADER_BYTES);
  const ciphertext = bytes.subarray(HEADER_BYTES);
  for (const key of keys) {
    try {
      const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(name, "utf8"));
      decipher.setAuthTag(tag);
      return Uint8Array.from(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
    } catch {
      continue;
    }
  }
  return undefined;
}

export function parseMasterKeyHex(value: string | null | undefined): Uint8Array | undefined {
  const trimmed = value?.trim();
  return trimmed && MASTER_KEY_HEX.test(trimmed)
    ? Uint8Array.from(Buffer.from(trimmed, "hex"))
    : undefined;
}

export const encodeMasterKeyHex = (key: Uint8Array) => Buffer.from(key).toString("hex");

/** One keychain entry per secrets directory, so dev, test, and installed homes never share a key. */
export const keyringAccountFor = (secretsDir: string) =>
  `master:${NodeCrypto.createHash("sha256").update(secretsDir).digest("hex").slice(0, 24)}`;

type KeyringRead = Uint8Array | "missing" | "unavailable";

class KeyringFailure extends Schema.TaggedError<KeyringFailure>()("KeyringFailure", {
  cause: Schema.Defect(),
}) {}
const keyringFailure = (cause: unknown) => new KeyringFailure({ cause });

const isMissingEntry = ({ cause }: KeyringFailure) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /no (matching )?entry|not found/iu.test(message);
};

/**
 * Reads the OS keychain master key, creating it only when the entry is missing. A locked, denied,
 * slow, or absent keychain (headless Linux without Secret Service) returns none so callers fall
 * back without ever overwriting a key they could not read.
 */
export const readOrCreateKeyringMasterKey = Effect.fn("ServerSecretStore.keyringMasterKey")(
  function* (account: string, generate: () => Uint8Array) {
    type KeyringModule = typeof import("@napi-rs/keyring");
    const keyring = yield* Effect.try({
      try: () => requireOptional("@napi-rs/keyring") as KeyringModule,
      catch: keyringFailure,
    }).pipe(Effect.option);
    if (Option.isNone(keyring)) return Option.none<Uint8Array>();
    const entry = yield* Effect.try({
      try: () => new keyring.value.AsyncEntry(KEYRING_SERVICE, account),
      catch: keyringFailure,
    }).pipe(Effect.option);
    if (Option.isNone(entry)) return Option.none<Uint8Array>();
    const read: Effect.Effect<KeyringRead> = Effect.tryPromise({
      try: (signal) => entry.value.getPassword(signal),
      catch: keyringFailure,
    }).pipe(
      Effect.timeoutOption(KEYRING_TIMEOUT),
      Effect.map(
        Option.match({
          onNone: (): KeyringRead => "unavailable",
          onSome: (stored): KeyringRead =>
            stored === undefined || stored === null
              ? "missing"
              : (parseMasterKeyHex(stored) ?? "unavailable"),
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed<KeyringRead>(isMissingEntry(error) ? "missing" : "unavailable"),
      ),
    );
    const existing = yield* read;
    if (existing instanceof Uint8Array) return Option.some(existing);
    if (existing === "unavailable") return Option.none<Uint8Array>();
    const stored = yield* Effect.tryPromise({
      try: (signal) => entry.value.setPassword(encodeMasterKeyHex(generate()), signal),
      catch: keyringFailure,
    }).pipe(Effect.timeoutOption(KEYRING_TIMEOUT), Effect.option);
    if (Option.isNone(stored) || Option.isNone(stored.value)) return Option.none<Uint8Array>();
    // Re-read so two stores racing on first use both settle on the entry that won.
    const settled = yield* read;
    return settled instanceof Uint8Array ? Option.some(settled) : Option.none<Uint8Array>();
  },
);
