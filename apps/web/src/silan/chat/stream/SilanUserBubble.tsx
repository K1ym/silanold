import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../../lib/utils";

/** Uniform-radius mist bubble; the exact 14px radius lives on [data-silan-user-bubble] in tokens.css. */
export const SILAN_USER_BUBBLE_CLASS =
  "rounded-xl bg-silan-mist px-3.5 py-2.25 text-foreground wrap-anywhere whitespace-pre-wrap";

export function SilanUserBubble({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      dir="auto"
      data-silan-prose=""
      data-silan-user-bubble=""
      className={cn(SILAN_USER_BUBBLE_CLASS, className)}
      {...props}
    />
  );
}
