import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import {
  MASTER_KEY_BYTES,
  encodeMasterKeyHex,
  isSecretEnvelope,
  keyringAccountFor,
  openSecret,
  parseMasterKeyHex,
  readOrCreateKeyringMasterKey,
  sealSecret,
} from "../secrets/secretStoreEnvelope.ts";
import { sweepStaleTempFileLeases } from "../secrets/tempFileCredentialLease.ts";

const MASTER_KEY_FILE = ".master.key";
/** Host-injected key (desktop derives it with Electron safeStorage); never logged. */
const SAFE_STORAGE_KEY_ENV = "SILAN_SAFE_STORAGE_KEY_HEX";
// Test runs must never write entries into a developer's real login keychain.
const keyringEnabled = () =>
  process.env.SILAN_SECRET_STORE_KEYRING !== "0" && process.env.VITEST === undefined;
const hostInjectedMasterKey = () => parseMasterKeyHex(process.env[SAFE_STORAGE_KEY_ENV]);

interface MasterKeys {
  readonly primary: Uint8Array;
  /** Every key that may have sealed an existing file, primary first. */
  readonly all: ReadonlyArray<Uint8Array>;
}

const secretStoreErrorContext = {
  resource: Schema.String,
  cause: Schema.Defect(),
};

export class SecretStoreSecureError extends Schema.TaggedError<SecretStoreSecureError>()(
  "SecretStoreSecureError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to secure ${this.resource}.`;
  }
}

export class SecretStoreReadError extends Schema.TaggedError<SecretStoreReadError>()(
  "SecretStoreReadError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource}.`;
  }
}

export class SecretStoreTemporaryPathError extends Schema.TaggedError<SecretStoreTemporaryPathError>()(
  "SecretStoreTemporaryPathError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to create temporary path for ${this.resource}.`;
  }
}

export class SecretStorePersistError extends Schema.TaggedError<SecretStorePersistError>()(
  "SecretStorePersistError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to persist ${this.resource}.`;
  }
}

export class SecretStoreRandomGenerationError extends Schema.TaggedError<SecretStoreRandomGenerationError>()(
  "SecretStoreRandomGenerationError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to generate random bytes for ${this.resource}.`;
  }
}

export class SecretStoreConcurrentReadError extends Schema.TaggedError<SecretStoreConcurrentReadError>()(
  "SecretStoreConcurrentReadError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource} after concurrent creation.`;
  }
}

export class SecretStoreRemoveError extends Schema.TaggedError<SecretStoreRemoveError>()(
  "SecretStoreRemoveError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to remove ${this.resource}.`;
  }
}

export class SecretStoreDecodeError extends Schema.TaggedError<SecretStoreDecodeError>()(
  "SecretStoreDecodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource}.`;
  }
}

export class SecretStoreEncodeError extends Schema.TaggedError<SecretStoreEncodeError>()(
  "SecretStoreEncodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to encode ${this.resource}.`;
  }
}

export const SecretStoreError = Schema.Union([
  SecretStoreSecureError,
  SecretStoreReadError,
  SecretStoreTemporaryPathError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  SecretStoreConcurrentReadError,
  SecretStoreRemoveError,
  SecretStoreDecodeError,
  SecretStoreEncodeError,
]);
export type SecretStoreError = typeof SecretStoreError.Type;
export const isSecretStoreError = Schema.is(SecretStoreError);

const isPlatformError = (value: unknown): value is PlatformError.PlatformError =>
  Predicate.isTagged(value, "PlatformError");

export const isSecretAlreadyExistsError = (error: SecretStoreError): boolean =>
  "cause" in error && isPlatformError(error.cause) && error.cause.reason._tag === "AlreadyExists";

export class ServerSecretStore extends Context.Service<
  ServerSecretStore,
  {
    readonly directory?: string;
    readonly get: (name: string) => Effect.Effect<Option.Option<Uint8Array>, SecretStoreError>;
    readonly set: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly create: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly getOrCreateRandom: (
      name: string,
      bytes: number,
    ) => Effect.Effect<Uint8Array, SecretStoreError>;
    readonly remove: (name: string) => Effect.Effect<void, SecretStoreError>;
  }
>()("t3/auth/ServerSecretStore") {}

