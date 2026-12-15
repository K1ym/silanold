import { type SilanActiveTool, type SilanLiveReasoning } from "@t3tools/client-runtime/state/silan";
import {
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanListMemoryEntriesInput,
  SilanMemoryEntry,
} from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import type { Selection } from "./types";

export const emptyRunStream = Atom.make(null);
export const noRun = Atom.make(undefined);
export const noCapability = Atom.make(false);
export const noTitle = Atom.make(null);
export const noConversation = Atom.make(undefined);
export const noSilanState = Atom.make(null);
export const emptyRuns = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
export const noBusy = Atom.make(false);
export const noRoster = Atom.make(AsyncResult.initial<never, never>());
export const emptyWorksQuery = Atom.make(
  AsyncResult.initial<{ works: readonly SilanWork[] }, never>(),
);
export const emptyNotesListInput = {};
export const PinnedTopicIdsSchema = Schema.Array(Schema.String);

export const emptyMessages: ReadonlyArray<SilanConversationMessage> = [];
export const emptyNotes: ReadonlyArray<SilanNotePage> = [];
export const emptyMemories: ReadonlyArray<SilanMemoryEntry> = [];
export const panelAvailable = (status: Selection["status"]) =>
  status === "ready" || status === "offline";
export const emptyRunText = Atom.make("");
export const emptyLiveReasoning = Atom.make<SilanLiveReasoning | undefined>(undefined);
export const emptyActiveTools = Atom.make<ReadonlyArray<SilanActiveTool>>([]);
export const emptyQueuedMessagesAtom = Atom.make<ReadonlyArray<ContractSilanQueuedMessage>>([]);

/** Shared by the topbar dot and the topic popover so both read one cached query. */
export const topicCandidateMemoryParams = (
  conversationId: SilanConversationId,
): SilanListMemoryEntriesInput => ({ conversationId, statuses: ["candidate"], limit: 20 });
