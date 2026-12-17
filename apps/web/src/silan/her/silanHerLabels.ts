import {
  silanWorkingRuleKeys,
  workingRuleParts,
  type SilanInferenceCategory,
  type SilanSpaceId,
  type SilanWorkingRuleKey,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_RECORDING_KEYS,
  type SilanMemoryEntry,
  type SilanMemoryEntryKind,
  type SilanMemorySensitivity,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type { useGT } from "gt-react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import {
  describeSilanMemoryExpiry,
  resolveSilanMemoryScopeReason,
} from "./silanHerScopeReason.logic";

export interface SilanHerLabelFormatters {
  readonly formatKindLabel: (kind: SilanMemoryEntryKind) => string;
  readonly formatSensitivityLabel: (sensitivity: SilanMemorySensitivity) => string;
  readonly formatScopeLabel: (entry: SilanMemoryEntry) => string;
  readonly formatOriginLabel: (entry: SilanMemoryEntry) => string;
  readonly formatRuleLabel: (entry: SilanMemoryEntry) => string;
  readonly formatSuppressionLabel: (item: SilanMemorySuppression) => string;
  /** Plain-language reason this memory lives in its current scope; null when unknown. */
  readonly formatScopeReason: (entry: SilanMemoryEntry) => string | null;
  readonly formatExpiry: (entry: SilanMemoryEntry, nowMs: number) => string | null;
}

