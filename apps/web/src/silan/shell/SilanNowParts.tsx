import { useGT } from "gt-react";

export function NowPaginationDots({
  count,
  activeIndex,
  onSelect,
}: {
  readonly count: number;
  readonly activeIndex: number;
  readonly onSelect: (index: number) => void;
}) {
  const gt = useGT();
  if (count <= 1) return null;
  const visibleCount = Math.min(count, 6);
  return (
    <div
      role="tablist"
      aria-label={gt("Items in Now", { $context: "silan now pagination" })}
      className="flex items-center gap-1 pt-0.5"
    >
      {Array.from({ length: visibleCount }, (_, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={gt("Item {index} of {total}", {
              index: index + 1,
              total: count,
              $context: "silan now pagination item",
            })}
            className="grid size-4 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onSelect(index)}
          >
            <span data-silan-now-dot="paper" data-active={active ? "" : undefined} />
          </button>
        );
      })}
    </div>
  );
}
