import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";

export type SilanPaperWidth = "note" | "detail" | "panel" | "embedded";
export type SilanPaperCardVariant = "mist" | "paper" | "ask" | "selected" | "highlight";
export type SilanPaperQuoteTone = "ochre" | "neutral";
export type SilanPaperCalloutTone = "mist" | "ochre" | "danger";

export function SilanPaper({
  width = "detail",
  className,
  children,
}: {
  readonly width?: SilanPaperWidth | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-silan-paper=""
      data-silan-paper-width={width}
      className={cn(
        "w-full min-w-0",
        width === "note" && "mx-auto px-5 py-8 min-[480px]:px-9 sm:px-12 md:px-14 sm:py-10",
        width === "detail" &&
          "mx-auto px-5 py-8 min-[480px]:px-9 sm:px-12 md:px-14 lg:px-16 lg:py-10",
        width === "panel" && "px-5 py-4",
        width === "embedded" && "pt-2 pb-10",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function SilanPaperHeader({
  eyebrow,
  title,
  titleFont = "display",
  lead,
  meta,
  actions,
  cornerFlower = false,
  compact = false,
  className,
}: {
  readonly eyebrow?: ReactNode;
  readonly title: ReactNode;
  readonly titleFont?: "display" | "sans" | undefined;
  readonly lead?: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly cornerFlower?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <header
      data-silan-paper-header=""
      className={cn(
        "relative overflow-hidden bg-background text-foreground",
        compact
          ? "px-5 pt-6 pb-4 pe-12"
          : "px-5 pt-10 pb-7 min-[480px]:px-9 sm:px-12 md:px-14 lg:px-16 lg:pt-12 lg:pb-8",
        className,
      )}
    >
      {cornerFlower ? (
        <span
          aria-hidden="true"
          data-silan-paper-flower=""
          className="pointer-events-none absolute -end-16 -bottom-20 select-none opacity-85"
        >
          <SilanEmptyIllustration id="corner-calm" maxWidthPx={compact ? 180 : 260} />
        </span>
      ) : null}

      <div className="relative z-1 flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          {eyebrow ? (
            <div data-silan-paper-eyebrow="" className="mb-2 truncate">
              {eyebrow}
            </div>
          ) : null}
          <h1 data-silan-paper-title={titleFont} className="m-0 text-foreground wrap-break-word">
            {title}
          </h1>
          {lead ? (
            <div
              data-silan-paper-prose=""
              className="mt-3 max-w-[560px] text-foreground wrap-break-word"
            >
              {lead}
            </div>
          ) : null}
          {meta ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs leading-4 text-muted-foreground">
              {meta}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div className="relative z-2 flex shrink-0 items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

export function SilanPaperSection({
  title,
  headingLevel = "h2",
  meta,
  actions,
  compact = false,
  className,
  children,
}: {
  readonly title?: ReactNode;
  readonly headingLevel?: "h2" | "h3" | undefined;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const HeadingTag = headingLevel;
  return (
    <section
      data-silan-paper-section=""
      className={cn(compact ? "space-y-3" : "space-y-4", className)}
    >
      {title || actions ? (
        <div className="flex items-baseline justify-between gap-3">
          {title ? (
            <div className="flex min-w-0 items-baseline gap-2">
              <HeadingTag
                data-silan-paper-h2={headingLevel === "h2" ? "" : undefined}
                className={cn(
                  "m-0 truncate font-medium text-foreground",
                  headingLevel === "h3" && "text-base leading-7",
                )}
              >
                {title}
              </HeadingTag>
              {meta ? (
                <span
                  data-silan-mono=""
                  className="shrink-0 text-xs leading-4 text-muted-foreground"
                >
                  {meta}
                </span>
              ) : null}
            </div>
          ) : null}
          {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function SilanPaperCard({
  variant = "mist",
  as: Element = "div",
  compact = false,
  className,
  children,
}: {
  readonly variant?: SilanPaperCardVariant | undefined;
  readonly as?: "div" | "li" | "section" | "article" | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Element data-silan-paper-card={variant} className={cn(compact ? "p-3.5" : "p-5", className)}>
      {children}
    </Element>
  );
}

export function SilanPaperQuote({
  tone = "neutral",
  meta,
  className,
  children,
}: {
  readonly tone?: SilanPaperQuoteTone | undefined;
  readonly meta?: ReactNode;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      <blockquote
        data-silan-paper-quote={tone}
        className={cn(
          "m-0 text-sm leading-6 wrap-break-word whitespace-pre-wrap",
          tone === "ochre" ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {children}
      </blockquote>
      {meta ? <div className="ps-3 text-xs leading-4 text-muted-foreground">{meta}</div> : null}
    </div>
  );
}

export function SilanPaperCallout({
  tone = "mist",
  role,
  actions,
  className,
  children,
}: {
  readonly tone?: SilanPaperCalloutTone | undefined;
  readonly role?: "alert" | "status" | undefined;
  readonly actions?: ReactNode;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      role={role}
      data-silan-paper-callout={tone}
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-sm leading-5.5",
        className,
      )}
    >
      <div className="min-w-0 flex-1 wrap-break-word">{children}</div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  );
}
