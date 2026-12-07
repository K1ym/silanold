import {
  SilanRevision,
  SilanSpaceMountId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SILAN_MATERIAL_MAX_BYTES } from "@t3tools/contracts/silan/protocol";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { canonicalWorkPath } from "../SilanWorkFiles.ts";
import { fail } from "./workPolicyModel.ts";

const mountSpec = Schema.Struct({
  mountId: SilanSpaceMountId,
  revision: SilanRevision,
  relativePath: Schema.String.check(Schema.isMaxLength(512)),
});
export type SilanWorkMountSpec = typeof mountSpec.Type;

const prefix = "work-mount-spec:";
const pinnedSpec = Schema.Struct({
  id: Schema.String,
  source: mountSpec,
  name: Schema.String,
  digest: Schema.String,
  text: Schema.String,
});
const pinnedSpecs = Schema.fromJsonString(Schema.Array(pinnedSpec));
export const encodePinnedWorkSpecs = Schema.encodeSync(pinnedSpecs);
export const decodePinnedWorkSpecs = Schema.decodeUnknownEffect(pinnedSpecs);
export const isWorkMountSpec = (id: string) => id.startsWith(prefix);

export function makeReadWorkMountSpec(deps: {
  readonly fs: FileSystem.FileSystem | undefined;
  readonly path: Path.Path | undefined;
  readonly spaces: SilanSpaces["Service"] | undefined;
  readonly hash: Digest.Digest["Service"];
}) {
  return Effect.fn("SilanWorkPolicy.readMountSpec")(
    function* (
      owner: SilanOwner,
      spaceId: SilanSpaceId | undefined,
      targetMount: SilanSpaceMountId | undefined,
      spec: SilanWorkMountSpec,
    ) {
      const { fs, path, spaces, hash } = deps;
      if (!fs || !path || !spaces || spaceId === undefined || targetMount === undefined) {
        return yield* fail("invalidInputs");
      }
      const relativePath = canonicalWorkPath(spec.relativePath);
      if (
        !relativePath ||
        !/\.(?:md|txt)$/iu.test(relativePath) ||
        relativePath.split("/").some((part) => part.startsWith(".")) ||
        spec.mountId === targetMount
      ) {
        return yield* fail("invalidInputs");
      }
      const resolved = yield* spaces.resolveSpaceMount(owner, { spaceId, mountId: spec.mountId });
      if (
        !resolved.ok ||
        resolved.mount.revision !== spec.revision ||
        resolved.mount.workspaceRoot === null
      ) {
        return yield* fail("invalidInputs");
      }
      const root = yield* fs.realPath(resolved.mount.workspaceRoot);
      const file = path.join(root, relativePath);
      const info = yield* fs.lstat(file);
      if (
        info.type !== "File" ||
        info.size > BigInt(SILAN_MATERIAL_MAX_BYTES) ||
        (yield* fs.realPath(file)) !== file
      )
        return yield* fail("invalidInputs");
      const bytes = yield* fs.readFile(file);
      if (bytes.length > SILAN_MATERIAL_MAX_BYTES) return yield* fail("invalidInputs");
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        catch: () => fail("invalidInputs"),
      });
      const digest = yield* hash.digestHex(Digest.sha256, bytes);
      const identity = yield* hash.digestHex(
        Digest.sha256,
        new TextEncoder().encode(`${spec.mountId}\0${spec.revision}\0${relativePath}\0${digest}`),
      );
      const id = prefix + identity;
      return { id, source: spec, name: path.basename(relativePath), text, digest };
    },
    Effect.catchTags({ PlatformError: () => Effect.fail(fail("invalidInputs")) }),
  );
}
