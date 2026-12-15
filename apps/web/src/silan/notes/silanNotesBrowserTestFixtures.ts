import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanFindNotePagesResult,
  SilanMutateNotesInput,
  SilanNoteBacklink,
  SilanNoteBlockData,
  SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { createBlock } from "@t3tools/notes/core/block-tree";
import { vi } from "vite-plus/test";

import { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import { useRightPanelStore } from "../../rightPanelStore";

export const mockHarness = {
  environmentId: EnvironmentId.make("env-notes-v2"),
  editor: null as SilanNotesEditor | null,
  spaces: [] as ReadonlyArray<SilanSpaceEntry>,
  backlinksByTarget: new Map<string, ReadonlyArray<SilanNoteBacklink>>(),
  ftsPages: [] as SilanFindNotePagesResult["pages"],
};

export async function createMockSilanModule() {
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom: EffectAtom } = await import("effect/reactivity");
  const { emptySilanState } = await import("@t3tools/client-runtime/state/silan");
  const { SilanBotId: BotId } = await import("@t3tools/contracts/silan/domain");
  const stateAtomInstance = EffectAtom.make(emptySilanState);
  const runsAtomInstance = EffectAtom.make(new Map());
  const activeToolsAtomInstance = EffectAtom.make([]);
  const trueAtomInstance = EffectAtom.make(true);
  const botRosterAtomInstance = EffectAtom.make(
    AsyncResult.success({
      bots: [{ id: BotId.make("bot-linmo"), name: "Lin Mo" }],
      categories: [],
      groups: [],
      pendingDecisions: [],
    } as never),
  );
  const backlinkAtoms = new Map<string, unknown>();

  return {
    silan: {
      stateAtom: () => stateAtomInstance,
      runs: () => () => runsAtomInstance,
      runActiveTools: () => () => () => activeToolsAtomInstance,
      botRosterAtom: () => botRosterAtomInstance,
      stopRun: {
        atom: EffectAtom.fn(() => {
          throw new Error("unused");
        }),
        permissionAtom: () => trueAtomInstance,
      },
      notesCapability: () => trueAtomInstance,
      notes: {
        editor: () => mockHarness.editor,
        listBacklinks: ({ input }: { readonly input: { readonly objectId: string } }) => {
          const items = mockHarness.backlinksByTarget.get(input.objectId) ?? [];
          const cacheKey = `${input.objectId}:${items.length}`;
          let cached = backlinkAtoms.get(cacheKey);
          if (!cached) {
            cached = EffectAtom.make(AsyncResult.success({ backlinks: items }));
            backlinkAtoms.set(cacheKey, cached);
          }
          return cached;
        },
        findPages: {
          label: "silan-find-note-pages",
          run: () => Effect.succeed({ pages: mockHarness.ftsPages, nextCursor: null }),
        },
        mutate: {
          permissionAtom: () => trueAtomInstance,
        },
        rewriteSelection: {
          label: "silan-rewrite-note-selection",
          run: () =>
            Effect.succeed({
              text: "To prevent rollback issues, drop indexes before tables.",
            }),
          permissionAtom: () => trueAtomInstance,
        },
        rememberSelection: {
          label: "silan-remember-note-selection",
          run: () => Effect.die("unused"),
          permissionAtom: () => trueAtomInstance,
        },
      },
    } as never,
    silanDrafts: { setText: vi.fn() } as never,
  };
}

export async function createMockSpacesQueryModule() {
  const { extractSilanProjectMonogram } = await import("@t3tools/client-runtime/state/silan");
  const refreshNoop = () => undefined;
  return {
    getSilanSpaceMonogram: (title: string) => extractSilanProjectMonogram(title),
    useSilanSpaces: () => ({
      spaces: mockHarness.spaces,
      spacesById: new Map(mockHarness.spaces.map((entry) => [entry.id, entry])),
      isPending: false,
      error: null,
      refresh: refreshNoop,
    }),
  } as never;
}

