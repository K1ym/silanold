import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-store-test-" });

const layerServerSecretStore = () => Layer.provide(ServerSecretStore.layer, layerServerConfig());

const layerPermissionDeniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      readFile: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "readFile",
            pathOrDescriptor: path,
            description: "Permission denied while reading secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerPermissionDeniedSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerPermissionDeniedFileSystem),
  );

const layerRenameFailureFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      rename: (from, to) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: `${String(from)} -> ${String(to)}`,
            description: "Permission denied while persisting secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerRenameFailureSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerRenameFailureFileSystem),
  );

const layerConcurrentReadMissFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const readCountRef = yield* Ref.make(0);
    const readBarrier = yield* Deferred.make<void>();

    return {
      ...fileSystem,
      readFile: (path) =>
        /[\\/]session-signing-key\.bin$/.test(String(path))
          ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
              Effect.flatMap((count) => {
                if (count > 2) {
                  return fileSystem.readFile(path);
                }
                return Effect.gen(function* () {
                  if (count === 2) {
                    yield* Deferred.succeed(readBarrier, void 0);
                  }
                  yield* Deferred.await(readBarrier);
                  return yield* PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFile",
                    pathOrDescriptor: String(path),
                    description: "Secret file does not exist yet.",
                  });
                });
              }),
            )
          : fileSystem.readFile(path),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentCreateSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentReadMissFileSystem),
  );

// Both callers read the empty secret before either repairs it, and the second removal of the
// secret file waits until the first caller has returned its key.
const layerConcurrentEmptyRepairFileSystem = (firstReturned: Deferred.Deferred<void>) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const readCountRef = yield* Ref.make(0);
      const removeCountRef = yield* Ref.make(0);
      const readBarrier = yield* Deferred.make<void>();
      const isSecretPath = (path: string) => /[\\/]session-signing-key\.bin$/.test(path);

      return {
        ...fileSystem,
        readFile: (path) =>
          isSecretPath(path)
            ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 2
                    ? fileSystem.readFile(path)
                    : Effect.gen(function* () {
                        if (count === 2) {
                          yield* Deferred.succeed(readBarrier, void 0);
                        }
                        yield* Deferred.await(readBarrier);
                        return yield* fileSystem.readFile(path);
                      }),
                ),
              )
            : fileSystem.readFile(path),
        remove: (path, options) =>
          isSecretPath(path)
            ? Ref.updateAndGet(removeCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 1 ? Deferred.await(firstReturned) : Effect.void,
                ),
                Effect.flatMap(() => fileSystem.remove(path, options)),
              )
            : fileSystem.remove(path, options),
      } satisfies FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentEmptyRepairSecretStore = (firstReturned: Deferred.Deferred<void>) =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentEmptyRepairFileSystem(firstReturned)),
  );

