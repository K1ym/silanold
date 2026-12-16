import type { SilanBot, SilanBotThreadRole } from "@t3tools/contracts/silan/bots";

import { bytes, utf8Prefix } from "../../context/SilanContext.ts";
import type {
  SilanBotDisclosureBundle,
  SilanNoteSectionDetail,
} from "../../memory/SilanMemoryStore.ts";

export const BOT_NON_MCP_FALLBACK_BUDGET_BYTES = 6_144;
export const BOT_GRANT_INLINE_MAX_CHARS = 200;

export interface BotPromptDisclosureSlice {
  readonly pinnedRules: SilanBotDisclosureBundle["pinnedRules"];
  readonly spaceMemories: SilanBotDisclosureBundle["spaceMemories"];
  readonly botMemories: SilanBotDisclosureBundle["botMemories"];
  readonly grantedMemories: SilanBotDisclosureBundle["grantedMemories"];
  readonly skillNoteSections: ReadonlyArray<SilanNoteSectionDetail>;
  readonly spaceRulesSections: ReadonlyArray<SilanNoteSectionDetail>;
}

const scoreFallbackRelevance = (query: string | undefined, text: string): number => {
  if (!query || query.trim().length === 0) return 0;
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/u)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return 0;
  const hay = text.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (hay.includes(term)) hits += 1;
  }
  return hits / terms.length;
};

function formatNonMcpFallbackDisclosure(
  disclosure: BotPromptDisclosureSlice,
  taskQuery: string | undefined,
): string | undefined {
  let remaining = BOT_NON_MCP_FALLBACK_BUDGET_BYTES;
  const blocks: string[] = [];
  let omitted = 0;
  let totalItems = 0;

  const tryAppend = (block: string, allowTruncate: boolean): boolean => {
    const cost = bytes(block) + 2;
    if (cost <= remaining) {
      blocks.push(block);
      remaining -= cost;
      return true;
    }
    if (allowTruncate && remaining >= 256) {
      const clipped = `${utf8Prefix(block, remaining - 32)}… [truncated to 6 KiB]`;
      blocks.push(clipped);
      remaining = 0;
      return true;
    }
    return false;
  };

  for (const { entry, grant } of disclosure.grantedMemories) {
    totalItems += 1;
    const reasonSuffix = grant.reason ? ` (${grant.reason})` : "";
    const line = `[Granted ${entry.id} | grant=${grant.grantId}${reasonSuffix}]\n${entry.body}`;
    if (!tryAppend(line, true)) omitted += 1;
  }

  for (const entry of disclosure.pinnedRules) {
    totalItems += 1;
    const line = `[Pinned Space Rule ${entry.id}]\n${entry.body}`;
    if (!tryAppend(line, true)) omitted += 1;
  }

  type Candidate = {
    readonly priority: number;
    readonly relevance: number;
    readonly index: number;
    readonly text: string;
  };
  const candidates: Candidate[] = [];
  let idx = 0;
  for (const section of disclosure.spaceRulesSections) {
    candidates.push({
      priority: 1,
      relevance: scoreFallbackRelevance(taskQuery, `${section.heading} ${section.markdown}`),
      index: idx++,
      text: `[Space Rule Note ${section.objectId}#${section.sectionId}: ${section.heading}]\n${section.markdown}`,
    });
  }
  for (const section of disclosure.skillNoteSections) {
    candidates.push({
      priority: 1,
      relevance: scoreFallbackRelevance(taskQuery, `${section.heading} ${section.markdown}`),
      index: idx++,
      text: `[Bot Skill Note ${section.objectId}#${section.sectionId}: ${section.heading}]\n${section.markdown}`,
    });
  }
  for (const entry of disclosure.spaceMemories) {
    candidates.push({
      priority: 2,
      relevance: scoreFallbackRelevance(taskQuery, `${entry.summary} ${entry.body}`),
      index: idx++,
      text: `[Space Memory ${entry.id} (${entry.kind})]\n${entry.body}`,
    });
  }
  for (const entry of disclosure.botMemories) {
    candidates.push({
      priority: 2,
      relevance: scoreFallbackRelevance(taskQuery, `${entry.summary} ${entry.body}`),
      index: idx++,
      text: `[Bot Memory ${entry.id} (${entry.kind})]\n${entry.body}`,
    });
  }
  candidates.sort((a, b) =>
    b.relevance !== a.relevance
      ? b.relevance - a.relevance
      : a.priority !== b.priority
        ? a.priority - b.priority
        : a.index - b.index,
  );
  for (const candidate of candidates) {
    totalItems += 1;
    if (!tryAppend(candidate.text, false)) omitted += 1;
  }

  if (totalItems === 0) return undefined;
  const header = "Accessible memory & note snapshot (Non-MCP fallback, 6 KiB budget):";
  const footer =
    omitted > 0
      ? `[Non-MCP fallback: ${omitted} more accessible memory/note entries omitted due to 6 KiB budget; executor does not support MCP memory tools (silan_memory_search / silan_memory_open).]`
      : "[Non-MCP fallback: executor does not support MCP memory tools; all accessible context fit within the 6 KiB budget.]";
  return [header, ...blocks, footer].join("\n\n");
}

