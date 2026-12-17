import type { SilanWork } from "@t3tools/contracts/silan/work";
import { msg } from "gt-react";

import type { MessageResolver } from "../../../i18n/messages";

// The server records external tool writes with these fixed English strings; they are labels, not
// user text, so the UI shows its own localized wording instead.
const SERVER_MCP_WRITE_TITLE = "MCP write";
const SERVER_MCP_WRITE_REASON = "This action can change external data or send messages.";

type WorkTitleInput = Pick<SilanWork, "title"> & {
  readonly mcpOperation?: { readonly label: string } | undefined;
};

export function isServerMcpWriteReason(reason: string): boolean {
  return reason.trim() === SERVER_MCP_WRITE_REASON;
}

export function isServerMcpWriteTitle(title: string): boolean {
  return title.trim() === SERVER_MCP_WRITE_TITLE;
}

/** The task title a person reads; external tool writes get a plain localized name. */
export function resolveSilanWorkDisplayTitle(
  work: WorkTitleInput,
  resolve: MessageResolver,
): string {
  if (!isServerMcpWriteTitle(work.title)) return work.title;
  const operation = work.mcpOperation?.label.trim();
  return operation
    ? resolve(msg("External tool write · {operation}", { operation }))
    : resolve(msg("External tool write"));
}

/** Approval reasons written by the server in English are swapped for their localized sentence. */
export function resolveSilanWorkApprovalReason(
  reason: string | null | undefined,
  resolve: MessageResolver,
): string | null {
  const trimmed = reason?.trim();
  if (!trimmed) return null;
  if (isServerMcpWriteReason(trimmed)) {
    return resolve(msg("This can change data in another app or send messages for you."));
  }
  return trimmed;
}