function swapSafeStorageKey(next: string | undefined): string | undefined {
  const previous = process.env.SILAN_SAFE_STORAGE_KEY_HEX;
  if (next === undefined) delete process.env.SILAN_SAFE_STORAGE_KEY_HEX;
  else process.env.SILAN_SAFE_STORAGE_KEY_HEX = next;
  return previous;
}

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerSecretStore.layer", (it) => {
  it.effect("reuses an existing secret instead of regenerating it", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const first = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const second = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(second), Array.from(first));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("replaces an empty persisted secret with a fresh random one", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      yield* secretStore.set("session-signing-key", new Uint8Array());

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const persisted = yield* secretStore.get("session-signing-key");

      assert.equal(secret.byteLength, 32);
      assert.deepEqual(Array.from(Option.getOrThrow(persisted)), Array.from(secret));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("keeps the repaired secret when concurrent callers find it empty", () =>
    Effect.gen(function* () {
      const firstReturned = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const secretStore = yield* ServerSecretStore.ServerSecretStore;
        yield* secretStore.set("session-signing-key", new Uint8Array());
        const getOrCreate = secretStore
          .getOrCreateRandom("session-signing-key", 32)
          .pipe(Effect.tap(() => Deferred.succeed(firstReturned, void 0)));

        const [first, second] = yield* Effect.all([getOrCreate, getOrCreate], {
          concurrency: "unbounded",
        });
        const persisted = Option.getOrThrow(yield* secretStore.get("session-signing-key"));

        assert.deepEqual(Array.from(first), Array.from(persisted));
        assert.deepEqual(Array.from(second), Array.from(persisted));
      }).pipe(Effect.provide(layerConcurrentEmptyRepairSecretStore(firstReturned)));
    }),
  );

  it.effect("returns the persisted secret when concurrent creators race", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const [first, second] = yield* Effect.all(
        [
          secretStore.getOrCreateRandom("session-signing-key", 32),
          secretStore.getOrCreateRandom("session-signing-key", 32),
        ],
        { concurrency: "unbounded" },
      );
      const persisted = yield* secretStore.get("session-signing-key");
      const persistedBytes = Option.getOrThrow(persisted);

      assert.deepEqual(Array.from(first), Array.from(persistedBytes));
      assert.deepEqual(Array.from(second), Array.from(persistedBytes));
    }).pipe(Effect.provide(layerConcurrentCreateSecretStore())),
  );

  it.effect("propagates read failures other than missing-file errors", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(secretStore.getOrCreateRandom("session-signing-key", 32));

      assert.instanceOf(error, ServerSecretStore.SecretStoreReadError);
      assert.include(error.message, "Failed to read secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerPermissionDeniedSecretStore())),
  );

  it.effect("propagates write failures instead of treating them as success", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(
        secretStore.set("session-signing-key", Uint8Array.from([1, 2, 3])),
      );

      assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
      assert.include(error.message, "Failed to persist secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerRenameFailureSecretStore())),
  );

  it.effect("seals secrets at rest, keeps legacy raw files readable, and rejects tampering", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { secretsDir } = yield* ServerConfig.ServerConfig;
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const plaintext = new TextEncoder().encode("ghp_SealedAtRestValue7qW2eR9tY4uI6oP1aS3d");

      yield* secretStore.set("silan-cred-sealed", plaintext);
      const onDisk = yield* fileSystem.readFile(path.join(secretsDir, "silan-cred-sealed.bin"));
      assert.equal(Buffer.from(onDisk.subarray(0, 9)).toString("latin1"), "SILANENC\u0001");
      assert.notInclude(Buffer.from(onDisk).toString("latin1"), "SealedAtRestValue");
      assert.deepEqual(
        Array.from(Option.getOrThrow(yield* secretStore.get("silan-cred-sealed"))),
        Array.from(plaintext),
      );
      const keyFile = yield* fileSystem.stat(path.join(secretsDir, ".master.key"));
      assert.equal(Number(keyFile.mode) & 0o777, 0o600);

      const legacy = Uint8Array.from([0, 159, 146, 150, 7]);
      yield* fileSystem.writeFile(path.join(secretsDir, "legacy-key.bin"), legacy);
      assert.deepEqual(
        Array.from(Option.getOrThrow(yield* secretStore.get("legacy-key"))),
        Array.from(legacy),
      );
      const upgradedOnRead = yield* fileSystem.readFile(path.join(secretsDir, "legacy-key.bin"));
      assert.equal(Buffer.from(upgradedOnRead.subarray(0, 9)).toString("latin1"), "SILANENC\u0001");
      assert.equal(
        Number((yield* fileSystem.stat(path.join(secretsDir, "legacy-key.bin"))).mode) & 0o777,
        0o600,
      );

      const tampered = Uint8Array.from(onDisk);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
      yield* fileSystem.writeFile(path.join(secretsDir, "silan-cred-tampered.bin"), tampered);
      const error = yield* Effect.flip(secretStore.get("silan-cred-tampered"));
      assert.instanceOf(error, ServerSecretStore.SecretStoreDecodeError);
    }).pipe(Effect.provide(Layer.provideMerge(ServerSecretStore.layer, layerServerConfig()))),
  );

  it.effect(
    "sweeps pre-existing legacy plaintext secrets to SILANENC on startup and never blocks startup on write failure",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { secretsDir } = yield* ServerConfig.ServerConfig;
        yield* fileSystem.makeDirectory(secretsDir, { recursive: true });

        const apiKeyPlaintext = new TextEncoder().encode("sk-legacy-provider-api-key-987654321");
        const apiKeyPath = path.join(secretsDir, "provider-api-key.bin");
        yield* fileSystem.writeFile(apiKeyPath, apiKeyPlaintext);
        yield* fileSystem.chmod(apiKeyPath, 0o644);

        // Startup sweep encrypts legacy plaintext files in place without requiring a write call.
        const store = yield* ServerSecretStore.make;
        const sealedDisk = yield* fileSystem.readFile(apiKeyPath);
        assert.equal(Buffer.from(sealedDisk.subarray(0, 9)).toString("latin1"), "SILANENC\u0001");
        assert.notInclude(Buffer.from(sealedDisk).toString("latin1"), "sk-legacy-provider");
        assert.equal(Number((yield* fileSystem.stat(apiKeyPath)).mode) & 0o777, 0o600);
        assert.deepEqual(
          Array.from(Option.getOrThrow(yield* store.get("provider-api-key"))),
          Array.from(apiKeyPlaintext),
        );

        // Re-running startup on already-encrypted files is idempotent (keeps ciphertext intact).
        const secondStore = yield* ServerSecretStore.make;
        const sealedAfterRestart = yield* fileSystem.readFile(apiKeyPath);
        assert.deepEqual(Array.from(sealedAfterRestart), Array.from(sealedDisk));
        assert.deepEqual(
          Array.from(Option.getOrThrow(yield* secondStore.get("provider-api-key"))),
          Array.from(apiKeyPlaintext),
        );

        // A rename failure during sweep must never block startup or break reading legacy bytes.
        const fallbackPlaintext = new TextEncoder().encode("sk-legacy-fallback-key");
        const fallbackPath = path.join(secretsDir, "legacy-unwritable.bin");
        yield* fileSystem.writeFile(fallbackPath, fallbackPlaintext);
        const failRenameLayer = Layer.succeed(FileSystem.FileSystem, {
          ...fileSystem,
          rename: (from, to) =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                pathOrDescriptor: `${String(from)} -> ${String(to)}`,
                description: "Simulated rename failure during startup sweep.",
              }),
            ),
        } satisfies FileSystem.FileSystem);
        const resilientStore = yield* ServerSecretStore.make.pipe(Effect.provide(failRenameLayer));
        assert.deepEqual(
          Array.from(
            Option.getOrThrow(
              yield* resilientStore.get("legacy-unwritable").pipe(Effect.provide(failRenameLayer)),
            ),
          ),
          Array.from(fallbackPlaintext),
        );
      }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("prefers the host-injected safeStorage key over the local key file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { secretsDir } = yield* ServerConfig.ServerConfig;
      yield* Effect.acquireUseRelease(
        Effect.sync(() => swapSafeStorageKey("ab".repeat(32))),
        () =>
          ServerSecretStore.make.pipe(
            Effect.flatMap((hostStore) => hostStore.set("host-sealed", Uint8Array.from([1, 2, 3]))),
          ),
        (previous) => Effect.sync(() => swapSafeStorageKey(previous)),
      );
      assert.isFalse(yield* fileSystem.exists(path.join(secretsDir, ".master.key")));

      const fileStore = yield* ServerSecretStore.make;
      const error = yield* Effect.flip(fileStore.get("host-sealed"));
      assert.instanceOf(error, ServerSecretStore.SecretStoreDecodeError);
    }).pipe(Effect.provide(layerServerConfig())),
  );
});