/** @public */
export const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;

  yield* fileSystem.makeDirectory(serverConfig.secretsDir, { recursive: true });
  yield* fileSystem.chmod(serverConfig.secretsDir, 0o700).pipe(
    Effect.mapError(
      (cause) =>
        new SecretStoreSecureError({
          resource: `secrets directory ${serverConfig.secretsDir}`,
          cause,
        }),
    ),
  );

  yield* sweepStaleTempFileLeases(serverConfig.secretsDir).pipe(Effect.ignore);

  const resolveSecretPath = (name: string) => path.join(serverConfig.secretsDir, `${name}.bin`);
  const masterKeyPath = path.join(serverConfig.secretsDir, MASTER_KEY_FILE);
  const masterKeyError = (cause: unknown) =>
    new SecretStoreSecureError({ resource: "secret store master key", cause });

  const readKeyFile = fileSystem.readFileString(masterKeyPath).pipe(
    Effect.map((text) => Option.fromNullishOr(parseMasterKeyHex(text))),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound" ? Effect.succeedNone : Effect.fail(masterKeyError(cause)),
    ),
  );

  const createKeyFile = (key: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.flatMap((uuid) => {
        const tempPath = `${masterKeyPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(new TextEncoder().encode(encodeMasterKeyHex(key)));
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, masterKeyPath);
        }).pipe(Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)));
      }),
      Effect.catch((cause) =>
        isPlatformError(cause) && cause.reason._tag === "AlreadyExists"
          ? Effect.void
          : Effect.fail(masterKeyError(cause)),
      ),
    );

  // Order: host-injected key, then the OS keychain, then a 0600 key file for headless hosts.
  const resolveMasterKeys = Effect.gen(function* () {
    const generated = yield* crypto
      .randomBytes(MASTER_KEY_BYTES)
      .pipe(Effect.mapError(masterKeyError));
    const envKey = hostInjectedMasterKey();
    const keyringKey =
      envKey === undefined && keyringEnabled()
        ? yield* readOrCreateKeyringMasterKey(
            keyringAccountFor(serverConfig.secretsDir),
            () => generated,
          )
        : Option.none<Uint8Array>();
    let fileKey = yield* readKeyFile;
    if (envKey === undefined && Option.isNone(keyringKey) && Option.isNone(fileKey)) {
      yield* createKeyFile(generated);
      fileKey = yield* readKeyFile;
      if (Option.isNone(fileKey)) return yield* masterKeyError("unreadable master key file");
    }
    const candidates = [envKey, Option.getOrUndefined(keyringKey), Option.getOrUndefined(fileKey)];
    const all = candidates.filter((key): key is Uint8Array => key !== undefined);
    return { primary: all[0]!, all } satisfies MasterKeys;
  });
  const masterKeyGate = yield* Semaphore.make(1);
  let cachedMasterKeys: MasterKeys | undefined;
  const masterKeys = masterKeyGate.withPermits(1)(
    Effect.suspend(() =>
      cachedMasterKeys
        ? Effect.succeed(cachedMasterKeys)
        : resolveMasterKeys.pipe(
            Effect.tap((keys) =>
              Effect.sync(() => {
                cachedMasterKeys = keys;
              }),
            ),
          ),
    ),
  );
  const seal = (name: string, value: Uint8Array) =>
    masterKeys.pipe(Effect.map((keys) => sealSecret(keys.primary, name, value)));
  const sealLegacyIfPlaintext = (name: string, bytes: Uint8Array) =>
    bytes.byteLength === 0 || isSecretEnvelope(bytes)
      ? Effect.succeed<"skipped">("skipped")
      : seal(name, bytes).pipe(
          Effect.flatMap((sealed) => writeSealed(name, resolveSecretPath(name), sealed)),
          Effect.as<"migrated">("migrated"),
          Effect.catch((cause) =>
            Effect.logWarning("Failed to encrypt legacy plaintext secret file", {
              name,
              cause,
            }).pipe(Effect.as<"failed">("failed")),
          ),
        );
  const unseal = (name: string, bytes: Uint8Array) =>
    isSecretEnvelope(bytes)
      ? masterKeys.pipe(
          Effect.flatMap((keys) => {
            const opened = openSecret(keys.all, name, bytes);
            return opened === undefined
              ? Effect.fail(
                  new SecretStoreDecodeError({
                    resource: `secret ${name}`,
                    cause: "No available master key authenticates this secret.",
                  }),
                )
              : Effect.succeed(opened);
          }),
        )
      : sealLegacyIfPlaintext(name, bytes).pipe(Effect.as(bytes));
  const emptySecretRepair = yield* Semaphore.make(1);
  const isMissingOrNonEmpty = (secret: Option.Option<Uint8Array>) =>
    Option.isNone(secret) || secret.value.byteLength > 0;

  const get: ServerSecretStore["Service"]["get"] = (name) =>
    fileSystem.readFile(resolveSecretPath(name)).pipe(
      Effect.flatMap((bytes) => Effect.asSome(unseal(name, Uint8Array.from(bytes)))),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeedNone
            : Effect.fail(
                new SecretStoreReadError({
                  resource: `secret ${name}`,
                  cause,
                }),
              ),
      }),
      Effect.withSpan("ServerSecretStore.get"),
    );

  const set: ServerSecretStore["Service"]["set"] = (name, plaintext) => {
    const secretPath = resolveSecretPath(name);
    return seal(name, plaintext).pipe(
      Effect.flatMap((value) => writeSealed(name, secretPath, value)),
      Effect.withSpan("ServerSecretStore.set"),
    );
  };

  const writeSealed = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* fileSystem.writeFile(tempPath, value);
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.rename(tempPath, secretPath);
          yield* fileSystem.chmod(secretPath, 0o600);
        }).pipe(
          Effect.catch((cause) =>
            fileSystem.remove(tempPath).pipe(
              Effect.ignore,
              Effect.flatMap(() =>
                Effect.fail(
                  new SecretStorePersistError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
              ),
            ),
          ),
        );
      }),
    );

  // `link` publishes the fully written temp file under the final name, or fails with
  // AlreadyExists, so a concurrent reader never observes a partially written secret.
  const create: ServerSecretStore["Service"]["create"] = (name, plaintext) => {
    const secretPath = resolveSecretPath(name);
    return seal(name, plaintext).pipe(
      Effect.flatMap((value) => createSealed(name, secretPath, value)),
    );
  };

  const createSealed = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(value);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, secretPath);
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  const getOrCreateRandom: ServerSecretStore["Service"]["getOrCreateRandom"] = (name, bytes) =>
    get(name).pipe(
      // Older builds could persist a 0-byte secret, which is never a usable key. Re-read under
      // the permit, and keep it until an interrupted removal settles, so a caller that saw the
      // empty file cannot remove a key another caller created.
      Effect.filterOrElse(isMissingOrNonEmpty, () =>
        emptySecretRepair.withPermits(1)(
          get(name).pipe(
            Effect.filterOrElse(isMissingOrNonEmpty, () =>
              remove(name).pipe(Effect.as(Option.none<Uint8Array>())),
            ),
            Effect.uninterruptible,
          ),
        ),
      ),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            crypto.randomBytes(bytes).pipe(
              Effect.mapError(
                (cause) =>
                  new SecretStoreRandomGenerationError({
                    resource: `secret ${name}`,
                    cause,
                  }),
              ),
              Effect.flatMap((generated) =>
                create(name, generated).pipe(
                  Effect.as(Uint8Array.from(generated)),
                  Effect.catchIf(isSecretStoreError, (error) =>
                    isSecretAlreadyExistsError(error)
                      ? get(name).pipe(
                          Effect.flatMap(
                            Option.match({
                              onSome: Effect.succeed,
                              onNone: () =>
                                Effect.fail(
                                  new SecretStoreConcurrentReadError({
                                    resource: `secret ${name}`,
                                  }),
                                ),
                            }),
                          ),
                        )
                      : Effect.fail(error),
                  ),
                ),
              ),
            ),
        }),
      ),
      Effect.withSpan("ServerSecretStore.getOrCreateRandom"),
    );

  const remove: ServerSecretStore["Service"]["remove"] = (name) =>
    fileSystem.remove(resolveSecretPath(name)).pipe(
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.void
          : Effect.fail(
              new SecretStoreRemoveError({
                resource: `secret ${name}`,
                cause,
              }),
            ),
      ),
      Effect.withSpan("ServerSecretStore.remove"),
    );

  const sweepLegacyPlaintextSecrets = Effect.gen(function* () {
    const entries = yield* fileSystem.readDirectory(serverConfig.secretsDir).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Unable to scan secrets directory for legacy plaintext files", {
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<string>)),
      ),
    );
    let migratedCount = 0;
    let failedCount = 0;
    for (const entry of entries) {
      if (entry.startsWith(".") || !entry.endsWith(".bin")) continue;
      const name = entry.slice(0, -4);
      if (name.length === 0) continue;
      const raw = yield* fileSystem.readFile(path.join(serverConfig.secretsDir, entry)).pipe(
        Effect.map((bytes) => Option.some(Uint8Array.from(bytes))),
        Effect.catch((cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeedNone
            : Effect.logWarning("Unable to read legacy secret file during startup sweep", {
                name,
                cause,
              }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    failedCount += 1;
                  }),
                ),
                Effect.as(Option.none<Uint8Array>()),
              ),
        ),
      );
      if (Option.isNone(raw)) continue;
      const outcome = yield* sealLegacyIfPlaintext(name, raw.value);
      if (outcome === "migrated") migratedCount += 1;
      else if (outcome === "failed") failedCount += 1;
    }
    if (migratedCount > 0 || failedCount > 0) {
      yield* Effect.logInfo("Completed startup encryption sweep for legacy secret files", {
        migratedCount,
        failedCount,
      });
    }
  });

  yield* sweepLegacyPlaintextSecrets;

  return ServerSecretStore.of({
    directory: serverConfig.secretsDir,
    get,
    set,
    create,
    getOrCreateRandom,
    remove,
  });
});

export const layer = Layer.effect(ServerSecretStore, make);
