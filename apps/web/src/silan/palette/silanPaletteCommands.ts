import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";

export const mutateSilanSpaceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-space",
  tag: WS_METHODS.silanMutateSpace,
});

export const setSilanConversationSpaceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-set-conversation-space",
  tag: WS_METHODS.silanSetConversationSpace,
});

export const searchSilanWorkspaceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-search-workspace",
  tag: WS_METHODS.silanSearchWorkspace,
});