function formatMcpDisclosureSections(disclosure: BotPromptDisclosureSlice): ReadonlyArray<string> {
  const sections: string[] = [];
  if (disclosure.pinnedRules.length > 0) {
    sections.push(
      `Space pinned rules (always apply):\n${disclosure.pinnedRules
        .map((entry) => `- [${entry.id}] ${entry.body}`)
        .join("\n")}`,
    );
  }
  if (disclosure.grantedMemories.length > 0) {
    const lines = disclosure.grantedMemories.map(({ entry, grant }) => {
      const reason = grant.reason ? ` (${grant.reason})` : "";
      return entry.body.length <= BOT_GRANT_INLINE_MAX_CHARS
        ? `- [${entry.id} | grant=${grant.grantId}${reason}] ${entry.body}`
        : `- [${entry.id} | grant=${grant.grantId}${reason}] ${entry.summary} (open full text via silan_memory_open(memoryIds=["${entry.id}"]))`;
    });
    sections.push(`Silan granted context for this task:\n${lines.join("\n")}`);
  }
  if (disclosure.skillNoteSections.length > 0) {
    const lines = disclosure.skillNoteSections.map(
      (section) =>
        `- [${section.objectId}#${section.sectionId}] ${section.heading} (${section.byteLength} B): ${section.preview}`,
    );
    sections.push(
      `Bot specialty note outline (专长与笔记; open sections via silan_memory_open):\n${lines.join("\n")}`,
    );
  }
  if (disclosure.spaceRulesSections.length > 0) {
    const lines = disclosure.spaceRulesSections.map(
      (section) =>
        `- [${section.objectId}#${section.sectionId}] ${section.heading} (${section.byteLength} B): ${section.preview}`,
    );
    sections.push(
      `Space rules & handoff outline (规则和记录, read-only; open sections via silan_memory_open):\n${lines.join("\n")}`,
    );
  }
  if (disclosure.spaceMemories.length > 0) {
    const lines = disclosure.spaceMemories.map(
      (entry) => `- [${entry.id}] (${entry.kind}) ${entry.summary}`,
    );
    sections.push(`Space memory catalog (open via silan_memory_open):\n${lines.join("\n")}`);
  }
  if (disclosure.botMemories.length > 0) {
    const lines = disclosure.botMemories.map(
      (entry) => `- [${entry.id}] (${entry.kind}) ${entry.summary}`,
    );
    sections.push(`Bot memory catalog (open via silan_memory_open):\n${lines.join("\n")}`);
  }
  sections.push(
    "Memory tools: Call MCP tools `silan_memory_search` to search your accessible memories and note sections, and `silan_memory_open` to open full memory entries by `memoryIds` or note sections by `noteObjectId` + `noteSectionId`.",
  );
  return sections;
}

export function formatBotGuidancePrompt(input: {
  readonly bot: Pick<SilanBot, "name" | "summary" | "instructions">;
  readonly roleInTask: SilanBotThreadRole;
  readonly discussionOnly?: boolean | undefined;
  readonly groupTitle?: string | undefined;
  readonly groupGoal?: string | null | undefined;
  readonly disclosure?: BotPromptDisclosureSlice | undefined;
  readonly supportsMcpTools?: boolean | undefined;
  readonly taskQuery?: string | undefined;
  readonly userText?: string | undefined;
}): string {
  const sections = [
    `[Silan Bot Context: ${input.bot.name} (${input.roleInTask})]`,
    `Specialty: ${input.bot.summary}`,
  ];
  if (input.bot.instructions.trim().length > 0) {
    sections.push(`Operating guidance:\n${input.bot.instructions.trim()}`);
  }
  if (input.discussionOnly) {
    const groupLines = [
      input.groupTitle ? `Group: ${input.groupTitle}` : null,
      input.groupGoal && input.groupGoal.trim().length > 0
        ? `Goal: ${input.groupGoal.trim()}`
        : null,
      "Discussion boundary: This discussion has no mounted code repository available. Stay in this isolated read-only discussion workspace and do not inspect or modify repositories elsewhere on the machine; focus on answering, reasoning, and coordinating with the Group.",
    ].filter((line): line is string => line !== null);
    sections.push(groupLines.join("\n"));
  }
  if (input.roleInTask === "reviewer") {
    sections.push(
      "Role boundary: You are acting as an independent read-only reviewer. Inspect code and tests and provide clear findings; do not modify files or run mutating commands.",
    );
  }
  if (input.disclosure) {
    if (input.supportsMcpTools === false) {
      const snapshot = formatNonMcpFallbackDisclosure(
        input.disclosure,
        input.taskQuery ?? input.userText,
      );
      if (snapshot) sections.push(snapshot);
    } else {
      sections.push(...formatMcpDisclosureSections(input.disclosure));
    }
  }
  if (input.userText && input.userText.trim().length > 0) {
    sections.push(`Task / message:\n${input.userText}`);
  }
  return sections.join("\n\n");
}
