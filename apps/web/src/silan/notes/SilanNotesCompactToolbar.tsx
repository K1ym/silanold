import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { useWorkspace } from "@t3tools/notes/app/workspace-context";
import { useGT } from "gt-react";
import { PlusIcon, RefreshCwIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";

export function SilanNotesCompactToolbar({
  pageId,
  pages,
  choosePage,
  canWrite,
  onRefresh,
}: {
  readonly pageId: SilanWorkObjectId | null;
  readonly pages: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly choosePage: (id: string) => void;
  readonly canWrite: boolean;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const { createPage } = useWorkspace();
  return (
    <div className="mx-auto flex w-full max-w-165 flex-wrap items-center gap-1.5 px-6 py-2 sm:px-12 lg:px-16">
      <div className="w-60 max-w-full">
        <Select
          items={pages.map(({ id, label }) => ({ value: id, label }))}
          value={pageId}
          onValueChange={(id) => {
            if (id) choosePage(id);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt("Choose note")}>
            <SelectValue placeholder={gt("Choose note")} />
          </SelectTrigger>
          <SelectPopup>
            {pages.map(({ id, label }) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt("New note")}
        disabled={!canWrite}
        onClick={() => createPage()}
      >
        <PlusIcon />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={gt("Refresh notes")} onClick={onRefresh}>
        <RefreshCwIcon />
      </Button>
    </div>
  );
}
