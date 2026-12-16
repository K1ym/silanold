import {
  workingRuleParts,
  type SilanInferenceCategory,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntry,
  SilanMemoryEntryKind,
  SilanMemorySensitivity,
  SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type { useGT } from "gt-react";

export interface SilanHerLabelFormatters {
  readonly formatKindLabel: (kind: SilanMemoryEntryKind) => string;
  readonly formatSensitivityLabel: (sensitivity: SilanMemorySensitivity) => string;
  readonly formatScopeLabel: (entry: SilanMemoryEntry) => string;
  readonly formatOriginLabel: (entry: SilanMemoryEntry) => string;
  readonly formatRuleLabel: (entry: SilanMemoryEntry) => string;
  readonly formatSuppressionLabel: (item: SilanMemorySuppression) => string;
}

export function createSilanHerLabelFormatters(input: {
  readonly gt: ReturnType<typeof useGT>;
  readonly globalLabel: string;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
}): SilanHerLabelFormatters {
  const { gt, globalLabel, botNameById, spacesById } = input;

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
    if (entry.source?.kind === "imeEvent") {
      return gt("From Silan IME", { $context: "silan her memory origin" });
    }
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
    if (item.ruleKey.startsWith("inference:")) {
      const cat = item.ruleKey.slice("inference:".length) as SilanInferenceCategory;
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
      return categoryLabels[cat] ?? item.ruleKey;
    }
    try {
      const parts = workingRuleParts(item.ruleKey as Parameters<typeof workingRuleParts>[0]);
      const artifacts = {
        reply: gt("Reply"),
        document: gt("Document"),
        statusDraft: gt("Status draft"),
        code: gt("Code"),
      };
      const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
      return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]}`;
    } catch {
      return item.ruleKey;
    }
  };

  return {
    formatKindLabel,
    formatSensitivityLabel,
    formatScopeLabel,
    formatOriginLabel,
    formatRuleLabel,
    formatSuppressionLabel,
  };
}
