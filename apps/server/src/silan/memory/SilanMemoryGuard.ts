import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SILAN_MEMORY_SUMMARY_MAX_LENGTH,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntry,
  type SilanMemoryScope,
} from "@t3tools/contracts/silan/memory";
import { isWellFormedUnicode, type SilanMemoryId } from "@t3tools/contracts/silan/domain";

import { sameScope } from "./store/types.ts";

export const SILAN_RETRACT_INTENT_PATTERN =
  /\b(?:retract|withdraw|forget|remove|delete|discard|drop|erase|take back|no longer)\b|撤回|撤销|撤銷|删除|刪除|删了|刪了|删掉|刪掉|去掉|忘掉|不要了|不再保留|别记了|別記了|不用记了|不用記了|清除|抹掉/u;

export const SILAN_BLOCK_INTENT_PATTERN =
  /\b(?:stop inferring|never infer|do not infer|don't infer|don’t infer|stop learning|block|do not learn|don't learn|don’t learn)\b|别再推断|別再推斷|不要推断|不要推斷|禁止推断|禁止推斷/u;

const SILAN_RETRACT_QUOTE_MAX_LENGTH = 240;

/**
 * Shared retract/block intent guard used at both the tool boundary and the host end-of-run
 * anti-accidental-delete verifier.
 */
export function verifyUserRetractGuard(input: {
  readonly action: "retract" | "block";
  readonly quote: string;
  readonly userEvidenceText: string;
}): boolean {
  const quote = input.quote;
  if (
    quote.trim().length === 0 ||
    quote.length > SILAN_RETRACT_QUOTE_MAX_LENGTH ||
    !input.userEvidenceText.includes(quote)
  ) {
    return false;
  }
  const lowered = quote.toLowerCase();
  return input.action === "retract"
    ? SILAN_RETRACT_INTENT_PATTERN.test(lowered)
    : SILAN_BLOCK_INTENT_PATTERN.test(lowered);
}

type ProtectedMemoryReason =
  | "pinned"
  | "sensitive"
  | "commemorative"
  | "userStatedWorkingRule"
  | "inactiveStatus";

export function protectedMemoryReasonForConsolidation(
  entry: Pick<
    SilanMemoryEntry,
    "status" | "pinned" | "sensitivity" | "kind" | "origin" | "inferenceCategory"
  >,
): ProtectedMemoryReason | null {
  if (entry.status !== "active") return "inactiveStatus";
  if (entry.pinned) return "pinned";
  const sensitivity = deriveSilanMemorySensitivity({
    kind: entry.kind,
    origin: entry.origin,
    inferenceCategory: entry.inferenceCategory,
    sensitivity: entry.sensitivity,
  });
  if (
    sensitivity === "commemorative" ||
    entry.kind === "commemorative" ||
    entry.kind === "witness"
  ) {
    return "commemorative";
  }
  if (
    sensitivity === "sensitive" ||
    entry.inferenceCategory !== undefined ||
    entry.origin === "thirdPartyClaim"
  ) {
    return "sensitive";
  }
  if (entry.kind === "workingRule" && entry.origin === "userStated") {
    return "userStatedWorkingRule";
  }
  return null;
}

function normalizeMemoryBodyForDedupe(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[.!?。！？;；]+$/u, "")
    .trimEnd()
    .toLowerCase();
}

export function memoryScopeBucketKey(scope: SilanMemoryScope): string {
  switch (scope.kind) {
    case "global":
      return "global";
    case "space":
      return `space:${scope.spaceId}`;
    case "conversation":
      return `conversation:${scope.conversationId}`;
    case "bot":
      return `bot:${scope.botId}`;
    case "botInSpace":
      return `botInSpace:${scope.botId}:${scope.spaceId}`;
  }
}

