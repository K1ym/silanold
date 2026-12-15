// @effect-diagnostics nodeBuiltinImport:off -- load prompt assets once at service startup, including in direct Node entry points.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../ports/HostPort.ts";

declare const __SILAN_SYSTEM_PROMPT__: string;
declare const __SILAN_COMPACTION_PROMPT__: string;
declare const __SILAN_CONSOLIDATION_PROMPT__: string;

const defaults = {
  system:
    typeof __SILAN_SYSTEM_PROMPT__ === "string"
      ? __SILAN_SYSTEM_PROMPT__
      : NodeFS.readFileSync(new URL("../../../prompts/silan/system.md", import.meta.url), "utf8"),
  compaction:
    typeof __SILAN_COMPACTION_PROMPT__ === "string"
      ? __SILAN_COMPACTION_PROMPT__
      : NodeFS.readFileSync(
          new URL("../../../prompts/silan/compaction.md", import.meta.url),
          "utf8",
        ),
  consolidation:
    typeof __SILAN_CONSOLIDATION_PROMPT__ === "string"
      ? __SILAN_CONSOLIDATION_PROMPT__
      : NodeFS.readFileSync(
          new URL("../../../prompts/silan/consolidation.md", import.meta.url),
          "utf8",
        ),
};

export function loadSilanPrompts(stateDir?: string) {
  const load = (name: keyof typeof defaults) => {
    let content = defaults[name];
    if (stateDir !== undefined) {
      try {
        content = NodeFS.readFileSync(
          NodePath.join(stateDir, "silan", "prompts", `${name}.md`),
          "utf8",
        );
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    return { role: "system", content } as const;
  };
  return {
    system: load("system"),
    compaction: load("compaction"),
    consolidation: load("consolidation"),
  };
}

export const defaultSilanPrompts = loadSilanPrompts();

export class SilanPrompts extends Context.Service<
  SilanPrompts,
  ReturnType<typeof loadSilanPrompts>
>()("t3/silan/context/SilanPrompts") {}

export const layer = Layer.effect(
  SilanPrompts,
  Effect.gen(function* () {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
    return loadSilanPrompts(config?.stateDir);
  }),
);
