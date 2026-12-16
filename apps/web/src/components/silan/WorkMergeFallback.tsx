import { useGT } from "gt-react";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { InlineButton } from "../ui/button";

export function WorkMergeFallback({ work }: { readonly work: SilanWork }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const result = work.delegation?.result;
  const git = result?.gitHandoff;
  if (
    !git ||
    result?.mergeReceipt ||
    !/^[0-9a-f]{40}$/u.test(git.headCommit) ||
    git.aheadCount <= 0
  )
    return null;
  const command = `git merge --ff-only ${git.headCommit}`;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {result?.status === "userAccepted" ? <span>{gt("Accepted · Pending merge")}</span> : null}
      <span>{gt("On the target branch after review")}</span>
      <code className="break-all select-all">{command}</code>
      <InlineButton tone="muted" onClick={() => void copyToClipboard(command)}>
        {isCopied ? gt("Copied") : gt("Copy merge command")}
      </InlineButton>
    </div>
  );
}