// `gt` stays a direct parameter: GT's extractor only finds strings on a `useGT`-typed binding.
export function createSilanHerLabelFormatters(
  gt: ReturnType<typeof useGT>,
  input: {
    readonly globalLabel: string;
    readonly botNameById: ReadonlyMap<string, string>;
    readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  },
): SilanHerLabelFormatters {
  const { globalLabel, botNameById, spacesById } = input;

  const formatKindLabel = (kind: SilanMemoryEntryKind): string => {
    switch (kind) {
      case "fact":
        return gt("Fact", { $context: "silan her memory kind" });
      case "preference":
        return gt("Preference", { $context: "silan her memory kind" });
      case "workingRule":
        return gt("Working rule", { $context: "silan her memory kind" });
      case "commemorative":
      case "witness":
        return gt("Commemorative & witness", { $context: "silan her memory kind" });
      case "skill":
        return gt("Bot experience", { $context: "silan her memory kind" });
    }
  };

  const formatSensitivityLabel = (sensitivity: SilanMemorySensitivity): string => {
    switch (sensitivity) {
      case "standard":
        return gt("Standard", { $context: "silan her memory sensitivity" });
      case "sensitive":
        return gt("Sensitive", { $context: "silan her memory sensitivity" });
      case "commemorative":
        return gt("Private commemorative", { $context: "silan her memory sensitivity" });
    }
  };

  const formatScopeLabel = (entry: SilanMemoryEntry): string => {
    switch (entry.scope.kind) {
      case "global":
        return globalLabel;
      case "conversation":
        return gt("Topic temporary", { $context: "silan her scope label" });
      case "bot": {
        const name = botNameById.get(entry.scope.botId);
        return name
          ? gt("{bot} experience", { bot: name, $context: "silan her scope label" })
          : gt("Bot experience", { $context: "silan her scope label" });
      }
      case "botInSpace": {
        const botName = botNameById.get(entry.scope.botId);
        const spaceTitle = spacesById.get(entry.scope.spaceId)?.title;
        if (botName && spaceTitle) return `${botName} · ${spaceTitle}`;
        return botName ?? spaceTitle ?? gt("Bot experience", { $context: "silan her scope label" });
      }
      case "space":
        return (
          spacesById.get(entry.scope.spaceId)?.title ??
          gt("Space", { $context: "silan her scope label" })
        );
    }
  };

  const formatOriginLabel = (entry: SilanMemoryEntry): string => {
    if (entry.author.kind === "bot") {
      const botName = botNameById.get(entry.author.botId);
      return botName
        ? gt("Noted by {bot}", { bot: botName, $context: "silan her memory origin" })
        : gt("Noted by Bot", { $context: "silan her memory origin" });
    }
    switch (entry.origin) {
      case "userStated":
        return gt("You stated", { $context: "silan her memory origin" });
      case "consolidated":
        return gt("Consolidated", { $context: "silan her memory origin" });
      case "thirdPartyClaim":
        return gt("Involves others", { $context: "silan her memory origin" });
      case "botObserved":
        return gt("Noted by Bot", { $context: "silan her memory origin" });
      case "silanInferred":
        return entry.confirmed
          ? gt("Confirmed by you", { $context: "silan her memory origin" })
          : gt("Noticed by Silan", { $context: "silan her memory origin" });
    }
  };

  const formatRuleLabel = (entry: SilanMemoryEntry): string => {
    if (!entry.ruleKey || !entry.ruleValue) return entry.summary;
    const parts = workingRuleParts(entry.ruleKey);
    const artifacts = {
      reply: gt("Reply"),
      document: gt("Document"),
      statusDraft: gt("Status draft"),
      code: gt("Code"),
    };
    const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
    const values = {
      bullets: gt("Bullets"),
      paragraphs: gt("Paragraphs"),
      table: gt("Table"),
      brief: gt("Brief"),
      standard: gt("Standard"),
      detailed: gt("Detailed"),
      zh: gt("Chinese"),
      en: gt("English"),
      match: gt("Match the conversation"),
    };
    return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]} · ${values[entry.ruleValue]}`;
  };

  const formatSuppressionLabel = (item: SilanMemorySuppression): string => {
    const ctx = { $context: "silan her off limits row" };
    switch (item.ruleKey) {
      case SILAN_MEMORY_RECORDING_KEYS.conversation:
        return gt("This topic · Not remembered", ctx);
      case SILAN_MEMORY_RECORDING_KEYS.health:
        return gt("Health & wellbeing · Excluded by your settings", ctx);
      case SILAN_MEMORY_RECORDING_KEYS.finance:
        return gt("Finances · Excluded by your settings", ctx);
      case SILAN_MEMORY_RECORDING_KEYS.credentials:
        return gt("Passwords & account details · Excluded by your settings", ctx);
      case SILAN_MEMORY_RECORDING_KEYS.intimate:
        return gt("Intimate & private life · Excluded by your settings", ctx);
    }
    if (item.ruleKey.startsWith("inference:")) {
      const categoryLabels: Record<SilanInferenceCategory, string> = {
        personal: gt("Personal preferences", { $context: "silan blocked inference category" }),
        identity: gt("Personal background", { $context: "silan blocked inference category" }),
        emotion: gt("Mood & emotions", { $context: "silan blocked inference category" }),
        health: gt("Health & wellbeing", { $context: "silan blocked inference category" }),
        relationship: gt("Relationships", { $context: "silan blocked inference category" }),
        finances: gt("Finances", { $context: "silan blocked inference category" }),
        belief: gt("Beliefs & values", { $context: "silan blocked inference category" }),
        thirdParty: gt("Notes about others", { $context: "silan blocked inference category" }),
      };
      const category =
        categoryLabels[item.ruleKey.slice("inference:".length) as SilanInferenceCategory];
      if (category) return gt("{category} · Not inferred", { category, ...ctx });
    }
    if ((silanWorkingRuleKeys as ReadonlyArray<string>).includes(item.ruleKey)) {
      const parts = workingRuleParts(item.ruleKey as SilanWorkingRuleKey);
      const artifacts = {
        reply: gt("Reply"),
        document: gt("Document"),
        statusDraft: gt("Status draft"),
        code: gt("Code"),
      };
      const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
      return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]}`;
    }
    // Unknown or future rule keys: never surface the raw internal key.
    return gt("Excluded by your settings", ctx);
  };

  const formatScopeReason = (entry: SilanMemoryEntry): string | null => {
    const ctx = { $context: "silan her memory scope reason" };
    switch (resolveSilanMemoryScopeReason(entry)) {
      case "fictional_conversation_only":
        return gt("Said in role-play or fiction, so it stays in that conversation only.", ctx);
      case "candidate_third_party_claim":
        return gt("Someone else said this about you, so it waits for your review.", ctx);
      case "candidate_sensitive_inference":
        return gt("Sensitive and inferred, so it waits for your review before use.", ctx);
      case "candidate_bot_proposal":
        return gt("Proposed by a Bot, so it waits for your review.", ctx);
      case "candidate_inferred":
        return gt("Inferred rather than said, so it waits for your review.", ctx);
      case "global_working_rule":
        return gt("A working rule you set, so it applies everywhere.", ctx);
      case "global_user_stated":
        return gt("You said it directly, so it applies everywhere.", ctx);
      case "global_cross_space":
        return gt("Useful across spaces, so it applies everywhere.", ctx);
      case "space_scoped":
        return gt("Belongs to one space and is only used there.", ctx);
      case "conversation_local":
        return gt("Only used in the conversation where it came up.", ctx);
      case "bot_private":
        return gt("Kept private to one Bot.", ctx);
      case "bot_space_scoped":
        return gt("Used by one Bot inside one space.", ctx);
      case null:
        return null;
    }
  };

  const formatExpiry = (entry: SilanMemoryEntry, nowMs: number): string | null => {
    const expiry = describeSilanMemoryExpiry(entry.expiresAt, nowMs);
    if (expiry === null) return null;
    const date = formatShortSilanMonthDay(expiry.at);
    return expiry.kind === "expired"
      ? gt("Expired {date}", { date, $context: "silan her memory expiry" })
      : gt("Expires {date}", { date, $context: "silan her memory expiry" });
  };

  return {
    formatKindLabel,
    formatSensitivityLabel,
    formatScopeLabel,
    formatOriginLabel,
    formatRuleLabel,
    formatSuppressionLabel,
    formatScopeReason,
    formatExpiry,
  };
}
