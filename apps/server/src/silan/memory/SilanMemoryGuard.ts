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

const CLAUSE_SPLIT_PATTERN = /[，,；;、。！？!?\n]+/u;
const NEGATION_MARKER_PATTERN =
  /(?:\b(?:not|no|never|don't|doesn't|didn't|won't|can't|cannot|avoid|hate|dislike)\b|不要|别|禁止|不能|不可|不吃|不喝|不喜欢|不爱|讨厌|忌口|过敏|没有|没|无|非|未|不)/iu;
const NUMERIC_OR_WEEKDAY_PATTERN =
  /\d+(?:\.\d+)?|\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|(?:周|星期|礼拜)[一二三四五六七日天末]|[一二三四五六七八九十两百千万]+(?:岁|年|月|日|天|周|次|个|元|块|万|千)/giu;
const CJK_STOPWORDS = new Set([
  "我",
  "你",
  "他",
  "她",
  "它",
  "用",
  "户",
  "自",
  "己",
  "本",
  "人",
  "都",
  "也",
  "会",
  "去",
  "打",
  "做",
  "玩",
  "在",
  "的",
  "了",
  "着",
  "很",
  "挺",
  "常",
  "一",
  "般",
  "通",
  "平",
  "时",
  "比",
  "较",
  "每",
]);
const EN_STOPWORDS = new Set([
  "i",
  "my",
  "me",
  "user",
  "the",
  "a",
  "an",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "every",
  "each",
  "usually",
  "often",
  "always",
  "play",
  "plays",
  "go",
  "goes",
  "do",
  "does",
  "is",
  "are",
]);

function extractClauseSalientNumbers(clause: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of clause.matchAll(NUMERIC_OR_WEEKDAY_PATTERN)) {
    const raw = match[0].toLowerCase();
    // Normalize 周三 / 星期三 / 礼拜三 to the same weekday key so phrasing variations still dedupe.
    const normalizedWeekday = raw.replace(/^(?:周|星期|礼拜)/u, "周");
    tokens.add(normalizedWeekday);
  }
  return tokens;
}

function normalizeClauseSkeleton(clause: string): string {
  return clause
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/^(?:the\s+user|user|my|i|我们|本人|用户|自己|我)\s*/u, "")
    .replace(/(?:一般|通常|平时|经常|总是|都会|也会|会去|去打|去|打|做|玩|的|了|着|在)/gu, "")
    .replace(/[\s:：\-_'"“”‘’()（）]+/gu, "")
    .trim();
}

function extractCjkContentChars(clause: string): Set<string> {
  const chars = new Set<string>();
  for (const ch of clause.normalize("NFKC")) {
    if (/[\u3400-\u9fff]/u.test(ch) && !CJK_STOPWORDS.has(ch)) {
      chars.add(ch);
    }
  }
  return chars;
}

function extractLatinContentTokens(clause: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of clause
    .normalize("NFKC")
    .toLowerCase()
    .matchAll(/[a-z0-9]+/gu)) {
    const token = match[0];
    if (token.length >= 2 && !EN_STOPWORDS.has(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

function clauseCoveredBy(
  incomingClause: string,
  existingClause: string,
  singleToSingle: boolean,
): boolean {
  const incNeg = NEGATION_MARKER_PATTERN.test(incomingClause);
  const extNeg = NEGATION_MARKER_PATTERN.test(existingClause);
  if (incNeg !== extNeg) return false;

  const incNums = extractClauseSalientNumbers(incomingClause);
  const extNums = extractClauseSalientNumbers(existingClause);
  for (const token of incNums) {
    if (!extNums.has(token)) return false;
  }
  if (singleToSingle) {
    for (const token of extNums) {
      if (!incNums.has(token)) return false;
    }
  }

  const incSkel = normalizeClauseSkeleton(incomingClause);
  const extSkel = normalizeClauseSkeleton(existingClause);
  if (incSkel.length === 0 || extSkel.length === 0) return false;
  if (incSkel === extSkel) return true;

  if (incSkel.length >= 4 && extSkel.includes(incSkel) && incSkel.length / extSkel.length >= 0.7) {
    return true;
  }

  const incCjk = extractCjkContentChars(incomingClause);
  const extCjk = extractCjkContentChars(existingClause);
  if (incCjk.size >= 4 && extCjk.size >= 4) {
    let overlap = 0;
    for (const ch of incCjk) {
      if (extCjk.has(ch)) overlap += 1;
    }
    const containment = overlap / incCjk.size;
    if (
      containment >= 0.85 &&
      overlap >= 4 &&
      (!singleToSingle || extCjk.size <= incCjk.size * 1.5)
    ) {
      return true;
    }
  }

  const incLatin = extractLatinContentTokens(incomingClause);
  const extLatin = extractLatinContentTokens(existingClause);
  if (incLatin.size >= 2 && extLatin.size >= 2) {
    let overlap = 0;
    for (const token of incLatin) {
      if (extLatin.has(token)) overlap += 1;
    }
    if (
      overlap >= 2 &&
      overlap / incLatin.size >= 0.85 &&
      (!singleToSingle || extLatin.size <= incLatin.size * 1.5)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether `incomingBody` is already semantically expressed by `existingBody`
 * (including normalized sub-clause containment such as "我每周三打羽毛球" inside
 * "每周三羽毛球，周五常加班"), while rejecting polarity flips or changed values.
 */
export function isSemanticMemoryDuplicate(incomingBody: string, existingBody: string): boolean {
  const normIncoming = normalizeMemoryBodyForDedupe(incomingBody);
  const normExisting = normalizeMemoryBodyForDedupe(existingBody);
  if (normIncoming.length === 0 || normExisting.length === 0) return false;
  if (normIncoming === normExisting) return true;

  const incomingClauses = normIncoming
    .split(CLAUSE_SPLIT_PATTERN)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const existingClauses = normExisting
    .split(CLAUSE_SPLIT_PATTERN)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (incomingClauses.length === 0 || existingClauses.length === 0) return false;
  if (incomingClauses.length > existingClauses.length) return false;

  const singleToSingle = incomingClauses.length === 1 && existingClauses.length === 1;
  return incomingClauses.every((inc) =>
    existingClauses.some((ext) => clauseCoveredBy(inc, ext, singleToSingle)),
  );
}

const SELF_IDENTIFICATION_PATTERN =
  /^(?:(?:用户|本人|自己|我)(?:叫|是|的名字|昵称|爱吃|不吃|喜欢|不喜欢|每周|平时|经常|工作|住在|养)|my\s+name\s+is|i\s+(?:am|'m|like|love|hate|prefer|live|work)\b)/iu;
const THIRD_PARTY_RELATION_PATTERN =
  /(?:(?:朋友|好友|闺蜜|同事|同学|室友|家人|老婆|老公|女朋友|男朋友|女友|男友|伴侣|妻子|丈夫|妈妈|爸爸|姐姐|哥哥|妹妹|弟弟|老板|领导|客户)[^\n，,。；;]{0,16}(?:爱吃|喜欢|讨厌|不吃|不喝|过敏|怕|习惯|偏好|住在|来自|擅长|想要|想去|生日|是|在)|(?:\b(?:my|his|her|their)\s+(?:friend|colleague|coworker|roommate|wife|husband|girlfriend|boyfriend|partner|boss|manager|sister|brother|mom|dad|mother|father)\b|\b(?:friend|colleague|coworker|roommate)\s+[A-Z][a-z]+\b)[^\n,.;]{0,32}\b(?:likes?|loves?|hates?|prefers?|eats?|drinks?|is\s+allergic|lives?|works?)\b)/iu;
const CJK_THIRD_PARTY_NICKNAME_CLAIM_PATTERN =
  /^(?:[小老阿][\u4e00-\u9fff]{1,2})(?:很|也|比较|特别|非常|最|不|爱|喜|讨|怕|对)?(?:爱吃|喜欢|讨厌|不吃|不喝|过敏|怕辣|吃辣|爱喝|偏好|习惯|住在|生日)/u;

/**
 * Detects personal facts/preferences attributed to another person (e.g. "小雨爱吃辣",
 * "朋友小王不喝咖啡", "My friend Alice loves spicy food") so they route cleanly into
 * the thirdPartyClaim candidate queue rather than active first-person memory or failure.
 */
export function detectThirdPartyMemoryClaim(text: string, quote?: string): boolean {
  const normalized = text.normalize("NFKC").trim();
  if (normalized.length === 0) return false;
  if (SELF_IDENTIFICATION_PATTERN.test(normalized)) return false;
  if (THIRD_PARTY_RELATION_PATTERN.test(normalized)) return true;
  if (CJK_THIRD_PARTY_NICKNAME_CLAIM_PATTERN.test(normalized)) return true;
  if (quote) {
    const normQuote = quote.normalize("NFKC").trim();
    if (
      !SELF_IDENTIFICATION_PATTERN.test(normQuote) &&
      (THIRD_PARTY_RELATION_PATTERN.test(normQuote) ||
        CJK_THIRD_PARTY_NICKNAME_CLAIM_PATTERN.test(normQuote))
    ) {
      return true;
    }
  }
  return false;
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
