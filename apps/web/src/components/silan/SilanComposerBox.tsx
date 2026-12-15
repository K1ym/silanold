import { extractSilanProjectMonogram } from "@t3tools/client-runtime/state/silan";
import type { ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useRef, type ReactNode, type Ref } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  isSilanComposerExpanded,
  shouldSubmitSilanComposerKeyDown,
} from "./silanComposerPill.logic";
import "./silanComposer.css";

export const SILAN_COMPOSER_TEXTAREA_CLASS =
  "block w-full resize-none bg-transparent text-foreground placeholder:text-muted-foreground outline-none wrap-anywhere disabled:cursor-not-allowed disabled:opacity-60";

/** @public */
export function SilanProjectPickerChip({
  projects,
  selectedProject,
  allowClear = true,
  onSelectProject,
}: {
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly selectedProject: { readonly id: ProjectId; readonly title: string } | null;
  readonly allowClear?: boolean | undefined;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
}) {
  const gt = useGT();
  if (projects.length === 0) return null;

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={
              selectedProject ? `${gt("Project")}: ${selectedProject.title}` : gt("Choose project")
            }
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-silan-mist px-2.5 text-xs text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        {selectedProject ? (
          <>
            <span
              aria-hidden="true"
              data-silan-wordmark=""
              className="inline-grid size-3.5 place-items-center rounded-xs bg-background text-3xs font-medium text-foreground ring-1 ring-border ring-inset"
            >
              {extractSilanProjectMonogram(selectedProject.title)}
            </span>
            <span className="max-w-32 truncate">{selectedProject.title}</span>
          </>
        ) : (
          <span>{gt("Choose project")}</span>
        )}
      </MenuTrigger>
      <MenuPopup align="start" side="top">
        {projects.map((project) => (
          <MenuItem key={project.id} onClick={() => onSelectProject(project.id)}>
            {project.title}
          </MenuItem>
        ))}
        {allowClear && selectedProject ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => onSelectProject(null)}>{gt("Clear project")}</MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/**
 * Shared Silan sculpted-pill composer (54px single-line idle pill, expands to 2-tier rounded card).
 */
export function SilanComposerBox({
  textareaRef,
  value,
  onChange,
  onSubmit,
  placeholder,
  ariaLabel,
  submitLabel,
  disabled = false,
  sendDisabled = false,
  busy = false,
  headerSlot,
  footerStartSlot,
  className,
}: {
  readonly textareaRef?: Ref<HTMLTextAreaElement> | undefined;
  readonly value: string;
  readonly onChange: (nextValue: string) => void;
  readonly onSubmit: () => void;
  readonly placeholder: string;
  readonly ariaLabel?: string | undefined;
  readonly submitLabel: string;
  readonly disabled?: boolean | undefined;
  readonly sendDisabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly headerSlot?: ReactNode | undefined;
  readonly footerStartSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const expanded = isSilanComposerExpanded({
    text: value,
    hasAttachments: false,
    hasHeaderContent: Boolean(headerSlot),
    hasFooterNotice: Boolean(footerStartSlot),
  });
  const isSendDisabled = disabled || sendDisabled;

  return (
    <div data-silan-composer-root="" className="mx-auto w-full max-w-(--silan-stage-max-w)">
      <form
        ref={formRef}
        data-silan-composer=""
        data-pill-layout={expanded ? "expanded" : "idle"}
        className={cn(className)}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isSendDisabled) {
            onSubmit();
          }
        }}
      >
        <div data-silan-pill-top="">
          {headerSlot ? (
            <div className="flex flex-wrap items-center gap-1.5">{headerSlot}</div>
          ) : null}
        </div>
        <div data-silan-composer-input-wrap="">
          <textarea
            ref={textareaRef}
            data-silan-composer-input=""
            aria-label={ariaLabel ?? placeholder}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            maxLength={32000}
            rows={1}
            spellCheck={false}
            className={SILAN_COMPOSER_TEXTAREA_CLASS}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                shouldSubmitSilanComposerKeyDown({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  metaKey: event.metaKey,
                  ctrlKey: event.ctrlKey,
                  altKey: event.altKey,
                  isComposing: event.nativeEvent.isComposing,
                  keyCode: event.keyCode,
                  sendShortcut,
                  text: value,
                  platform: typeof navigator === "undefined" ? "" : navigator.platform,
                })
              ) {
                event.preventDefault();
                formRef.current?.requestSubmit();
              }
            }}
          />
        </div>
        <div data-silan-composer-toolbar="">
          <div data-silan-composer-toolbar-left="">{footerStartSlot}</div>
          <div data-silan-pill-trailing="">
            <button
              type="submit"
              data-silan-pill-send=""
              data-state={isSendDisabled ? "disabled" : "ready"}
              aria-label={submitLabel}
              aria-busy={busy}
              disabled={isSendDisabled}
            >
              <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2} />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