export async function createMockShellStateModule() {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const envSelectionAtoms = new Map<string, unknown>();
  return {
    focusSilanComposer: () => undefined,
    readSilanRouteMemory: () => ({
      explicitEnvironmentId: undefined,
      conversationByEnvironment: new Map(),
    }),
    useSilanRememberedConversationId: () => null,
    silanEnvironmentSelectionAtom: () => {
      const key = String(mockHarness.environmentId);
      let cached = envSelectionAtoms.get(key);
      if (!cached) {
        cached = EffectAtom.make({ status: "ready", environmentId: mockHarness.environmentId });
        envSelectionAtoms.set(key, cached);
      }
      return cached;
    },
    useSilanShellEnvironmentState: () => ({
      environmentId: mockHarness.environmentId,
      selection: { status: "ready" as const, environmentId: mockHarness.environmentId },
      offline: false,
      onSilanRoute: false,
      pathname: "/notes",
    }),
  } as never;
}

export async function createMockSilanConversationModule() {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const envSelectionAtoms = new Map<string, unknown>();
  return {
    silanEnvironmentSelectionAtom: () => {
      const key = String(mockHarness.environmentId);
      let cached = envSelectionAtoms.get(key);
      if (!cached) {
        cached = EffectAtom.make({ status: "ready", environmentId: mockHarness.environmentId });
        envSelectionAtoms.set(key, cached);
      }
      return cached;
    },
  } as never;
}

