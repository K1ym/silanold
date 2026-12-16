import type { ComponentPropsWithRef } from "react";

import { cn } from "../lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";

const HEADER_NO_DRAG_INTERACTIVE_CHILDREN =
  "[&_button]:[-webkit-app-region:no-drag] [&_a]:[-webkit-app-region:no-drag] [&_input]:[-webkit-app-region:no-drag] [&_select]:[-webkit-app-region:no-drag] [&_textarea]:[-webkit-app-region:no-drag] [&_summary]:[-webkit-app-region:no-drag] [&_label]:[-webkit-app-region:no-drag] [&_[role=button]]:[-webkit-app-region:no-drag] [&_[role=combobox]]:[-webkit-app-region:no-drag] [&_[role=tab]]:[-webkit-app-region:no-drag] [&_[role=menuitem]]:[-webkit-app-region:no-drag] [&_[data-slot=button]]:[-webkit-app-region:no-drag] [&_[data-slot=toggle]]:[-webkit-app-region:no-drag] [&_[data-slot=select-trigger]]:[-webkit-app-region:no-drag] [&_[data-slot=popover-trigger]]:[-webkit-app-region:no-drag] [&_[data-slot=menu-trigger]]:[-webkit-app-region:no-drag] [&_[data-right-panel-toggle]]:[-webkit-app-region:no-drag] [&_[contenteditable]]:[-webkit-app-region:no-drag]";

export function WorkspacePageHeader({
  electron = false,
  reserveNativeControls = electron,
  className,
  ...props
}: ComponentPropsWithRef<"header"> & {
  readonly electron?: boolean;
  readonly reserveNativeControls?: boolean;
}) {
  return (
    <header
      data-workspace-page-header=""
      className={cn(
        "flex h-[var(--workspace-topbar-height)]! min-h-[var(--workspace-topbar-height)]! max-h-[var(--workspace-topbar-height)]! shrink-0 items-center gap-3 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end) [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left,padding-right] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
        electron && "drag-region",
        electron && HEADER_NO_DRAG_INTERACTIVE_CHILDREN,
        reserveNativeControls &&
          "wco:pr-(--workspace-header-wco-inset,var(--workspace-native-controls-inset))",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        className,
      )}
      {...props}
    />
  );
}
