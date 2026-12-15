import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { SilanNoteAuthorshipLayer } from "./SilanNoteAuthorshipLayer";
import type { SilanNoteBlockAuthorship } from "./silanNotesEditing.logic";

function AuthorshipHarness({
  topOffsetPx = 120,
  sourceTopicTitle = "Release notes cleanup",
  onKeepBlock,
  onRevertBlock,
}: {
  readonly topOffsetPx?: number;
  readonly sourceTopicTitle?: string | null;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onRevertBlock: (blockId: string) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const authorshipByBlockId = new Map<string, SilanNoteBlockAuthorship>([
    [
      "b-silan",
      {
        blockId: "b-silan",
        kind: "silan",
        revision: 3,
        unreviewed: true,
        updatedAt: "2026-11-24T14:20:00.000Z",
      },
    ],
  ]);

  return (
    <>
      <div
        ref={viewportRef}
        data-testid="authorship-viewport"
        className="relative h-dvh w-full overflow-auto"
      >
        <div style={{ paddingTop: `${topOffsetPx}px`, width: "680px", marginInline: "auto" }}>
          <div className="block relative py-1" data-block-id="b-silan" data-testid="silan-block">
            <div className="block__editable">Short note.</div>
          </div>
          <div className="block relative py-6" data-block-id="b-user" data-testid="user-block">
            <div className="block__editable">Following paragraph.</div>
          </div>
        </div>
      </div>
      <SilanNoteAuthorshipLayer
        viewportRef={viewportRef}
        authorshipByBlockId={authorshipByBlockId}
        activeReviewBlockId={null}
        sourceTopicTitle={sourceTopicTitle}
        onKeepBlock={onKeepBlock}
        onRevertBlock={onRevertBlock}
      />
    </>
  );
}

describe("SilanNoteAuthorshipLayer", () => {
  it("keeps the authorship card open when moving from short hovered text across the gap onto the card so Keep is clickable", async () => {
    await page.viewport(1280, 800);
    const onKeepBlock = vi.fn();
    const onRevertBlock = vi.fn();

    await using screen = await render(
      <AuthorshipHarness onKeepBlock={onKeepBlock} onRevertBlock={onRevertBlock} />,
      // No router links or route hooks inside SilanNoteAuthorshipLayer.
      { router: false },
    );
    using _timers = fakeTimers({ now: 0 });

    const silanBlock = screen.getByTestId("silan-block").element();
    const userBlock = screen.getByTestId("user-block").element();
    const blockRect = silanBlock.getBoundingClientRect();

    // Hover near the short text at the left edge of the 680px paragraph.
    await act(() => {
      silanBlock.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: blockRect.left + 24,
          clientY: blockRect.top + 8,
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(32);
    });

    const card = page.getByTestId("silan-note-authorship-card");
    await expect.element(card).toBeVisible();

    // Cross the gap below the paragraph (entering the neighboring block) for 200ms before landing on the card.
    await act(() => {
      userBlock.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: blockRect.left + 40,
          clientY: blockRect.bottom + 3,
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(document.querySelector('[data-testid="silan-note-authorship-card"]')).not.toBeNull();

    // Pointer arrives on the card, cancelling any pending close timer.
    await userEvent.hover(card);
    await act(() => {
      vi.advanceTimersByTime(500);
    });

    await expect.element(card).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "Keep" }));
    expect(onKeepBlock).toHaveBeenCalledWith("b-silan", 3);
  });

  it("places the card flush above a bottom-of-viewport paragraph using its real height without overlapping or leaving an unbridged gap", async () => {
    await page.viewport(1280, 600);
    const onKeepBlock = vi.fn();
    const onRevertBlock = vi.fn();

    await using screen = await render(
      <AuthorshipHarness
        topOffsetPx={540}
        sourceTopicTitle="A very long source topic title that causes the authorship body copy to wrap across multiple lines"
        onKeepBlock={onKeepBlock}
        onRevertBlock={onRevertBlock}
      />,
      // No router links or route hooks inside SilanNoteAuthorshipLayer.
      { router: false },
    );
    using _timers = fakeTimers({ now: 0 });

    const silanBlock = screen.getByTestId("silan-block").element();
    const blockRect = silanBlock.getBoundingClientRect();

    await act(() => {
      silanBlock.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: blockRect.left + 24,
          clientY: blockRect.top + 8,
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(32);
    });

    const card = page.getByTestId("silan-note-authorship-card");
    await expect.element(card).toBeVisible();
    const cardRect = card.element().getBoundingClientRect();

    // Must sit strictly above the block with ~6px visual gap (no overlap, no detached gap).
    expect(cardRect.bottom).toBeLessThanOrEqual(blockRect.top);
    expect(blockRect.top - cardRect.bottom).toBeLessThanOrEqual(8);
  });
});