export function createSilanNotesTestHarness() {
  localStorage.clear();
  mockHarness.backlinksByTarget = new Map();
  mockHarness.ftsPages = [];
  const envId = EnvironmentId.make("env-notes-v2");
  const owner = SilanPrincipalId.make("owner");
  const scope = SilanScopeId.make("owner");
  const now = "2026-11-24T14:20:00.000Z";
  const clientAuthor = { principalId: owner, actor: "client" as const };
  const silanAuthor = { principalId: owner, actor: "silan" as const };
  const botId = SilanBotId.make("bot-linmo");

  const spaceSilanId = SilanSpaceId.make("space-silan");
  const spaceEspId = SilanSpaceId.make("space-esp");

  const makeSpace = (id: SilanSpaceId, title: string, goal: string): SilanSpaceEntry => ({
    id,
    environmentId: envId,
    ownerScope: scope,
    authorPrincipalId: owner,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make(title),
    goal: SilanSpaceGoal.make(goal),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: now,
    updatedAt: now,
    mounts: [],
  });

  mockHarness.spaces = [
    makeSpace(spaceSilanId, "Silan 1 Release", "Ship Silan 1"),
    makeSpace(spaceEspId, "ESP32 E-ink", "Low-power desk display"),
  ];

  const mainId = SilanWorkObjectId.make("note-main");
  const childId = SilanWorkObjectId.make("note-child");
  const looseId = SilanWorkObjectId.make("note-loose");
  const archivedId = SilanWorkObjectId.make("note-archived");
  const trashedId = SilanWorkObjectId.make("note-trashed");
  const mutationsLog: SilanMutateNotesInput[] = [];

  const makeHeader = (
    id: SilanWorkObjectId,
    title: string,
    lifecycle: SilanNotePage["lifecycle"],
    spaceId: SilanSpaceId | null,
    fields?: SilanNotePage["fields"],
  ): SilanNotePage => ({
    id,
    kind: "note",
    environmentId: envId,
    ownerScope: scope,
    spaceId,
    revision: SilanRevision.make(2),
    lifecycle,
    readOnly: false,
    title,
    ...(fields ? { fields } : {}),
    createdAt: now,
    updatedAt: now,
    createdBy: clientAuthor,
    updatedBy: silanAuthor,
    participants: [clientAuthor, silanAuthor],
  });

  const headersById = new Map<SilanWorkObjectId, SilanNotePage>([
    [mainId, makeHeader(mainId, "Migration check", "active", spaceSilanId, { row_order: 1000 })],
    [
      childId,
      makeHeader(childId, "11/21 Sync", "active", spaceSilanId, {
        parent_id: mainId,
        row_order: 1000,
      }),
    ],
    [looseId, makeHeader(looseId, "Weekend Hangzhou route", "active", null, { row_order: 1000 })],
    [archivedId, makeHeader(archivedId, "Old roadmap", "archived", spaceSilanId)],
    [trashedId, makeHeader(trashedId, "Discarded scratch", "trashed", null)],
  ]);

  const mainBlocks = [
    createBlock("b-user", "text", {
      content: [
        {
          text: "In order to prevent rollback issues, we need to make sure that indexes drop before tables!",
        },
      ],
      order: 1000,
    }),
    createBlock("b-h2", "heading2", {
      content: [{ text: "Fix & cleanup" }],
      order: 2000,
    }),
    createBlock("b-silan", "text", {
      content: [{ text: "Moved table creation to 118 and cleaned draft migrations." }],
      order: 3000,
    }),
    createBlock("b-bot", "text", {
      content: [{ text: "Verified SQLite down migration drops index first." }],
      order: 4000,
    }),
  ];

  const editor = new SilanNotesEditor({
    list: async (_after, lifecycle = "active") => ({
      pages: [...headersById.values()].filter((p) => p.lifecycle === lifecycle),
      nextCursor: null,
    }),
    read: async (id) => {
      const header = headersById.get(id) ?? headersById.get(mainId)!;
      if (id !== mainId) {
        const single = createBlock(`root-${id}`, "text", {
          content: [{ text: `Body of ${header.title}` }],
          order: 1000,
        });
        return {
          page: header,
          blocks: new Map([
            [
              single.id,
              {
                id: single.id,
                revision: header.revision,
                data: single as unknown as SilanNoteBlockData,
                createdBy: clientAuthor,
                updatedBy: clientAuthor,
              },
            ],
          ]),
          history: [],
        };
      }
      return {
        page: header,
        blocks: new Map([
          [
            "b-user",
            {
              id: "b-user",
              revision: SilanRevision.make(1),
              data: mainBlocks[0] as unknown as SilanNoteBlockData,
              createdBy: clientAuthor,
              updatedBy: clientAuthor,
            },
          ],
          [
            "b-h2",
            {
              id: "b-h2",
              revision: SilanRevision.make(1),
              data: mainBlocks[1] as unknown as SilanNoteBlockData,
              createdBy: clientAuthor,
              updatedBy: clientAuthor,
            },
          ],
          [
            "b-silan",
            {
              id: "b-silan",
              revision: SilanRevision.make(2),
              data: mainBlocks[2] as unknown as SilanNoteBlockData,
              createdBy: silanAuthor,
              updatedBy: silanAuthor,
            },
          ],
          [
            "b-bot",
            {
              id: "b-bot",
              revision: SilanRevision.make(2),
              data: mainBlocks[3] as unknown as SilanNoteBlockData,
              createdBy: silanAuthor,
              updatedBy: silanAuthor,
              botAuthorId: botId,
            },
          ],
        ]),
        history: [
          {
            revision: SilanRevision.make(2),
            author: silanAuthor,
            createdAt: now,
            action: "edit",
            partCount: 1,
            removedBlockIds: [],
          },
        ],
      };
    },
    mutate: async (command) => {
      mutationsLog.push(command);
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId: envId,
          principalId: owner,
          targetScope: scope,
          revision: SilanRevision.make(10),
          committedAt: now,
        },
        changes: command.mutations.map((m) => {
          const nextRev = SilanRevision.make(
            ("expectedRevision" in m ? m.expectedRevision : 0) + 1,
          );
          const nextLifecycle =
            m.action === "archive"
              ? ("archived" as const)
              : m.action === "trash"
                ? ("trashed" as const)
                : m.action === "permanentlyDelete"
                  ? null
                  : ("active" as const);
          if (nextLifecycle === null) {
            headersById.delete(m.objectId);
          } else {
            const prev = headersById.get(m.objectId);
            if (prev) {
              headersById.set(m.objectId, {
                ...prev,
                revision: nextRev,
                lifecycle: nextLifecycle,
                ...(m.action === "edit" && m.spaceId !== undefined ? { spaceId: m.spaceId } : {}),
                ...(m.action === "setReadOnly" ? { readOnly: m.readOnly } : {}),
              });
            } else if (m.action === "create") {
              headersById.set(
                m.objectId,
                makeHeader(m.objectId, m.title, "active", m.spaceId ?? null, m.fields),
              );
            }
          }
          return {
            objectId: m.objectId,
            revision: nextRev,
            lifecycle: nextLifecycle,
          };
        }),
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  mockHarness.environmentId = envId;
  mockHarness.editor = editor;
  useRightPanelStore.setState({
    ...useRightPanelStore.getState(),
    silanNotesByEnvironment: {
      [envId]: { pageId: mainId, reference: null },
    },
  });

  return {
    envId,
    editor,
    mainId,
    childId,
    looseId,
    archivedId,
    trashedId,
    spaceSilanId,
    spaceEspId,
    mutationsLog,
  };
}
