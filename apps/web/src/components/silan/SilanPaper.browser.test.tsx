import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, type WorkspaceEditor } from "@t3tools/notes/app/workspace-context";
import { usePage } from "@t3tools/notes/app/workspace-store";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { WorkspaceHistory } from "@t3tools/notes/core/workspace-history";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { getThemeSnapshot, setAppearanceMode } from "~/hooks/useTheme";
import { act, render } from "../../../test/render";
import { NotesSurface } from "./NotesSurface";
import {
  SilanPaper,
  SilanPaperCallout,
  SilanPaperCard,
  SilanPaperHeader,
  SilanPaperQuote,
  SilanPaperSection,
} from "./SilanPaper";

function createPaperNoteEditor() {
  const pageId = "paper-note";
  const note = newPage(
    pageId,
    "document",
    null,
    { author: "Silan", now: "2026-11-24T00:00:00.000Z" },
    "blank",
  );
  const blocks = [
    createBlock("h2", "heading2", { content: [{ text: "检查要点" }], order: 1000 }),
    createBlock("body", "text", {
      content: [{ text: "确认迁移顺序和环境变量一致。" }],
      order: 2000,
    }),
    createBlock("quote", "quote", { content: [{ text: "别在周五晚上发线上迁移。" }], order: 3000 }),
    createBlock("callout", "callout", {
      content: [{ text: "发版前先跑一次冒烟验证。" }],
      order: 4000,
    }),
  ];
  let state = {
    ...emptyWorkspace(),
    pages: {
      [pageId]: {
        ...note,
        title: "发版核对清单",
        block_tree: { by_id: Object.fromEntries(blocks.map((block) => [block.id, block])) },
      },
    },
  };
  const history = new WorkspaceHistory();
  const editor: WorkspaceEditor = {
    history,
    subscribe: () => () => {},
    getState: () => state,
    readPage: () => Promise.resolve(),
    blockStamp: () => null,
    canEdit: () => true,
    setPreference: () => undefined,
    commit(mutations) {
      state = applyMutations(state, mutations) as typeof state;
    },
  };
  return { editor, pageId };
}

function MountedNote({ pageId }: { readonly pageId: string }) {
  const current = usePage(pageId);
  return current ? <DocumentEditor page={current} readOnly /> : null;
}

describe("SilanPaper & NotesSurface shared typography", () => {
  it("aligns detail-page Paper and Notes DocumentEditor to the same 26px/17px/15px rhythm, 2px quote bars, and mist surfaces", async () => {
    const previousAppearance = getThemeSnapshot().appearanceMode;
    const { editor, pageId } = createPaperNoteEditor();

    try {
      await page.viewport(1280, 800);
      setAppearanceMode("light");
      await using screen = await render(
        <div className="grid grid-cols-2">
          <div>
            <SilanPaperHeader
              eyebrow="Silan"
              title="她记得"
              lead="你改了，她下一句话就按新的来。"
              cornerFlower
            />
            <SilanPaper width="detail" className="space-y-10">
              <SilanPaperSection title="关于你" meta="2">
                <SilanPaperCard variant="ask">
                  <SilanPaperQuote tone="ochre">别在周五晚上发线上迁移。</SilanPaperQuote>
                </SilanPaperCard>
                <SilanPaperCard variant="mist">
                  <p data-testid="detail-prose" data-silan-paper-prose="">
                    确认迁移顺序和环境变量一致。
                  </p>
                </SilanPaperCard>
                <SilanPaperCallout tone="mist">发版前先跑一次冒烟验证。</SilanPaperCallout>
              </SilanPaperSection>
            </SilanPaper>
          </div>
          <WorkspaceProvider
            editor={editor}
            folds={createReadingFolds()}
            memberId="reader"
            pageId={pageId}
            selectPage={() => {}}
          >
            <NotesSurface editorViewport mode="page" className="min-h-0 flex-1 overflow-auto">
              <UiProvider dismissLabel="Dismiss" fileUnavailable="Unavailable">
                <MountedNote pageId={pageId} />
              </UiProvider>
            </NotesSurface>
          </WorkspaceProvider>
        </div>,
      );

      await expect.element(page.getByText("发版核对清单")).toBeVisible();

      const detailTitle = screen.container.querySelector("[data-silan-paper-title]")!;
      const noteTitle = screen.container.querySelector(".doc__title")!;
      expect(getComputedStyle(detailTitle).fontSize).toBe("26px");
      expect(getComputedStyle(noteTitle).fontSize).toBe("26px");
      expect(getComputedStyle(detailTitle).fontWeight).toBe("500");
      expect(getComputedStyle(noteTitle).fontWeight).toBe("500");

      const detailH2 = screen.container.querySelector("[data-silan-paper-h2]")!;
      const noteH2 = screen.container.querySelector("h2.block__editable")!;
      expect(getComputedStyle(detailH2).fontSize).toBe("17px");
      expect(getComputedStyle(noteH2).fontSize).toBe("17px");
      expect(getComputedStyle(detailH2).fontWeight).toBe("500");
      expect(getComputedStyle(noteH2).fontWeight).toBe("500");

      const detailProse = screen.getByTestId("detail-prose").element();
      const noteProse = screen.container.querySelector(".block--text .block__editable")!;
      expect(getComputedStyle(detailProse).fontSize).toBe("15px");
      expect(getComputedStyle(noteProse).fontSize).toBe("15px");
      expect(getComputedStyle(detailProse).lineHeight).toBe("26px");
      expect(getComputedStyle(noteProse).lineHeight).toBe("26px");

      const detailQuote = screen.container.querySelector("[data-silan-paper-quote='ochre']")!;
      const noteQuote = screen.container.querySelector(".block--quote .block__editable")!;
      expect(getComputedStyle(detailQuote).borderLeftWidth).toBe("2px");
      expect(getComputedStyle(noteQuote).borderLeftWidth).toBe("2px");
      expect(getComputedStyle(detailQuote).paddingLeft).toBe("12px");
      expect(getComputedStyle(noteQuote).paddingLeft).toBe("12px");

      const detailCallout = screen.container.querySelector("[data-silan-paper-callout='mist']")!;
      const noteCallout = screen.container.querySelector(".block--callout > .block__content")!;
      expect(getComputedStyle(detailCallout).borderRadius).toBe("12px");
      expect(getComputedStyle(noteCallout).borderRadius).toBe("12px");

      const docInner = screen.container.querySelector(".doc__inner")!;
      expect(getComputedStyle(docInner).maxWidth).toBe("680px");
      const detailPaper = screen.container.querySelector("[data-silan-paper-width='detail']")!;
      expect(getComputedStyle(detailPaper).maxWidth).toBe("720px");

      const eyebrow = screen.container.querySelector("[data-silan-paper-eyebrow]")!;
      expect(getComputedStyle(eyebrow).fontWeight).toBe("400");

      await act(() => {
        setAppearanceMode("dark");
      });

      const mistCard = screen.container.querySelector("[data-silan-paper-card='mist']")!;
      const surface = screen.container.querySelector("[data-silan-notes-surface]")!;
      expect(getComputedStyle(surface).backgroundColor).toBe("rgb(30, 30, 33)");
      expect(getComputedStyle(mistCard).backgroundColor).toBe("rgb(38, 38, 42)");
      expect(getComputedStyle(noteCallout).backgroundColor).toBe("rgb(38, 38, 42)");
    } finally {
      setAppearanceMode(previousAppearance);
    }
  });
});