export function compareMemoryRetentionPriority(
  a: Pick<SilanMemoryEntry, "pinned" | "confirmed" | "origin" | "createdAt" | "id">,
  b: Pick<SilanMemoryEntry, "pinned" | "confirmed" | "origin" | "createdAt" | "id">,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.confirmed !== b.confirmed) return a.confirmed ? -1 : 1;
  const aUser = a.origin === "userStated";
  const bUser = b.origin === "userStated";
  if (aUser !== bUser) return aUser ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id.localeCompare(b.id);
}

const KEY_VALUE_PATTERN =
  /^(.{2,60}?)(?:\s*[:=]|\s+(?:is|are|changed (?:from .{1,60}? )?to|updated to|revised to)\s+|(?:改为|调整为|更新为|为|是))\s*(.+)$/u;
const NEGATION_PREFIX_PATTERN =
  /^(?:(?:do\s+not|don['’]t|never|avoid|no)\s+|(?:不要|别|禁止|不能|不可|不))/u;

function extractKeyValue(
  normalized: string,
): { readonly key: string; readonly value: string } | null {
  const match = KEY_VALUE_PATTERN.exec(normalized);
  if (!match) return null;
  const key = match[1]?.trim() ?? "";
  const value = match[2]?.trim() ?? "";
  if (key.length < 2 || value.length === 0) return null;
  return { key, value };
}

export function memoryFactIdentity(body: string) {
  const normalized = normalizeMemoryBodyForDedupe(body);
  const pair = extractKeyValue(normalized);
  // Only explicit key/value statements have a replaceable subject. In particular,
  // a URL, time, or a first-person sentence is not a unique profile field.
  if (
    !pair ||
    /\d:\d|:\/\//u.test(normalized) ||
    /^(?:https?|i|we|you|they|he|she|it|this|that|there|these|those|用户|我们|他们|这是|今天|现在|[0-9]+)$/u.test(
      pair.key,
    )
  ) {
    return { subject: null, content: normalized };
  }
  const subject = pair.key.replace(/^(?:my |我的)/u, "");
  return { subject, content: JSON.stringify([subject, pair.value]) };
}

function stripNegationPrefix(normalized: string): string | null {
  const match = NEGATION_PREFIX_PATTERN.exec(normalized);
  if (!match) return null;
  const rest = normalized.slice(match[0].length).trim();
  return rest.length >= 2 ? rest : null;
}

export function detectDeterministicConflict(
  a: Pick<SilanMemoryEntry, "scope" | "kind" | "body" | "ruleKey" | "ruleValue">,
  b: Pick<SilanMemoryEntry, "scope" | "kind" | "body" | "ruleKey" | "ruleValue">,
): string | null {
  if (!sameScope(a.scope, b.scope)) return null;
  if (a.kind !== b.kind) return null;
  if (a.kind === "workingRule") {
    if (a.ruleKey !== undefined && a.ruleKey === b.ruleKey && a.ruleValue !== b.ruleValue) {
      return `Conflicting working rule value for ${a.ruleKey}.`;
    }
    return null;
  }
  if (a.kind !== "fact" && a.kind !== "preference" && a.kind !== "skill") {
    return null;
  }
  const normA = normalizeMemoryBodyForDedupe(a.body);
  const normB = normalizeMemoryBodyForDedupe(b.body);
  if (normA === normB) return null;

  const negA = stripNegationPrefix(normA);
  if (negA !== null && negA === normB) {
    return "Contradictory polarity with an existing active memory.";
  }
  const negB = stripNegationPrefix(normB);
  if (negB !== null && negB === normA) {
    return "Contradictory polarity with an existing active memory.";
  }

  const kvA = memoryFactIdentity(a.body);
  const kvB = memoryFactIdentity(b.body);
  if (kvA.subject && kvA.subject === kvB.subject && kvA.content !== kvB.content) {
    return `Conflicting value for "${kvA.subject}".`;
  }
  return null;
}

export type ValidatedConsolidationDraftOp =
  | {
      readonly op: "merge";
      readonly sourceIds: ReadonlyArray<SilanMemoryId>;
      readonly keepId: SilanMemoryId;
      readonly mergedBody: string;
      readonly mergedSummary: string;
    }
  | {
      readonly op: "rewrite";
      readonly memoryId: SilanMemoryId;
      readonly body: string;
      readonly summary: string;
    }
  | {
      readonly op: "proposeRetire";
      readonly memoryId: SilanMemoryId;
      readonly reason: string;
    }
  | {
      readonly op: "flagConflict";
      readonly memoryId: SilanMemoryId;
      readonly conflictWithId: SilanMemoryId;
      readonly reason: string;
    };

interface ConsolidationDraftValidationIssue {
  readonly code:
    | "invalidJson"
    | "invalidShape"
    | "disallowedOp"
    | "unknownMemoryId"
    | "protectedMemory"
    | "crossScopeMerge"
    | "kindMismatch"
    | "duplicateTarget"
    | "invalidText"
    | "retireLimitExceeded";
  readonly message: string;
  readonly memoryId?: string | undefined;
}

type ConsolidationDraftValidationResult =
  | {
      readonly valid: true;
      readonly summary: string;
      readonly operations: ReadonlyArray<ValidatedConsolidationDraftOp>;
    }
  | {
      readonly valid: false;
      readonly issues: ReadonlyArray<ConsolidationDraftValidationIssue>;
    };

export function parseConsolidationDraftJson(
  rawText: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string } {
  let cleaned = rawText.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/iu.exec(cleaned);
  if (fenced) {
    cleaned = fenced[1]!.trim();
  }
  if (cleaned.length === 0) {
    return { ok: false, message: "Consolidation draft output was empty." };
  }
  try {
    return { ok: true, value: JSON.parse(cleaned) as unknown };
  } catch {
    return { ok: false, message: "Consolidation draft output was not valid JSON." };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoundedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || !isWellFormedUnicode(trimmed)) {
    return null;
  }
  return trimmed;
}

export function validateConsolidationDraft(
  rawDraft: unknown,
  entriesInScope: ReadonlyArray<SilanMemoryEntry>,
): ConsolidationDraftValidationResult {
  if (!isRecord(rawDraft) || !Array.isArray(rawDraft.operations)) {
    return {
      valid: false,
      issues: [
        {
          code: "invalidShape",
          message: "Draft must be a JSON object containing an operations array.",
        },
      ],
    };
  }
  const summary =
    typeof rawDraft.summary === "string" && isWellFormedUnicode(rawDraft.summary.trim())
      ? rawDraft.summary.trim().slice(0, 400)
      : "";

  const byId = new Map<string, SilanMemoryEntry>(entriesInScope.map((entry) => [entry.id, entry]));
  const eligibleCount = entriesInScope.filter(
    (entry) => protectedMemoryReasonForConsolidation(entry) === null,
  ).length;
  const maxRetires = eligibleCount === 0 ? 0 : Math.max(1, Math.floor(eligibleCount * 0.25));

  const issues: ConsolidationDraftValidationIssue[] = [];
  const operations: ValidatedConsolidationDraftOp[] = [];
  const touched = new Set<string>();
  let retireCount = 0;

  const claimTarget = (memoryId: string): SilanMemoryEntry | null => {
    const entry = byId.get(memoryId);
    if (!entry) {
      issues.push({
        code: "unknownMemoryId",
        memoryId,
        message: `Unknown memory id "${memoryId}".`,
      });
      return null;
    }
    const protectedReason = protectedMemoryReasonForConsolidation(entry);
    if (protectedReason !== null) {
      issues.push({
        code: "protectedMemory",
        memoryId,
        message: `Memory "${memoryId}" is protected (${protectedReason}) and cannot be modified by consolidation.`,
      });
      return null;
    }
    if (touched.has(memoryId)) {
      issues.push({
        code: "duplicateTarget",
        memoryId,
        message: `Memory "${memoryId}" is targeted more than once in the same draft.`,
      });
      return null;
    }
    touched.add(memoryId);
    return entry;
  };

  for (const rawOp of rawDraft.operations) {
    if (!isRecord(rawOp) || typeof rawOp.op !== "string") {
      issues.push({
        code: "invalidShape",
        message: "Each consolidation operation must be an object with a string op.",
      });
      continue;
    }
    if (rawOp.op === "merge") {
      if (!Array.isArray(rawOp.sourceIds) || rawOp.sourceIds.length < 2) {
        issues.push({
          code: "invalidShape",
          message: "merge requires sourceIds with at least 2 memory IDs.",
        });
        continue;
      }
      const sourceIds: string[] = [];
      let badSourceId = false;
      for (const rawId of rawOp.sourceIds) {
        if (typeof rawId !== "string" || rawId.trim().length === 0) {
          badSourceId = true;
          break;
        }
        sourceIds.push(rawId.trim());
      }
      if (badSourceId || new Set(sourceIds).size !== sourceIds.length) {
        issues.push({
          code: "invalidShape",
          message: "merge sourceIds must be distinct non-empty memory IDs.",
        });
        continue;
      }
      const keepIdRaw =
        rawOp.keepId === undefined
          ? sourceIds[0]!
          : typeof rawOp.keepId === "string"
            ? rawOp.keepId.trim()
            : "";
      if (!sourceIds.includes(keepIdRaw)) {
        issues.push({
          code: "invalidShape",
          message: "merge keepId must be one of sourceIds.",
        });
        continue;
      }
      const mergedBody = readBoundedText(rawOp.mergedBody, SILAN_MEMORY_BODY_MAX_LENGTH);
      if (mergedBody === null) {
        issues.push({
          code: "invalidText",
          message: "merge mergedBody must be a non-empty bounded string.",
        });
        continue;
      }
      const mergedSummary =
        rawOp.mergedSummary === undefined
          ? summarizeSilanMemoryBody(mergedBody)
          : readBoundedText(rawOp.mergedSummary, SILAN_MEMORY_SUMMARY_MAX_LENGTH);
      if (mergedSummary === null) {
        issues.push({
          code: "invalidText",
          message: "merge mergedSummary must be a valid bounded string.",
        });
        continue;
      }
      const resolvedEntries: SilanMemoryEntry[] = [];
      let allClaimed = true;
      for (const id of sourceIds) {
        const claimed = claimTarget(id);
        if (!claimed) {
          allClaimed = false;
        } else {
          resolvedEntries.push(claimed);
        }
      }
      if (!allClaimed || resolvedEntries.length < 2) continue;
      const anchor = resolvedEntries[0]!;
      let scopeOrKindError = false;
      for (const entry of resolvedEntries.slice(1)) {
        if (!sameScope(anchor.scope, entry.scope)) {
          issues.push({
            code: "crossScopeMerge",
            memoryId: entry.id,
            message: `Cannot merge memories from different scopes ("${anchor.id}" and "${entry.id}").`,
          });
          scopeOrKindError = true;
        }
        if (anchor.kind !== entry.kind) {
          issues.push({
            code: "kindMismatch",
            memoryId: entry.id,
            message: `Cannot merge memories with different kinds ("${anchor.kind}" vs "${entry.kind}").`,
          });
          scopeOrKindError = true;
        }
      }
      if (scopeOrKindError) continue;
      operations.push({
        op: "merge",
        sourceIds: resolvedEntries.map((entry) => entry.id),
        keepId: byId.get(keepIdRaw)!.id,
        mergedBody,
        mergedSummary,
      });
      continue;
    }

    if (rawOp.op === "rewrite") {
      if (typeof rawOp.memoryId !== "string" || rawOp.memoryId.trim().length === 0) {
        issues.push({ code: "invalidShape", message: "rewrite requires memoryId." });
        continue;
      }
      const body = readBoundedText(rawOp.body, SILAN_MEMORY_BODY_MAX_LENGTH);
      if (body === null) {
        issues.push({
          code: "invalidText",
          memoryId: rawOp.memoryId,
          message: "rewrite body must be a non-empty bounded string.",
        });
        continue;
      }
      const nextSummary =
        rawOp.summary === undefined
          ? summarizeSilanMemoryBody(body)
          : readBoundedText(rawOp.summary, SILAN_MEMORY_SUMMARY_MAX_LENGTH);
      if (nextSummary === null) {
        issues.push({
          code: "invalidText",
          memoryId: rawOp.memoryId,
          message: "rewrite summary must be a valid bounded string.",
        });
        continue;
      }
      const target = claimTarget(rawOp.memoryId.trim());
      if (!target) continue;
      operations.push({
        op: "rewrite",
        memoryId: target.id,
        body,
        summary: nextSummary,
      });
      continue;
    }

    if (rawOp.op === "proposeRetire") {
      if (typeof rawOp.memoryId !== "string" || rawOp.memoryId.trim().length === 0) {
        issues.push({ code: "invalidShape", message: "proposeRetire requires memoryId." });
        continue;
      }
      const reason = readBoundedText(rawOp.reason, 240);
      if (reason === null) {
        issues.push({
          code: "invalidText",
          memoryId: rawOp.memoryId,
          message: "proposeRetire requires a concise reason.",
        });
        continue;
      }
      const target = claimTarget(rawOp.memoryId.trim());
      if (!target) continue;
      retireCount += 1;
      if (retireCount > maxRetires) {
        issues.push({
          code: "retireLimitExceeded",
          memoryId: target.id,
          message: `Draft proposed retiring more than ${maxRetires} memories in a single batch.`,
        });
        continue;
      }
      operations.push({
        op: "proposeRetire",
        memoryId: target.id,
        reason,
      });
      continue;
    }

    if (rawOp.op === "flagConflict") {
      if (
        typeof rawOp.memoryId !== "string" ||
        rawOp.memoryId.trim().length === 0 ||
        typeof rawOp.conflictWithId !== "string" ||
        rawOp.conflictWithId.trim().length === 0
      ) {
        issues.push({
          code: "invalidShape",
          message: "flagConflict requires memoryId and conflictWithId.",
        });
        continue;
      }
      const reason = readBoundedText(rawOp.reason, 240);
      if (reason === null) {
        issues.push({
          code: "invalidText",
          memoryId: rawOp.memoryId,
          message: "flagConflict requires a concise reason.",
        });
        continue;
      }
      const target = claimTarget(rawOp.memoryId.trim());
      const anchor = byId.get(rawOp.conflictWithId.trim());
      if (!anchor) {
        issues.push({
          code: "unknownMemoryId",
          memoryId: rawOp.conflictWithId.trim(),
          message: `Unknown conflictWithId "${rawOp.conflictWithId.trim()}".`,
        });
        continue;
      }
      if (!target) continue;
      if (target.id === anchor.id) {
        issues.push({
          code: "invalidShape",
          memoryId: target.id,
          message: "flagConflict memoryId and conflictWithId must differ.",
        });
        continue;
      }
      if (!sameScope(target.scope, anchor.scope)) {
        issues.push({
          code: "crossScopeMerge",
          memoryId: target.id,
          message: "flagConflict entries must belong to the same scope.",
        });
        continue;
      }
      operations.push({
        op: "flagConflict",
        memoryId: target.id,
        conflictWithId: anchor.id,
        reason,
      });
      continue;
    }

    issues.push({
      code: "disallowedOp",
      message: `Operation "${rawOp.op}" is not allowed in consolidation drafts.`,
    });
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }
  return { valid: true, summary, operations };
}
